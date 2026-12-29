// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! HEM:EPC existing-building input. When the model states `IsExistingBuilding`, its zone becomes
//! a HEMIE Geometry input and `InfiltrationVentilation` the HEMIE input that Geometry needs, both
//! derived from the drawn model. Each interpretation rule states its source in one comment:
//! "DESNZ-defined" (the HEM:EPC method), "derived from the model" (measured from the drawing or
//! read from the element), or "ours" (a Vulcan choice awaiting confirmation). A shape or value
//! the converter cannot express fails and names the element; nothing is approximated silently.
//!
//! EPC model settings are Metadata rows: `HEMIE_age_band`, and per HEMIE
//! construction type `HEMIE_construction_<construction_type>`, a JSON object of that
//! construction's fields (for example `{"wall_construction_type":"cavity"}`). A value on the
//! element wins over the setting, and an element may state its own `age_band`. A door marked
//! `is_front_door` is the front door. The region comes from the model's postcode.

use crate::engine_facts::{
    self, band_index, defaults, floor_limits, floor_resistance, wind_sheltering_level,
    NO_INSULATION_ROOF_U, UNINSULATED_FLOOR_MM,
};
use crate::finalization::SchemaOmission;
use crate::shared_tables::{holds, nearer, slope_away, strs, GEOMETRY, HEMIE};
use crate::target_mappings::{evidence_instruction, TARGET_EVIDENCE, TARGET_INPUT_WARNING};
use crate::{json_pointer, IssueFix, ValidationError};
use serde_json::{json, Map, Value};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

#[path = "hemie_roof_use.rs"]
mod roof_use;
use roof_use::RoofUses;
#[path = "hemie_parts.rs"]
mod parts;
pub(crate) use parts::shared_ground;
#[path = "hemie_shading.rs"]
mod shading;
pub use shading::{HemieQuadrant, HemieShading};
#[path = "hemie_bundles.rs"]
mod bundles;
#[path = "hemie_security.rs"]
mod security;
pub(crate) use bundles::part_entered;
pub use security::ground_floor_json;
pub(crate) use security::{ground_floor, storey_security_risk};
#[path = "hemie_envelope.rs"]
mod envelope;
#[path = "hemie_fabric_row.rs"]
mod fabric_row;
pub use fabric_row::fabric_rows_json;
#[path = "hemie_layers.rs"]
mod layers;

type Row = BTreeMap<String, Value>;
type Rows = BTreeMap<String, Vec<Row>>;
type P = [f64; 2];

/// Plan distance within which a roof slope reaches a wall (m): the editor draws a roof straight across
/// a step in the house's wall that is shorter than this, and keeps its outline this near the walls
/// (`geometry_tolerances.json` `roof_short_wall_m`, `SHORT_EDGE_M` in `roofPart.ts`).
pub(crate) fn roof_step() -> f64 {
    crate::shared_tables::GEOMETRY.roof_short_wall_m
}
/// Ours: rounding in a drawing of a room in the roof against its storey (m), a few centimetres.
/// A storey wall this far from the room's end still closes it, and a storey this much wider than
/// the room has no loft beside it: a plan at a bearing rounded to the centimetre, as the address
/// estimate writes it, puts the storey up to 2 cm wider (1.6 cm in the audit), and a loft beside a
/// room is wider (35 cm and up in the audit). The editor's `ROOM_ROUNDING_M` (`roofPart.ts`). It is
/// also the rounding of a step in a one-way room's high wall, over `roof_step` (`high_wall_step`).
const ROOM_ROUNDING: f64 = 0.05;
/// Ours: how far (m) a one-way room's high wall may step across the ridge and still be one wall.
fn high_wall_step() -> f64 {
    roof_step() + ROOM_ROUNDING
}
/// Ours: a wall's top meets the room in the roof's floor when it is within this of it (m). Drawn
/// heights are given to the cm, so a wall a cm or more short has no floor zone over it.
const FLOOR_MEETS: f64 = 0.005;

/// ours: the reference building part's name. The editor reserves it (`HemieBundleEditor` rename).
pub(crate) const MAIN_PART: &str = "Main";
/// HEMIE's height between storeys, and between a storey and a roof room, that is in no storey's
/// ceiling height (m, `engine_facts` `storey_gap`). The editor's floor zone: it shows a storey's
/// ceiling height as its wall height less this, and draws new storeys' walls at the ceiling height
/// plus this (`hemie_band_defaults` `floor_zone_m`).
/// method-note: epc-floor-zone
pub(crate) fn storey_gap() -> f64 {
    defaults().storey_gap
}
/// A top floor drawn by hand under heated slopes is a room in the roof when its common walls are
/// under this height (m) for at least half their length; otherwise it is a storey. Ours: the RdSAP
/// 1.8 m test, kept only to read walls drawn by hand. A roof part's room is the assessor's own
/// choice and takes any knee wall height, as HEMIE does (`RoomInRoof` `average_knee_wall_height`).
const COMMON_WALL_HEIGHT: f64 = 1.8;
/// ours: how far a roof plane may overhang the building part it covers (m).
const EAVES: f64 = 0.6;
/// The editor's names for the choices a refusal asks for, so the message names what the assessor
/// sees: the floor types' (`model_file_words.json`, which `groundFloor.ts` reads too), with the
/// floors on the ground before the basements; `DORMER_SHAPES` (`DormerBundleEditor.tsx`) and the
/// element names (`elementTypeMetadata.ts`), which `tests::refusals_use_the_editors_labels` holds
/// to the editor's.
fn ground_floor_labels() -> Vec<&'static str> {
    let mut labels: Vec<(&str, &str)> = crate::ground_floor_type_labels()
        .iter()
        .map(|(floor_type, label)| (floor_type.as_str(), label.as_str()))
        .collect();
    labels.sort_by_key(|(floor_type, _)| floor_type.ends_with("_basement"));
    labels.into_iter().map(|(_, label)| label).collect()
}
const DORMER_SHAPE_LABELS: [&str; 4] = ["Flat", "Mono", "Dual", "Hip"];
const VENTILATION_LABELS: [&str; 3] = ["Air vent", "Ventilation system", "MVHR terminal"];

/// The editor's name for a Ventilation Systems row's element type (`VENTILATION_LABELS`).
pub(crate) fn ventilation_label(row_type: Option<&str>) -> &'static str {
    match row_type {
        Some("MechanicalVentilation") => VENTILATION_LABELS[1],
        Some("MechanicalVentilationTerminal") => VENTILATION_LABELS[2],
        _ => VENTILATION_LABELS[0],
    }
}

/// A label inside a sentence: "air vent", but "MVHR terminal" keeps its initials.
pub(crate) fn in_sentence(label: &str) -> String {
    match label.as_bytes() {
        [_, second, ..] if second.is_ascii_lowercase() => {
            label[..1].to_ascii_lowercase() + &label[1..]
        }
        _ => label.to_string(),
    }
}

/// "a, b or c", with `sep` between all but the last two.
fn choices(labels: &[&str], sep: &str) -> String {
    match labels.split_last() {
        Some((last, [])) => (*last).to_string(),
        Some((last, rest)) => format!("{} or {last}", rest.join(sep)),
        None => String::new(),
    }
}
/// The areal heat capacity (J/m².K) of a door and a window that state none, as the
/// field defaults of HEMIE's `AbstractDoorConstruction` and `WindowConstruction` from HEMIE 0.18.2.
/// The pinned HEMIE requires the field, so the converter fills it. HEMIE reads a window's only in
/// a party or sheltered wall.
const DOOR_HEAT_CAPACITY: f64 = 50_000.0;
pub(crate) const WINDOW_HEAT_CAPACITY: f64 = 20_000.0;
/// The construction types whose blank areal heat capacity the converter fills, as the editor
/// shows them (`hemie_band_defaults` `filled_heat_capacity`).
const FILLED_HEAT_CAPACITY: [&str; 4] = [
    "window",
    "external_door",
    "party_or_sheltered_door",
    "heated_pitched_roof",
];

/// The areal heat capacity (J/m².K) the converter gives a construction of this type that states
/// none: a window's and a door's (a later HEMIE's field defaults), and a heated pitched roof's
/// (the pinned HEMIE's fallback, `engine_facts`). None for any other type.
fn filled_heat_capacity(construction_type: &str) -> Option<f64> {
    match construction_type {
        "window" => Some(WINDOW_HEAT_CAPACITY),
        "external_door" | "party_or_sheltered_door" => Some(DOOR_HEAT_CAPACITY),
        "heated_pitched_roof" => Some(defaults().heated_pitched_roof_heat_capacity),
        _ => None,
    }
}
/// Ours: the one insulation location that describes a warm flat roof (a bay's too) or a warm
/// unheated pitched roof. HEMIE makes every location but the cold ones (`engine_facts`
/// `cold_roof_locations`) warm, so the converter takes the cold ones and this one, and refuses any
/// other: a loft is warm at the rafters (not "above joists"), and a flat roof, which has no
/// rafters, is warm above the joists.
const WARM_ROOF_LOCATION: [(&str, &str); 2] = [("flat", "above_joists"), ("pitched", "at_rafters")];
/// HEMIE's default roof insulation thickness (mm) in column `column` for age band `band`.
fn roof_default_mm(column: &str, band: &str) -> Option<f64> {
    let mm = defaults().roof_insulation_mm.get(column)?;
    band_index(band).map(|i| mm[i])
}

/// HEMIE's roof model for a flat or unheated pitched roof insulated at `location`: "cold_flat",
/// "warm_flat", "cold_pitched" or "warm_pitched".
fn roof_model(flat: bool, location: &str) -> &'static str {
    let cold = roof_locations(flat).0.contains(&location);
    match (cold, flat) {
        (true, true) => "cold_flat",
        (false, true) => "warm_flat",
        (true, false) => "cold_pitched",
        (false, false) => "warm_pitched",
    }
}

/// The cold insulation locations of a flat or an unheated pitched roof, HEMIE's, and the warm one
/// that describes it (`WARM_ROOF_LOCATION`).
fn roof_locations(flat: bool) -> (Vec<&'static str>, &'static str) {
    let kind = if flat { "flat" } else { "pitched" };
    let cold = defaults().cold_roof_locations[kind]
        .iter()
        .map(String::as_str)
        .collect();
    let warm = WARM_ROOF_LOCATION
        .iter()
        .find(|(k, _)| *k == kind)
        .map(|(_, warm)| *warm)
        .expect("flat and pitched roofs have a warm location");
    (cold, warm)
}

/// The roof insulation column HEMIE reads for roof model `model`.
fn roof_column(model: &str) -> &'static str {
    defaults()
        .roof_insulation_column
        .get(model)
        .map(String::as_str)
        .expect("every roof model has a column")
}

/// HEMIE's age-band defaults and the rules that pick them, for the editor's placeholders and
/// detail fields (in `fabric_presets`).
pub(crate) fn hemie_band_defaults() -> Value {
    let d = defaults();
    let warm: Map<String, Value> = WARM_ROOF_LOCATION
        .iter()
        .map(|(kind, location)| ((*kind).to_string(), json!(location)))
        .collect();
    let raw = engine_facts::defaults_json();
    json!({
        "roof_insulation_mm": raw["roof_insulation_mm"],
        "floor_insulation_mm": raw["floor_insulation_mm"],
        "beam_depth_mm": raw["beam_depth_mm"],
        "timber_area_percent": raw["timber_area_percent"],
        "cold_roof_locations": raw["cold_roof_locations"],
        "warm_roof_location": warm,
        "roof_insulation_column": raw["roof_insulation_column"],
        "default_mass_distribution_class": raw["default_mass_distribution_class"],
        "floor_zone_m": raw["storey_gap"],
        "xps_conductivity": engine_facts::material_conductivity("XPS"),
        "filled_heat_capacity": FILLED_HEAT_CAPACITY
            .iter()
            .map(|t| ((*t).to_string(), json!(filled_heat_capacity(t))))
            .collect::<Map<String, Value>>(),
        "wall_pitch_deg": {"exclusive_minimum": d.wall_pitch.roof_up_to, "exclusive_maximum": WALL_PITCH_EXCLUSIVE_MAX},
        "party_wall_pitch_deg": {"minimum": d.wall_pitch.party_least, "maximum": d.wall_pitch.party_most},
    })
}
const SETTING: &str = "HEMIE_";
/// Metadata rows older saved files carry that the converter no longer reads, with the fix.
const RETIRED_SETTINGS: [(&str, &str); 3] = [
    ("HEMIE_region", "The region setting was removed: it now comes from the postcode. For a postcode area that spans two nations, choose the Nation next to the Postcode in Global Settings."),
    ("HEMIE_front_door", "The front door setting was removed: mark the front door on the door itself."),
    ("HEMIE_infiltration_properties", "The infiltration setting was removed. With no air test, enter the open fireplaces and glazing date in Global Settings > Air test."),
];
/// HEMIE's roof detail inputs (DESNZ-defined; `roof_construction.py`): the ceiling, the joists
/// and the insulation's conductivity (`hemie_tables.json` `details`, which the editor reads too).
fn roof_details() -> impl Iterator<Item = &'static str> + Clone {
    strs(&HEMIE.details.roof)
}
/// An unheated pitched roof's further details (DESNZ-defined; `roof_construction.py`).
fn loft_details() -> impl Iterator<Item = &'static str> + Clone {
    strs(&HEMIE.details.loft)
}
/// A heated pitched roof's details (DESNZ-defined; `HeatedPitchedRoofConstruction`).
fn heated_roof_details() -> impl Iterator<Item = &'static str> + Clone {
    strs(&HEMIE.details.heated_roof)
}
/// A floor's insulation details (DESNZ-defined; `AbstractFloorConstruction`).
fn floor_details() -> impl Iterator<Item = &'static str> + Clone {
    strs(&HEMIE.details.floor)
}
/// The outside surface by material and finish (DESNZ-defined): HEMIE takes both together.
const SURFACE: [&str; 2] = ["surface_material", "finish"];

/// Construction fields an element may state for itself, over the model's construction setting,
/// by construction type: HEMIE rejects a field its construction type does not take
/// (`hemie/models/constructions`). Derived from the model.
/// Edited wall layers in words: "Plasterboard 12.5 mm, 50 mm at R 0.18 m²K/W".
fn wall_layers_text(rows: &[Value]) -> String {
    rows.iter()
        .map(|row| {
            let thickness = row["thickness_mm"].as_f64().unwrap_or_default();
            match (
                row["material"].as_str(),
                row["thermal_resistance_construction"].as_f64(),
            ) {
                (Some(material), _) => {
                    // A custom material's own values, in place of its listed material's.
                    let own: Vec<String> = [
                        ("thermal_conductivity", "conductivity", "W/m·K"),
                        ("specific_heat_capacity", "specific heat capacity", "J/kg·K"),
                    ]
                    .into_iter()
                    .filter_map(|(key, words, unit)| {
                        row[key].as_f64().map(|v| format!("{words} {v} {unit}"))
                    })
                    .collect();
                    match own.is_empty() {
                        true => format!("{material} {thickness} mm"),
                        false => format!("{material} {thickness} mm ({})", own.join(", ")),
                    }
                }
                (None, Some(r)) => format!("{thickness} mm at R {r} m²K/W"),
                (None, None) => format!("{thickness} mm"),
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// The keys this conversion reads from a mechanical ventilation row (`systems::vents`,
/// `check_vents`, `vent_value`): its ventilation type and its vent's position. A HEMIE system form
/// that does not take one has still used it, so no omission names it (`systems::to_form`). The
/// element sibling is `ModelProfile::consumes_element_key`.
pub(crate) const VENT_ROW_KEYS: [&str; 2] = ["vent_type", "vent_position"];

fn element_override_keys(construction_type: &str) -> Vec<&'static str> {
    let roof = |more: &[&'static str]| {
        let mut keys = vec!["insulation_location", "insulation_thickness"];
        keys.extend(roof_details());
        keys.extend(more);
        keys.extend(SURFACE);
        keys
    };
    match construction_type {
        "external_wall" => vec![
            "wall_construction_type",
            "retrofit_insulation",
            SURFACE[0],
            SURFACE[1],
        ],
        "sheltered_wall" => vec!["wall_construction_type", "retrofit_insulation"],
        "window" => vec!["glazing_type", "frame_material", "glazing_gap"],
        // HEMIE takes "insulated" only with a U-value (`door_construction.py`); the editor offers
        // it under the U-value method; an insulated door with none is treated as uninsulated below.
        "external_door" => vec![SURFACE[0], SURFACE[1], "is_insulated"],
        "party_or_sheltered_door" => vec!["is_insulated"],
        "park_home_wall" | "park_home_flat_roof" | "park_home_pitched_roof" => SURFACE.to_vec(),
        "flat_roof" | "mini_flat_roof" => roof(&[]),
        "unheated_pitched_roof" | "mini_pitched_roof" => roof(&loft_details().collect::<Vec<_>>()),
        "heated_pitched_roof" => {
            let mut keys = vec!["insulation_thickness"];
            keys.extend(heated_roof_details());
            keys.extend(SURFACE);
            keys
        }
        "thatched_roof" => vec!["insulation_thickness", "insulation_thermal_conductivity"],
        "suspended_floor"
        | "not_edge_insulated_ground_attached_floor"
        | "edge_insulated_ground_attached_floor"
        | "heated_basement_floor"
        | "unheated_basement_floor"
        | "above_external_area_floor"
        | "above_internal_unconditioned_area_floor" => floor_details().collect(),
        _ => Vec::new(),
    }
}
/// Fields only this converter reads from an element row; no HEM input takes them, so the
/// full-input build leaves them out of the HEM element.
pub(crate) const ELEMENT_ONLY_KEYS: [&str; 30] = [
    "age_band",
    "wall_layers",
    "is_insulated",
    "thatched",
    "is_front_door",
    "wall_construction_type",
    "glazing_type",
    "frame_material",
    "glazing_gap",
    "insulation_location",
    "construction_weight",
    "retrofit_insulation",
    "insulation_thickness",
    "adjacent_space_type",
    "basement_depth_descriptor",
    "basement_air_volume",
    "insulation_type",
    "insulation_thermal_conductivity",
    "ceiling_thickness",
    "ceiling_thermal_conductivity",
    "joist_depth",
    "percentage_area_of_timber_joists",
    "roof_characteristics",
    "rafter_depth",
    "percentage_area_of_timber_rafters",
    "air_gap_thermal_resistance",
    "internal_finish_thickness",
    "internal_finish_thermal_conductivity",
    "surface_material",
    "finish",
];

#[path = "hemie_systems.rs"]
mod systems;
pub(crate) use systems::in_unconverted_system;
pub(crate) use systems::same_or_nested;
pub(crate) use systems::ONE_AREA_TYPES;

/// A park home, whose walls, floor and roof take the park home types (DESNZ-defined).
fn is_park_home(model: &Value) -> bool {
    model["General"]["build_type"] == "park home"
}

/// The dwelling's base storey as the existing-building input counts it (0 for a house or a
/// ground-floor flat, -1 for a basement flat), from the model's storey of dwelling, which counts
/// the ground storey as 1 (derived from the model).
pub(crate) fn base_storey(model: &Value) -> Option<i64> {
    model["General"]["storey_of_dwelling"]
        .as_i64()
        .map(|storey| storey - 1)
}

/// An existing-building conversion error; `topic` makes its code (`E_EPC_HEMIE_<topic>`, within
/// the telemetry's 32 characters), so reports can tell which input stops a conversion.
fn error(topic: &str, path: String, message: String) -> ValidationError {
    ValidationError {
        row_path: None,
        code: format!("E_EPC_HEMIE_{topic}"),
        path,
        message,
        schema_path: None,
        keyword: None,
        setting: None,
        alternatives: Vec::new(),
        fix: None,
    }
}

/// An error with the one action that resolves it (`ValidationError::fix`).
fn with_fix(fix: IssueFix, error: ValidationError) -> ValidationError {
    ValidationError {
        fix: Some(fix),
        ..error
    }
}

fn notice(path: &str, message: String) -> SchemaOmission {
    SchemaOmission {
        row_path: None,
        condition: None,
        label: None,
        code: TARGET_INPUT_WARNING.into(),
        path: path.into(),
        message,
    }
}

/// A notice of a blank input that takes the default its field already shows (`TARGET_DEFAULT_SHOWN`):
/// the report lists it, the editor does not.
fn default_shown(path: &str, message: String) -> SchemaOmission {
    SchemaOmission {
        code: crate::target_mappings::TARGET_DEFAULT_SHOWN.into(),
        ..notice(path, message)
    }
}

// ---------------------------------------------------------------------------------------------
// Plan geometry. Coordinates are metres in the drawing's plan; +y is north.

fn sub(a: P, b: P) -> P {
    [a[0] - b[0], a[1] - b[1]]
}
fn add(a: P, b: P) -> P {
    [a[0] + b[0], a[1] + b[1]]
}
fn scale(a: P, k: f64) -> P {
    [a[0] * k, a[1] * k]
}
fn dot(a: P, b: P) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
fn cross(a: P, b: P) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn norm(a: P) -> f64 {
    a[0].hypot(a[1])
}
/// The cosine of `deg` and the drawing's rounding past it (`angle_limits`): a way whose cosine to
/// another is at least this is within `deg` of it, so a way drawn at the limit goes one way at every
/// bearing.
fn limit_cos(deg: f64) -> f64 {
    (deg + GEOMETRY.angle_limits.rounding_deg)
        .to_radians()
        .cos()
}
/// A line from `a` to `b` is turned from the way `line` (a unit vector), or from its opposite, by
/// no more than `deg` (`limit_cos`). The editor's `turnedWithin`.
fn turned_within(a: P, b: P, line: P, deg: f64) -> bool {
    let d = sub(b, a);
    dot(d, line).abs() >= limit_cos(deg) * norm(d)
}
/// `nearer` (`shared_tables`), for a line from `a` to `b` and the way `line` (a unit vector) or its
/// opposite. The editor's `nearerLine`.
fn nearer_line(a: P, b: P, line: P) -> bool {
    let d = sub(b, a);
    let limit = GEOMETRY.angle_limits.nearer_deg - GEOMETRY.angle_limits.rounding_deg;
    dot(d, line).abs() > limit.to_radians().cos() * norm(d)
}
/// A wall from `a` to `b` can be in the line of a one-way room's high wall: turned from the ridge
/// by no more than `high_side_deg` (`high_wall`). `u` is the way across the ridge.
fn high_side_line(a: P, b: P, u: P) -> bool {
    turned_within(a, b, [-u[1], u[0]], GEOMETRY.angle_limits.high_side_deg)
}
/// A wall from `a` to `b` runs across a ridge (a gable), not along it (a knee wall or a high wall).
/// `u` is the way across the ridge. The editor reads the same limit (roofPart.ts `runsAlongRidge`).
fn across_ridge(a: P, b: P, u: P) -> bool {
    !turned_within(a, b, [-u[1], u[0]], GEOMETRY.angle_limits.along_ridge_deg)
}
fn unit(a: P) -> P {
    scale(a, 1.0 / norm(a))
}
fn dist(a: P, b: P) -> f64 {
    norm(sub(a, b))
}
fn mid(a: P, b: P) -> P {
    scale(add(a, b), 0.5)
}
fn project(p: P, a: P, b: P) -> P {
    let d = sub(b, a);
    let t = (dot(sub(p, a), d) / dot(d, d)).clamp(0.0, 1.0);
    add(a, scale(d, t))
}
fn seg_dist(p: P, a: P, b: P) -> f64 {
    dist(p, project(p, a, b))
}
fn edges(ring: &[P]) -> impl Iterator<Item = (P, P)> + '_ {
    (0..ring.len()).map(move |i| (ring[i], ring[(i + 1) % ring.len()]))
}
pub(crate) fn signed_area(ring: &[P]) -> f64 {
    edges(ring).map(|(a, b)| cross(a, b)).sum::<f64>() / 2.0
}
fn inside(p: P, ring: &[P]) -> bool {
    let mut odd = false;
    for (a, b) in edges(ring) {
        if (a[1] > p[1]) != (b[1] > p[1])
            && p[0] < a[0] + (p[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0])
        {
            odd = !odd;
        }
    }
    odd
}
fn boundary_dist(p: P, ring: &[P]) -> f64 {
    edges(ring)
        .map(|(a, b)| seg_dist(p, a, b))
        .fold(f64::INFINITY, f64::min)
}
fn inside_or_on(p: P, ring: &[P]) -> bool {
    inside(p, ring) || boundary_dist(p, ring) <= GEOMETRY.outline_tol_m
}
fn centroid(points: &[P]) -> P {
    scale(
        points.iter().fold([0.0, 0.0], |c, p| add(c, *p)),
        1.0 / points.len() as f64,
    )
}
/// A point inside `ring` to test which outline holds it: the middle of its corners when that is
/// inside, else the middle of the widest span across the ring through that height. The middle of
/// the corners of a concave ring (an L, a notch) can lie outside it.
fn inner_point(ring: &[P]) -> P {
    let c = centroid(ring);
    if inside(c, ring) {
        return c;
    }
    let mut xs: Vec<f64> = edges(ring)
        .filter(|(a, b)| (a[1] > c[1]) != (b[1] > c[1]))
        .map(|(a, b)| a[0] + (c[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0]))
        .collect();
    xs.sort_by(f64::total_cmp);
    xs.chunks_exact(2)
        .max_by(|a, b| (a[1] - a[0]).total_cmp(&(b[1] - b[0])))
        .map_or(c, |s| [(s[0] + s[1]) / 2.0, c[1]])
}
/// A point just inside a counter-clockwise ring, left of its first long-enough edge.
fn interior_point(ring: &[P]) -> P {
    edges(ring)
        .filter(|(a, b)| dist(*a, *b) > 1e-3)
        .map(|(a, b)| {
            let d = unit(sub(b, a));
            add(mid(a, b), scale([-d[1], d[0]], 1e-3))
        })
        .find(|p| inside(*p, ring))
        .unwrap_or_else(|| centroid(ring))
}
/// Outward compass bearing of edge a→b of a counter-clockwise ring, in the drawing's frame.
fn outward_bearing(a: P, b: P) -> f64 {
    let d = sub(b, a);
    d[1].atan2(-d[0]).to_degrees().rem_euclid(360.0)
}
fn bearing_gap(a: f64, b: f64) -> f64 {
    ((a - b + 180.0).rem_euclid(360.0) - 180.0).abs()
}
/// HEMIE's edge orientation: the reference orientation turned by the angle from the reference
/// edge to this edge (DESNZ-defined, so orientations agree with HEMIE to rounding).
/// A bearing as a compass point in words.
fn compass(bearing: f64) -> &'static str {
    const POINTS: [&str; 8] = [
        "north",
        "north-east",
        "east",
        "south-east",
        "south",
        "south-west",
        "west",
        "north-west",
    ];
    POINTS[((bearing.rem_euclid(360.0) + 22.5) / 45.0) as usize % 8]
}

fn edge_orientation(reference_orientation: f64, reference_edge: P, edge: P) -> f64 {
    let angle = cross(reference_edge, edge)
        .atan2(dot(reference_edge, edge))
        .to_degrees();
    (reference_orientation - angle).rem_euclid(360.0)
}

fn convex_hull(points: &[P]) -> Vec<P> {
    let mut pts = points.to_vec();
    pts.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    pts.dedup();
    if pts.len() < 3 {
        return pts;
    }
    let mut hull: Vec<P> = Vec::new();
    for pass in [false, true] {
        let start = hull.len();
        let iter: Box<dyn Iterator<Item = &P>> = if pass {
            Box::new(pts.iter().rev())
        } else {
            Box::new(pts.iter())
        };
        for &p in iter {
            while hull.len() >= start + 2
                && cross(
                    sub(hull[hull.len() - 1], hull[hull.len() - 2]),
                    sub(p, hull[hull.len() - 1]),
                ) <= 0.0
            {
                hull.pop();
            }
            hull.push(p);
        }
        hull.pop();
    }
    hull
}

/// Minimum-area rectangle around a ring, counter-clockwise. HEMIE sizes and orients pitched
/// roofs from this rectangle of the top storey, and takes a roof's slope only along one of its
/// edges (to 1e-6 degrees). A turned box measured to the millimetre is a near-tie between
/// rectangles, so the edge is picked as HEMIE's geometry library (GEOS 3.12+, through shapely)
/// picks it, step for step.
fn min_rectangle(ring: &[P]) -> [P; 4] {
    let hull = geos_hull(ring);
    let Some(i) = geos_base_edge(&hull) else {
        return [ring[0]; 4];
    };
    let u = unit(sub(hull[i + 1], hull[i]));
    let v = [-u[1], u[0]];
    let (mut u0, mut u1, mut v0, mut v1) = (f64::MAX, f64::MIN, f64::MAX, f64::MIN);
    for p in &hull {
        let (pu, pv) = (dot(*p, u), dot(*p, v));
        (u0, u1, v0, v1) = (u0.min(pu), u1.max(pu), v0.min(pv), v1.max(pv));
    }
    let at = |s: f64, t: f64| add(scale(u, s), scale(v, t));
    [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)]
}

/// Exact sign of the turn a -> b -> c: 1 left, -1 right, 0 in line. GEOS decides hull corners and
/// rectangle sides exactly, and a corner in line with its walls is common in drawings.
fn turn(a: P, b: P, c: P) -> i32 {
    fn two_sum(a: f64, b: f64) -> (f64, f64) {
        let s = a + b;
        let bb = s - a;
        (s, (a - (s - bb)) + (b - bb))
    }
    let d = |x: f64, y: f64| two_sum(x, -y);
    let (ax, ay, bx, by) = (d(a[0], c[0]), d(a[1], c[1]), d(b[0], c[0]), d(b[1], c[1]));
    // (ax * by - ay * bx) as an exact sum of products, each split into value and rounding error.
    let mut terms = Vec::with_capacity(16);
    for (x, y, sign) in [(ax, by, 1.0), (ay, bx, -1.0)] {
        for p in [x.0, x.1] {
            for q in [y.0, y.1] {
                let r = p * q;
                terms.extend([sign * r, sign * p.mul_add(q, -r)]);
            }
        }
    }
    // Shewchuk's grow-expansion: the parts stay non-overlapping, smallest first, so the last
    // part carries the sign of the whole sum.
    let mut parts: Vec<f64> = Vec::new();
    for t in terms {
        let mut q = t;
        let mut next = Vec::with_capacity(parts.len() + 1);
        for &x in &parts {
            let (s, e) = two_sum(q, x);
            if e != 0.0 {
                next.push(e);
            }
            q = s;
        }
        next.push(q);
        parts = next;
    }
    let last = parts.last().copied().unwrap_or(0.0);
    (last > 0.0) as i32 - (last < 0.0) as i32
}

/// GEOS's convex hull: clockwise from the lowest point (then the leftmost), closed, with corners
/// in line with their neighbours left out.
fn geos_hull(ring: &[P]) -> Vec<P> {
    let mut pts: Vec<P> = Vec::new();
    for p in ring {
        if !pts.contains(p) {
            pts.push(*p);
        }
    }
    if pts.len() < 3 {
        return Vec::new();
    }
    let o = *pts
        .iter()
        .min_by(|a, b| a[1].total_cmp(&b[1]).then(a[0].total_cmp(&b[0])))
        .expect("three points");
    pts.sort_by(|p, q| match turn(o, *p, *q) {
        -1 => Ordering::Less,
        1 => Ordering::Greater,
        _ => p[1].total_cmp(&q[1]).then(p[0].total_cmp(&q[0])),
    });
    let mut ps = pts[..3].to_vec();
    for &c in &pts[3..] {
        let mut p = ps.pop().expect("hull point");
        while let Some(&top) = ps.last() {
            if turn(top, p, c) <= 0 {
                break;
            }
            p = ps.pop().expect("hull point");
        }
        ps.extend([p, c]);
    }
    ps.push(pts[0]);
    let between = |a: P, b: P, c: P| {
        turn(a, b, c) == 0
            && ((a[0] != c[0] && (a[0] <= b[0] && b[0] <= c[0] || c[0] <= b[0] && b[0] <= a[0]))
                || (a[1] != c[1] && (a[1] <= b[1] && b[1] <= c[1] || c[1] <= b[1] && b[1] <= a[1])))
    };
    let mut hull: Vec<P> = Vec::new();
    for w in ps.windows(2) {
        let (curr, next) = (w[0], w[1]);
        if curr == next || hull.last().is_some_and(|&prev| between(prev, curr, next)) {
            continue;
        }
        hull.push(curr);
    }
    hull.push(pts[0]);
    // GEOS returns a line, not a ring, for points all in line.
    if hull.len() < 4 {
        return Vec::new();
    }
    hull
}

/// The hull edge GEOS's rotating callipers keep as the rectangle's base (GEOS 3.12+
/// MinimumAreaRectangle), with its arithmetic, so near-ties fall the same way.
fn geos_base_edge(ring: &[P]) -> Option<usize> {
    if ring.is_empty() {
        return None;
    }
    let length = |a: P, b: P| {
        let (dx, dy) = (a[0] - b[0], a[1] - b[1]);
        (dx * dx + dy * dy).sqrt()
    };
    let perpendicular = |seg: (P, P), p: P| {
        let (a, b) = seg;
        if a == b {
            return length(a, p);
        }
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let s = ((a[1] - p[1]) * dx - (a[0] - p[0]) * dy) / (dx * dx + dy * dy);
        s.abs() * (dx * dx + dy * dy).sqrt()
    };
    let oriented = |seg: (P, P), p: P, side: i32| {
        let d = if seg.0 == seg.1 {
            length(seg.0, p)
        } else if turn(seg.0, seg.1, p) < 0 {
            -perpendicular(seg, p)
        } else {
            perpendicular(seg, p)
        };
        if side == 0 {
            d.abs()
        } else {
            d
        }
    };
    let further = |d1: f64, d2: f64, side: i32| match side {
        0 => d1.abs() >= d2.abs(),
        1 => d1 >= d2,
        _ => d1 <= d2,
    };
    let n = ring.len();
    let next = |i: usize| if i + 1 >= n - 1 { 0 } else { i + 1 };
    let furthest = |seg: (P, P), start: usize, side: i32| {
        let mut max = oriented(seg, ring[start], side);
        let (mut next_d, mut max_i, mut next_i) = (max, start, start);
        while further(next_d, max, side) {
            (max, max_i) = (next_d, next_i);
            next_i = next(max_i);
            if next_i == start {
                break;
            }
            next_d = oriented(seg, ring[next_i], side);
        }
        max_i
    };
    let project = |(a, b): (P, P), p: P| {
        if p == a || p == b {
            return p;
        }
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let r = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy);
        [a[0] + r * (b[0] - a[0]), a[1] + r * (b[1] - a[1])]
    };
    let (mut best, mut best_i) = (f64::MAX, None);
    let (mut diameter, mut left, mut right) = (1, 1, 1);
    for i in 0..n - 1 {
        let base = (ring[i], ring[i + 1]);
        diameter = furthest(base, diameter, 0);
        let far = ring[diameter];
        let across = (project(base, far), far);
        left = furthest(across, left, 1);
        if i == 0 {
            right = diameter;
        }
        right = furthest(across, right, -1);
        let width = perpendicular(across, ring[left]) + perpendicular(across, ring[right]);
        let area = length(across.0, across.1) * width;
        if area < best {
            (best, best_i) = (area, Some(i));
        }
    }
    best_i
}

fn node_at(nodes: &mut Vec<P>, p: P, tol: f64) -> usize {
    match nodes.iter().position(|n| dist(*n, p) <= tol) {
        Some(i) => i,
        None => {
            nodes.push(p);
            nodes.len() - 1
        }
    }
}

/// The fix for walls that do not close one outline ([`ring_of_walls`]). An open end part-way along
/// another wall (an extension drawn against it) is a T: Split wall makes it a corner. Once no end is
/// open, a chain of walls between two corners that each have more than two walls, none of them on
/// the outer boundary of the walls ([`outer_walls`]), has walls drawn on both sides of it (the piece
/// of a split wall behind an extension, or the pieces behind one that wraps a corner). It is
/// deleted only when all its walls are outside walls; else (an unheated porch drawn against the
/// house's unheated boundary wall) the message names the walls of each side ([`side_walls`]) and
/// the assessor deletes the side outside the dwelling. Any other open end is a gap, which only
/// joining the ends fixes.
fn open_outline_fix(walls: &[&El], nodes: &[P], links: &[(usize, usize)]) -> String {
    let degree = |n: usize| links.iter().filter(|(a, b)| *a == n || *b == n).count();
    let join = format!(
        "Join the wall ends (more than {tol} m apart) so each corner has exactly two walls.",
        tol = GEOMETRY.outline_tol_m
    );
    let external = |chain: &[usize]| {
        chain
            .iter()
            .all(|&i| wall_kind(walls[i]) == Some(Kind::External))
    };
    let names = |chain: &[usize]| quoted(&chain.iter().map(|&i| walls[i].name).collect::<Vec<_>>());
    let free: Vec<(usize, usize)> = links
        .iter()
        .enumerate()
        .flat_map(|(i, (a, b))| [(i, *a), (i, *b)])
        .filter(|(_, n)| degree(*n) == 1)
        .collect();
    if !free.is_empty() {
        let mut hosts: Vec<(usize, Vec<&str>)> = Vec::new();
        for (i, n) in free {
            let p = nodes[n];
            let Some(h) = (0..walls.len()).find(|&h| {
                let other = walls[h];
                h != i
                    && dist(other.pts[0], p) > GEOMETRY.outline_tol_m
                    && dist(other.pts[1], p) > GEOMETRY.outline_tol_m
                    && seg_dist(p, other.pts[0], other.pts[1]) <= GEOMETRY.outline_tol_m
            }) else {
                return join;
            };
            match hosts.iter_mut().find(|(x, _)| *x == h) {
                Some((_, ends)) => ends.push(walls[i].name),
                None => hosts.push((h, vec![walls[i].name])),
            }
        }
        let ends: Vec<&str> = hosts.iter().flat_map(|(_, e)| e.iter().copied()).collect();
        let host_names: Vec<&str> = hosts.iter().map(|(h, _)| walls[*h].name).collect();
        let splits: Vec<String> = hosts
            .iter()
            .map(|(h, e)| match e.as_slice() {
                [one] => format!("on '{}' at the end of '{one}'", walls[*h].name),
                _ => format!(
                    "on '{}' at the end of each of {}",
                    walls[*h].name,
                    quoted(e)
                ),
            })
            .collect();
        let verb = if ends.len() == 1 { "ends" } else { "end" };
        return format!(
            "{} {verb} part-way along {}. Use Split wall {}.",
            quoted(&ends),
            quoted(&host_names),
            splits.join(", and ")
        );
    }
    // Chains of walls joined at two-wall corners, between corners with more than two walls.
    let mut chains: Vec<(usize, usize, Vec<usize>)> = Vec::new();
    for (i, &(a, b)) in links.iter().enumerate() {
        for (from, mut at) in [(a, b), (b, a)] {
            if degree(from) <= 2 {
                continue;
            }
            let (mut chain, mut previous) = (vec![i], i);
            while degree(at) == 2 {
                let next = (0..links.len())
                    .find(|&j| j != previous && (links[j].0 == at || links[j].1 == at))
                    .expect("degree two");
                at = if links[next].0 == at {
                    links[next].1
                } else {
                    links[next].0
                };
                chain.push(next);
                previous = next;
            }
            if from < at {
                chains.push((from, at, chain));
            }
        }
    }
    let outer = outer_walls(nodes, links);
    let Some((_, _, inside)) = chains
        .iter()
        .find(|c| !c.2.iter().any(|i| outer.contains(i)))
    else {
        return join;
    };
    let them = if inside.len() == 1 {
        ("is", "it")
    } else {
        ("are", "them")
    };
    if external(inside) {
        return format!(
            "{} {} inside the outline: walls are drawn on both sides of {}. Delete {}.",
            names(inside),
            them.0,
            them.1,
            names(inside)
        );
    }
    let [one, other] = side_walls(nodes, links, inside, &outer);
    format!(
        "Walls are drawn on both sides of {}. Delete the walls on the side outside the dwelling, for example an unheated porch. One side: {}. The other side: {}.",
        names(inside),
        names(&one),
        names(&other)
    )
}

/// The next wall clockwise from the one a walk came along, at node `at`.
fn next_clockwise(
    nodes: &[P],
    links: &[(usize, usize)],
    at: usize,
    back: f64,
    came: usize,
) -> (usize, usize) {
    let tau = std::f64::consts::TAU;
    let angle = |to: usize| (nodes[to][1] - nodes[at][1]).atan2(nodes[to][0] - nodes[at][0]);
    let turn = |&(i, to): &(usize, usize)| {
        let t = (back - angle(to)).rem_euclid(tau);
        if i == came || t == 0.0 {
            tau
        } else {
            t
        }
    };
    links
        .iter()
        .enumerate()
        .filter_map(|(i, (a, b))| match (*a == at, *b == at) {
            (true, _) => Some((i, *b)),
            (_, true) => Some((i, *a)),
            _ => None,
        })
        .min_by(|x, y| turn(x).total_cmp(&turn(y)))
        .expect("a wall at each node")
}

/// The closed walk that leaves node `at` along wall `first`, then at each node takes the next wall
/// clockwise ([`next_clockwise`]): one face of the wall graph, as (node, wall) steps.
fn walk_face(
    nodes: &[P],
    links: &[(usize, usize)],
    mut at: usize,
    first: usize,
) -> Vec<(usize, usize)> {
    let angle = |from: usize, to: usize| {
        (nodes[to][1] - nodes[from][1]).atan2(nodes[to][0] - nodes[from][0])
    };
    let (mut next, mut walked) = (first, Vec::new());
    while !walked.contains(&(at, next)) {
        walked.push((at, next));
        let to = if links[next].0 == at {
            links[next].1
        } else {
            links[next].0
        };
        let back = angle(to, at);
        at = to;
        next = next_clockwise(nodes, links, at, back, next).0;
    }
    walked
}

/// The walls of the two areas a chain inside the outline bounds, the smaller area first: on each
/// side, its walls on the outer boundary (those of a porch drawn against the house, not a wall it
/// shares with a garage beside it), else all its walls but the chain.
fn side_walls(
    nodes: &[P],
    links: &[(usize, usize)],
    inside: &[usize],
    outer: &[usize],
) -> [Vec<usize>; 2] {
    let (a, b) = links[inside[0]];
    let mut sides = [(a, b), (b, a)].map(|(from, _)| {
        let face = walk_face(nodes, links, from, inside[0]);
        let ring: Vec<P> = face.iter().map(|(n, _)| nodes[*n]).collect();
        let mut walls: Vec<usize> = Vec::new();
        for (_, i) in face {
            if !inside.contains(&i) && !walls.contains(&i) {
                walls.push(i);
            }
        }
        let on_outer: Vec<usize> = walls
            .iter()
            .copied()
            .filter(|i| outer.contains(i))
            .collect();
        (
            signed_area(&ring).abs(),
            if on_outer.is_empty() { walls } else { on_outer },
        )
    });
    if sides[1].0 < sides[0].0 {
        sides.swap(0, 1);
    }
    sides.map(|(_, walls)| walls)
}

/// The walls on the outer boundary of each connected part of a wall graph: the walk that starts at
/// the part's leftmost node from outside and, at each node, takes the first wall clockwise from the
/// one it came along.
fn outer_walls(nodes: &[P], links: &[(usize, usize)]) -> Vec<usize> {
    let mut seen = vec![false; nodes.len()];
    let mut outer = Vec::new();
    for first in links.iter().map(|(a, _)| *a) {
        if seen[first] {
            continue;
        }
        let mut part = vec![first];
        seen[first] = true;
        let mut k = 0;
        while k < part.len() {
            for &(a, b) in links {
                let to = if a == part[k] {
                    b
                } else if b == part[k] {
                    a
                } else {
                    continue;
                };
                if !seen[to] {
                    seen[to] = true;
                    part.push(to);
                }
            }
            k += 1;
        }
        let start = *part
            .iter()
            .min_by(|&&m, &&n| {
                nodes[m][0]
                    .total_cmp(&nodes[n][0])
                    .then(nodes[m][1].total_cmp(&nodes[n][1]))
            })
            .expect("a node");
        // From outside the leftmost node (west of it), the first wall clockwise is on the boundary.
        let (wall, _) = next_clockwise(nodes, links, start, std::f64::consts::PI, usize::MAX);
        let walked = walk_face(nodes, links, start, wall);
        outer.extend(walked.into_iter().map(|(_, i)| i));
    }
    outer
}

/// One closed, counter-clockwise outline from a floor's wall lines (derived from the model). Each
/// wall stays one edge, so an edge never spans two constructions. Else why not, with the path of the
/// first wall it names.
fn ring_of_walls(walls: &[&El]) -> Result<Vec<P>, (String, String)> {
    let mut nodes = Vec::new();
    let mut links = Vec::new();
    for wall in walls {
        let (a, b) = (
            node_at(&mut nodes, wall.pts[0], GEOMETRY.outline_tol_m),
            node_at(&mut nodes, wall.pts[1], GEOMETRY.outline_tol_m),
        );
        if a == b {
            let (name, length) = (wall.name, wall.length());
            let message = if length <= GEOMETRY.outline_tol_m {
                format!("'{name}' is {length:.2} m long. Vulcan needs walls longer than {tol} m. Remove '{name}' and join the walls on each side.", tol = GEOMETRY.outline_tol_m)
            } else {
                format!("Both ends of '{name}' are within {tol} m of the same corner. Remove '{name}' and join the walls on each side.", tol = GEOMETRY.outline_tol_m)
            };
            return Err((message, wall.path()));
        }
        links.push((a, b));
    }
    let degree = |n: usize| links.iter().filter(|(a, b)| *a == n || *b == n).count();
    let open: Vec<&El> = walls
        .iter()
        .zip(&links)
        .filter(|(_, (a, b))| degree(*a) != 2 || degree(*b) != 2)
        .map(|(wall, _)| *wall)
        .collect();
    if let Some(first) = open.first() {
        let fix = open_outline_fix(walls, &nodes, &links);
        return Err((
            format!(
                "The walls {} do not join end to end into one closed outline. {fix}",
                quoted(&open.iter().map(|w| w.name).collect::<Vec<_>>())
            ),
            first.path(),
        ));
    }
    let mut order = vec![links[0].0];
    let (mut previous, mut at) = (0, links[0].1);
    while at != links[0].0 {
        order.push(at);
        let next = (0..links.len())
            .find(|&i| i != previous && (links[i].0 == at || links[i].1 == at))
            .expect("degree two");
        at = if links[next].0 == at {
            links[next].1
        } else {
            links[next].0
        };
        previous = next;
    }
    if order.len() != links.len() {
        // Each closed outline's walls, in drawing order. Which outline is the dwelling only the
        // assessor knows (a barn can be larger than the house), so all are named.
        let mut seen = vec![false; links.len()];
        let mut loops: Vec<Vec<usize>> = Vec::new();
        for start in 0..links.len() {
            let (mut part, mut k) = (vec![start], 0);
            if seen[start] {
                continue;
            }
            seen[start] = true;
            while k < part.len() {
                let (a, b) = links[part[k]];
                for j in 0..links.len() {
                    if !seen[j] && [a, b].iter().any(|n| links[j].0 == *n || links[j].1 == *n) {
                        seen[j] = true;
                        part.push(j);
                    }
                }
                k += 1;
            }
            part.sort_unstable();
            loops.push(part);
        }
        let listed = loops
            .iter()
            .map(|l| quoted(&l.iter().map(|&i| walls[i].name).collect::<Vec<_>>()))
            .collect::<Vec<_>>()
            .join("; ");
        return Err((
            format!(
                "The walls on this floor form {} outlines: {listed}. A floor takes one outline: delete the walls that are not part of the dwelling, or join them to the others.",
                loops.len()
            ),
            // A wall of the second outline.
            walls[loops[1][0]].path(),
        ));
    }
    let mut ring: Vec<P> = order.into_iter().map(|i| nodes[i]).collect();
    if signed_area(&ring) < 0.0 {
        ring.reverse();
    }
    Ok(ring)
}

/// The bounded faces of the plan arrangement of several outlines, each counter-clockwise.
fn faces(rings: &[Vec<P>]) -> Result<Vec<Vec<P>>, String> {
    const EPS: f64 = 1e-6;
    let mut nodes = Vec::new();
    for p in rings.iter().flatten() {
        node_at(&mut nodes, *p, EPS);
    }
    // A node where two edges cross between their ends, so outlines that cross away from a corner
    // (a floor corner snapped onto the outline beside one that was not) still close their faces. A
    // crossing beside a node is that node, on both edges: a link as short as rounding has no
    // direction, and the walk round the faces takes the wrong turn at it.
    const BESIDE: f64 = 1e-5;
    let all: Vec<(P, P)> = rings.iter().flat_map(|r| edges(r)).collect();
    let mut crossed: Vec<Vec<usize>> = vec![Vec::new(); all.len()];
    for (i, &(a, b)) in all.iter().enumerate() {
        for (j, &(c, d)) in all.iter().enumerate().skip(i + 1) {
            // Parallel: the sine of the angle between the edges is under EPS.
            let denom = cross(sub(b, a), sub(d, c));
            if denom.abs() < EPS * dist(a, b) * dist(c, d) {
                continue;
            }
            let t = cross(sub(c, a), sub(d, c)) / denom;
            let u = cross(sub(c, a), sub(b, a)) / denom;
            if t > 0.0 && t < 1.0 && u > 0.0 && u < 1.0 {
                let node = node_at(&mut nodes, add(a, scale(sub(b, a), t)), BESIDE);
                crossed[i].push(node);
                crossed[j].push(node);
            }
        }
    }
    let mut links = BTreeSet::new();
    for (&(a, b), crossed) in all.iter().zip(&crossed) {
        let mut on: Vec<usize> = (0..nodes.len())
            .filter(|k| seg_dist(nodes[*k], a, b) < EPS || crossed.contains(k))
            .collect();
        on.sort_by(|&i, &j| {
            dot(sub(nodes[i], a), sub(b, a)).total_cmp(&dot(sub(nodes[j], a), sub(b, a)))
        });
        for pair in on.windows(2) {
            if pair[0] != pair[1] {
                links.insert((pair[0].min(pair[1]), pair[0].max(pair[1])));
            }
        }
    }
    let mut around: Vec<Vec<usize>> = vec![Vec::new(); nodes.len()];
    for &(a, b) in &links {
        around[a].push(b);
        around[b].push(a);
    }
    for (n, list) in around.iter_mut().enumerate() {
        list.sort_by(|&i, &j| {
            let (di, dj) = (sub(nodes[i], nodes[n]), sub(nodes[j], nodes[n]));
            di[1].atan2(di[0]).total_cmp(&dj[1].atan2(dj[0]))
        });
    }
    let mut seen = BTreeSet::new();
    let mut found = Vec::new();
    for &(u, v) in &links {
        for (a0, b0) in [(u, v), (v, u)] {
            if seen.contains(&(a0, b0)) {
                continue;
            }
            let (mut a, mut b) = (a0, b0);
            let mut face = Vec::new();
            loop {
                seen.insert((a, b));
                face.push(nodes[a]);
                let list = &around[b];
                let back = list.iter().position(|&n| n == a).expect("linked");
                let next = list[(back + list.len() - 1) % list.len()];
                (a, b) = (b, next);
                if (a, b) == (a0, b0) {
                    break;
                }
            }
            if signed_area(&face) > EPS {
                found.push(face);
            }
        }
    }
    // Outlines that touch no other are separate building parts, unless one lies inside
    // another's: the part around it would have a hole, which a HEMIE floorplan cannot.
    for (i, outer) in found.iter().enumerate() {
        if found
            .iter()
            .enumerate()
            .any(|(j, face)| i != j && inside(interior_point(face), outer))
        {
            return Err("A floor's outline lies inside another floor's outline without touching it, so the building part around it would have a hole.".into());
        }
    }
    Ok(found)
}

// ---------------------------------------------------------------------------------------------
// Model elements

pub(crate) struct El<'a> {
    row: &'a Row,
    name: &'a str,
    zone: &'a str,
    ty: &'a str,
    pts: Vec<P>,
    pub(crate) level: i64,
}

impl<'a> El<'a> {
    pub(crate) fn get(&self, key: &str) -> Option<&'a Value> {
        let row: &'a Row = self.row;
        row.get(key).filter(|v| !v.is_null()).or_else(|| {
            row.get("extra_json")
                .and_then(|extra| extra.get(key))
                .filter(|v| !v.is_null())
        })
    }
    pub(crate) fn num(&self, key: &str) -> Option<f64> {
        self.get(key)?.as_f64()
    }
    fn flag(&self, key: &str) -> bool {
        self.get(key).and_then(Value::as_bool) == Some(true)
    }
    /// Whether the run refuses its build-up (E074), so that it states no value of it.
    fn build_up_refused(&self) -> bool {
        self.flag(crate::assembly_u_value::BUILD_UP_REFUSED)
    }
    /// A wall whose base is below the ground.
    pub(crate) fn starts_below_ground(&self) -> bool {
        self.num("base_height").is_some_and(|b| b < 0.0)
    }
    fn text(&self, key: &str) -> Option<&'a str> {
        self.get(key)?.as_str()
    }
    fn path(&self) -> String {
        json_pointer(&["Zone", self.zone, "BuildingElement", self.name])
    }
    fn bundle(&self) -> Option<&'a Value> {
        let row: &'a Row = self.row;
        row.get("extra_json")?.get("dormer_bundle")
    }
    fn host(&self) -> Option<&'a str> {
        self.text("linked_wall")
            .or_else(|| self.text("parent_element"))
    }
    /// Whether this opening or dormer lies over `slope`: of a slope cut at the end of the room in
    /// the roof (`parts::slopes_cut_at_rooms`), the pieces have one name.
    fn is_over(&self, slope: &El) -> bool {
        !slope.flag(parts::CUT) || inside(centroid(&self.pts), &slope.pts)
    }
    fn length(&self) -> f64 {
        dist(self.pts[0], self.pts[1])
    }
    fn plan_mid(&self) -> P {
        centroid(&self.pts)
    }
    /// Highest point of a gable drawn with a profiled top, else the wall height.
    fn top_height(&self) -> Option<f64> {
        self.top_points()
            .and_then(|points| points.reduce(f64::max))
            .or_else(|| self.num("height"))
    }
    /// The heights of a profiled top's points.
    fn top_points(&self) -> Option<impl Iterator<Item = f64> + 'a> {
        let points = self.get("geometry_face")?.get("top_profile")?.as_array()?;
        Some(points.iter().filter_map(|p| p.get("h")?.as_f64()))
    }
    /// Lowest point of a top drawn with a profile, else the wall height.
    fn lowest_top(&self) -> Option<f64> {
        self.top_points()
            .and_then(|points| points.reduce(f64::min))
            .or_else(|| self.num("height"))
    }
    pub(crate) fn has_profile(&self) -> bool {
        self.get("geometry_face")
            .and_then(|face| face.get("top_profile"))
            .is_some()
    }
    /// A top that Vulcan stepped up a floor zone, where a storey or a room is over part of the wall
    /// (`floorZoneWallShape`): the wall is a storey's level wall.
    fn is_floor_stepped(&self) -> bool {
        self.get("geometry_face")
            .is_some_and(|f| f["set_by"] == "floor-zone")
    }
    /// A top that follows a roof: a profile that is not a floor zone's steps.
    fn has_sloped_top(&self) -> bool {
        self.has_profile() && !self.is_floor_stepped()
    }
}

/// Items listed, the last after "and": "A, B and C".
fn and_list(items: &[String]) -> String {
    joined(items, "and")
}

/// Items listed, the last after `word`: "A, B or C".
fn joined(items: &[String], word: &str) -> String {
    match items.split_last() {
        Some((last, rest)) if !rest.is_empty() => format!("{} {word} {last}", rest.join(", ")),
        _ => items.join(""),
    }
}

fn quoted(names: &[&str]) -> String {
    names
        .iter()
        .map(|n| format!("'{n}'"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// A row's plan points and the floor of its first point (`builder::coords_of`).
fn parse_coords(row: &Row) -> (Vec<P>, i64) {
    let points = crate::builder::coords_of(row);
    let level = points.first().map_or(0, |p| p.z.round() as i64);
    (points.iter().map(|p| [p.x, p.y]).collect(), level)
}

/// Where a Systems row is drawn: the plan point and floor of its first coordinate, or None when
/// the row has no coordinates or is still where the editor put it
/// ([`crate::epc_mappings::at_default_coords`]). `section`/`entry` find the row holding that system;
/// a Scenario's system has no row of its own, so it stands where the only one it replaced does.
pub(crate) fn system_position<'a>(
    csv: &'a Rows,
    section: &str,
    entry: &str,
) -> (Option<&'a str>, Option<(P, i64)>) {
    let rows: Vec<(&Row, &Value)> = csv
        .get("Systems")
        .into_iter()
        .flatten()
        .filter_map(|row| Some((row, row.get("extra_json")?.get(section)?)))
        .collect();
    let own = rows.iter().find(|(_, held)| held.get(entry).is_some());
    let Some((row, _)) = own.or(match rows.as_slice() {
        [only] => Some(only),
        _ => None,
    }) else {
        return (None, None);
    };
    let (pts, level) = parse_coords(row);
    let placed = !crate::epc_mappings::at_default_coords(row);
    (
        row.get("Name").and_then(Value::as_str),
        pts.first().filter(|_| placed).map(|p| (*p, level)),
    )
}

/// A floor's storey height as the existing-building storeys take it: the length-weighted mean
/// vertical height of its walls (`wall_kind`), leaving out walls no higher than the storey gap.
/// None with no such wall.
pub(crate) fn storey_height(csv: &Rows, level: i64) -> Option<f64> {
    let (mut lengths, mut height_sum) = (0.0, 0.0);
    for w in elements(csv)
        .iter()
        .filter(|e| e.level == level && wall_kind(e).is_some())
    {
        if let Some(h) = w
            .num("height")
            .map(|h| vertical(w, h))
            .filter(|h| *h > storey_gap())
        {
            lengths += w.length();
            height_sum += h * w.length();
        }
    }
    (lengths > 0.0).then(|| height_sum / lengths)
}

/// The element sections (`model_file_words.json`) in the order this conversion reads them: the
/// sections of walls and roofs first, then the windows and the ground floors.
fn element_sections() -> Vec<&'static str> {
    let mut sections: Vec<&str> =
        crate::shared_tables::strs(&crate::shared_tables::MODEL_FILE.element_sections).collect();
    sections.sort_by_key(|s| !matches!(*s, "Exposed Elements" | "Non-Exposed Elements"));
    sections
}

pub(crate) fn elements(csv: &Rows) -> Vec<El<'_>> {
    element_sections()
        .into_iter()
        .flat_map(|section| csv.get(section).into_iter().flatten())
        .filter_map(|row| {
            let (pts, level) = parse_coords(row);
            Some(El {
                row,
                name: row.get("Name")?.as_str()?,
                zone: row.get("Zone").and_then(Value::as_str).unwrap_or_default(),
                ty: row.get("Type")?.as_str()?,
                pts,
                level,
            })
        })
        .collect()
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Kind {
    External,
    Party,
    Sheltered,
}

impl Kind {
    fn wall_type(self) -> &'static str {
        match self {
            Kind::External => "external",
            Kind::Party => "party",
            Kind::Sheltered => "sheltered",
        }
    }
}

/// A vertical wall line on the thermal envelope (derived from the model). Internal walls are not
/// HEMIE inputs: HEMIE derives internal walls from the floor area (DESNZ-defined).
pub(crate) fn wall_kind(e: &El) -> Option<Kind> {
    if e.pts.len() != 2 || e.flag("is_external_door") || e.bundle().is_some() {
        return None;
    }
    match e.ty {
        "BuildingElementOpaque" => Some(Kind::External),
        "BuildingElementPartyWall" => Some(Kind::Party),
        "BuildingElementAdjacentUnconditionedSpace_Simple" => Some(Kind::Sheltered),
        _ => None,
    }
}

/// The party wall an air vent is drawn in, when no wall to the outside or to an unheated space is there too.
pub(crate) fn party_wall_at<'a>(vent: &Row, csv: &'a Rows) -> Option<&'a str> {
    let (points, level) = parse_coords(vent);
    let at = *points.first()?;
    let walls = elements(csv)
        .into_iter()
        .filter(|e| e.pts.len() == 2 && e.level == level);
    let near = walls.filter(|e| seg_dist(at, e.pts[0], e.pts[1]) <= GEOMETRY.outline_tol_m);
    // The least is None, an outside wall's, when there is one.
    let parties = near.filter_map(|e| match e.ty {
        "BuildingElementPartyWall" => Some(Some(e.name)),
        "BuildingElementOpaque" | "BuildingElementAdjacentUnconditionedSpace_Simple" => Some(None),
        _ => None,
    });
    parties.min().flatten()
}

/// The wall a vertical opaque line is drawn in when it is not a door (an older editor saved a door
/// set to No this way; the editor's `canChooseDoor`, and its open makes it a door again with
/// `doorsSetToNoOnOpen`; an outside writer's file gets this error). No target takes it: no wall's area is net of
/// it, and HEM:EPC has no wall inside a wall. A bay's or conservatory's wall is its part's.
fn wall_in_wall<'a>(e: &El, els: &[El<'a>]) -> Option<&'a str> {
    if wall_kind(e) != Some(Kind::External) || e.get("hemie_bundle").is_some() || leaning(e) {
        return None;
    }
    let parent = e.text("parent_element")?;
    els.iter()
        .find(|h| h.name == parent && h.zone == e.zone && wall_kind(h).is_some())
        .map(|h| h.name)
}

/// One error per line drawn in a wall that is not a door ([`wall_in_wall`]), on every target: the
/// builder reports them, and HEM:EPC's wall check leaves them to it.
pub(crate) fn walls_in_walls(csv: &Rows) -> Vec<ValidationError> {
    let els = elements(csv);
    els.iter()
        .filter_map(|e| {
            let host = wall_in_wall(e, &els)?;
            Some(ValidationError {
                code: "E_WALL_IN_WALL".into(),
                ..error(
                    "",
                    format!("{}/is_external_door", e.path()),
                    format!(
                        "'{0}' is drawn in wall '{host}'. Set Door to Yes, or delete '{0}'.",
                        e.name
                    ),
                )
            })
        })
        .collect()
}

/// Internal walls (a conservatory's kept wall among them) are not HEMIE inputs: HEMIE sets the
/// internal wall mass from the floor area (DESNZ-defined). One notice counts them, for the
/// HEM:EPC only: the overheating model takes each as a room partition.
/// method-note: epc-internal-walls
fn internal_walls_notice(ctx: &mut Ctx, els: &[El]) {
    let count = els
        .iter()
        .filter(|e| e.ty == "BuildingElementAdjacentConditionedSpace" && e.pts.len() == 2)
        .count();
    let walls = match count {
        0 => return,
        1 => "the internal wall".to_string(),
        n => format!("the {n} internal walls"),
    };
    ctx.notices.push(notice(
        "/Zone",
        format!(
            "HEM:EPC does not use {walls}. It sets the internal wall mass from the floor area."
        ),
    ));
}

/// A wall drawn off vertical: it states a pitch that is not vertical (`is_vertical_pitch`).
fn leaning(e: &El) -> bool {
    e.num("pitch")
        .is_some_and(|p| !crate::builder::is_vertical_pitch(p))
}

/// The wall pitch the EPC wrapper and HEM take, in degrees from horizontal (`engine_facts`
/// `wall_pitch`, from the wrapper's schema): over 60° (at 60° or less the wrapper asks for
/// `is_unheated_pitched_roof`, which HEMIE never sets on a wall) and under 180° (a floor). A face
/// that leans out with its outside turned down (an overhang or a jetty) takes over 90°. The
/// wrapper takes a party wall from 60° to 120°, both included (`BuildingElementPartyWall` pitch). The editor's Pitch field reads both ranges from
/// `hemie_band_defaults` (`wall_pitch_deg`, `party_wall_pitch_deg`).
const WALL_PITCH_EXCLUSIVE_MAX: f64 = 180.0;

/// A pitch the EPC wrapper and HEM take on a wall of this kind.
pub(crate) fn wall_pitch(kind: Kind, p: f64) -> bool {
    let range = &defaults().wall_pitch;
    match kind {
        Kind::Party => (range.party_least..=range.party_most).contains(&p),
        _ => p > range.roof_up_to && p < WALL_PITCH_EXCLUSIVE_MAX,
    }
}

/// The kind whose pitch range holds for a wall, a bay's or a dormer's among them.
fn pitch_kind(e: &El) -> Kind {
    match e.ty {
        "BuildingElementPartyWall" => Kind::Party,
        _ => Kind::External,
    }
}

/// The wall pitch range of a wall kind, as a message says it.
fn wall_pitch_range(kind: Kind) -> String {
    match kind {
        Kind::Party => format!(
            "a party wall pitch from {}° to {}°",
            defaults().wall_pitch.party_least,
            defaults().wall_pitch.party_most
        ),
        _ => format!(
            "a wall pitch over {}° and under {WALL_PITCH_EXCLUSIVE_MAX}°",
            defaults().wall_pitch.roof_up_to
        ),
    }
}

/// A canvas floor as the floor picker names it (`storeySemantics.ts` `fhsFloorCodeForCanvasFloor`):
/// F1 is the ground floor, F2 the floor above it, F0 the first basement level. Messages name floors
/// so, never by the canvas index.
pub(crate) fn floor_label(level: i64) -> String {
    format!("F{}", level + 1)
}

/// A wall's vertical height from its drawn height, which is measured along a leaning wall's
/// slope (derived from the model). A pitch outside the wall range is its own error.
fn vertical(e: &El, height: f64) -> f64 {
    match e.num("pitch") {
        Some(p) if leaning(e) && wall_pitch(pitch_kind(e), p) => height * p.to_radians().sin(),
        _ => height,
    }
}

pub(crate) fn is_plane(e: &El) -> bool {
    e.ty == "BuildingElementOpaque"
        && e.pts.len() >= 3
        && e.bundle().is_none()
        && e.num("pitch")
            .is_some_and(|p| crate::builder::pitch_facing(p) == crate::builder::PitchFacing::Up)
}

/// A wall a roof part drew under its vaulted ceiling: a gable over the storey's walls. Ours
/// (interim): a vaulted ceiling is entered as a loft roof over the storey, which has no wall above
/// the storey's, so the gable is left out with a notice, as the volume under the slopes is.
fn vault_gable(e: &El, els: &[El]) -> bool {
    e.pts.len() == 2 && vaulted_member(e, els.iter())
}

/// A member of a roof part whose Use is Vaulted ceiling: `others` holds the part's anchor.
fn vaulted_member<'e, 'a: 'e>(e: &El, mut others: impl Iterator<Item = &'e El<'a>>) -> bool {
    let Some(tag) = e.get("hemie_bundle").filter(|t| t["kind"] == "roof") else {
        return false;
    };
    others.any(|o| {
        o.get("hemie_bundle").is_some_and(|t| {
            t["bundle_id"] == tag["bundle_id"] && t["parameters"]["use"] == "vaulted"
        })
    })
}

/// The floor a basement's walls are drawn on: F0 (level -1) when it has walls, else F1 (level 0)
/// when some of its walls start below the ground (`parts::basement_storey`, `drawn_storeys`).
pub(crate) fn basement_level(walls: &[(&El, Kind)]) -> Option<i64> {
    let on = |level: i64| walls.iter().filter(move |(w, _)| w.level == level);
    if on(-1).next().is_some() {
        Some(-1)
    } else if on(0).any(|(w, _)| w.starts_below_ground()) {
        Some(0)
    } else {
        None
    }
}

/// The heated or unheated basement floor drawn on `level`: the one owner of what makes a floor a
/// basement's (`parts::basement_storey`, which takes it as the floor under the storey above, and
/// `epc_mappings::drawn_storeys`).
pub(crate) fn basement_floor_on<'e, 'a>(els: &'e [El<'a>], level: i64) -> Option<&'e El<'a>> {
    els.iter().find(|e| {
        e.ty == "BuildingElementGround"
            && e.pts.len() >= 3
            && e.level == level
            && matches!(
                e.text("floor_type"),
                Some("Heated_basement" | "Unheated_basement")
            )
    })
}

/// The top floor with walls when it is a room in the roof, not a storey (`None` when a common
/// wall states no height).
///
/// Rule: a floor under heated slopes with gables is a room in the roof, not a storey; a gable
/// has a sloped top, a knee wall does not (derived from the model). With gables only, the
/// slopes run down to the floor: a room in the roof with knee height 0 (DESNZ-defined).
/// Ours (`COMMON_WALL_HEIGHT`): where walls drawn by hand continue up from the storey below
/// (common walls), the floor is a room in the roof only when under 1.8 m for at least half their
/// length; otherwise it is a storey, and heated slopes over it are a vaulted ceiling. A roof
/// part's room walls are a room in the roof at any height: the assessor chose a room.
pub(crate) fn roof_room_level(
    walls: &[(&El, Kind)],
    planes: &[&El],
    lowest_storey: i64,
    uses: &RoofUses,
) -> Option<i64> {
    let top_level = walls.iter().map(|(w, _)| w.level).max()?;
    let heated = |p: &&El| heated_slope(p);
    // A floor above the lowest storey (F0 may be the lowest), or any floor above F1.
    let heated_above = top_level > lowest_storey.min(0)
        && planes
            .iter()
            .any(|p| heated(p) && (p.level == top_level || p.level == top_level + 1));
    let top_walls: Vec<&El> = walls
        .iter()
        .filter(|(w, _)| w.level == top_level)
        .map(|(w, _)| *w)
        .collect();
    let has_gables = top_walls.iter().any(|w| w.has_profile());
    let (mut common, mut low) = (0.0, 0.0);
    for (w, kind) in walls {
        if w.level == top_level && *kind == Kind::External && !w.has_profile() {
            let h = vertical(w, w.num("height")?);
            common += w.length();
            if h < COMMON_WALL_HEIGHT {
                low += w.length();
            }
        }
    }
    // Derived from the model: a roof part's room in the roof draws its walls as members of the
    // part, so they make a room in the roof with no gable too (a hipped roof). So do the walls under slopes whose Use is
    // Room in roof (`roof_use`).
    let part_walls = !top_walls.is_empty()
        && top_walls
            .iter()
            .all(|w| roof_part_id(w).is_some() || uses.room_of(w).is_some());
    (heated_above && (part_walls || (has_gables && low >= common / 2.0))).then_some(top_level)
}

/// A room in the roof: the floor its walls are drawn on and its walls.
pub(crate) struct RoofRoom<'e, 'a> {
    pub(crate) level: i64,
    pub(crate) walls: Vec<&'e El<'a>>,
    /// A room by `clear_room`: the closed outline it stands on, with the storey walls that close it,
    /// as a storey does, so a storey wall beside it has no floor zone over it.
    pub(crate) outline: Option<Vec<P>>,
    /// The heated slopes over that outline, and the flat ceiling between them; or the slopes whose Use says that it is a
    /// room (`roof_use`).
    pub(crate) roof: Vec<&'e El<'a>>,
    /// The top floor's room: every wall on its floor is the room's, and it is over every part of
    /// the storey under it.
    pub(crate) top_floor: bool,
}

/// Walls of a storey that does not close that look like a room in the roof drawn by hand: walls
/// with a sloped top (no roof part's, and no top Vulcan stepped for a floor zone) under heated
/// slopes on their floor or the one above (`roof_room_level`'s signs), beside the full-height
/// storey walls on their floor. None otherwise.
fn hand_drawn_room<'e, 'a>(walls: &[&'e El<'a>], planes: &[&El]) -> Option<Vec<&'e El<'a>>> {
    let level = walls.first()?.level;
    let heated =
        (planes.iter()).any(|p| heated_slope(p) && (p.level == level || p.level == level + 1));
    let sloped: Vec<&El> = walls
        .iter()
        .copied()
        .filter(|w| w.has_sloped_top() && roof_part_id(w).is_none())
        .collect();
    // Beside a storey: the level also holds full-height storey walls, and each sloped wall runs
    // out past them (an extension's room beside the house's storey), not a storey of its own
    // with a gap, which keeps the fix to join the wall ends.
    let tall: Vec<P> = walls
        .iter()
        .filter(|w| !w.has_profile() && w.num("height").is_some_and(|h| h >= COMMON_WALL_HEIGHT))
        .flat_map(|w| w.pts.clone())
        .collect();
    if tall.is_empty() {
        return None;
    }
    let storey = convex_hull(&tall);
    let outside = |p: &P| !inside_or_on(*p, &storey);
    let beside = sloped.iter().all(|w| w.pts.iter().any(outside));
    (heated && !sloped.is_empty() && beside).then_some(sloped)
}

/// Refuses a room in the roof over no building part of the storey under it, naming its walls.
fn no_room_part(ctx: &mut Ctx, room: &RoofRoom, storey: i64) {
    let names: Vec<&str> = room.walls.iter().map(|w| w.name).collect();
    ctx.errors.push(error("STOREYS", room.walls[0].path(), format!("The room in the roof with walls {} is over no building part whose top storey is {}. Move the room's walls over the storey its roof covers{}.", quoted(&names), floor_label(storey), if roof_part_id(room.walls[0]).is_some() { ", or draw its roof part again" } else { "" })));
}

/// The roof part a roof part's member belongs to, by bundle id.
fn roof_part_id<'e>(e: &'e El) -> Option<&'e str> {
    e.get("hemie_bundle")
        .filter(|t| t["kind"] == "roof")
        .and_then(|t| t["bundle_id"].as_str())
}

/// The rooms in the roof, one per building part at most (HEMIE: `building_part.py`
/// `room_in_roof`). Rule: the top floor with walls is a room by `roof_room_level`; a roof part
/// with its room on a lower floor (an extension lower than the house) is its own room by the same
/// rule over its own walls, which the roof part draws. Several roof parts' rooms on the top floor
/// are a room each. A room drawn by hand is found on the top floor only. `roof_rooms` adds HEMIE's.
pub(crate) fn attic_rooms<'e, 'a>(
    walls: &[(&'e El<'a>, Kind)],
    planes: &[&'e El<'a>],
    lowest_storey: i64,
) -> Vec<RoofRoom<'e, 'a>> {
    let uses = RoofUses::read(walls.iter().map(|(w, _)| *w), planes.iter().copied());
    // The room a wall is of: its roof part's, or the one its slopes say.
    let room_id = |w: &El| {
        let part = roof_part_id(w).map(str::to_string);
        part.or_else(|| uses.room_of(w).map(|k| format!("roof_use {k}")))
    };
    let mut rooms = Vec::new();
    let top = roof_room_level(walls, planes, lowest_storey, &uses);
    if let Some(level) = top {
        let on: Vec<&El> = walls
            .iter()
            .filter(|(w, _)| w.level == level)
            .map(|(w, _)| *w)
            .collect();
        let ids: BTreeSet<String> = on.iter().filter_map(|w| room_id(w)).collect();
        if ids.len() > 1 && on.iter().all(|w| room_id(w).is_some()) {
            for id in ids {
                let own = |w: &&El| room_id(w).as_ref() == Some(&id);
                let walls: Vec<&El> = on.iter().copied().filter(own).collect();
                rooms.push(RoofRoom {
                    level,
                    roof: uses.slopes_over(&walls),
                    walls,
                    top_floor: false,
                    outline: None,
                });
            }
        } else {
            rooms.push(RoofRoom {
                level,
                roof: uses.slopes_over(&on),
                walls: on,
                top_floor: true,
                outline: None,
            });
        }
    }
    let mut lower: BTreeMap<String, Vec<(&El, Kind)>> = BTreeMap::new();
    for (w, kind) in walls {
        if let Some(id) = room_id(w).filter(|_| Some(w.level) != top) {
            lower.entry(id).or_default().push((*w, *kind));
        }
    }
    for group in lower.into_values() {
        let level = group[0].0.level;
        if group.iter().all(|(w, _)| w.level == level)
            && roof_room_level(&group, planes, lowest_storey, &uses) == Some(level)
            && level > lowest_storey
        {
            let walls: Vec<&El> = group.into_iter().map(|(w, _)| w).collect();
            rooms.push(RoofRoom {
                level,
                roof: uses.slopes_over(&walls),
                walls,
                top_floor: false,
                outline: None,
            });
        }
    }
    rooms
}

/// The rooms in the roof of the HEMIE form: the attics and roof parts' rooms (`attic_rooms`), and
/// each other closed outline drawn by hand that is wholly under heated slopes (`clear_room`).
///
/// Rule: HEMIE has no heated pitched roof over a storey (`geometry.py`, `dwelling.py` refuse
/// one), and `RoomInRoof` takes any knee wall height, so such an outline is a room at any wall height.
/// Every other floor is read as it was: a storey, with a vaulted ceiling where its slopes are heated.
/// Two such outlines that share a wall are none of them rooms, and an outline not over the storey
/// below (over a garage beside it) is none.
// method-note: epc-room-in-roof-drawn
pub(crate) fn roof_rooms<'e, 'a>(
    walls: &[(&'e El<'a>, Kind)],
    planes: &[&'e El<'a>],
    lowest_storey: i64,
) -> Vec<RoofRoom<'e, 'a>> {
    let mut rooms = attic_rooms(walls, planes, lowest_storey);
    let levels: BTreeSet<i64> = walls.iter().map(|(w, _)| w.level).collect();
    let top = levels.last().copied();
    for level in levels.into_iter().rev().filter(|l| *l > lowest_storey) {
        if rooms.iter().any(|r| r.level == level && r.top_floor) {
            continue;
        }
        let on = || walls.iter().map(|(w, _)| *w).filter(|w| w.level == level);
        let in_a_room =
            |w: &El| (rooms.iter()).any(|r| r.walls.iter().any(|x| std::ptr::eq(*x, w)));
        let by_hand: Vec<&El> = on()
            .filter(|w| roof_part_id(w).is_none() && !in_a_room(w))
            .collect();
        // A slope is over one room: an attic's eaves can rest on the storey walls under it.
        let taken = |p: &&El| {
            rooms.iter().any(|r| {
                r.walls
                    .iter()
                    .any(|w| roof_part_id(w).is_some() && roof_part_id(w) == roof_part_id(p))
                    || r.roof.iter().any(|s| std::ptr::eq(*s, *p))
                    || (r.top_floor && p.level >= r.level && over_plan(&hull_of(&r.walls), p))
            })
        };
        let over: Vec<&El> = planes
            .iter()
            .copied()
            .filter(|p| (p.level == level || p.level == level + 1) && !taken(p))
            .collect();
        let outlines = wall_outlines(&by_hand);
        // A room is over the storey under it, as `convert` checks: an outline beside it, such as
        // over a garage, is a storey with a vaulted ceiling.
        let below: Vec<&El> = walls
            .iter()
            .map(|(w, _)| *w)
            .filter(|w| w.level == level - 1)
            .collect();
        let below = wall_outlines(&below);
        let over_below = |ring: &[P]| {
            below.iter().any(|b| {
                ring.iter()
                    .all(|p| inside_or_on(*p, b) || boundary_dist(*p, b) <= GEOMETRY.outline_tol_m)
            })
        };
        let found: Vec<Option<RoofRoom>> = (0..outlines.len())
            .map(|k| clear_room(&outlines, k, &by_hand, &over).filter(|_| over_below(&outlines[k])))
            .collect();
        for mut room in found.into_iter().flatten() {
            room.top_floor = Some(level) == top && room.walls.len() == on().count();
            rooms.push(room);
        }
    }
    let drawn = |r: &RoofRoom| walls.iter().position(|(w, _)| std::ptr::eq(*w, r.walls[0]));
    rooms.sort_by_key(|r| (r.level, r.outline.as_ref().and(drawn(r))));
    rooms
}

/// A roof slope the assessor set to heated: "Unheated pitched roof" is No. A blank stops the run
/// (`builder::unanswered_roof_slope`).
fn heated_slope(p: &El) -> bool {
    p.num("pitch").is_some_and(|x| x > 0.0) && !p.flag("is_unheated_pitched_roof")
}

/// Whether a roof plane states an insulation location HEM:EPC knows, of a flat or a pitched roof.
fn states_roof_location(p: &El) -> bool {
    p.text("insulation_location").is_some_and(|location| {
        location == "unknown"
            || [true, false].into_iter().any(|flat| {
                let (cold, warm) = roof_locations(flat);
                cold.contains(&location) || location == warm
            })
    })
}

/// A heated slope that makes a room in the roof: no loft's, no bay's or conservatory's, and no
/// slope of a roof part whose Use is Vaulted ceiling (the assessor chose a vaulted ceiling).
fn room_slope(p: &El, planes: &[&El]) -> bool {
    heated_slope(p)
        && p.get("hemie_bundle")
            .is_none_or(|t| t["kind"] == "roof" && t.get("part").is_none())
        && !vaulted_member(p, planes.iter().copied())
        && roof_use::roof_use(p) != Some("vaulted")
}

/// The height of slope `s` over plan point `q`: its eaves (its first edge, at its base height)
/// plus its rise to `q`, below its eaves outside them.
fn slope_height_at(s: &El, q: P) -> Option<f64> {
    Some(
        s.num("base_height")?
            + dot(upslope(s), sub(q, s.pts[0])) * s.num("pitch")?.to_radians().tan(),
    )
}

/// The way a slope rises: square to its first edge, its eaves.
fn upslope(s: &El) -> P {
    let along = unit(sub(s.pts[1], s.pts[0]));
    let side = [-along[1], along[0]];
    scale(side, dot(side, sub(centroid(&s.pts), s.pts[0])).signum())
}

/// The height of a slope's highest corner.
fn slope_top(s: &El) -> Option<f64> {
    let heights = s.pts.iter().filter_map(|q| slope_height_at(s, *q));
    heights.reduce(f64::max)
}

/// The top of wall `w` from end to end: plan points and heights (m). None where one is not stated.
fn head(w: &El) -> Option<Vec<(P, f64)>> {
    let base = w.num("base_height")?;
    let points = match w
        .get("geometry_face")
        .and_then(|f| f.get("top_profile")?.as_array())
    {
        Some(points) if points.len() > 1 => points
            .iter()
            .enumerate()
            .map(|(k, q)| {
                let t = q.get("t").and_then(Value::as_f64);
                let t = t.unwrap_or(k as f64 / (points.len() - 1) as f64);
                Some((t, q.get("h")?.as_f64()?))
            })
            .collect::<Option<Vec<_>>>()?,
        _ => {
            let height = vertical(w, w.num("height")?);
            [0.0, 1.0].map(|t| (t, height)).to_vec()
        }
    };
    let at = |t| add(w.pts[0], scale(sub(w.pts[1], w.pts[0]), t));
    Some(points.into_iter().map(|(t, h)| (at(t), base + h)).collect())
}

/// Whether heated slope or ceiling `p` is over `plan`: at least half of it is (a slope runs past the
/// walls to its eaves). Walls on one line, such as a lone gable, bound no plan: every plane is.
fn over_plan(plan: &[P], p: &El) -> bool {
    plan.len() < 3 || 2.0 * parts::overlap(plan, &p.pts) >= signed_area(&p.pts).abs()
}

/// The convex hull of the walls' ends.
fn hull_of(walls: &[&El]) -> Vec<P> {
    convex_hull(&walls.iter().flat_map(|w| w.pts.clone()).collect::<Vec<_>>())
}

/// The closed outlines a floor's walls make: the faces of their plan. A wall end within outline_tol_m of another
/// wall's end, or of its line (an extension's wall that meets the house wall part-way), is on it.
fn wall_outlines(walls: &[&El]) -> Vec<Vec<P>> {
    outlines_of(walls.iter().map(|w| (w.pts[0], w.pts[1])))
}

/// `wall_outlines` of any lines.
fn outlines_of(lines: impl Iterator<Item = (P, P)>) -> Vec<Vec<P>> {
    let mut nodes: Vec<P> = Vec::new();
    let tol = GEOMETRY.outline_tol_m;
    let links: Vec<(usize, usize)> = lines
        .map(|(a, b)| (node_at(&mut nodes, a, tol), node_at(&mut nodes, b, tol)))
        .collect();
    for n in 0..nodes.len() {
        let others = links.iter().filter(|(a, b)| *a != n && *b != n);
        let on = others
            .map(|&(a, b)| project(nodes[n], nodes[a], nodes[b]))
            .find(|q| dist(*q, nodes[n]) <= GEOMETRY.outline_tol_m);
        nodes[n] = on.unwrap_or(nodes[n]);
    }
    let lines: Vec<Vec<P>> = links
        .iter()
        .filter(|(a, b)| a != b)
        .map(|&(a, b)| vec![nodes[a], nodes[b]])
        .collect();
    faces(&lines).unwrap_or_default()
}

/// The pieces of `ring`'s plan, cut along `cuts`, for which `keep` holds at a point in each. A
/// piece narrower than outline_tol_m is rounding in the drawing, no piece.
fn pieces_of(ring: &[P], cuts: &[&[P]], keep: impl Fn(P) -> bool) -> usize {
    let mut lines = vec![ring.to_vec()];
    lines.extend(cuts.iter().map(|c| c.to_vec()));
    let cells = faces(&lines).unwrap_or_default();
    let pieces = cells.iter().filter(|c| {
        let longest = edges(c).map(|(a, b)| dist(a, b)).fold(0.0, f64::max);
        let at = interior_point(c);
        signed_area(c).abs() > GEOMETRY.outline_tol_m * longest && inside(at, ring) && keep(at)
    });
    pieces.count()
}

/// Reads outline `k` of a floor's `outlines` of `walls` drawn by hand, under `planes`, as a room in
/// the roof. It is one where every one of these holds, else None:
/// - heated slopes (`room_slope`) are over the whole of its plan, each place under one, except under
///   a flat ceiling or the loft over it: a piece above the room's level walls, at the height of the
///   slopes that rise to it from both sides, each along the whole of the piece;
/// - the slopes are one roof: each eaves is on or outside its walls, each slope rises one way, the
///   other way or square to that (a hip), and none passes over another (a valley or a step);
/// - the slopes rest on its walls: no level wall's top is above them, the top of each wall shaped to a
///   roof meets them, and so does the top of one wall or more, from end to end. Under a flat ceiling a
///   level wall goes no higher than it, and a gable can go on past it to the ridge of the loft;
/// - each of its walls ends at its corners, and any other outline beside it is a storey: no
///   heated slopes are over that, and its wall between the two is level. Where that wall is not
///   at the high side of the slopes, the room has its own gable there too.
fn clear_room<'e, 'a>(
    outlines: &[Vec<P>],
    k: usize,
    walls: &[&'e El<'a>],
    planes: &[&'e El<'a>],
) -> Option<RoofRoom<'e, 'a>> {
    let ring = &outlines[k];
    let heated: Vec<&El> = planes
        .iter()
        .copied()
        .filter(|p| room_slope(p, planes))
        .collect();
    let rings = |of: &[&'e El<'a>]| of.iter().map(|p| &p.pts[..]).collect::<Vec<_>>();
    let is_slope = |p: &El| heated.iter().any(|s| std::ptr::eq(*s, p));
    let (slopes, rest): (Vec<&'e El<'a>>, Vec<&'e El<'a>>) = planes
        .iter()
        .filter(|p| over_plan(ring, p))
        .partition(|p| is_slope(p));
    let under = |q: P, slopes: &[&El]| slopes.iter().filter(|s| inside(q, &s.pts)).count();
    // Its walls. On an edge shared with a storey: that storey's level wall, along the high side of
    // the slopes, or beside a gable of the room's own. How high it goes is `storeys_behind`'s rule.
    let mut own: Vec<&El> = Vec::new();
    for (a, b) in edges(ring).filter(|(a, b)| dist(*a, *b) > GEOMETRY.outline_tol_m) {
        let (at, along) = (mid(a, b), unit(sub(b, a)));
        let side = scale([along[1], -along[0]], 2.0 * GEOMETRY.outline_tol_m);
        let out = [add(at, side), sub(at, side)]
            .into_iter()
            .find(|q| !inside(*q, ring))?;
        let mut here: Vec<&El> = walls.to_vec();
        here.retain(|w| {
            seg_dist(at, w.pts[0], w.pts[1]) <= GEOMETRY.outline_tol_m
                && cross(unit(sub(w.pts[1], w.pts[0])), along).abs() < 0.1
        });
        if let Some(j) = outlines.iter().position(|o| inside(out, o)) {
            let all = here.len();
            here.retain(|w| w.has_sloped_top());
            let high = slopes.iter().all(|s| dot(upslope(s), along).abs() < 0.1);
            if here.len() == all
                || high != here.is_empty()
                || pieces_of(&outlines[j], &rings(&heated), |q| under(q, &heated) > 0) > 0
            {
                return None;
            }
        }
        here.retain(|w| !own.iter().any(|o| std::ptr::eq(*o, *w)));
        own.extend(here);
    }
    let ends_on_it = own.iter().all(|w| {
        w.pts
            .iter()
            .all(|q| boundary_dist(*q, ring) <= GEOMETRY.outline_tol_m)
    });
    let inner = walls.iter().any(|w| {
        let at = w.plan_mid();
        inside(at, ring) && boundary_dist(at, ring) > GEOMETRY.outline_tol_m
    });
    // How far the slopes are over the top of wall `w` at its ends and bends and halfway between
    // them. Where none is, the flat ceiling, which a gable can pass, or the eaves of the loft over it.
    let gaps = |w: &El| -> Option<Vec<f64>> {
        let top = head(w)?;
        let halfway = top
            .windows(2)
            .map(|p| (mid(p[0].0, p[1].0), (p[0].1 + p[1].1) / 2.0));
        let gap = |(q, z): &(P, f64)| {
            let over = slopes.iter().filter(|s| inside_or_on(*q, &s.pts));
            over.filter_map(|s| Some(slope_height_at(s, *q)? - z))
                .min_by(|a, b| a.abs().total_cmp(&b.abs()))
                .or_else(|| {
                    let ceiling = rest.iter().find(|c| inside_or_on(*q, &c.pts))?;
                    let gap = ceiling.num("base_height")? - z;
                    let past = w.has_profile() && ceiling.num("pitch") == Some(0.0);
                    Some(if past { gap.max(0.0) } else { gap })
                })
        };
        top.iter()
            .chain(&halfway.collect::<Vec<_>>())
            .map(gap)
            .collect()
    };
    let meets =
        |w: &&El| gaps(w).is_some_and(|g| g.iter().all(|g| g.abs() <= GEOMETRY.outline_tol_m));
    let under_them = |w: &&El| {
        meets(w)
            || (!w.has_profile()
                && gaps(w).is_some_and(|g| g.iter().all(|g| *g >= -GEOMETRY.outline_tol_m)))
    };
    own.sort_by_key(|w| walls.iter().position(|x| std::ptr::eq(*x, *w)));
    if own.is_empty()
        || !ends_on_it
        || inner
        || !own.iter().all(under_them)
        || !own.iter().any(meets)
    {
        return None;
    }
    let level_tops = own
        .iter()
        .filter(|w| !w.has_profile())
        .filter_map(|w| head(w));
    let knee = level_tops
        .flatten()
        .map(|(_, z)| z)
        .fold(f64::MIN, f64::max);
    let ceiling = |c: &El| {
        // Where it, or the eaves of the loft over it, touches a slope, it is at the slope's height.
        let foot = &c.pts[..if c.num("pitch") == Some(0.0) {
            c.pts.len()
        } else {
            2
        }];
        let meets = |z: f64| {
            foot.iter().all(|q| {
                let mut at = slopes.iter().filter(|s| inside_or_on(*q, &s.pts));
                at.all(|s| {
                    slope_height_at(s, *q).is_some_and(|h| (h - z).abs() <= GEOMETRY.outline_tol_m)
                })
            })
        };
        c.num("base_height")
            .is_some_and(|z| z > knee + GEOMETRY.outline_tol_m && meets(z))
            && slopes.iter().any(|s| {
                let up = upslope(s);
                let v = [-up[1], up[0]];
                let range = |e: &El, way: P| extent_along(e.pts.iter().copied(), way);
                let (across, along) = (range(c, up), range(c, v));
                let beside = |e: &El| {
                    let r = range(e, v);
                    r.0 <= along.0 + GEOMETRY.outline_tol_m
                        && r.1 >= along.1 - GEOMETRY.outline_tol_m
                };
                beside(s)
                    && range(s, up).1 <= across.0 + GEOMETRY.outline_tol_m
                    && slopes.iter().any(|o| {
                        dot(upslope(o), up) < -0.9
                            && beside(o)
                            && range(o, up).0 >= across.1 - GEOMETRY.outline_tol_m
                    })
            })
    };
    let covered = |q: P| under(q, &slopes) == 1 || (under(q, &slopes) == 0 && under(q, &rest) > 0);
    let one_roof = slopes.iter().all(|s| {
        let eaves = [s.pts[0], mid(s.pts[0], s.pts[1]), s.pts[1]];
        let outside =
            |q: &P| !inside(*q, ring) || boundary_dist(*q, ring) <= GEOMETRY.outline_tol_m;
        eaves.iter().all(outside)
            && slopes.iter().all(|o| {
                let turn = dot(upslope(s), upslope(o)).abs();
                let passes = |q: &P| {
                    let (over, under) = (slope_height_at(o, *q), slope_height_at(s, *q));
                    over.zip(under)
                        .is_none_or(|(o, s)| o > s + GEOMETRY.outline_tol_m)
                };
                !(0.1..=0.99).contains(&turn) && !o.pts.iter().any(passes)
            })
    });
    if slopes.is_empty()
        || !one_roof
        || !rest.iter().all(|c| ceiling(c))
        || pieces_of(ring, &rings(planes), |q| !covered(q)) > 0
    {
        return None;
    }
    Some(RoofRoom {
        level: own[0].level,
        walls: own,
        outline: Some(ring.clone()),
        roof: slopes.into_iter().chain(rest).collect(),
        top_floor: false,
    })
}

/// The wall lines a room in the roof is read from: a storey's or a room's, with a pitch a wall takes.
/// A bay's walls, a wall that closes a roof over a taller wall head and a gable under a vaulted
/// ceiling are left out, as the conversion leaves them out.
pub(crate) fn room_rule_walls<'e, 'a>(els: &'e [El<'a>]) -> Vec<(&'e El<'a>, Kind)> {
    let uses = RoofUses::read(els.iter(), els.iter().filter(|e| is_plane(e)));
    els.iter()
        .filter_map(|e| Some((e, wall_kind(e)?)))
        .filter(|(e, kind)| {
            e.num("pitch").is_none_or(|p| wall_pitch(*kind, p))
                && !bundles::is_bay_wall(e)
                && !bundles::is_part_roof_wall(e)
                && !vault_gable(e, els)
                && !uses.is_vault_wall(e)
                && !uses.is_step(e)
        })
        .collect()
}

/// The lowest storey of a drawn model: the lowest floor with walls, or the one over a basement
/// floor on it.
pub(crate) fn lowest_storey(els: &[El], walls: &[(&El, Kind)]) -> i64 {
    match basement_level(walls) {
        Some(level) if basement_floor_on(els, level).is_some() => level + 1,
        _ => walls.iter().map(|(w, _)| w.level).min().unwrap_or(0),
    }
}

/// The rooms in the roof of a drawn model ([`roof_rooms`]), for a reader outside the conversion: the
/// count of an existing building's storeys and the editor. A room over no storey is one itself (a
/// flat drawn on its own floor), as the conversion enters it.
pub(crate) fn drawn_roof_rooms<'e, 'a>(
    els: &'e [El<'a>],
    walls: &[(&'e El<'a>, Kind)],
) -> Vec<RoofRoom<'e, 'a>> {
    let planes: Vec<&El> = els.iter().filter(|e| is_plane(e)).collect();
    let lowest = lowest_storey(els, walls);
    let mut rooms = roof_rooms(walls, &planes, lowest);
    rooms.retain(|r| r.level > lowest);
    rooms
}

/// The floors that hold rooms in the roof only: every wall of `walls` on them is in one of `rooms`.
pub(crate) fn room_floors(walls: &[(&El, Kind)], rooms: &[RoofRoom]) -> BTreeSet<i64> {
    let in_a_room = |w: &El| {
        rooms
            .iter()
            .any(|r| r.walls.iter().any(|x| std::ptr::eq(*x, w)))
    };
    rooms
        .iter()
        .map(|r| r.level)
        .filter(|l| !walls.iter().any(|(w, _)| w.level == *l && !in_a_room(w)))
        .collect()
}

/// [`roof_rooms`] for the editor (the WASM's `rooms_in_roof`): the model's elements as a JSON list, each
/// `{"type", "coords": [[x, y, z], ...]}` with the fields the converter reads under their column
/// names (`base_height`, `height`, `pitch`, ...) and its `extra_json`. Returns JSON `{"rooms", "level", "roof_walls"}`:
/// the rooms, lowest floor first, each `{"level", "walls": [<index in the list>, ...], "top_floor",
/// "own_plan"}` ([`RoofRoom`]), the top floor when every wall on it is a room's ([`room_floors`]), else null, and,
/// where a slope states its Use (`roof_use`), `walls_under_use`: the walls under such slopes, `roof_walls`: those of them
/// that are the roof's, not a room's, and `roofs`: each roof of such slopes, `{"use", "level", "slopes", "floor", "plan"}`: its
/// slopes, the height its space starts at, and the plan of a room's floor in pieces. An error when the input is not such a list.
pub fn rooms_in_roof_json(elements_json: &str) -> Result<String, String> {
    let rows: Vec<Row> = serde_json::from_str(elements_json)
        .map_err(|e| format!("not a JSON list of elements: {e}"))?;
    let els: Vec<El> = rows
        .iter()
        .enumerate()
        .map(|(k, row)| {
            let ty = row.get("type").and_then(Value::as_str);
            let coords = row
                .get("coords")
                .and_then(|c| serde_json::from_value::<Vec<[f64; 3]>>(c.clone()).ok());
            let (Some(ty), Some(coords)) = (ty, coords) else {
                return Err(format!("element {k} has no type or no coords"));
            };
            Ok(El {
                row,
                name: "",
                zone: "",
                ty,
                level: coords.first().map_or(0, |p| p[2].round() as i64),
                pts: coords.iter().map(|p| [p[0], p[1]]).collect(),
            })
        })
        .collect::<Result<_, _>>()?;
    let index = |w: &El| els.iter().position(|e| std::ptr::eq(e, w));
    let walls = room_rule_walls(&els);
    let rooms = drawn_roof_rooms(&els, &walls);
    let floors = room_floors(&walls, &rooms);
    let top = walls.iter().map(|(w, _)| w.level).max();
    let listed: Vec<Value> = rooms
        .iter()
        .map(|room| {
            let walls: Vec<_> = room.walls.iter().filter_map(|w| index(w)).collect();
            json!({ "level": room.level, "walls": walls, "top_floor": room.top_floor, "own_plan": room.outline.is_some() })
        })
        .collect();
    let uses = RoofUses::read(els.iter(), els.iter().filter(|e| is_plane(e)));
    let roofs = |(k, e): (usize, &El)| (uses.is_vault_wall(e) || uses.is_step(e)).then_some(k);
    let roof_walls: Vec<usize> = els.iter().enumerate().filter_map(roofs).collect();
    let used: Vec<usize> = (els.iter().enumerate())
        .filter(|(_, e)| uses.holds(e))
        .map(|(k, _)| k)
        .collect();
    let mut answer = json!({ "rooms": listed, "level": top.filter(|t| floors.contains(t)) });
    if !used.is_empty() {
        answer["roof_walls"] = json!(roof_walls);
        answer["walls_under_use"] = json!(used);
    }
    let roofs = uses.roofs(index);
    if !roofs.is_empty() {
        answer["roofs"] = Value::Array(roofs);
    }
    Ok(answer.to_string())
}

/// The room in the roof rule ([`room_in_roof`]) for the editor (the WASM's `room_in_roof_errors`): the
/// model's element rows by section (`{"Exposed Elements": [<row>, ...], ...}`), each row as the saved
/// file holds it (`Name`, `Type`, `Zone`, `coords` as `x,y,z|...`, its columns and `extra_json`), through the
/// HEM:EPC conversion of an existing building. Returns the JSON list of the errors the room rule gives,
/// each `{"code", "path", "message"}`; the conversion's other errors are left out. An error when the
/// input is not such a map, or a `coords` cell is not points.
pub fn room_in_roof_errors_json(rows_json: &str) -> Result<String, String> {
    let rows = editor_rows(rows_json)?;
    let mut model = json!({"Zone": {"Z": {}}});
    let mut errors = Vec::new();
    convert_existing_building(
        &mut model,
        &rows,
        &json!({}),
        &mut errors,
        &mut Vec::new(),
        &mut Vec::new(),
        &mut Vec::new(),
    );
    let room: Vec<Value> = errors
        .iter()
        .filter(|e| ROOM_RULE_CODES.contains(&e.code.as_str()))
        .map(|e| json!({ "code": e.code, "path": e.path, "message": e.message }))
        .collect();
    Ok(Value::Array(room).to_string())
}

/// The editor's element rows by section; an error when they are not such a map, or a `coords` cell is not points.
fn editor_rows(rows_json: &str) -> Result<Rows, String> {
    let rows: Rows =
        serde_json::from_str(rows_json).map_err(|e| format!("not a JSON map of sections: {e}"))?;
    for row in rows.values().flatten() {
        crate::builder::parse_coords_points(row.get("coords"))
            .map_err(|point| format!("a coords cell has the point '{point}'"))?;
    }
    Ok(rows)
}

/// The codes [`room_in_roof`] gives.
const ROOM_RULE_CODES: [&str; 2] = ["E_EPC_HEMIE_ROOM_IN_ROOF", "E_EPC_HEMIE_ROOM_THIRD_GABLE"];

// ---------------------------------------------------------------------------------------------
// Settings and constructions

struct Settings<'a> {
    csv: &'a Rows,
    /// Model settings the conversion needs that the model does not state: each row, with the
    /// fields it lacks (none: the row itself is absent or unreadable).
    missing: BTreeMap<String, BTreeSet<String>>,
    /// The elements that need a missing row's fields, by path: the message names them.
    needed_by: BTreeMap<String, BTreeMap<String, String>>,
}

impl<'a> Settings<'a> {
    /// A Metadata row's value; a Fabric tab row's is `fabric_row`'s to read, for the element that takes it.
    fn raw(&self, field: &str) -> Option<&'a Value> {
        debug_assert!(!field.starts_with("HEMIE_construction_"), "{field}");
        self.cell(field)
    }
    fn cell(&self, field: &str) -> Option<&'a Value> {
        let csv: &'a Rows = self.csv;
        csv.get("Metadata")
            .into_iter()
            .flatten()
            .find(|row| row.get("Field").and_then(Value::as_str) == Some(field))
            .and_then(|row| row.get("Value"))
            .filter(|v| !v.is_null() && v.as_str() != Some(""))
    }
    fn text(&mut self, name: &str, what: &str) -> Option<String> {
        let field = format!("{SETTING}{name}");
        match self.raw(&field) {
            Some(Value::String(s)) => Some(s.clone()),
            Some(other) => Some(other.to_string()),
            None => {
                self.missing.entry(field).or_default().insert(what.into());
                None
            }
        }
    }
    /// Construction default `construction_type` lacks `what`, which `elements` need.
    fn lacks(&mut self, construction_type: &str, what: &str, elements: &[&El]) {
        let field = format!("{SETTING}construction_{construction_type}");
        self.missing
            .entry(field.clone())
            .or_default()
            .insert(what.into());
        self.needed_by
            .entry(field)
            .or_default()
            .extend(elements.iter().map(|e| (e.path(), e.name.to_string())));
    }
}

/// A roof whose insulation thickness HEMIE would take as 0 (`Ctx::roof_zero_insulation`).
enum ZeroInsulation {
    /// HEMIE does not use the thickness: it is left out, which gives the same result.
    Unused,
    /// A roof with no insulation: it takes `NO_INSULATION_ROOF_U`.
    NoInsulationU,
}

#[derive(Default, Clone)]
struct Constructions {
    by_name: Map<String, Value>,
    /// Roofs that hold an insulation location and go in without it (`enter_zero_insulation`).
    not_insulated: BTreeSet<String>,
    /// Walls whose applied build-up goes as their layers (`hemie_layers.rs`).
    layered: BTreeSet<String>,
    /// Lodgement evidence: each stated value (an element's, the air test's, a PV's or a battery's)
    /// as its label ("'W00' states its U-value: 0.45"), by its field's path.
    evidence: BTreeMap<String, String>,
    /// Party walls that state no cavity type: HEMIE takes it from the age band (DESNZ-defined).
    party_walls_by_age_band: BTreeSet<String>,
    /// The insulation location of the construction built last, before `enter_zero_insulation`.
    location: Option<Value>,
    /// Constructions with a value from their elements, by key: the elements' paths.
    from_elements: BTreeMap<String, BTreeSet<String>>,
}

impl Constructions {
    /// Register a construction under its construction type, numbered when several differ;
    /// identical constructions share one key (ours: names that do not depend on element names).
    fn add(&mut self, construction: Map<String, Value>) -> String {
        let name = construction["construction_type"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        let value = Value::Object(construction);
        if let Some((key, _)) = self.by_name.iter().find(|(_, v)| **v == value) {
            return key.clone();
        }
        let mut key = name.clone();
        let mut n = 1;
        while self.by_name.contains_key(&key) {
            n += 1;
            key = format!("{name} {n}");
        }
        self.by_name.insert(key.clone(), value);
        key
    }
}

struct Ctx<'a> {
    settings: Settings<'a>,
    constructions: Constructions,
    errors: Vec<ValidationError>,
    notices: Vec<SchemaOmission>,
    model: &'a Value,
    /// Each building part's elements, once the parts are found.
    building_parts: Vec<BuildingPartElements>,
    /// Values derived for inputs the model leaves blank, for the editor to show as defaults.
    derived: Vec<crate::DerivedDefault>,
    /// The canvas floor that is the building's ground floor (`security::ground_floor`).
    ground_level: i64,
    /// The model runs with no front door (`heated_corridor_needs_no_door`): its sides have no names.
    no_front_door: bool,
    /// Whether the windows being converted are in a roof (its room in the roof, dormers and roof
    /// windows), for their security risk (`security::security_risk`).
    in_roof: bool,
    /// What each element takes from its Fabric tab row, by path, as the conversion asked for it (`fabric_row`).
    fabric_rows: BTreeMap<String, fabric_row::FabricRow>,
}

/// A building part the converter finds, and the elements it gives it (element paths), for the
/// editor's "Select this part".
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BuildingPartElements {
    pub name: String,
    pub elements: Vec<String>,
}

impl<'a> Ctx<'a> {
    fn new(model: &'a Value, csv: &'a Rows) -> Self {
        Ctx {
            settings: Settings {
                csv,
                missing: BTreeMap::new(),
                needed_by: BTreeMap::new(),
            },
            constructions: Constructions::default(),
            errors: Vec::new(),
            notices: Vec::new(),
            model,
            building_parts: Vec::new(),
            derived: Vec::new(),
            ground_level: security::ground_floor(
                csv,
                model["InfiltrationVentilation"]["ventilation_zone_base_height"].as_f64(),
            ),
            no_front_door: false,
            in_roof: false,
            fabric_rows: BTreeMap::new(),
        }
    }
}

impl Ctx<'_> {
    /// Gives element `path` to building part `part`, once.
    fn part_member(&mut self, part: usize, path: String) {
        let elements = &mut self.building_parts[part].elements;
        if !elements.contains(&path) {
            elements.push(path);
        }
    }

    /// A number the element must state; a missing one is an error naming the element and field.
    fn need(&mut self, e: &El, key: &str) -> Option<f64> {
        let value = e.num(key);
        // The path names the field, so the editor shows the message on it.
        let missing = error(
            "WALLS",
            format!("{}/{key}", e.path()),
            format!(
                "'{}' has no {}. Enter the {1} on the element.",
                e.name,
                crate::metadata_labels::field_words(key)
            ),
        );
        // Once per element and field, though a wall can be several outline edges.
        if value.is_none()
            && !self
                .errors
                .iter()
                .any(|x| x.path == missing.path && x.message == missing.message)
        {
            self.errors.push(missing);
        }
        value
    }

    /// A wall's height to its eaves: the lowest point of a profiled top, else its height.
    /// Derived from the model: the exported height of a profiled wall is its mean height, and
    /// the gable above the eaves is not part of the storey.
    fn eaves(&mut self, e: &El) -> Option<f64> {
        let height = self.need(e, "height")?;
        let profile_low = e
            .get("geometry_face")
            .and_then(|face| face.get("top_profile"))
            .and_then(Value::as_array)
            .and_then(|points| {
                points
                    .iter()
                    .filter_map(|p| p.get("h")?.as_f64())
                    .reduce(f64::min)
            });
        Some(profile_low.unwrap_or(height))
    }

    /// The model setting for a construction type, overlaid with what the elements state, then
    /// with `extra`, values the converter sets for these elements. A U-value on the element is a
    /// documented U-value (derived from the model).
    fn construction(
        &mut self,
        construction_type: &str,
        elements: &[&El],
        extra: &[(&str, Value)],
    ) -> String {
        self.construction_by_area(construction_type, elements, extra, None, &[])
    }

    /// `construction`, for elements HEM:EPC takes as one whose area is the product of the
    /// `area_keys` fields: when every element states a U-value or a resistance and they differ,
    /// the construction takes their area-weighted U-value, which keeps their heat loss, with a
    /// notice (ours, owner decision 10 Dec). An element with no size is refused by name
    /// (`need`), not weighted. `unread`: the element fields HEMIE does not use where these
    /// elements are, so a stated value is not read, checked or reported.
    fn construction_by_area(
        &mut self,
        construction_type: &str,
        elements: &[&El],
        extra: &[(&str, Value)],
        area_keys: Option<&[&str]>,
        unread: &[&str],
    ) -> String {
        let mut c = self.row_for(construction_type, elements);
        c.insert("construction_type".into(), json!(construction_type));
        let first = elements[0];
        // DESNZ-defined: an outside surface is described one way, by its coefficient, its
        // material and finish, or its colour. Elements that describe their own replace the
        // setting's description, which HEMIE would otherwise rank over theirs.
        let surface = outside_surface(construction_type);
        for e in elements {
            if SURFACE.iter().any(|key| e.get(key).is_some())
                && !surface.iter().any(|(key, _)| *key == SURFACE[0])
            {
                let fix = if surface.is_empty() {
                    "Remove the material and finish"
                } else {
                    "Describe the outside surface by its colour or solar absorption coefficient"
                };
                self.errors.push(error("CONSTRUCTION", e.path(), format!("'{}' states a surface material or finish, which HEM:EPC does not take for a {}. {fix}.", e.name, crate::metadata_labels::value_words(construction_type))));
            }
        }
        if elements
            .iter()
            .any(|e| surface.iter().any(|(key, _)| e.get(key).is_some()))
        {
            for (_, field) in surface {
                c.remove(*field);
            }
        }
        // A construction detail its type does not take would be dropped silently: name the element.
        let taken = element_override_keys(construction_type);
        let heated: Vec<&El> = match construction_type {
            "heated_pitched_roof"
            | "unheated_pitched_roof"
            | "thatched_roof"
            | "park_home_pitched_roof" => {
                (elements.iter().copied().filter(|e| heated_slope(e))).collect()
            }
            _ => Vec::new(),
        };
        let vaulted = !heated.is_empty() && construction_type != "heated_pitched_roof";
        for e in elements {
            for key in ["insulation_location", "insulation_thickness"]
                .into_iter()
                .chain(roof_details())
                .chain(loft_details())
                .chain(heated_roof_details())
                .chain(floor_details())
            {
                // A heated slope's insulation is in the slope: At rafters is true of it, so it is left
                // out where HEM:EPC takes no location (a room's slope, a thatched or park home roof).
                let in_slope = key == "insulation_location"
                    && heated.iter().any(|h| std::ptr::eq(*h, *e))
                    && (e.text(key) == Some(roof_locations(false).1)
                        || (vaulted && states_roof_location(e)));
                if e.get(key).is_some() && !taken.contains(&key) && !in_slope {
                    self.errors.push(error(
                        "CONSTRUCTION",
                        e.path(),
                        format!(
                            "'{}' states the {}, which HEM:EPC does not take for a {}. Remove the {1}.",
                            e.name,
                            crate::metadata_labels::field_words(key),
                            crate::metadata_labels::value_words(construction_type)
                        ),
                    ));
                }
            }
        }
        // ours: a roof with a heated slope is entered as a vaulted ceiling, so its insulation is that of
        // its heated slopes; a loft's slope beside them has its own in the loft.
        for key in taken {
            // Wherever a vaulted ceiling's slopes say it is, as the editor corrects it on open.
            if key == "insulation_location"
                && vaulted
                && heated.iter().all(|e| states_roof_location(e))
            {
                c.insert(key.into(), json!(roof_locations(false).1));
                continue;
            }
            let of = if heated.is_empty() || SURFACE.contains(&key) {
                elements
            } else {
                heated.as_slice()
            };
            if let Some(value) = self.agreed(of, key) {
                c.insert(key.into(), value.clone());
            }
        }
        // Every construction this builds takes a mass distribution class (HEMIE's own default
        // otherwise); only those with an outside surface take a colour or solar absorption, and
        // HEMIE rejects a field its construction type does not take.
        // The element fields whose stated value the construction takes (element key, label, value):
        // each is entered only if documented.
        let mut stated: Vec<(&str, &str, String)> = Vec::new();
        // Retrofit insulation and the insulation's thickness, type and conductivity; not their
        // defaults (no retrofit, as built).
        for (key, label, unit) in [
            ("retrofit_insulation", "retrofit insulation", ""),
            ("insulation_thickness", "insulation thickness", " mm"),
            ("insulation_type", "insulation type", ""),
            (
                "insulation_thermal_conductivity",
                "insulation conductivity",
                " W/m.K",
            ),
        ] {
            let shown = match c.get(key) {
                Some(Value::Bool(true)) => "yes".to_string(),
                Some(Value::String(s)) if s != "as built" => crate::metadata_labels::value_words(s),
                Some(Value::Number(n)) => format!("{}{unit}", n.as_f64().unwrap_or_default()),
                _ => continue,
            };
            stated.push((key, label, shown));
        }
        let mass_class = (!unread.contains(&"mass_distribution_class"))
            .then(|| self.agreed(elements, "mass_distribution_class"))
            .flatten();
        if let Some(class) = mass_class {
            match class
                .as_str()
                .and_then(crate::builder::coerce_mass_distribution_class_for_fhs)
            {
                Some(full) => {
                    c.insert("mass_distribution_class".into(), json!(full));
                    stated.push((
                        "mass_distribution_class",
                        "mass distribution class",
                        full.split(':').next().unwrap_or(&full).to_string(),
                    ));
                }
                None => self.errors.push(error(
                    "CONSTRUCTION",
                    format!("{}/mass_distribution_class", first.path()),
                    format!(
                        "'{}' has mass distribution class {class}. Use I, E, IE, D or M.",
                        first.name
                    ),
                )),
            }
        }
        if !surface.is_empty() {
            match self.agreed(elements, "colour") {
                Some(colour)
                    if ["Light", "Intermediate", "Dark"]
                        .contains(&colour.as_str().unwrap_or_default()) =>
                {
                    c.insert("colour".into(), colour.clone());
                }
                Some(colour) => self.errors.push(error(
                    "CONSTRUCTION",
                    first.path(),
                    format!(
                        "'{}' has colour {colour}. Use Light, Intermediate or Dark.",
                        first.name
                    ),
                )),
                None => {}
            }
            if let Some(coeff) = self.agreed(elements, "solar_absorption_coeff") {
                c.insert("solar_absorption_coefficient".into(), coeff.clone());
                stated.push((
                    "solar_absorption_coeff",
                    "solar absorption",
                    coeff.to_string(),
                ));
            }
        }
        // What each element states for its U: a U-value, a resistance, or none (the model's). Any
        // mix differs, as `agreed` counts it.
        let u_values: BTreeSet<String> = elements
            .iter()
            .filter(|e| !e.build_up_refused())
            .map(
                |e| match (e.num("u_value"), e.num("thermal_resistance_construction")) {
                    (Some(u), _) => format!("U {u}"),
                    (None, Some(r)) => format!("R {r}"),
                    (None, None) => "the model's".into(),
                },
            )
            .collect();
        let one_u = u_values.len() <= 1;
        // A wall's applied build-up goes as its layers, in place of the U-value it wrote.
        let build_up = first
            .get("vulcan_assembly_v1")
            .filter(|_| matches!(construction_type, "external_wall" | "sheltered_wall"));
        if construction_type == "party_wall" {
            // DESNZ-defined: a party wall's resistance is fixed; only its cavity and lining count.
        } else if build_up.is_some() {
            stated.push(("vulcan_assembly_v1", "build-up", String::new()));
        } else if u_values.len() > 1 {
            let stated_u: Option<Vec<f64>> = elements
                .iter()
                .map(|e| {
                    e.num("u_value").or_else(|| {
                        e.num("thermal_resistance_construction")
                            .map(|r| u_from_r(construction_type, r))
                    })
                })
                .collect();
            match (stated_u, area_keys) {
                (Some(us), Some(keys)) => {
                    // Every size asked for, so each missing one is named on its element.
                    let areas: Vec<Option<f64>> = elements
                        .iter()
                        .map(|e| {
                            keys.iter()
                                .map(|k| self.need(e, k))
                                .collect::<Vec<_>>()
                                .into_iter()
                                .product::<Option<f64>>()
                        })
                        .collect();
                    let areas: Option<Vec<f64>> = areas.into_iter().collect();
                    let total: f64 = areas.iter().flatten().sum();
                    match areas {
                        Some(areas) if total > 0.0 => {
                            let u = us.iter().zip(&areas).map(|(u, a)| u * a).sum::<f64>() / total;
                            c.insert("u_value".into(), json!(u));
                            stated.push(("u_value", "U-value", format!("{u:.3}")));
                            self.notices.push(notice(&first.path(), format!("Vulcan enters {} with one U-value, {u:.2} W/m²K, their mean weighted by area ({}; approximation).", and_list(&elements.iter().map(|e| format!("'{}'", e.name)).collect::<Vec<_>>()), u_values.into_iter().collect::<Vec<_>>().join(", "))));
                        }
                        Some(_) => self.errors.push(error("CONSTRUCTION", first.path(), format!("HEM:EPC gives {} one U-value, weighted by their areas, but their areas are 0. Give {0} their sizes.", quoted(&elements.iter().map(|e| e.name).collect::<Vec<_>>())))),
                        // `need` named each missing size.
                        None => {}
                    }
                }
                (_, area_keys) => {
                    let fix = if area_keys.is_some() {
                        "Give each a U-value or a resistance, and Vulcan enters their area-weighted U-value"
                    } else {
                        "Give these elements the same U-value or resistance"
                    };
                    self.errors.push(error("CONSTRUCTION", first.path(), format!("HEM:EPC gives {} one construction, but their U-values or resistances differ ({}). {fix}.", quoted(&elements.iter().map(|e| e.name).collect::<Vec<_>>()), u_values.into_iter().collect::<Vec<_>>().join(", "))));
                }
            }
        } else if let Some(u) = first.num("u_value") {
            c.insert("u_value".into(), json!(u));
            stated.push(("u_value", "U-value", u.to_string()));
        } else if let Some(r) = first.num("thermal_resistance_construction") {
            let u = u_from_r(construction_type, r);
            c.insert("u_value".into(), json!(u));
            stated.push((
                "thermal_resistance_construction",
                "thermal resistance",
                format!("{r} m²K/W (U {u:.3})"),
            ));
        }
        // Doors whose U-values differ already stop above: no second error for the same doors.
        // DESNZ-defined: an insulated door with no documented U-value is treated as uninsulated,
        // so it takes the age-band U-value (HEMIE rejects "insulated" without a U-value).
        // method-note: epc-insulated-door
        if one_u && c.get("is_insulated") == Some(&json!(true)) && !c.contains_key("u_value") {
            c.remove("is_insulated");
            self.notices.push(notice(&format!("{}/is_insulated", first.path()), format!("'{}' is marked insulated but states no U-value, so it takes the age-band U-value of an uninsulated door. Enter its documented U-value, if there is one.", first.name)));
        }
        if construction_type == "window" {
            // DESNZ-defined: HEMIE takes the g-value and frame area fraction from the glazing
            // type and frame material unless the window states its own.
            for (key, label) in [
                ("g_value", "g-value"),
                ("frame_area_fraction", "frame area fraction"),
            ] {
                // Windows that state different ones are named (`agreed`), not entered as the first's.
                if let Some(v) = self.agreed(elements, key).and_then(Value::as_f64) {
                    c.insert(key.into(), json!(v));
                    stated.push((key, label, v.to_string()));
                }
            }
        }
        if construction_type == "party_wall" {
            // Derived from the model: the party wall's cavity and lining as Vulcan holds them.
            match first.text("party_wall_cavity_type") {
                Some("solid") => {
                    c.insert("party_wall_type".into(), json!("solid"));
                }
                Some(cavity) => {
                    let (filled, seal) = match cavity {
                        "filled_sealed" => ("filled_cavity", "sealed"),
                        "filled_unsealed" => ("filled_cavity", "unsealed"),
                        "unfilled_sealed" => ("unfilled_cavity", "sealed"),
                        "unfilled_unsealed" => ("unfilled_cavity", "unsealed"),
                        other => {
                            self.errors.push(error("PARTY_WALL", format!("{}/party_wall_cavity_type", first.path()), format!("Party wall '{}' has cavity type '{other}', which HEM:EPC does not take. Use solid, or a filled or unfilled cavity that is sealed or unsealed.", first.name)));
                            ("", "")
                        }
                    };
                    if !filled.is_empty() {
                        c.insert("party_wall_type".into(), json!(filled));
                        c.insert("cavity_seal_type".into(), json!(seal));
                    }
                    if filled == "filled_cavity" {
                        stated.push((
                            "party_wall_cavity_type",
                            "party wall cavity",
                            "filled".into(),
                        ));
                    }
                }
                None => {
                    self.constructions
                        .party_walls_by_age_band
                        .insert(first.name.to_string());
                }
            }
            match first.text("party_wall_lining_type") {
                // method-note: epc-party-wall-lining-unknown. HEMIE passes an unknown lining on
                // to HEM, which takes only wet plaster or dry lined, so the run stops; with none
                // HEMIE takes wet plaster, its own default (`wall.py` `party_wall_lining_type`).
                // A solid or filled and sealed wall takes no lining, so it runs as it is.
                Some("unknown") => {
                    if !matches!(
                        first.text("party_wall_cavity_type"),
                        Some("solid" | "filled_sealed")
                    ) {
                        self.notices.push(notice(&format!("{}/party_wall_lining_type", first.path()), format!("Party wall '{}' has an unknown lining. The calculation uses wet plaster.", first.name)));
                    }
                }
                Some(lining) => {
                    c.insert("party_wall_lining_type".into(), json!(lining));
                }
                None => {}
            }
        }
        let capacity = (!unread.contains(&"areal_heat_capacity"))
            .then(|| self.heat_capacity(construction_type, elements))
            .flatten();
        if let Some(capacity) = capacity {
            c.insert("areal_heat_capacity".into(), json!(capacity));
            stated.push((
                "areal_heat_capacity",
                "areal heat capacity",
                format!("{} kJ/m²K", capacity / 1000.0),
            ));
        }
        if let Some(envelope) = build_up {
            let stated = c.get("areal_heat_capacity").and_then(Value::as_f64);
            match layers::wall_layer(envelope, stated) {
                Ok(layer) => {
                    let insulation = layer["material"]
                        .as_str()
                        .map(|m| format!(", insulated: {m}"))
                        .unwrap_or_default();
                    self.constructions.layered.insert(format!(
                        "'{}' ({} mm, R {} m²K/W{insulation})",
                        first.name,
                        layer["thickness_mm"].as_f64().unwrap_or_default(),
                        layer["thermal_resistance_construction"]
                    ));
                    c.insert("layers".into(), json!([layer]));
                }
                Err(what) => self.errors.push(error(
                    "CONSTRUCTION",
                    first.path(),
                    format!(
                        "'{}' has a build-up with no {what}, so HEM:EPC cannot take its layers. Open the build-up and apply the build-up again, or state the missing value.",
                        first.name
                    ),
                )),
            }
        }
        // An external or sheltered wall's edited layers (`wall_layers`): every row, inside to
        // outside. They replace the layers HEMIE builds from the wall type and age band.
        // A build-up or a stated U-value gives the U-value instead: the edited layers are not
        // sent, and the notice says so on the wall.
        let replaced_by = if build_up.is_some() {
            Some("takes its U-value from its build-up")
        } else if c.get("u_value").is_some_and(|v| !v.is_null()) {
            Some("states its U-value")
        } else {
            None
        };
        if matches!(construction_type, "external_wall" | "sheltered_wall") {
            if let Some(Value::Array(rows)) = self.agreed(elements, "wall_layers") {
                if let (false, Some(from)) = (rows.is_empty(), replaced_by) {
                    // On the wall: the layers set aside show no row.
                    self.notices.push(notice(
                        &first.path(),
                        format!(
                            "'{}' {from}, so its edited layers are not used.",
                            first.name
                        ),
                    ));
                } else if !rows.is_empty() {
                    c.insert("layers".into(), json!(rows));
                    // HEMIE adds its retrofit layer only to the layers it builds: the edited rows
                    // already hold it, so the flag (and its evidence) goes.
                    c.remove("retrofit_insulation");
                    stated.retain(|(key, _, _)| *key != "retrofit_insulation");
                    stated.push(("wall_layers", "layers", wall_layers_text(rows)));
                }
            }
        }
        for e in elements {
            // Only the elements that state the value: one in the group may take it from the model.
            for (key, label, value) in stated.iter().filter(|(key, _, _)| e.get(key).is_some()) {
                let message = if value.is_empty() {
                    format!("'{}' takes its U-value from its {label}", e.name)
                } else {
                    format!("'{}' states its {label}: {value}", e.name)
                };
                self.constructions
                    .evidence
                    .insert(format!("{}{}", e.path(), json_pointer(&[*key])), message);
            }
        }
        for (key, value) in extra {
            c.insert((*key).into(), value.clone());
        }
        // Whether any value came from the elements rather than the model's setting.
        let mut setting = self.row_for(construction_type, elements);
        setting.insert("construction_type".into(), json!(construction_type));
        for (key, value) in extra {
            setting.insert((*key).into(), value.clone());
        }
        let from_elements = c != setting;
        let stated = |key: &str| c.get(key).is_some_and(|v| !v.is_null());
        let names = quoted(&elements.iter().map(|e| e.name).collect::<Vec<_>>());
        let verb = if elements.len() > 1 {
            "state"
        } else {
            "states"
        };
        let mini = matches!(construction_type, "mini_flat_roof" | "mini_pitched_roof");
        let not_known = c.get("insulation_location") == Some(&json!("unknown"));
        if mini && !not_known && !stated("u_value") && !stated("insulation_thickness") {
            // DESNZ-defined (HEMIE): a bay roof with no insulation thickness has no insulation,
            // whatever its location. One not known is as built, so there is nothing to say.
            self.notices.push(notice(&format!("{}/insulation_location", first.path()), format!("Bay roof {names} {verb} no insulation thickness, so HEM:EPC models no insulation. If the bay roof is insulated, give the location and the thickness.")));
        } else if (mini || matches!(construction_type, "flat_roof" | "unheated_pitched_roof"))
            && !stated("insulation_location")
            && !stated("u_value")
        {
            // DESNZ-defined (HEMIE): a roof with no insulation location has no insulation, and
            // a stated thickness is then not used; `unknown` takes the age-band thickness.
            // New and opened models start a loft at `unknown` (method-note: epc-loft-insulation-unknown).
            // A stated 0 mm agrees with no location: no insulation.
            if c.get("insulation_thickness")
                .is_some_and(|t| !t.is_null() && t.as_f64() != Some(0.0))
            {
                self.errors.push(error("CONSTRUCTION", format!("{}/insulation_location", first.path()), format!("{names} {verb} an insulation thickness but no insulation location, so the thickness would not be used. Give the insulation location, or 'unknown' if the location is not known.")));
            } else {
                self.notices.push(notice(&format!("{}/insulation_location", first.path()), format!("{names} {verb} no insulation location, so HEM:EPC models no roof insulation. If the roof is insulated, give the location, or 'unknown' to take the age-band thickness.")));
            }
        }
        // A location that does not describe the roof (`roof_locations`): HEMIE makes it warm, as
        // the roof's warm location, which is the fix. Another value is the schema check's.
        let flat = match construction_type {
            "flat_roof" | "mini_flat_roof" => Some(true),
            "unheated_pitched_roof" | "mini_pitched_roof" => Some(false),
            _ => None,
        };
        if let (Some(flat), Some(location)) =
            (flat, c.get("insulation_location").and_then(Value::as_str))
        {
            let ((cold, warm), (other_cold, other_warm)) =
                (roof_locations(flat), roof_locations(!flat));
            if !cold.contains(&location)
                && location != warm
                && (other_cold.contains(&location) || location == other_warm)
            {
                let words = |value: &str| {
                    let text = crate::metadata_labels::value_words(value);
                    text[..1].to_uppercase() + &text[1..]
                };
                // As the editor labels them (`hemieValueLabel`).
                let (roof, choose) = if flat {
                    ("a flat roof", "Above joists (warm roof)")
                } else {
                    ("a pitched roof", "At rafters")
                };
                debug_assert_eq!(words(warm), choose.split(" (").next().unwrap());
                let what = format!(
                    "the insulation location '{}', which is not a location for {roof}",
                    words(location)
                );
                let why = "HEM:EPC models both as a warm roof.";
                let key = "insulation_location";
                let (path, message) = match elements.iter().find(|e| e.get(key).is_some()) {
                    Some(e) => (
                        format!("{}{}", e.path(), json_pointer(&[key])),
                        format!("{names} {verb} {what}. {why} Choose '{choose}'."),
                    ),
                    None => (
                        format!("/Metadata/{SETTING}construction_{construction_type}"),
                        format!(
                            "The {} fabric default states {what}. {why} Choose '{choose}' in Global Settings > Fabric.",
                            crate::metadata_labels::value_words(construction_type),
                        ),
                    ),
                };
                self.errors.push(error("CONSTRUCTION", path, message));
            }
        }
        // HEMIE takes a surface material and its finish together (`_validate_finish_matches_surface_material`).
        if stated(SURFACE[0]) != stated(SURFACE[1]) {
            let missing = if stated(SURFACE[0]) {
                "finish"
            } else {
                "surface material"
            };
            let fix = format!("Give its {missing} too, or describe the surface by its colour");
            if elements
                .iter()
                .any(|e| SURFACE.iter().any(|key| e.get(key).is_some()))
            {
                self.errors.push(error(
                    "CONSTRUCTION",
                    first.path(),
                    format!("{names} {verb} only part of the outside surface. {fix}."),
                ));
            } else {
                // The half-stated pair is the fabric default's.
                self.errors.push(error("CONSTRUCTION", format!("/Metadata/{SETTING}construction_{construction_type}"), format!("The {} fabric default states only part of the outside surface. {fix} in Global Settings > Fabric.", crate::metadata_labels::value_words(construction_type))));
            }
        }
        // A surface material the pinned HEMIE cannot run (`unsupported`), on the element or the
        // fabric default that states it.
        let refusals = crate::unsupported::fixed_choices(true);
        if let Some(refusal) = c.get(SURFACE[0]).and_then(|material| {
            crate::unsupported::refused(&refusals, construction_type, SURFACE[0], material)
        }) {
            let message = format!(
                "{names} {verb} a surface material that cannot run. {}",
                refusal.reason
            );
            if elements.iter().any(|e| e.get(SURFACE[0]).is_some()) {
                self.errors
                    .push(error("CONSTRUCTION", first.path(), message));
            } else {
                self.errors.push(error("CONSTRUCTION", format!("/Metadata/{SETTING}construction_{construction_type}"), format!("The {kind} fabric default states a surface material that cannot run. {} Change the {kind} fabric default in Global Settings > Fabric.", refusal.reason, kind = crate::metadata_labels::value_words(construction_type))));
            }
        }
        // HEMIE takes the insulation between the joists or rafters up to their depth, so a depth of
        // 0 divides by zero as 0 mm of insulation does (`roof.py` `beam_insulation_thickness`).
        for (key, what) in [("joist_depth", "joist"), ("rafter_depth", "rafter")] {
            if c.get(key).and_then(Value::as_f64) == Some(0.0) && !c.contains_key("u_value") {
                let problem = format!("a {what} depth of 0 mm, which HEM:EPC cannot calculate");
                let fix =
                    format!("the depth of the {what}s, or leave the depth blank for the default");
                let (path, message) = match elements.iter().find(|e| e.get(key).is_some()) {
                    Some(e) => (
                        format!("{}{}", e.path(), json_pointer(&[key])),
                        format!("{names} {verb} {problem}. Give {fix}."),
                    ),
                    None => (
                        format!("/Metadata/{SETTING}construction_{construction_type}"),
                        format!(
                            "The {} fabric default states {problem}. Give {fix}, in Global Settings > Fabric.",
                            crate::metadata_labels::value_words(construction_type)
                        ),
                    ),
                };
                self.errors.push(error("CONSTRUCTION", path, message));
            }
        }
        self.constructions.location = c.get("insulation_location").cloned();
        let located = stated("insulation_location");
        self.enter_zero_insulation(construction_type, elements, &mut c);
        // HEMIE gives a pitched bay roof the same result with a location and without.
        if located
            && !c.contains_key("insulation_location")
            && construction_type != "mini_pitched_roof"
        {
            let paths = elements.iter().map(|e| e.path());
            self.constructions.not_insulated.extend(paths);
        }
        self.require(construction_type, elements, &mut c);
        let key = self.constructions.add(c);
        if from_elements {
            self.constructions
                .from_elements
                .entry(key.clone())
                .or_default()
                .extend(elements.iter().map(|e| e.path()));
        }
        key
    }

    /// Enter in roof construction `c` what `roof_zero_insulation` finds for it.
    ///
    /// ours: a roof with no insulation goes in with no location, because HEMIE's air leakage estimate reads one as insulation
    /// (`has_insulation`). It is a roof with 0 mm at any location, under a stated U-value too; a flat roof of a band with no
    /// insulation, whose location is not known; and a bay roof with no thickness, which HEMIE gives no insulation at any
    /// location (a cold flat one also loses its air space: U 5.01, with no location 2.78).
    fn enter_zero_insulation(
        &self,
        construction_type: &str,
        elements: &[&El],
        c: &mut Map<String, Value>,
    ) {
        let none = construction_type.ends_with("_roof")
            && c.get("insulation_thickness").and_then(Value::as_f64) == Some(0.0);
        let zero = self.roof_zero_insulation(construction_type, elements, c);
        let stated = |key: &str| c.get(key).is_some_and(|v| !v.is_null());
        let bay = construction_type.starts_with("mini_")
            && !stated("insulation_thickness")
            && !stated("u_value");
        let not_known = c.get("insulation_location") == Some(&json!("unknown"))
            && matches!(zero, Some(ZeroInsulation::NoInsulationU));
        match zero {
            Some(ZeroInsulation::Unused) => {
                c.remove("insulation_thickness");
            }
            Some(ZeroInsulation::NoInsulationU) => {
                // The schema refuses a stated 0 on every roof but a room-in-roof slope, where HEMIE
                // also reads it as uninsulated for the air permeability (`infiltration_properties.py`).
                if construction_type != "heated_pitched_roof" {
                    c.remove("insulation_thickness");
                }
                c.insert("u_value".into(), json!(NO_INSULATION_ROOF_U));
            }
            None => {}
        }
        if construction_type != "heated_pitched_roof" && (none || bay || not_known) {
            c.remove("insulation_location");
        }
    }

    /// What to send for roof construction `c` when it has no insulation, or states a 0 mm that HEMIE
    /// does not use. HEMIE's own rules (0.18.1 `roof.py`): a stated U-value replaces the
    /// calculation; a flat roof or loft with no insulation location has none (`has_insulation`); a
    /// thatched roof adds its retrofit insulation (`ThatchedRoof.u_value`) and a bay roof with no
    /// thickness has none, so for those 0 mm and no thickness give the same result. Otherwise the
    /// default thickness is the age band's (`engine_facts` `roof_insulation_mm`, by roof model).
    fn roof_zero_insulation(
        &self,
        construction_type: &str,
        elements: &[&El],
        c: &Map<String, Value>,
    ) -> Option<ZeroInsulation> {
        let stated = |key: &str| c.get(key).filter(|v| !v.is_null());
        let zero = stated("insulation_thickness").map(|t| t.as_f64() == Some(0.0));
        let location = stated("insulation_location").and_then(Value::as_str);
        let model = match construction_type {
            "thatched_roof" => return (zero == Some(true)).then_some(ZeroInsulation::Unused),
            // A bay roof with no thickness is HEMIE's uninsulated convention, in every band, and
            // keeps HEMIE's value; a stated 0 is no insulation.
            "mini_flat_roof" | "mini_pitched_roof" if zero != Some(true) => return None,
            "mini_flat_roof" | "mini_pitched_roof" => None,
            "heated_pitched_roof" => Some("heated_pitched"),
            "flat_roof" | "unheated_pitched_roof" => {
                location.map(|l| roof_model(construction_type == "flat_roof", l))
            }
            _ => return None,
        };
        if stated("u_value").is_some() {
            // The schema refuses a stated 0 on these roofs but not on a room-in-roof slope.
            return (zero == Some(true) && construction_type != "heated_pitched_roof")
                .then_some(ZeroInsulation::Unused);
        }
        let none = match (model, zero) {
            (None, _) => true,
            (Some(_), Some(zero)) => zero,
            (Some(model), None) => self.roof_band_default(elements, model) == Some(0.0),
        };
        none.then_some(ZeroInsulation::NoInsulationU)
    }

    /// HEMIE's default insulation thickness (mm) for roof model `model` in the elements' age band,
    /// else the model's.
    fn roof_band_default(&self, elements: &[&El], model: &str) -> Option<f64> {
        let band = elements[0]
            .text("age_band")
            .map(str::to_string)
            .or_else(|| {
                self.settings
                    .raw(&format!("{SETTING}age_band"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
            });
        band.as_deref()
            .and_then(|b| roof_default_mm(roof_column(model), b))
    }

    /// The insulation location that the roof construction built last states, with 0 mm there too: the
    /// roof is of its type (`roof_kind`) with or without insulation.
    fn insulation_location(&self) -> Option<&str> {
        self.constructions.location.as_ref()?.as_str()
    }

    /// The value the elements state for a field, alike on each; HEMIE gives the group one
    /// value, so elements that differ (or that state it and leave it to the model) fail.
    fn agreed<'e>(&mut self, elements: &[&El<'e>], key: &str) -> Option<&'e Value> {
        let of_build_up = crate::assembly_u_value::of_build_up(key);
        let values: BTreeSet<String> = elements
            .iter()
            .filter(|e| !(of_build_up && e.build_up_refused()))
            .map(|e| e.get(key).map_or("the model's".into(), Value::to_string))
            .collect();
        if values.len() > 1 {
            let field = crate::metadata_labels::field_words(key);
            let fact = format!(
                "HEM:EPC gives {} one {field}, but they state different values ({}).",
                quoted(&elements.iter().map(|e| e.name).collect::<Vec<_>>()),
                values.into_iter().collect::<Vec<_>>().join(", ")
            );
            let path = elements[0].path();
            // Slopes the editor cut at two floors or more that are one loft now: the cut is from
            // before a floor changed, and Refit cuts them again or names the values to give them.
            self.errors.push(match stale_loft_cut(elements) {
                None => error("CONSTRUCTION", path, format!("{fact} Give these elements the same {field}.")),
                Some(roof) => {
                    let (subject, object) = roof.map_or(("This roof", "this roof"), |name| (name, name));
                    with_fix(IssueFix::Refit, error("CONSTRUCTION", path, format!("{fact} {subject} is cut where floors under it met before a floor changed. Refit {object}.")))
                }
            });
        }
        elements[0].get(key)
    }

    /// The elements' areal heat capacity, alike on each (see `agreed`), as `heat_capacity_rule`
    /// allows it: a number in J/m2.K, or a band at its class value. Anything else fails naming
    /// the element; a number typed as text is read, with a notice.
    fn heat_capacity(&mut self, construction_type: &str, elements: &[&El]) -> Option<f64> {
        let rule = heat_capacity_rule(construction_type);
        if rule == HeatCapacity::Fixed {
            // A stated one is set aside before `agreed`: values that are not used need not agree.
            // The editor does not offer the field for these types, so only a value a build-up
            // wrote (the assembly calculator) is said to be set aside, on its element.
            for e in elements.iter().filter(|e| {
                e.get("areal_heat_capacity").is_some() && e.get("vulcan_assembly_v1").is_some()
            }) {
                // On the element: the editor shows no heat capacity row for these types.
                self.notices.push(notice(
                    &e.path(),
                    "HEM:EPC takes this element's heat capacity from its construction type, not from its build-up.".into(),
                ));
            }
            return None;
        }
        let value = self.agreed(elements, "areal_heat_capacity")?;
        let e = elements[0];
        let typed = value.as_str().and_then(crate::builder::parse_finite);
        if let Some(n) = typed {
            self.notices.push(notice(&format!("{}/areal_heat_capacity", e.path()), format!("'{}' states its heat capacity per area as text, \"{}\". It is read as {n} J/m²·K.", e.name, value.as_str().unwrap_or_default())));
        }
        let capacity = value.as_f64().or(typed).or_else(|| {
            let HeatCapacity::Bands(table) = rule else {
                return None;
            };
            let band = crate::areal_heat_capacity_classes()
                .iter()
                .position(|x| Some(x.as_str()) == value.as_str())?;
            table.get(band).copied()
        });
        if capacity.is_none() {
            let fix = match rule {
                HeatCapacity::Bands(table) => format!(
                    "Enter a number in J/m²·K, or {}.",
                    if table.len() == 5 {
                        "Very light to Very heavy"
                    } else {
                        "Very light, Light or Medium"
                    }
                ),
                _ => "Enter a number in J/m²·K.".to_string(),
            };
            self.errors.push(error(
                "CONSTRUCTION",
                format!("{}/areal_heat_capacity", e.path()),
                format!("'{}' has areal heat capacity {value}. {fix}", e.name),
            ));
        }
        if capacity.is_some() && construction_type == "heated_basement_floor" {
            self.notices.push(notice(&format!("{}/areal_heat_capacity", e.path()), format!("'{}' states its heat capacity per area, so HEM:EPC uses it in place of the value it derives for the basement's floor, walls and ceiling.", e.name)));
        }
        capacity
    }

    /// The value with the elements' own age band, which HEMIE takes over its building part's
    /// (derived from the model).
    fn with_age_band(&mut self, elements: &[&El], mut value: Value) -> Value {
        if let Some(band) = self.agreed(elements, "age_band") {
            value["age_band"] = band.clone();
        }
        value
    }

    /// Fields HEMIE needs: each one with no DESNZ default that is missing is listed in the
    /// settings error; an areal heat capacity with one is filled.
    fn require(&mut self, construction_type: &str, elements: &[&El], c: &mut Map<String, Value>) {
        let has = |c: &Map<String, Value>, key: &str| c.get(key).is_some_and(|v| !v.is_null());
        let mut need = |what: &str| self.settings.lacks(construction_type, what, elements);
        match construction_type {
            // DESNZ-defined: a wall construction type is required when no layers are known.
            "external_wall" | "sheltered_wall"
                if !has(c, "wall_construction_type") && !has(c, "layers") =>
            {
                need("wall_construction_type")
            }
            "window" => {
                // DESNZ-defined, as HEMIE's window construction checks them: frame material and
                // glazing type without a documented U- and g-value, glazing gap without a
                // documented U-value unless the glazing is single.
                let documented = has(c, "u_value") && has(c, "g_value");
                // A documented window in an external element still needs its frame material
                // or frame area fraction: see `window`.
                if !documented && !has(c, "frame_material") {
                    need("frame_material");
                }
                if !documented && !has(c, "glazing_type") {
                    need("glazing_type");
                }
                if !has(c, "u_value")
                    && c.get("glazing_type").and_then(Value::as_str) != Some("single")
                    && !has(c, "glazing_gap")
                {
                    need("glazing_gap");
                }
            }
            _ => {}
        }
        let Some(default) = filled_heat_capacity(construction_type) else {
            return;
        };
        if !has(c, "areal_heat_capacity") {
            c.insert("areal_heat_capacity".into(), json!(default));
        }
    }
}

/// The roof whose slopes `elements` are, when the editor cut them at two floors or more
/// (`roofPart.ts` `piecesAtFloors`, a role ending `:on:<floor>`) and they are one loft now: a
/// floor under them was deleted or moved after the cut, and the roof is not saved as drawn. Its
/// name from its anchor's tag, if any.
fn stale_loft_cut<'a>(elements: &[&'a El]) -> Option<Option<&'a str>> {
    let tags: Vec<&Value> = elements
        .iter()
        .map(|e| e.get("hemie_bundle").filter(|t| t["kind"] == "roof"))
        .collect::<Option<_>>()?;
    // A roof saved as drawn (its anchor's `parameters.drawn`, `roofPart.ts`) keeps its planes and
    // their cut: Refit does not apply to it.
    if !tags.iter().all(|t| t["bundle_id"] == tags[0]["bundle_id"])
        || tags.iter().any(|t| t["parameters"]["drawn"] == true)
    {
        return None;
    }
    let floors: BTreeSet<&str> = tags
        .iter()
        .filter_map(|t| t["role"].as_str()?.split_once(":on:"))
        .map(|(_, floor)| {
            // A second piece over one floor ends `:<n>` (`elementNameRemap.ts` `WALL_ROLE`).
            floor
                .rsplit_once(':')
                .filter(|(_, n)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
                .map_or(floor, |(f, _)| f)
        })
        .collect();
    (floors.len() >= 2).then(|| tags.iter().find_map(|t| t["bundle_name"].as_str()))
}

/// DESNZ-defined: a flat or unheated pitched roof is cold or warm by where its insulation is, as
/// HEMIE's roof model (`roof_model`); an unknown or blank location is Unknown.
fn roof_kind(location: Option<&str>, flat: bool) -> &'static str {
    let (cold, warm) = roof_locations(flat);
    match location {
        Some("unknown") | None => "Unknown",
        Some(location) if cold.contains(&location) => "Cold",
        Some(location) if location == warm => "Warm",
        Some(_) => "Unknown",
    }
}

/// DESNZ-defined: the class values of walls, floors and party walls (half the wall values), J/m2.K.
const WALL: [f64; 5] = [240_000.0, 450_000.0, 650_000.0, 850_000.0, 1_350_000.0];
const PARTY_WALL: [f64; 5] = [120_000.0, 225_000.0, 325_000.0, 425_000.0, 675_000.0];
const FLOOR: [f64; 5] = [50_000.0, 175_000.0, 275_000.0, 375_000.0, 475_000.0];

/// What an element may state as its areal heat capacity, by its construction type.
#[derive(Clone, Copy, PartialEq, Debug)]
enum HeatCapacity {
    /// A band at these class values, or a number.
    Bands(&'static [f64; 5]),
    /// A number only.
    Number,
    /// Nothing: the value is set from the type.
    Fixed,
}

/// DESNZ-defined (HEMIE thermal mass method): walls and floors take a class or a number; a
/// heated basement's value is derived, so it takes a number only; a floor over an unheated
/// space and the roofs other than a heated pitched roof take no override; doors, windows and a
/// heated pitched roof take a documented number. Keep `hemieHeatCapacityBands` in step.
fn heat_capacity_rule(construction_type: &str) -> HeatCapacity {
    match construction_type {
        "external_wall" | "sheltered_wall" => HeatCapacity::Bands(&WALL),
        "party_wall" => HeatCapacity::Bands(&PARTY_WALL),
        "suspended_floor"
        | "not_edge_insulated_ground_attached_floor"
        | "edge_insulated_ground_attached_floor"
        | "unheated_basement_floor"
        | "above_external_area_floor" => HeatCapacity::Bands(&FLOOR),
        "above_internal_unconditioned_area_floor"
        | "flat_roof"
        | "unheated_pitched_roof"
        | "mini_flat_roof"
        | "mini_pitched_roof"
        | "thatched_roof" => HeatCapacity::Fixed,
        _ => HeatCapacity::Number,
    }
}

/// The outside surface fields a HEMIE construction type takes, as (element key, construction
/// field): a colour and a solar absorption coefficient, and on most a surface material and its
/// finish; none without an outside surface.
fn outside_surface(construction_type: &str) -> &'static [(&'static str, &'static str)] {
    const ALL: [(&str, &str); 4] = [
        ("colour", "colour"),
        ("solar_absorption_coeff", "solar_absorption_coefficient"),
        (SURFACE[0], SURFACE[0]),
        (SURFACE[1], SURFACE[1]),
    ];
    match construction_type {
        "above_external_area_floor" | "park_home_floor" | "thatched_roof" => &ALL[..2],
        "external_wall" | "park_home_wall" | "external_door" => &ALL,
        t if t.ends_with("_roof") => &ALL,
        _ => &[],
    }
}

// ---------------------------------------------------------------------------------------------
// Building parts

/// The path of a wall of a part's lowest storey, for a message about where the part starts: one
/// the assessor drew, whose base height they can change, before one of a part such as a bay
/// (`isPartDrawnWall`: its base height is read-only). Every wall is a drawn element the editor
/// selects; a part always has one, as a storey with no wall stops the conversion first.
fn lowest_wall(walls: &[HemieWall], part: usize) -> String {
    let lowest = || {
        walls
            .iter()
            .filter(|w| w.part == part && w.storey_index == 0)
    };
    lowest()
        .find(|w| w.source.get("hemie_bundle").is_none())
        .or_else(|| lowest().next())
        .expect("a wall on the lowest storey")
        .source
        .path()
}

struct HemieWall<'a> {
    part: usize,
    /// The canvas floor the wall is drawn on.
    level: i64,
    /// The storey of its part the wall bounds: an index into `Part::storeys` and `floor_over`.
    storey_index: usize,
    a: P,
    b: P,
    source: &'a El<'a>,
    value: Map<String, Value>,
    /// On the storey under the room in the roof: the room is over the wall (`parts::under_room`).
    /// The ceiling reads the share per storey; the floor-zone table test reads it per wall.
    #[cfg(test)]
    under_room: bool,
}

/// What HEMIE takes of the wall `w` for its place: storey `storey` of its part, edge `edge` of the storey's outline.
fn wall_value(w: &El, storey: usize, edge: usize) -> Map<String, Value> {
    let mut value = Map::new();
    let kind = wall_kind(w).expect("wall");
    value.insert("wall_type".into(), json!(kind.wall_type()));
    value.insert("storey_index".into(), json!(storey));
    value.insert("floorplan_index".into(), json!(edge));
    // A leaning wall states its pitch; HEMIE takes 90° otherwise.
    if leaning(w) {
        value.insert("pitch".into(), json!(w.num("pitch")));
    }
    value
}

struct Part {
    poly: Vec<P>,
    /// The lowest and highest floors over this plan cell.
    bottom: usize,
    top: usize,
    storeys: Vec<Vec<P>>,
    /// Each storey's drawn height: the length-weighted mean height of its walls.
    heights: Vec<f64>,
    /// Each storey's ceiling height (`parts::ceiling_under`), set once the room in the roof is known.
    ceilings: Vec<f64>,
    /// Each storey has a floor zone over it: a storey of the part, or the room in the roof, above.
    floor_over: Vec<bool>,
    /// Each storey's share of its wall length the room in the roof is over (`parts::under_room`).
    under_room: Vec<f64>,
    /// Each storey's share of its wall length on walls Vulcan stepped for the floor zone
    /// (`floorZoneWallShape`) that no floor is over (`low`) and that a floor is over (`high`).
    stepped: Vec<(f64, f64)>,
    /// The plan cell of storey outlines this part comes from; parts split by their floors share it,
    /// and a part stacked over floors with no walls (`over_gap`) has one of its own.
    column: usize,
    /// Split from the room in the roof's part over a floor, or under a roof, beside the room
    /// (`parts::split`): the room is not over it.
    beside_room: bool,
    /// Its lowest storey is over a lower storey of its plan cell with no floor between them
    /// (`parts::column`): its floor must be drawn.
    over_gap: bool,
    /// The base height its lowest storey's walls state (`parts::drawn_base`).
    drawn_base: Option<Result<f64, (f64, f64)>>,
}

/// Snap an upper outline onto the one below: vertices within the tolerance move onto the lower
/// outline's vertex, else onto its edge (ours: drawings differ by a few centimetres per floor).
fn snap_onto(ring: &mut [P], lower: &[P]) {
    for v in ring.iter_mut() {
        if let Some(near) = lower
            .iter()
            .find(|l| dist(**l, *v) <= GEOMETRY.outline_tol_m)
        {
            *v = *near;
        } else if let Some((a, b)) =
            edges(lower).find(|(a, b)| seg_dist(*v, *a, *b) <= GEOMETRY.outline_tol_m)
        {
            *v = project(*v, a, b);
        }
    }
}

/// Insert the ends of a storey's walls that lie on the outline, so each wall maps to whole edges.
fn with_wall_ends(poly: &[P], walls: &[&El]) -> Vec<P> {
    let mut ring = poly.to_vec();
    for p in walls.iter().flat_map(|w| w.pts.iter()) {
        if ring.iter().any(|v| dist(*v, *p) <= GEOMETRY.outline_tol_m) {
            continue;
        }
        if let Some(i) = (0..ring.len())
            .find(|&i| seg_dist(*p, ring[i], ring[(i + 1) % ring.len()]) <= GEOMETRY.outline_tol_m)
        {
            let q = project(*p, ring[i], ring[(i + 1) % ring.len()]);
            ring.insert(i + 1, q);
        }
    }
    ring
}

/// A wall's part, storey and edge of the storey's outline.
fn edge_of(w: &HemieWall) -> (usize, usize, usize) {
    let edge = w.value["floorplan_index"].as_u64().expect("an edge") as usize;
    (w.part, w.storey_index, edge)
}

/// The wall drawn along an outline edge: parallel and within the tolerance (derived from the model).
fn wall_on_edge<'e>(a: P, b: P, walls: &[&'e El<'e>]) -> Option<&'e El<'e>> {
    let d = unit(sub(b, a));
    let m = mid(a, b);
    walls
        .iter()
        .filter(|w| {
            cross(d, unit(sub(w.pts[1], w.pts[0]))).abs() < 0.05
                && seg_dist(m, w.pts[0], w.pts[1]) <= GEOMETRY.outline_tol_m
        })
        .min_by(|x, y| seg_dist(m, x.pts[0], x.pts[1]).total_cmp(&seg_dist(m, y.pts[0], y.pts[1])))
        .copied()
}

/// Merge consecutive collinear edges that carry the same wall (or none).
fn merge_edges<'e>(ring: Vec<P>, walls: &[&'e El<'e>]) -> (Vec<P>, Vec<Option<&'e El<'e>>>) {
    let mut ring = ring;
    loop {
        let n = ring.len();
        let carried: Vec<Option<&El>> = edges(&ring)
            .map(|(a, b)| wall_on_edge(a, b, walls))
            .collect();
        let merge = (0..n).find(|&i| {
            let prev = (i + n - 1) % n;
            let same = match (carried[prev], carried[i]) {
                (Some(x), Some(y)) => std::ptr::eq(x, y),
                (None, None) => true,
                _ => false,
            };
            let (a, v, b) = (ring[prev], ring[i], ring[(i + 1) % n]);
            same && n > 3 && cross(unit(sub(v, a)), unit(sub(b, v))).abs() < 1e-3
        });
        match merge {
            Some(i) => {
                ring.remove(i);
            }
            None => {
                let carried = edges(&ring)
                    .map(|(a, b)| wall_on_edge(a, b, walls))
                    .collect();
                return (ring, carried);
            }
        }
    }
}

/// A storey outline as HEMIE reads it.
fn linear_ring_text(ring: &[P]) -> String {
    let points: Vec<String> = ring
        .iter()
        .chain(std::iter::once(&ring[0]))
        .map(|p| format!("{} {}", p[0], p[1]))
        .collect();
    format!("LINEARRING ({})", points.join(", "))
}

/// Takes the lengths `inside` (per part, storey and edge) out of the walls sent: each wall keeps
/// the start of its edge, and the rest of the edge is one with no wall. HEMIE reads a wall's
/// length alone, so where on the edge it stands does not count. Every wall keeps some.
/// The point added is 2 µm inside the outline: HEMIE rounds each point to 1 µm, and a point it then
/// reads outside the outline makes the part overlap the part beside it, which HEMIE refuses.
fn leave_out_inside_lengths(
    building_parts: &mut Map<String, Value>,
    names: &[String],
    parts: &[Part],
    inside: &BTreeMap<(usize, usize, usize), f64>,
) {
    for (pi, part) in parts.iter().enumerate() {
        for (si, ring) in part.storeys.iter().enumerate() {
            let mut sent = Vec::new();
            // Each edge's index after the points added before it.
            let mut index = Vec::new();
            for (i, (a, b)) in edges(ring).enumerate() {
                index.push(sent.len());
                sent.push(a);
                if let Some(gone) = inside.get(&(pi, si, i)) {
                    let back = unit(sub(a, b));
                    // The ring is counter-clockwise: inside is on the left, the right of `back`.
                    let within = scale([back[1], -back[0]], 2e-6);
                    sent.push(fine(add(add(b, scale(back, *gone)), within)));
                }
            }
            if !inside.keys().any(|(p, s, _)| (*p, *s) == (pi, si)) {
                continue;
            }
            let part = &mut building_parts[&names[pi]];
            part["storeys"][si]["floorplan"] = json!(linear_ring_text(&sent));
            let walls = part.get_mut("walls").and_then(Value::as_array_mut);
            for wall in walls.expect("a part's walls") {
                if wall["storey_index"] == json!(si) {
                    let edge = wall["floorplan_index"].as_u64().expect("an edge") as usize;
                    wall["floorplan_index"] = json!(index[edge]);
                }
            }
        }
    }
}

/// Point `p` to the micrometre, as HEMIE reads it. HEMIE reads a coordinate under 0.1 mm to more
/// places, so the parts are sent with their corners rounded.
fn fine(p: P) -> P {
    p.map(|v| (v * 1e6).round() / 1e6)
}

/// Ours: corners of the building parts within `SAME_CORNER` of one another are one point, and no
/// corner of a part is inside another part there: along another part's edge it is on it or just
/// outside it, to the micrometre. HEMIE refuses parts that overlap by more than 1e-9 m², as a
/// turned plan's corners do by their last decimal place.
fn join_corners(parts: &mut [Part]) {
    const NEAR: f64 = parts::SAME_CORNER;
    let rings =
        |parts: &[Part]| -> Vec<Vec<P>> { parts.iter().flat_map(|p| p.storeys.clone()).collect() };
    if parts.len() < 2 {
        return;
    }
    let move_to = |parts: &mut [Part], from: P, to: P| {
        for ring in parts.iter_mut().flat_map(|p| &mut p.storeys) {
            if !ring.contains(&to) {
                for v in ring.iter_mut().filter(|v| **v == from) {
                    *v = to;
                }
            }
        }
    };
    let mut points: Vec<P> = Vec::new();
    for ring in rings(parts) {
        for v in ring {
            match points.iter().find(|q| dist(**q, v) <= NEAR) {
                Some(q) => move_to(parts, v, *q),
                None => {
                    move_to(parts, v, fine(v));
                    points.push(fine(v));
                }
            }
        }
    }
    // A corner moved takes its edges with it, by a few micrometres, and another corner can then be
    // inside: again, until none moves. Over 33,000 made plans the most was 9 times. A plan that does
    // not settle keeps its overlap, and `plan_fault` refuses it.
    for _ in 0..20 {
        let mut moved = false;
        for at in &mut points {
            let has = |part: &Part| part.storeys.iter().any(|ring| ring.contains(at));
            let owners = parts.iter().filter(|p| has(p)).count();
            // A corner of one part alone can be anywhere in that part.
            let others = parts.iter().filter(|p| owners > usize::from(has(p)));
            for ring in others.flat_map(|p| p.storeys.clone()).collect::<Vec<_>>() {
                if ring.contains(at) {
                    continue;
                }
                for (a, b) in edges(&ring).map(|(a, b)| (fine(a), fine(b))) {
                    let way = unit(sub(b, a));
                    let along = dot(sub(*at, a), way);
                    let in_by = cross(way, sub(fine(*at), a));
                    if (NEAR..=dist(a, b) - NEAR).contains(&along)
                        && (1e-10..=NEAR).contains(&in_by)
                    {
                        let out = add(add(a, scale(way, along)), scale([way[1], -way[0]], 2e-6));
                        move_to(parts, *at, fine(out));
                        *at = fine(out);
                        moved = true;
                    }
                }
            }
        }
        if !moved {
            break;
        }
    }
}

/// Ours: the fault, if any, of the plan HEMIE takes from building `parts`. Two parts at one height
/// overlap nowhere to the micrometre, as HEMIE requires (`geometry.py`). The roofs `sent` (each part's lowest and top
/// storey, outline and roof) have at least the plan area of the `roofs` drawn over the storeys, and at
/// most that of the storeys, to 1 m² or 2%: no roof is left out or counted twice. Between the two is
/// a storey with a gap in its roof as drawn (the editor draws a roof straight past a recess): HEMIE
/// gives each storey a roof.
fn plan_fault(
    parts: &Map<String, Value>,
    dwelling: f64,
    roofs: &[Vec<P>],
    sent: &[(usize, usize, &[P], &Value)],
) -> Option<String> {
    let mut storeys: Vec<(&str, Vec<P>, f64, f64)> = Vec::new();
    for (name, part) in parts {
        let mut base = part["base_height"].as_f64().unwrap_or(dwelling);
        for storey in part["storeys"].as_array().into_iter().flatten() {
            let top = base + storey["ceiling_height"].as_f64().expect("ceiling height");
            let ring = storey["floorplan"].as_str().and_then(linear_ring);
            let ring = ring.expect("floorplan").into_iter().map(fine).collect();
            storeys.push((name, ring, base, top));
            base = top + storey_gap();
        }
    }
    for (i, (a, ring, base, top)) in storeys.iter().enumerate() {
        for (b, other, under, over) in &storeys[i + 1..] {
            let apart = *base >= over + storey_gap() || *under >= top + storey_gap();
            let both = [ring.clone(), other.clone()];
            if a != b && !apart && parts::plan_area(&both, |on| on[0] && on[1]) > 1e-9 {
                return Some(format!("Building parts '{a}' and '{b}' overlap on the plan. Move the walls between the two parts onto one line."));
            }
        }
    }
    // A part over another with floors missing between them has the roofs over its own plan again.
    let over = |(bottom, _, ring, _): &&(usize, usize, &[P], &Value)| {
        let at = interior_point(ring);
        let under =
            |(_, top, below, _): &(usize, usize, &[P], &Value)| top < bottom && inside(at, below);
        sent.iter().any(under)
    };
    let (upper, lower): (Vec<_>, Vec<_>) = sent.iter().partition(over);
    for layer in [upper, lower] {
        let size = |(_, _, ring, roof): &&(usize, usize, &[P], &Value)| match (
            roof["full_width"].as_f64(),
            roof["length"].as_f64(),
        ) {
            // The room's part has the roof of every part under the room.
            _ if roof.is_null() => 0.0,
            (Some(width), Some(length)) => width * length,
            _ => signed_area(ring).abs(),
        };
        let taken: f64 = layer.iter().map(size).sum();
        let n = layer.len();
        let rings = layer.iter().map(|(_, _, ring, _)| ring.to_vec());
        let rings: Vec<Vec<P>> = rings.chain(roofs.iter().cloned()).collect();
        let storeys = parts::plan_area(&rings, |on| on[..n].contains(&true));
        let drawn = parts::plan_area(&rings, |on| {
            on[..n].contains(&true) && on[n..].contains(&true)
        });
        let slack = f64::max(1.0, 0.02 * drawn);
        // A room's walls can be the drawing tolerance outside the storey under them, on each side.
        let outside = |(_, _, _, roof): &&(usize, usize, &[P], &Value)| {
            let side = |key: &str| roof[key].as_f64().unwrap_or(0.0);
            2.0 * GEOMETRY.outline_tol_m * (side("full_width") + side("length"))
        };
        let outside: f64 = layer.iter().map(outside).sum();
        if taken > storeys + slack + outside {
            return Some(format!("The room in the roof gives {taken:.1} m² of roof on the plan, but the storeys under it are {storeys:.1} m². Move the walls of the room in to the walls of the storey under the room."));
        }
        if taken < drawn - slack {
            return Some(format!("The roofs drawn cover {drawn:.1} m² of the storeys on the plan, but HEM:EPC takes {taken:.1} m² of them. Draw a floor of its own under each area with its own roof."));
        }
    }
    None
}

/// The pieces of one drawn wall the editor split (where a bay adjoins it) as one HEMIE wall again,
/// with every opening and vent of each piece, when they lie end to end on one storey edge and
/// agree on every HEMIE wall field (kind, construction, age band, pitch, space). Derived from
/// the model: the assessor drew one wall, which HEMIE takes as one floorplan edge, so the walls
/// after it keep their index. Pieces that differ stay two walls.
fn join_split_walls(parts: &mut [Part], walls: &mut Vec<HemieWall>) {
    const OWN: [&str; 6] = [
        "floorplan_index",
        "windows",
        "doors",
        "passive_vents",
        "mechanical_vents",
        "bay_window",
    ];
    let index = |w: &HemieWall| w.value["floorplan_index"].as_u64().unwrap_or_default() as usize;
    let fields = |w: &HemieWall| {
        let mut v = w.value.clone();
        v.retain(|k, _| !OWN.contains(&k.as_str()));
        v
    };
    loop {
        let pair = (0..walls.len()).find_map(|x| {
            let (wx, n) = (
                &walls[x],
                parts[walls[x].part].storeys[walls[x].storey_index].len(),
            );
            // Not a wall over a conservatory, which is no piece of the wall's own line.
            let (split, _) = bundles::host_split(wx.source).filter(|(_, p)| *p != "strip")?;
            let y = (0..walls.len()).find(|&y| {
                let wy = &walls[y];
                wy.part == wx.part
                    && wy.storey_index == wx.storey_index
                    && index(wy) == (index(wx) + 1) % n
                    && bundles::host_split(wy.source)
                        .is_some_and(|(id, piece)| id == split && piece != "strip")
            })?;
            let wy = &walls[y];
            let joined = n > 3
                && cross(unit(sub(wx.b, wx.a)), unit(sub(wy.b, wy.a))).abs() < 1e-3
                && fields(wx) == fields(wy)
                && !(wx.value.contains_key("bay_window") && wy.value.contains_key("bay_window"));
            joined.then_some((x, y))
        });
        let Some((x, y)) = pair else {
            return;
        };
        let other = walls.remove(y);
        let x = if y < x { x - 1 } else { x };
        let (i, part, storey) = (index(&walls[x]), walls[x].part, walls[x].storey_index);
        let ring = &mut parts[part].storeys[storey];
        let n = ring.len();
        // Drop the vertex between the pieces; at the ring's end, the joined edge stays first.
        let renumber: Box<dyn Fn(usize) -> usize> = if i + 1 == n {
            let last = ring.pop().expect("ring");
            ring[0] = last;
            Box::new(|k| if k == n - 1 { 0 } else { k })
        } else {
            ring.remove(i + 1);
            Box::new(move |k| if k > i { k - 1 } else { k })
        };
        for w in walls
            .iter_mut()
            .filter(|w| w.part == part && w.storey_index == storey)
        {
            let k = renumber(index(w));
            w.value.insert("floorplan_index".into(), json!(k));
        }
        let joined = &mut walls[x];
        joined.b = other.b;
        // The joined wall is the host piece: its bay and messages look it up by name.
        if bundles::is_split_host(other.source) {
            joined.source = other.source;
        }
        for (key, item) in other.value {
            match (joined.value.get_mut(&key), item) {
                (Some(Value::Array(list)), Value::Array(more)) => list.extend(more),
                (Some(Value::Object(map)), Value::Object(more)) => map.extend(more),
                (None, item) if OWN.contains(&key.as_str()) => {
                    joined.value.insert(key, item);
                }
                _ => {}
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Conversion

/// Replace the full-input zone and ventilation with HEMIE inputs. Errors name the element.
/// A conversion that stops always reports an error: the unconverted zone's own schema errors
/// are hidden (`is_unused_full_input`), so a silent stop would let the model pass.
/// The converted model's existing-building nodes by JSON pointer, each to where the user
/// authored it (an element or a Metadata row). It travels beside the model, never in it.
pub type Provenance = BTreeMap<String, String>;

/// Fields Vulcan writes on a converted node, never the user: an error on one is Vulcan's, not
/// the element's or setting's (as in a run failure, `pythonFailureMessage.ts`).
const SYNTHESISED_FIELDS: [&str; 4] = [
    "model_type",
    "reference_building_part",
    "storey_index",
    "floorplan_index",
];

/// Move each schema error on an existing building's converted node, or on one of its fields,
/// to the element or Global Settings row the node comes from, so the editor names that element
/// or setting and the field. A deeper path is not that row's, as in a run failure
/// (`pythonFailureMessage.ts` `authored`). Every caller that finalizes a converted model (the
/// conversion, a scenario's merge) names its errors here.
pub fn name_sources(provenance: &Provenance, errors: &mut [ValidationError]) {
    for error in errors.iter_mut() {
        let required = (error.keyword.as_deref() == Some("required"))
            .then(|| error.message.split('"').nth(1))
            .flatten();
        let field = required.or_else(|| error.path.rsplit('/').next());
        if field.is_some_and(|field| SYNTHESISED_FIELDS.contains(&field)) {
            continue;
        }
        let source = provenance.get(&error.path).cloned().or_else(|| {
            let (node, field) = error.path.rsplit_once('/')?;
            Some(format!("{}/{field}", provenance.get(node)?))
        });
        if let Some(source) = source {
            error.path = source;
        }
    }
}

/// `building_parts` receives the parts found, even when the conversion then fails.
pub(crate) fn map_existing_building(
    model: &mut Value,
    csv: &Rows,
    schema: &Value,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
    building_parts: &mut Vec<BuildingPartElements>,
    derived: &mut Vec<crate::DerivedDefault>,
) -> Option<(Option<shading::HemieShading>, Provenance)> {
    // An applied build-up's values, its heat capacity as the number HEM:EPC takes, come from
    // `assembly_u_value::derive_assembly_rows` before the rows reach here.
    convert_existing_building(model, csv, schema, errors, notices, building_parts, derived)
}

/// Marks a converted object with the pointer of the element it comes from, until
/// `take_sources` moves the marks into the provenance table.
const SOURCE: &str = "__vulcan_source";

/// The source of a shared side window's vent on HEMIE's right side wall (`shared_side_window`),
/// recorded at `<vent>/right_side`.
const RIGHT_SOURCE: &str = "__vulcan_source_right_side";

/// Marks a party wall that no other dwelling is behind (`solid_party_wall`), until `take_sources`.
const NO_DWELLING_BEHIND: &str = "__vulcan_no_dwelling_behind";

fn take_sources(value: &mut Value, path: &str, out: &mut Provenance) {
    match value {
        Value::Object(map) => {
            if let Some(Value::String(source)) = map.remove(SOURCE) {
                out.insert(path.to_string(), source);
            }
            map.remove(NO_DWELLING_BEHIND);
            if let Some(Value::String(source)) = map.remove(RIGHT_SOURCE) {
                out.insert(format!("{path}/right_side"), source);
            }
            for (key, child) in map.iter_mut() {
                take_sources(child, &format!("{path}{}", json_pointer(&[key])), out);
            }
        }
        Value::Array(items) => {
            for (i, child) in items.iter_mut().enumerate() {
                take_sources(child, &format!("{path}/{i}"), out);
            }
        }
        _ => {}
    }
}

/// `value` without the source marks `take_sources` reads.
fn without_sources(value: &Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.iter()
                .filter(|(key, _)| *key != SOURCE && *key != RIGHT_SOURCE)
                .map(|(key, child)| (key.clone(), without_sources(child)))
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.iter().map(without_sources).collect()),
        other => other.clone(),
    }
}

/// The one side window both sides of a bay or dormer share (DESNZ-defined), from the window
/// `left` on HEMIE's left side wall (the front's bearing - 90°) and the window `right` on its right
/// side wall (+ 90°), each with its windows' names in quotes. HEMIE builds both side walls from it: its
/// vents trace to `left`'s vent rows, and on the right side wall to `right`'s. Ours (owner
/// decision, 22 Nov): windows that differ only in size are one window of their mean area at their
/// mean height, with the notice for `subject` (method-note: epc-bay-approximations); windows that
/// differ in more give the error for a `part` ("bay", "dormer").
fn shared_side_window(
    (left_name, left): (&str, Value),
    (right_name, right): (&str, &Value),
    part: &str,
    subject: &str,
) -> Result<(Value, Option<String>), String> {
    let size = |w: &Value| {
        (
            w["width"].as_f64().unwrap_or(0.0),
            w["height"].as_f64().unwrap_or(0.0),
        )
    };
    let ((lw, lh), (rw, rh)) = (size(&left), size(right));
    let height = (lh + rh) / 2.0;
    let width = if height > 0.0 {
        (lw * lh + rw * rh) / 2.0 / height
    } else {
        0.0
    };
    let resized = |w: &Value| {
        let mut w = without_sources(w);
        w["width"] = json!(width);
        w["height"] = json!(height);
        w
    };
    if resized(&left) != resized(right) {
        // The editor names the right side wall's window first: it is the editor's left.
        let d = window_differences(&resized(right), &resized(&left));
        return Err(side_windows_differ(part, right_name, left_name, &d));
    }
    let approximated = (without_sources(&left) != without_sources(right)).then(|| {
        format!("{subject}: side windows {right_name} ({rw:.2} × {rh:.2} m) and {left_name} ({lw:.2} × {lh:.2} m) entered as one side window of their mean area, {width:.2} × {height:.2} m (approximation).")
    });
    let mut shared = left;
    if approximated.is_some() {
        shared["width"] = json!(width);
        shared["height"] = json!(height);
    }
    if let (Some(vents), Some(others)) = (
        shared
            .get_mut("passive_vents")
            .and_then(Value::as_array_mut),
        right.get("passive_vents").and_then(Value::as_array),
    ) {
        for (vent, other) in vents.iter_mut().zip(others) {
            if let Some(source) = other.get(SOURCE) {
                vent[RIGHT_SOURCE] = source.clone();
            }
        }
    }
    Ok((shared, approximated))
}

/// Why two side windows of a `part` ("bay", "dormer"), named in quotes, cannot be one window.
fn side_windows_differ(part: &str, a: &str, b: &str, d: &Differences) -> String {
    let mut word = part.to_string();
    word[..1].make_ascii_uppercase();
    let what = format!("{word} side windows {a} and {b}");
    if part == "bay" {
        return bay_windows_differ(&what, "two bay sides", d);
    }
    format!(
        "{what} differ in {}. Both sides of a {part} share one window. Give both sides the same {}.",
        d.words, d.words
    )
}

/// Why bay windows cannot go in as one (`merged_window`); indexes into its windows.
pub(crate) enum MergeError {
    /// The two differ in more than their size, in these values.
    Differ(usize, usize, Differences),
    /// The window has no width or no height ("width" or "height").
    NoSize(usize, &'static str),
}

impl MergeError {
    /// The refusal, naming the windows by `names` (in the same order); `differ` words the
    /// first case for the caller.
    pub(crate) fn message(
        &self,
        names: &[&str],
        differ: impl Fn(&str, &str, &Differences) -> String,
    ) -> String {
        match self {
            MergeError::Differ(i, j, what) => differ(names[*i], names[*j], what),
            MergeError::NoSize(i, size) => {
                format!(
                    "Bay window '{}' has no {size}. Enter its {size}.",
                    names[*i]
                )
            }
        }
    }
}

/// The values in which two converted windows HEM:EPC takes as one differ (beyond their size), in
/// the editor's words, and whether the editor keeps each of them alike for a bay's front or sides
/// (`part_glazing_shared.json`): then one choice on a window fixes them.
pub(crate) struct Differences {
    pub(crate) words: String,
    pub(crate) set_in_editor: bool,
}

/// The values a bay's front, its sides and a conservatory wall take once, as the editor keys them
/// (`part_glazing_shared.json`, read by the editor too).
fn part_glazing_shared() -> Vec<String> {
    let table: Value = serde_json::from_str(include_str!("part_glazing_shared.json"))
        .expect("part_glazing_shared.json is JSON");
    table["wall"]
        .as_array()
        .expect("part_glazing_shared.json lists the wall's values")
        .iter()
        .filter_map(|k| k.as_str().map(str::to_string))
        .collect()
}

pub(crate) fn window_differences(a: &Value, b: &Value) -> Differences {
    let (a, b) = (without_sources(a), without_sources(b));
    let keys: BTreeSet<&String> = a
        .as_object()
        .into_iter()
        .chain(b.as_object())
        .flat_map(|m| m.keys())
        .filter(|k| !matches!(k.as_str(), "width" | "height"))
        .filter(|k| a.get(k.as_str()) != b.get(k.as_str()))
        .collect();
    let shared = part_glazing_shared();
    let mut words: Vec<&str> = Vec::new();
    let mut set_in_editor = true;
    for key in keys {
        let editor_key = if key == "is_security_risk" {
            "security_risk"
        } else {
            key.as_str()
        };
        set_in_editor &= shared.iter().any(|k| k == editor_key);
        let word = match key.as_str() {
            "window_sections" => "opening type",
            "is_security_risk" => "security risk",
            "overhang" | "side_fin_left" | "side_fin_right" | "obstacle" => "close shading",
            "construction" => "fabric",
            "age_band" => "age band",
            "has_trickle_vent" | "passive_vents" | "mechanical_vents" => "vents",
            _ => "other values",
        };
        if !words.contains(&word) {
            words.push(word);
        }
    }
    Differences {
        words: and_list(&words.iter().map(|w| w.to_string()).collect::<Vec<_>>()),
        set_in_editor,
    }
}

/// The refusal for `what` ("Bay front windows 'A' and 'B'") of a bay `group` ("bay front", "two
/// bay sides") that HEM:EPC takes as one window: what differs, and its fix.
pub(crate) fn bay_windows_differ(what: &str, group: &str, d: &Differences) -> String {
    if d.set_in_editor {
        format!("{what} differ in {}. HEM:EPC takes one for the {group}. Choose the right {0} on the window that differs. Vulcan then gives the other windows the same.", d.words)
    } else {
        format!(
            "{what} differ in {}. Give these windows the same {}.",
            d.words, d.words
        )
    }
}

/// Bay windows as one window as wide as their widths together, at the height that keeps their
/// total area, with every window's vents (vents are joined, not compared).
fn merged_window(windows: Vec<Value>) -> Result<Value, MergeError> {
    let fabric = |w: &Value| {
        let mut w = without_sources(w);
        for key in ["width", "height", "passive_vents"] {
            w.as_object_mut().map(|m| m.remove(key));
        }
        w
    };
    if let Some(j) = windows
        .iter()
        .position(|w| fabric(w) != fabric(&windows[0]))
    {
        return Err(MergeError::Differ(
            0,
            j,
            window_differences(&fabric(&windows[0]), &fabric(&windows[j])),
        ));
    }
    let mut out = windows[0].clone();
    if windows.len() == 1 {
        return Ok(out);
    }
    let mut sizes = Vec::new();
    for (i, w) in windows.iter().enumerate() {
        let size = |key: &'static str| {
            w[key]
                .as_f64()
                .filter(|v| *v > 0.0)
                .ok_or(MergeError::NoSize(i, key))
        };
        sizes.push((size("width")?, size("height")?));
    }
    let width: f64 = sizes.iter().map(|(w, _)| w).sum();
    let area: f64 = sizes.iter().map(|(w, h)| w * h).sum();
    let vents: Vec<Value> = windows
        .iter()
        .flat_map(|w| w["passive_vents"].as_array().cloned().unwrap_or_default())
        .collect();
    out["width"] = json!(width);
    out["height"] = json!(area / width);
    if !vents.is_empty() {
        out["passive_vents"] = json!(vents);
    }
    Ok(out)
}

/// Whether a height is below the ground.
fn below_ground(height: &Value) -> bool {
    height.as_f64().is_some_and(|h| h < 0.0)
}

/// A stop (paths such as no building part found) that recorded no error in `errors`.
fn report_silent_stop(stopped: bool, errors: &mut Vec<ValidationError>) {
    if stopped && errors.is_empty() {
        errors.push(error("STOREYS", "/Zone".into(), STOPPED_UNSAID.into()));
    }
}

/// A conversion that stops before HEMIE's quadrants replace the drawn segments: the segments it
/// would replace leave the model, so no check (the schema's 36, the sky sum) names them beside the
/// real error. The conversion's errors already stop the run.
fn drop_drawn_segments(model: &mut Value) {
    if let Some(conditions) = model
        .get_mut("ExternalConditions")
        .and_then(Value::as_object_mut)
    {
        conditions.remove("shading_segments");
    }
}

const STOPPED_UNSAID: &str = "The existing building could not be built from the drawing: no building part has its storeys. Check that each floor sits over the floor below.";

fn convert_existing_building(
    model: &mut Value,
    csv: &Rows,
    schema: &Value,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
    building_parts: &mut Vec<BuildingPartElements>,
    derived: &mut Vec<crate::DerivedDefault>,
) -> Option<(Option<shading::HemieShading>, Provenance)> {
    let snapshot = model.clone();
    let mut ctx = Ctx::new(&snapshot, csv);
    systems::check_vents(&mut ctx);
    let converted = convert(&mut ctx, csv);
    *building_parts = std::mem::take(&mut ctx.building_parts);
    derived.append(&mut ctx.derived);
    for (row, fields) in &ctx.settings.missing {
        let needed_by = ctx.settings.needed_by.get(row).cloned().unwrap_or_default();
        // The row leads to the one element that needs the fields, else to the default.
        let path = match needed_by.keys().collect::<Vec<_>>().as_slice() {
            [only] => (*only).clone(),
            _ => format!("/Metadata/{row}"),
        };
        let names: Vec<&str> = needed_by.values().map(String::as_str).collect();
        ctx.errors.push(error(
            "SETTINGS",
            path,
            missing_setting_message(row, fields, &names),
        ));
    }
    notices.append(&mut ctx.notices);
    ctx.constructions
        .evidence
        .extend(systems::stated_values(&snapshot, csv));
    // Each stated value is entered only if documented: one notice per field, so each lands
    // there. Listed while the model still has errors too.
    for (path, label) in std::mem::take(&mut ctx.constructions.evidence) {
        notices.push(SchemaOmission {
            row_path: None,
            condition: None,
            code: TARGET_EVIDENCE.into(),
            path,
            message: format!("{label}. {}", evidence_instruction(&label)),
            label: Some(label),
        });
    }
    if !ctx.errors.is_empty() || converted.is_none() {
        // Before the checks below, which would hide a silent stop.
        report_silent_stop(converted.is_none(), &mut ctx.errors);
        errors.append(&mut ctx.errors);
        // The systems and the stated distant shading need no geometry: check them too, so that
        // one pass names everything the model lacks. What needs the geometry (a vent's place in
        // its host, the drawn shading) waits for it. The systems take their HEMIE form, so the
        // schema checks that form, not the full input this conversion replaces.
        systems::mechanical_ventilation(&snapshot, csv, schema, None, errors, notices);
        let heating = systems::heating_rows(model, csv);
        systems::service_areas(model, &heating, errors, notices, derived);
        systems::map_systems(model, schema, errors, notices, derived);
        if let Err(e) = shading::stated(&ctx.settings) {
            errors.push(*e);
        }
        drop_drawn_segments(model);
        return None;
    }
    let (mut geometry, ventilation) = converted.expect("checked");
    let mut provenance = Provenance::new();
    take_sources(&mut geometry, "/Zone", &mut provenance);
    for (node, row) in [
        ("/Zone/age_band", format!("/Metadata/{SETTING}age_band")),
        ("/Zone/region", "/Metadata/Postcode".into()),
    ] {
        provenance.insert(node.into(), row);
    }
    // A construction is its setting row's, or its one element's when it takes element values;
    // one shared by several elements with their own values names none.
    let from_elements = std::mem::take(&mut ctx.constructions.from_elements);
    for (key, construction) in geometry["constructions"].as_object().into_iter().flatten() {
        let source = match from_elements.get(key) {
            Some(elements) if elements.len() == 1 => elements.iter().next().cloned(),
            Some(_) => None,
            None => construction["construction_type"]
                .as_str()
                .map(|kind| format!("/Metadata/{SETTING}construction_{kind}")),
        };
        if let Some(source) = source {
            provenance.insert(
                format!("/Zone/constructions{}", json_pointer(&[key])),
                source,
            );
        }
    }
    // The ventilation keeps the full input's paths, which name their Global Settings rows.
    for node in ["/InfiltrationVentilation", "/InfiltrationVentilation/Leaks"] {
        provenance.insert(node.into(), node.into());
    }
    systems::mechanical_ventilation(&snapshot, csv, schema, Some(&mut geometry), errors, notices);
    // With no front door there are no sides to name, so the editor gets none to show or state.
    let sides = !ctx.no_front_door;
    let Some((segments, shading)) =
        shading::distant(&ctx.settings, &geometry, sides, errors, notices)
    else {
        // The systems are still mapped, as when the geometry fails.
        let heating = systems::heating_rows(model, csv);
        systems::service_areas(model, &heating, errors, notices, derived);
        systems::map_systems(model, schema, errors, notices, derived);
        drop_drawn_segments(model);
        return None;
    };
    model["ExternalConditions"]["shading_segments"] = segments;
    let layered: Vec<String> = std::mem::take(&mut ctx.constructions.layered)
        .into_iter()
        .collect();
    if !layered.is_empty() {
        notices.push(notice("/Zone/constructions", format!("These walls take their layers from their build-up, so HEM:EPC works out their U-value from the layers: {}.", layered.join("; "))));
    }
    let by_age_band = std::mem::take(&mut ctx.constructions.party_walls_by_age_band);
    if !by_age_band.is_empty() {
        notices.push(notice(
            "/Zone/constructions",
            format!(
                "These party walls state no cavity type, so HEM:EPC takes it from the age band: {}.",
                quoted(&by_age_band.iter().map(String::as_str).collect::<Vec<_>>())
            ),
        ));
    }
    model["Zone"] = geometry;
    model["InfiltrationVentilation"] = ventilation;
    // DESNZ-defined: with HEMIE Geometry, systems take their HEMIE form, which has no zone.
    let heating = systems::heating_rows(model, csv);
    systems::service_areas(model, &heating, errors, notices, derived);
    systems::map_systems(model, schema, errors, notices, derived);
    Some((sides.then_some(shading), provenance))
}

/// HEMIE puts a window's top `window_to_ceiling` (`engine_facts`) below its storey's ceiling and refuses a window
/// whose foot is then below the ground. This is HEMIE's own float arithmetic and test: a foot of
/// -2e-16 m fails.
fn window_foot_below_ground(ceiling: f64, wall_base: f64, height: f64) -> bool {
    (ceiling - defaults().window_to_ceiling - height) + wall_base < 0.0
}

/// The tallest window, to the mm, that HEMIE accepts, so a refusal never names a height it refuses.
fn tallest_window(ceiling: f64, wall_base: f64) -> f64 {
    let mut mm = ((ceiling - defaults().window_to_ceiling + wall_base) * 1000.0).round();
    while window_foot_below_ground(ceiling, wall_base, mm / 1000.0) {
        mm -= 1.0;
    }
    mm / 1000.0
}

/// HEM:EPC's range for a vent's height above the ventilation zone base (m): HEMIE refuses a
/// vent it places outside it (`hemie/models/vent.py`, `_mid_height_air_flow_path`; the EPC
/// wrapper's `Vent`). The core engine takes any height above 0.
const VENT_HEIGHT_RANGE: (f64, f64) = (1.0, 60.0);

/// A vent's height above the ventilation zone base, as HEMIE places it in its host: the host's
/// base, plus half or all of its height (times the sine of its pitch) for middle or top.
fn vent_height(position: &str, base: f64, height: f64, pitch: f64) -> f64 {
    let rise = height * pitch.to_radians().sin();
    match position {
        "bottom" => base,
        "top" => base + rise,
        _ => base + 0.5 * rise,
    }
}

/// method-note: epc-vent-height
/// HEM:EPC places each vent at the bottom, middle or top of its storey wall, window or door, and
/// the run fails when that is below 1 m or above 60 m over the ventilation zone base. This check
/// stops it before the run and names the vent, its height and the positions that fit. `base` is
/// the wall's base above the ventilation zone base; `ceiling` its storey's ceiling height (the
/// wall's height in HEMIE). A bay's walls are left out: the converter puts no vent in them.
fn vents_in_range(ctx: &mut Ctx, els: &[El], w: &HemieWall, base: f64, ceiling: f64) {
    // HEMIE's own default: a wall states its pitch only when it is not 90 degrees.
    let pitch = w.value.get("pitch").and_then(Value::as_f64).unwrap_or(90.0);
    let mut hosts = vec![(w.source.name.to_string(), w.value.clone(), base, ceiling)];
    for (key, is_window) in [("windows", true), ("doors", false)] {
        for o in w
            .value
            .get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let path = o[SOURCE].as_str().unwrap_or_default();
            let name = els
                .iter()
                .find(|e| e.path() == path)
                .map_or(path.to_string(), |e| e.name.to_string());
            let o = o.as_object().cloned().unwrap_or_default();
            let height = o.get("height").and_then(Value::as_f64);
            // HEMIE's: a window's top is `window_to_ceiling` under the ceiling (a window too tall
            // for that is refitted below, and a vent in it is at the wall's base or above); a
            // door stands on the wall's base and with no height takes the default door's.
            let (o_base, o_height) = if is_window {
                let Some(h) = height else { continue };
                let h = if window_foot_below_ground(ceiling, base, h) {
                    tallest_window(ceiling, base)
                } else {
                    h
                };
                ((ceiling - defaults().window_to_ceiling - h) + base, h)
            } else {
                (base, height.unwrap_or(defaults().door.height))
            };
            hosts.push((name, o, o_base, o_height));
        }
    }
    let (low, high) = VENT_HEIGHT_RANGE;
    let fits = |h: f64| (low..=high).contains(&h);
    for (host, value, base, height) in hosts {
        let mechanical = value
            .get("mechanical_vents")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .map(|(name, v)| {
                (
                    name.clone(),
                    json_pointer(&["Ventilation Systems", name]),
                    v["position"].as_str().unwrap_or("middle").to_string(),
                    true,
                )
            });
        // Passive vents state no position: HEMIE puts them at the middle.
        let passive = value
            .get("passive_vents")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|v| v[SOURCE].as_str())
            .map(|path| {
                let name = path.rsplit('/').next().unwrap_or(path).to_string();
                (name, path.to_string(), "middle".to_string(), false)
            });
        for (name, path, position, can_move) in mechanical.chain(passive).collect::<Vec<_>>() {
            let at = vent_height(&position, base, height, pitch);
            if fits(at) {
                continue;
            }
            let others: Vec<&str> = ["bottom", "middle", "top"]
                .into_iter()
                .filter(|p| *p != position && can_move && fits(vent_height(p, base, height, pitch)))
                .collect();
            let fix = match (at > high, can_move, others.as_slice()) {
                (true, ..) => "Check the ventilation zone base height in Global Settings > Site.".to_string(),
                // An air vent has no position: HEM:EPC always puts it at the middle.
                (false, false, _) => "HEM:EPC always puts an air vent at the middle of its wall or window, so it cannot take this one here. Move the air vent into a window or a higher wall.".to_string(),
                (false, true, []) => format!("Move '{name}' to a higher wall, window or door."),
                (false, true, list) => format!("Set Position in host to {}, or move '{name}' to a higher wall, window or door.", list.join(" or ")),
            };
            let row_type = ctx
                .settings
                .csv
                .get("Ventilation Systems")
                .into_iter()
                .flatten()
                .find(|row| row.get("Name").and_then(Value::as_str) == Some(name.as_str()))
                .and_then(|row| row.get("Type").and_then(Value::as_str));
            let noun = in_sentence(ventilation_label(row_type));
            ctx.errors.push(error("VENT", path, format!("HEM:EPC puts {noun} '{name}' at the {position} of '{host}', {at:.2} m above the ventilation zone base. HEM:EPC takes it only from {low} m to {high} m above that base. {fix}")));
        }
    }
}

fn convert(ctx: &mut Ctx, csv: &Rows) -> Option<(Value, Value)> {
    let cut = match parts::slopes_cut_at_rooms(csv) {
        Ok(cut) => cut,
        Err(two_roofs) => {
            ctx.errors.push(*two_roofs);
            return None;
        }
    };
    let drawn = elements(cut.as_ref().unwrap_or(csv));
    let bay_strips = bundles::walls_with_bay_strips(&drawn);
    let strips = bundles::walls_over_conservatories(&drawn);
    let is_strip = |w: &HemieWall| strips.iter().any(|s| std::ptr::eq(s, w.source));
    let els = bundles::rejoin_bay_spans(drawn);
    // A roof part the editor could not draw has no planes, so the converter cannot tell which
    // parts it was over (its outline is the editor's draw). While any roof part in the file is
    // not drawn, no part with no roof planes says it has no roof: the builder's one error
    // (E_ROOF_PART_NOT_DRAWN) names the fault, and the run stops on it.
    let roof_part_not_drawn = !crate::builder::undrawn_roof_parts(csv).is_empty();
    let left_out = bundles::left_out(ctx, &els);
    let (hosts, pieces, conservatory_floors, internal) = bundles::conservatory_hosts(ctx, &els);
    let els: Vec<El> = els
        .into_iter()
        .filter(|e| !left_out.contains(e.name) && !internal.contains(e.name))
        .collect();
    internal_walls_notice(ctx, &els);
    // The anchors of the roof parts the editor draws (their tags hold the parameters), wherever their
    // slopes went: a room reads the way it slopes from its roof's anchor (`room_in_roof`).
    let anchors: Vec<&El> = (els.iter())
        .filter(|e| {
            e.get("hemie_bundle")
                .is_some_and(|t| t["kind"] == "roof" && t["parameters"].is_object())
        })
        .collect();
    let model = ctx.model;
    let zone_name = model["Zone"]
        .as_object()
        .and_then(|zones| zones.keys().next().cloned())
        .unwrap_or_default();
    let zone = &model["Zone"][&zone_name];
    for (field, fix) in RETIRED_SETTINGS {
        if ctx.settings.raw(field).is_some() {
            ctx.errors.push(error(
                "SETTINGS",
                format!("/Metadata/{field}"),
                fix.to_string(),
            ));
        }
    }
    // method-note: epc-loft-roof-window
    // Ours: a roof window in a plain loft slope (the loft openings the builder leaves to HEMIE,
    // `builder::loft_roof_openings`) lights the loft, outside the heated rooms, and HEMIE's loft
    // roof takes no windows: it is left out with a notice.
    let left_to_hemie: BTreeSet<String> = {
        let reported: BTreeSet<String> = crate::builder::loft_roof_openings(csv, true)
            .into_iter()
            .map(|(path, _)| path)
            .collect();
        crate::builder::loft_roof_openings(csv, false)
            .into_iter()
            .map(|(path, _)| path)
            .filter(|path| !reported.contains(path))
            .collect()
    };
    let mut loft_windows = Vec::new();
    for window in els.iter().filter(|e| left_to_hemie.contains(&e.path())) {
        let Some(slope) = window.host().and_then(|h| els.iter().find(|e| e.name == h)) else {
            continue;
        };
        ctx.notices.push(notice(&window.path(), format!("Vulcan leaves '{}' out of HEM:EPC: it is in the loft roof '{}', outside the heated rooms. If the loft is a heated room, draw the loft as a room in the roof.", window.name, slope.name)));
        loft_windows.push(window.name.to_string());
    }
    let age_band = ctx.settings.text("age_band", "A to M");
    let region = region(ctx);

    // Line walls and the elements HEMIE geometry cannot hold yet.
    let bays = bundles::bays(ctx, &els);
    let mut walls: Vec<(&El, Kind)> = pieces
        .iter()
        .map(|(p, _)| (p, wall_kind(p).expect("host wall")))
        .collect();
    let mut vault_gables: Vec<&El> = Vec::new();
    // A bay roof's wall to the loft: not a storey wall; HEM:EPC leaves it out (method-note: epc-bay-approximations).
    let mut bay_roof_walls: Vec<&El> = Vec::new();
    // A heated roof's wall above a lower slope (`is_roof_step_wall`): HEMIE has no wall there (below).
    let mut step_walls: Vec<&El> = Vec::new();
    let uses = RoofUses::read(els.iter(), els.iter().filter(|e| is_plane(e)));
    // An offset that is not a number stops the run by its own message, below.
    if let Ok(offset) = crate::builder::global_orientation_offset(csv) {
        uses.faults(ctx, &els, offset);
    }
    for e in &els {
        // A conservatory across the whole of its host wall leaves none of the wall beside it.
        let none_left = bundles::is_split_host(e) && e.length() <= GEOMETRY.outline_tol_m;
        if bundles::is_bay_wall(e) || hosts.contains(e.name) || none_left {
            continue;
        }
        if bundles::is_roof_step_wall(e) || uses.is_step(e) {
            step_walls.push(e);
            continue;
        }
        if bundles::is_part_roof_wall(e) {
            bay_roof_walls.push(e);
            continue;
        }
        if vault_gable(e, &els) || uses.is_vault_wall(e) {
            let area = (e.num("area").unwrap_or_default() * 10.0).round() / 10.0;
            ctx.notices.push(notice(&e.path(), format!("'{}' is a gable under a vaulted ceiling ({area} m²). HEM:EPC takes the vaulted ceiling as a loft roof over the storey, so its heat loss is not counted.", e.name)));
            vault_gables.push(e);
            continue;
        }
        if let Some(kind) = wall_kind(e) {
            // The editor refuses the same pitches on the same walls (`existingWallPitch.ts`); the
            // table `tests/fixtures/wall_pitch_rule.json` holds both to which walls reach here.
            // HEMIE walls take any pitch from 0° to 180°, but the EPC wrapper takes a wall only
            // over 60° (a party wall up to 120°; `wall_pitch`), and 180° is a floor. The wall still
            // closes its storey outline.
            #[cfg(test)]
            tests::PITCH_CHECKED.with(|seen| seen.borrow_mut().push(e.name.to_string()));
            if e.num("pitch").is_some_and(|p| !wall_pitch(kind, p)) {
                ctx.errors.push(error("WALLS", format!("{}/pitch", e.path()), format!("'{}' has pitch {}°. HEM:EPC takes {}. Correct its pitch, or draw a roof or a floor for a flatter surface.", e.name, e.num("pitch").unwrap_or_default(), wall_pitch_range(kind))));
            }
            if wall_in_wall(e, &els).is_some() {
                // The builder's error for every target names it (`walls_in_walls`).
            } else if e.text("parent_element").is_some() && bundles::tag(e).is_none() {
                ctx.errors.push(error("WALLS", e.path(), format!("'{}' is a wall inside another element, which Vulcan does not convert for HEM:EPC. Draw '{0}' as a wall of the storey outline.", e.name)));
            } else {
                walls.push((e, kind));
            }
        }
    }
    if walls.is_empty() {
        // No walls is no rooms: the new build's code, which the editor answers with the wall tool.
        ctx.errors.push(ValidationError {
            code: "E_EPC_NO_ZONE".into(),
            ..error(
                "",
                "/Zone".into(),
                "The model has no walls. Draw the dwelling's walls on the plan.".into(),
            )
        });
        return None;
    }
    // A basement drawn as a floor: its walls are not storey walls; the floor above is storey 0.
    let Ok(basement) = parts::basement_storey(ctx, &els, &walls) else {
        return None;
    };
    if let Some(b) = &basement {
        walls.retain(|(w, _)| w.level != b.level);
    }
    let planes: Vec<&El> = els.iter().filter(|e| is_plane(e)).collect();
    // method-note: epc-vaulted-ceiling, epc-room-in-roof-walls, epc-part-roof-step-wall.
    // HEMIE takes a vaulted ceiling as a loft roof over the storey, and a room in the roof with
    // gables at its ends and knee walls at its sides; a bay or conservatory takes walls on its
    // footprint edges only (HEMIE 0.18.1 building_part.py:387-401, roof.py:1570-1594). None has a
    // wall where a slope stands above a lower slope (question E156). The wall is left out, with a
    // notice at the roof's Use choice, where the assessor chose it, or at the wall where there is none.
    for e in &step_walls {
        let area = (e.num("area").unwrap_or_default() * 10.0).round() / 10.0;
        let mut at = use_choice(&planes, e).unwrap_or_else(|| e.path());
        // A bay's or conservatory's roof: the part is named by its kind, and its roof shows no Use.
        let under = if let Some(kind) = bundles::roof_part_kind(&els, e) {
            at = e.path();
            format!("HEM:EPC takes the walls of a {kind} on its outline only")
        } else if vaulted_member(e, els.iter()) {
            "HEM:EPC takes the vaulted ceiling as a loft roof over the storey".into()
        } else {
            "HEM:EPC takes a room in the roof with walls at its ends and sides only".into()
        };
        ctx.notices.push(notice(&at, format!("'{}' is the outside wall above a lower slope of the roof ({area} m²). {under}, so its heat loss is not counted.", e.name)));
    }
    let levels: BTreeSet<i64> = walls.iter().map(|(w, _)| w.level).collect();
    // The lowest storey: the floor over the basement, else the lowest floor with walls. A flat may be
    // drawn on its own floor with nothing below; HEMIE takes the dwelling's height from the storey
    // of dwelling or zone base height, never from the canvas floor (ours).
    let first = basement
        .as_ref()
        .map_or_else(|| *levels.iter().next().expect("walls"), |b| b.level + 1);
    // The lowest storey is F0 at the lowest (`parts::basement_storey`): a basement is the floor
    // under it, and HEM:EPC takes no storey under F0.
    if first < -1 {
        let names: Vec<&str> = walls
            .iter()
            .filter(|(w, _)| w.level == first)
            .map(|(w, _)| w.name)
            .collect();
        ctx.errors.push(error("STOREYS", walls.iter().find(|(w, _)| w.level == first).expect("walls").0.path(), format!("Walls {} are on {}, under F0. HEM:EPC takes no floor under F0. Move the walls up to F0 or above.", quoted(&names), floor_label(first))));
        return None;
    }
    // DESNZ-defined: the base height, or else HEMIE's estimate from the base storey. The
    // estimate is given as the height because the pinned Orchestrator drops a Geometry's
    // base_storey_of_dwelling before HEMIE reads it (method-note: epc-flat-vent-base-height; if the
    // Orchestrator keeps it, send the base storey instead).
    let mut zone_base = Some(&model["InfiltrationVentilation"]["ventilation_zone_base_height"])
        .filter(|v| !v.is_null())
        .cloned()
        .or_else(|| Some(json!(base_storey(model)? as f64 * defaults().storey_below)));
    // A height below the ground becomes the lowest one at or above it that the walls of the lowest
    // storey stand at: the drawing's automatic one is a basement floor's, and HEM:EPC takes no wall
    // below the ground (the EPC wrapper's `base_height` is 0 or more).
    if let Some(base) = walls
        .iter()
        .filter(|(w, _)| w.level == first)
        .filter_map(|(w, _)| w.num("base_height"))
        .filter(|base| *base >= 0.0)
        .reduce(f64::min)
    {
        let below = zone_base.as_ref().is_some_and(below_ground);
        ctx.derived.push(crate::DerivedDefault {
            path: "/InfiltrationVentilation".into(),
            field: "ventilation_zone_base_height".into(),
            value: json!(base),
            from: Some(format!("from the walls of {}", floor_label(first))),
            stated: !below,
        });
        if below {
            zone_base = Some(json!(base));
        }
    }
    let top_level = *levels.iter().next_back().expect("walls");
    for (w, kind) in &walls {
        if w.level == top_level && *kind == Kind::External && !w.has_profile() {
            ctx.need(w, "height")?;
        }
    }
    // A room in the roof sits on a storey: on the lowest floor (a flat drawn on its own floor) it
    // is entered as a storey, with a notice (ours).
    let rooms = roof_rooms(&walls, &planes, first);
    if rooms.iter().any(|r| r.level == first) {
        ctx.notices.push(notice("/Zone", format!("{f} has heated roof slopes like a room in the roof, but no storey is drawn under it. Vulcan enters {f} as a storey, not as a room in the roof.", f = floor_label(first))));
    }
    let rooms: Vec<RoofRoom> = rooms.into_iter().filter(|r| r.level > first).collect();
    // A room's walls are not a storey's.
    let in_a_room = |w: &El| {
        rooms
            .iter()
            .any(|r| r.walls.iter().any(|x| std::ptr::eq(*x, w)))
    };
    let storey_levels: Vec<i64> = levels
        .iter()
        .copied()
        .filter(|l| walls.iter().any(|(w, _)| w.level == *l && !in_a_room(w)))
        .collect();
    let on_level = |level: i64| -> Vec<&El> {
        walls
            .iter()
            .filter(|(w, _)| w.level == level && !in_a_room(w))
            .map(|(w, _)| *w)
            .collect()
    };

    // One outline per storey, indexed from the lowest storey; a floor with no walls between
    // floors with walls has none. Ours, following DESNZ's model: where a floor is not over the
    // floor below (overhanging, drawn beside it, or over a floor with no walls), that area is its
    // own building part, with its own base height and floor.
    let top_storey = *storey_levels.last().expect("walls");
    let mut rings: Vec<Vec<P>> = Vec::new();
    for level in first..=top_storey {
        if !storey_levels.contains(&level) {
            rings.push(Vec::new());
            continue;
        }
        let mut ring = match ring_of_walls(&on_level(level)) {
            Ok(ring) => ring,
            Err((message, wall)) => {
                ctx.errors.push(match hand_drawn_room(&on_level(level), &planes) {
                    Some(room) => error("STOREYS", room[0].path(), format!("{} on {} have sloped tops under heated roof slopes, beside the storey walls of {}: they are a room in the roof drawn by hand over part of {}. Draw that room in the roof on {} as a roof part, and set Use to Room in roof.", quoted(&room.iter().map(|w| w.name).collect::<Vec<_>>()), floor_label(level), floor_label(level), floor_label(level - 1), floor_label(level - 1))),
                    None => error("STOREYS", wall, format!("{}: {message}", floor_label(level))),
                });
                return None;
            }
        };
        if let Some(lower) = rings.iter().rev().find(|r| !r.is_empty()) {
            snap_onto(&mut ring, lower);
            ring = parts::with_corners_of(&ring, lower);
        }
        rings.push(ring);
    }
    for room in &rooms {
        // The top floor's room is over the top storey; a roof part's room is over the storey its
        // roof part covers.
        let under = if room.top_floor {
            rings.last()
        } else {
            usize::try_from(room.level - 1 - first)
                .ok()
                .and_then(|k| rings.get(k))
        };
        let level = room.level;
        if let Some(w) = room
            .walls
            .iter()
            .find(|w| under.is_none_or(|top| !w.pts.iter().all(|p| inside_or_on(*p, top))))
        {
            ctx.errors.push(error("STOREYS", w.path(), format!("{room} (the room in the roof) is not over {}: '{}' lies more than {tol} m outside it. Move {room} over the floor below.", floor_label(level - 1), w.name, room = floor_label(level), tol = GEOMETRY.outline_tol_m)));
            return None;
        }
    }

    if bundles::box_in_roof(
        ctx,
        &rings,
        &on_level(*storey_levels.last().expect("storeys")),
        &planes,
    ) {
        return None;
    }

    // Building parts: one per run of storeys over a plan cell, so each has one roof (ours); runs
    // with floors missing between them are parts stacked on one another, which HEMIE takes 0.25 m
    // apart or more. Derived from the model: a conservatory is its own building part, even on a
    // bungalow.
    let arrangement: Vec<Vec<P>> = rings
        .iter()
        .chain(conservatory_floors.iter().map(|(_, f)| f))
        .cloned()
        .collect();
    let cells = match faces(&arrangement) {
        Ok(cells) => cells,
        Err(message) => {
            ctx.errors.push(error("STOREYS", "/Zone".into(), message));
            return None;
        }
    };
    let mut parts: Vec<Part> = Vec::new();
    let (joined, kept) = parts::join_thin_cells(&cells);
    // The storeys and conservatory floors whose outline edges bound a strip left as drawn.
    let outlines: Vec<(String, &Vec<P>)> = rings
        .iter()
        .enumerate()
        .map(|(k, r)| (floor_label(k as i64 + first), r))
        .chain(
            conservatory_floors
                .iter()
                .map(|(name, f)| (format!("conservatory '{name}'"), f)),
        )
        .collect();
    for group in &kept {
        let names = parts::strip_names(&cells, group, &outlines);
        let at = interior_point(&cells[group[0]]);
        ctx.errors.push(error(
            "STOREYS",
            "/Zone".into(),
            parts::narrow_strip(at, &names),
        ));
    }
    if !kept.is_empty() {
        return None;
    }
    // A plan cell over runs of floors with floors missing between them gives a part per run;
    // each run above the first is its own column, so it takes no roof of the run below.
    let mut stacked = cells.len();
    for (poly, column) in joined {
        let p = interior_point(&cells[column]);
        for (k, (bottom, top)) in parts::column(p, &rings).into_iter().enumerate() {
            parts.push(Part {
                poly: poly.clone(),
                bottom,
                top,
                storeys: Vec::new(),
                heights: Vec::new(),
                ceilings: Vec::new(),
                floor_over: Vec::new(),
                under_room: Vec::new(),
                stepped: Vec::new(),
                column: if k == 0 { column } else { stacked },
                beside_room: false,
                over_gap: k > 0,
                drawn_base: None,
            });
            stacked += usize::from(k > 0);
        }
    }
    if parts.is_empty() {
        return None;
    }
    // Each room in the roof: its footprint and the storey under it. A room off the top floor has
    // a part of that storey under most of its walls' area.
    let mut room_at: Vec<parts::RoomAt> = Vec::new();
    for room in &rooms {
        let top = if room.top_floor {
            rings.len() - 1
        } else {
            (room.level - 1 - first) as usize
        };
        // A room on its own plan covers its outline, with the storey walls that close it.
        let footprint = room
            .outline
            .clone()
            .unwrap_or_else(|| parts::room_footprint(&planes, room));
        // A room off the top floor is over the part every later step takes as its own (`part_under`),
        // and that part is under most of storey `top` under its walls (the convex hull of their
        // ends): its footprint takes its roof planes too, which can reach over a part its walls are
        // not on.
        let walls = convex_hull(
            &room
                .walls
                .iter()
                .flat_map(|w| w.pts.clone())
                .collect::<Vec<_>>(),
        );
        // The parts of storey `top` under that hull (a part stands on every storey from its bottom
        // to its top). A hull of no area (one wall) is over its part.
        let on_top = |p: &&Part| p.bottom <= top && top <= p.top;
        let under_walls: f64 = (parts.iter().filter(on_top))
            .map(|p| parts::overlap(&walls, &p.poly))
            .sum();
        let most = |i: usize| {
            signed_area(&walls).abs() <= parts::FLOOR_OVERLAP
                || parts::overlap(&walls, &parts[i].poly) > under_walls / 2.0
        };
        if !room.top_floor && !parts::part_under(&parts, &footprint, top).is_some_and(most) {
            no_room_part(ctx, room, top as i64 + first);
            return None;
        }
        let voids = parts::voids_beside(&planes, room);
        room_at.push(parts::RoomAt {
            footprint,
            voids,
            top,
        });
    }
    // Derived from the model: each room's floor, where its knee walls and gables stand.
    let room_floors: Vec<Option<f64>> = rooms
        .iter()
        .map(|room| {
            room.walls
                .iter()
                .filter_map(|w| w.num("base_height"))
                .reduce(f64::min)
        })
        .collect();
    // The roofs that can split a part: roof planes and party ceilings that are no bay's or
    // conservatory's, each with whether it is the room in the roof's.
    let party_ceilings: Vec<&El> = els.iter().filter(|e| parts::is_party_ceiling(e)).collect();
    let split_roofs: Vec<(&El, bool)> = planes
        .iter()
        .chain(&party_ceilings)
        .copied()
        .filter(|p| bundles::own_roof(&bays, p))
        .map(|p| {
            let in_room = rooms
                .iter()
                .zip(&room_at)
                .any(|(r, at)| p.level >= r.level && parts::in_room(p, r, &at.footprint));
            (p, in_room)
        })
        .collect();
    let storey_walls: Vec<(&El, Kind)> = walls
        .iter()
        .copied()
        .filter(|(w, _)| !in_a_room(w))
        .collect();
    let (mut parts, room_outline) = parts::split(
        &els,
        &storey_walls,
        parts,
        first,
        basement.as_ref(),
        &room_at,
        &split_roofs,
    );
    // Whether each room has loft beside it, over its own part, or stands on its own plan: a storey wall is
    // then under the room or not (`parts::under_room`).
    let room_loft: Vec<bool> = rooms
        .iter()
        .zip(&room_at)
        .map(|(room, parts::RoomAt { footprint, top, .. })| {
            let beside = |e: &El, own: bool| {
                let part = parts::part_under(&parts, footprint, *top).map(|i| &parts[i]);
                !own && e.flag("is_unheated_pitched_roof")
                    && part.is_some_and(|p| inside(inner_point(&e.pts), &p.poly))
            };
            room.outline.is_some() || split_roofs.iter().any(|(e, own)| beside(e, *own))
        })
        .collect();
    // The column each room stands on, after the split: a room off the top floor is over the
    // parts of its own column only.
    let room_column: Vec<Option<usize>> = room_at
        .iter()
        .map(|parts::RoomAt { footprint, top, .. }| {
            parts::part_under(&parts, footprint, *top).map(|i| parts[i].column)
        })
        .collect();
    // The room over storey `s` of part `pi`, if any: the top floor's room over every part of the
    // top storey, any other over its own column (`top_floor`).
    let room_over = |parts: &[Part], pi: usize, s: usize| -> Option<usize> {
        (0..rooms.len()).find(|&k| {
            room_at[k].top == s
                && parts[pi].top == s
                && (rooms[k].top_floor || room_column[k] == Some(parts[pi].column))
        })
    };
    // ours: parts in order of storeys, then footprint. DESNZ-defined: the part with the front
    // door is the reference part, and its ground storey's footprint starts with the front-door
    // wall. With no front door, both are found by place (below).
    parts.sort_by(|a, b| {
        b.top
            .cmp(&a.top)
            .then(signed_area(&b.poly).total_cmp(&signed_area(&a.poly)))
    });
    let doors: Vec<&El> = els
        .iter()
        .filter(|e| e.ty == "BuildingElementOpaque" && e.flag("is_external_door"))
        .collect();
    // A missing front door is an error, but the conversion continues so that one pass names
    // everything the model lacks.
    let front = front_door(ctx, &doors);
    let front_wall = front.and_then(|front| {
        let wall = walls
            .iter()
            .map(|(w, _)| *w)
            .find(|w| front.host() == Some(w.name) && w.level == first);
        if wall.is_none() {
            ctx.errors.push(error("FRONT_DOOR", format!("{}/parent_element", front.path()), format!("Front door '{}' is not in a wall of {}. The reference building part's lowest storey starts with the front-door wall. Link the door to its wall.", front.name, floor_label(first))));
        }
        wall
    });
    // The reference part is on the lowest floor: its lowest storey holds the front door.
    if let Some(front) = front {
        let reference = (0..parts.len())
            .filter(|&i| parts[i].bottom == 0)
            .min_by(|&i, &j| {
                boundary_dist(front.plan_mid(), &parts[i].poly)
                    .total_cmp(&boundary_dist(front.plan_mid(), &parts[j].poly))
            })
            .expect("parts");
        let reference = parts.remove(reference);
        parts.insert(0, reference);
    } else if ctx.no_front_door {
        // Ours: the reference part is on the lowest floor. Parts alike in storeys and area (to
        // 1 cm², as the order of the corners moves an area by a rounding) go west first, then
        // south, so that the order of the file's rows decides nothing.
        let area = |p: &Part| (signed_area(&p.poly) * 1e4).round();
        parts.sort_by(|a, b| {
            (a.bottom != 0)
                .cmp(&(b.bottom != 0))
                .then(b.top.cmp(&a.top))
                .then(area(b).total_cmp(&area(a)))
                .then_with(|| by_place(westmost(&a.poly), westmost(&b.poly)))
        });
    }

    let conservatory_names = bundles::conservatories(ctx, &els, &parts);
    // Each part's floors and the floor it takes, found once: they name it here and are its floor.
    let part_floors: Vec<_> = parts
        .iter()
        .map(|part| {
            let level = part.bottom as i64 + first;
            parts::part_floors(&els, part.bottom, level, &part.poly, basement.as_ref())
        })
        .collect();
    let floor_names: Vec<Option<&str>> = part_floors
        .iter()
        .map(|(_, taken)| taken.map(|e| e.name))
        .collect();
    let names = part_names(&conservatory_names, &floor_names);
    let conservatory: Vec<bool> = conservatory_names.iter().map(Option::is_some).collect();

    // Storey outlines and their walls.
    let mut hemie_walls: Vec<HemieWall> = Vec::new();
    let mut used: BTreeSet<&str> = BTreeSet::new();
    let mut low: Vec<&El> = Vec::new();
    for pi in 0..parts.len() {
        let bottom = parts[pi].bottom;
        for s in bottom..=parts[pi].top {
            let level = s as i64 + first;
            let level_walls = on_level(level);
            // The wall over a conservatory is the home's, on the edge it shares with the conservatory.
            let over = strips
                .iter()
                .filter(|w| w.level == level && !conservatory[pi]);
            let edge_walls: Vec<&El> = level_walls.iter().copied().chain(over).collect();
            let (mut ring, mut carried) =
                merge_edges(with_wall_ends(&parts[pi].poly, &edge_walls), &edge_walls);
            if let (0, true, Some(front), Some(front_wall)) = (pi, s == bottom, front, front_wall) {
                let m = front.plan_mid();
                let Some(first) = (0..ring.len())
                    .filter(|&i| carried[i].is_some_and(|w| w.name == front_wall.name))
                    .min_by(|&i, &j| {
                        seg_dist(m, ring[i], ring[(i + 1) % ring.len()]).total_cmp(&seg_dist(
                            m,
                            ring[j],
                            ring[(j + 1) % ring.len()],
                        ))
                    })
                else {
                    ctx.errors.push(error("FRONT_DOOR", format!("{}/parent_element", front.path()), format!("Front door '{}' is not on the outline of its building part's lowest storey. Link the front door to an outside wall of {}.", front.name, floor_label(first))));
                    return None;
                };
                ring.rotate_left(first);
                carried.rotate_left(first);
            } else if pi == 0 && s == bottom && ctx.no_front_door {
                // Ours: HEMIE needs a first wall only, for the bearing the others and the four
                // shading sides turn from. It runs the way most of the outside wall does, so that
                // the sides are the plan's own; of those, it starts furthest west, then south.
                let along = |i: usize| outside_along(ring[i], ring[(i + 1) % ring.len()], &walls);
                let first = (0..ring.len())
                    .filter(|&i| carried[i].is_some())
                    .min_by(|&i, &j| {
                        (along(j).total_cmp(&along(i))).then_with(|| by_place(ring[i], ring[j]))
                    });
                ring.rotate_left(first.unwrap_or(0));
                carried.rotate_left(first.unwrap_or(0));
            }
            let mut lengths = 0.0;
            let mut height_sum = 0.0;
            let mut under_length = 0.0;
            let (mut stepped_low, mut stepped_high) = (0.0, 0.0);
            let mut heights: BTreeMap<String, BTreeSet<&str>> = BTreeMap::new();
            let mut wall_bases: Vec<Option<f64>> = Vec::new();
            // The storey under the room in the roof: the room's floor zone is over the walls it
            // is over only, not those under the loft beside it.
            let room = room_over(&parts, pi, s);
            let room_footprint = room.map(|k| &room_at[k].footprint);
            let room_floor = room.and_then(|k| room_floors[k]);
            // The storey's base, for a wall that states none (a party wall may not).
            let storey_base = level_walls
                .iter()
                .filter_map(|w| w.num("base_height"))
                .reduce(f64::min);
            for (i, ((a, b), wall)) in edges(&ring).zip(&carried).enumerate() {
                match wall {
                    // Its height and base are its own, not the storey's: `strip_length` gives its area.
                    Some(w) if strips.iter().any(|s| std::ptr::eq(s, *w)) => {
                        hemie_walls.push(HemieWall {
                            part: pi,
                            level,
                            storey_index: s - bottom,
                            a,
                            b,
                            source: w,
                            value: wall_value(w, s - bottom, i),
                            #[cfg(test)]
                            under_room: false,
                        });
                    }
                    Some(w) => {
                        used.insert(w.name);
                        wall_bases.push(w.num("base_height"));
                        let under_room = room.is_none_or(|k| {
                            !room_loft[k] || parts::under_room(w, &ring, &room_at[k])
                        });
                        // A conservatory wall runs to its eaves; a gable above them is the
                        // roof's. Other walls keep their stated height.
                        let h = if bundles::tag(w).is_some() {
                            ctx.eaves(w)
                        } else {
                            ctx.need(w, "height").map(|h| vertical(w, h))
                        };
                        let Some(h) = h else {
                            continue;
                        };
                        if h <= storey_gap() && !low.iter().any(|x: &&El| x.name == w.name) {
                            low.push(w);
                        }
                        // A top Vulcan stepped up a floor zone where a storey or the room in the
                        // roof is over part of the wall (`floorZoneWallShape`): this piece of it
                        // stands at its top's mean height over the piece, the floor zone over the
                        // share of the piece under what is above.
                        let stepped = w.is_floor_stepped();
                        let (h, raised) = if stepped {
                            let Some(step) = floor_zone_step(w, a, b) else {
                                ctx.errors.push(error("WALLS", w.path(), format!("'{}' has a stepped top with a point that has no height. Open the model in Vulcan and save the model again: Vulcan draws the step again.", w.name)));
                                continue;
                            };
                            step
                        } else {
                            (h, 0.0)
                        };
                        lengths += dist(a, b);
                        height_sum += h * dist(a, b);
                        // The floor zone is under the room's floor: a wall whose top stops
                        // below it (a lower extension under the room's roof) has none.
                        let meets_floor = match (
                            room_footprint,
                            room_floor,
                            w.num("base_height").or(storey_base),
                        ) {
                            // No room over this storey: the floor zone rule is the parts' own.
                            (None, ..) => true,
                            (Some(_), Some(floor), Some(base)) => base + h >= floor - FLOOR_MEETS,
                            (Some(_), None, _) => {
                                ctx.errors.push(error("WALLS", room.map_or_else(|| w.path(), |k| rooms[k].walls[0].path()), "The knee walls and gables of the room in the roof state no base height, so Vulcan cannot tell which walls below reach the room's floor. Open the model in Vulcan and save the model again: Vulcan draws the room again.".to_string()));
                                continue;
                            }
                            (Some(_), Some(_), None) => {
                                ctx.errors.push(error("WALLS", format!("{}/base_height", w.path()), format!("No wall of {} states a base height, so Vulcan cannot tell whether '{}' reaches the floor of the room in the roof. Give the walls of {} a base height.", floor_label(level), w.name, floor_label(level))));
                                continue;
                            }
                        };
                        let zoned = under_room && !stepped && meets_floor && !parts[pi].beside_room;
                        if zoned {
                            under_length += dist(a, b);
                        }
                        under_length += raised * dist(a, b);
                        if stepped {
                            stepped_low += (1.0 - raised) * dist(a, b);
                            stepped_high += raised * dist(a, b);
                        }
                        // Under the room, walls a floor zone apart stand at one ceiling height.
                        // Elsewhere a stepped piece compares as the storey's other walls stand:
                        // with the floor zone under a storey of its part, without it on the top.
                        let h = if stepped && room_footprint.is_none() {
                            parts::round_ceiling(if s < parts[pi].top {
                                h + storey_gap() * (1.0 - raised)
                            } else {
                                h - storey_gap() * raised
                            })
                        } else {
                            h
                        };
                        let ceiling = if room_footprint.is_some() && (zoned || stepped) {
                            parts::round_ceiling(
                                h - storey_gap() * if stepped { raised } else { 1.0 },
                            )
                        } else {
                            h
                        };
                        heights
                            .entry(format!("{ceiling}"))
                            .or_default()
                            .insert(w.name);
                        hemie_walls.push(HemieWall {
                            part: pi,
                            level,
                            storey_index: s - bottom,
                            a,
                            b,
                            source: w,
                            value: wall_value(w, s - bottom, i),
                            #[cfg(test)]
                            under_room,
                        });
                    }
                    None => {
                        // An edge with no wall is shared with a part that has a storey there.
                        let shared = parts.iter().enumerate().any(|(pj, other)| {
                            pj != pi
                                && (other.bottom..=other.top).contains(&s)
                                && boundary_dist(mid(a, b), &other.poly) <= GEOMETRY.outline_tol_m
                        });
                        if !shared {
                            ctx.errors.push(error("STOREYS", "/Zone".into(), format!("{} has no wall within {tol} m of its outline between ({:.2}, {:.2}) and ({:.2}, {:.2}). Draw the wall there.", floor_label(level), a[0], a[1], b[0], b[1], tol = GEOMETRY.outline_tol_m)));
                        }
                    }
                }
            }
            if carried.iter().all(Option::is_none) {
                // On the part's walls below that storey.
                let below = hemie_walls
                    .iter()
                    .rev()
                    .find(|w| w.part == pi)
                    .map_or_else(|| "/Zone".into(), |w| w.source.path());
                ctx.errors.push(error("STOREYS", below, format!("Building part '{}' has no walls on {}: {} does not sit on the floor below. HEM:EPC needs each storey stacked on the one below. Draw the walls of '{}' on {}, under {}.", names[pi], floor_label(level), floor_label(level + 1), names[pi], floor_label(level), floor_label(level + 1))));
                continue;
            }
            if lengths == 0.0 {
                continue; // each wall's missing height is already an error
            }
            // ours: one ceiling height per storey, the length-weighted mean of its walls.
            let storey_height = height_sum / lengths;
            if heights.len() > 1 {
                let groups: Vec<String> = heights
                    .iter()
                    .enumerate()
                    .map(|(i, (h, walls))| {
                        let names = quoted(&walls.iter().copied().collect::<Vec<_>>());
                        let label = if walls.len() == 1 { "wall" } else { "walls" };
                        if i == 0 {
                            format!("{label} {names} are {h} m high")
                        } else {
                            format!("{label} {names} {h} m")
                        }
                    })
                    .collect();
                // Under the room in the roof, a part's own floor splits it off only beside the room.
                let holds_room = room_at.iter().any(|parts::RoomAt { footprint, top, .. }| {
                    parts::part_under(&parts, footprint, *top) == Some(pi)
                });
                let room = if holds_room {
                    " The floor of a part beside the room in the roof must not reach under the room."
                } else {
                    ""
                };
                let wall = hemie_walls
                    .iter()
                    .rev()
                    .find(|w| w.part == pi && w.level == level)
                    .map_or_else(|| "/Zone".into(), |w| w.source.path());
                ctx.notices.push(notice(&wall, format!("Building part '{}', {}: {}. HEM:EPC takes one ceiling height per storey of a building part, so it uses their length-weighted mean, {storey_height:.3} m. If these walls belong to parts of different heights, draw each part's own floor (as the Room tool does) so that each is a building part, and split a wall that runs along both.{room}", names[pi], floor_label(level), groups.join(" and "))));
            }
            if s == bottom {
                parts[pi].drawn_base = parts::drawn_base(&wall_bases);
            }
            parts[pi].heights.push(storey_height);
            parts[pi].under_room.push(under_length / lengths);
            parts[pi]
                .stepped
                .push((stepped_low / lengths, stepped_high / lengths));
            parts[pi].storeys.push(ring);
        }
    }
    for w in low {
        ctx.errors.push(error("WALLS", format!("{}/height", w.path()), format!("'{}' has height {} m. HEM:EPC takes a storey's ceiling height from its walls, which run from the floor to the floor or roof above. Make the wall higher than {} m.", w.name, w.num("height").unwrap_or_default(), storey_gap())));
    }
    for (w, _) in &walls {
        if !in_a_room(w) && !used.contains(w.name) {
            ctx.errors.push(error("WALLS", w.path(), format!("'{}' is more than {tol} m from the outline of {}. Existing-building walls are edges of the storey outline. Delete the wall, or join the wall to the outline.", w.name, floor_label(w.level), tol = GEOMETRY.outline_tol_m)));
        }
    }
    // Stop only where a part lacks a storey, or every wall of its lowest one; other errors so far
    // leave the parts whole, so the floors and roofs are still checked and one pass names
    // everything the model lacks.
    if parts.iter().enumerate().any(|(i, p)| {
        let mut lowest = hemie_walls
            .iter()
            .filter(|w| w.part == i && w.storey_index == 0);
        p.storeys.len() != p.top - p.bottom + 1 || lowest.next().is_none()
    }) {
        return None;
    }

    join_corners(&mut parts);

    // Roofs per part.
    let dormers: Vec<&El> = els.iter().filter(|e| e.bundle().is_some()).collect();
    let mut roofs: Vec<Vec<&El>> = vec![Vec::new(); parts.len()];
    let conservatory_ids = bundles::conservatory_ids(&els, &parts);
    let mut missing: Vec<(&str, bool, &El)> = Vec::new();
    for plane in planes.iter().chain(&party_ceilings) {
        let c = inner_point(&plane.pts);
        let part = match bundles::roof_owner(&ctx.errors, &els, &bays, &conservatory_ids, plane) {
            Some(bundles::RoofOwner::Part(i)) => Some(i),
            Some(bundles::RoofOwner::Bay | bundles::RoofOwner::Gone) => continue,
            Some(bundles::RoofOwner::Missing { part, drawn }) => {
                missing.push((part, drawn, plane));
                continue;
            }
            // Parts stacked in one plan cell: the one whose top storey the roof is drawn over.
            None => (0..parts.len())
                .filter(|&i| inside(c, &parts[i].poly))
                .min_by_key(|&i| parts[i].top as i64 + first + 1 != plane.level),
        };
        let part = part.or_else(|| {
            (0..parts.len())
                .filter(|&i| boundary_dist(c, &parts[i].poly) <= EAVES)
                .min_by(|&i, &j| {
                    boundary_dist(c, &parts[i].poly).total_cmp(&boundary_dist(c, &parts[j].poly))
                })
        });
        match part {
            Some(i) => roofs[i].push(plane),
            None => ctx.errors.push(error("ROOF",
                plane.path(),
                format!(
                    "Roof '{}' covers no storey and is more than {EAVES} m from every storey outline. Move the roof over its storeys.",
                    plane.name
                ),
            )),
        }
    }
    bundles::missing_part_roofs(ctx, &els, &missing);
    // The parts the floors under each room in the roof split it into (`parts::split`).
    let room_split: Vec<Vec<usize>> = room_outline
        .iter()
        .zip(&room_at)
        .map(|(outline, parts::RoomAt { top, .. })| {
            outline.as_ref().map_or_else(Vec::new, |outline| {
                (0..parts.len())
                    .filter(|&i| {
                        parts[i].top == *top
                            && !parts[i].beside_room
                            && inside(interior_point(&parts[i].poly), outline)
                    })
                    .collect()
            })
        })
        .collect();
    // Each room's part: on the largest part the floors under it split the room's part into:
    // HEMIE weighs the dwelling's main roof type for airtightness by the area of the room's part
    // (`infiltration_properties.py` `_roof_area`; `building_part.py:347-360`).
    let room_part: Vec<Option<usize>> = room_split
        .iter()
        .zip(&room_at)
        .map(|(split, parts::RoomAt { footprint, top, .. })| {
            if !split.is_empty() {
                return split.iter().copied().max_by(|&i, &j| {
                    signed_area(&parts[i].poly)
                        .abs()
                        .total_cmp(&signed_area(&parts[j].poly).abs())
                });
            }
            parts::part_under(&parts, footprint, *top)
        })
        .collect();
    // Each room is over a part: one over none is refused, not left out.
    if let Some(k) = room_part.iter().position(Option::is_none) {
        no_room_part(ctx, &rooms[k], room_at[k].top as i64 + first);
        return None;
    }
    // HEMIE takes one room in the roof per building part (`building_part.py` `room_in_roof`).
    for k in 0..rooms.len() {
        if let Some(j) = (0..k).find(|&j| room_part[j].is_some() && room_part[j] == room_part[k]) {
            let pi = room_part[k].expect("part");
            let walls = |r: &RoofRoom| quoted(&r.walls.iter().map(|w| w.name).collect::<Vec<_>>());
            ctx.errors.push(error("STOREYS", rooms[k].walls[0].path(), format!("Two rooms in the roof, with walls {} and walls {}, are over one building part, '{}'. HEM:EPC takes one room in the roof per building part. Draw each part's own ground floor, so that each room is over its own part.", walls(&rooms[j]), walls(&rooms[k]), names[pi])));
            return None;
        }
    }
    // A part the floors under a room split off the room's part has the room's floor over it,
    // and no roof of its own: the room in the roof and its roof planes are the room's part's.
    // In the order drawn, as over the one part.
    for (split, room) in room_split.iter().zip(&room_part) {
        for &pi in split.iter().filter(|&&pi| Some(pi) != *room) {
            let moved = std::mem::take(&mut roofs[pi]);
            if let Some(room) = *room {
                roofs[room].extend(moved);
                roofs[room].sort_by_key(|e| els.iter().position(|x| std::ptr::eq(x, *e)));
            }
        }
    }
    // The parts under a room in the roof: under the top floor's room, every part up to the top
    // storey (the room's floor is over the whole storey below it, so a room over a storey that
    // spans two parts is over both); under another room, the parts of its column up to its
    // storey (`room_over`). Not a part over a floor beside the room, such as a lower extension's
    // own floor, which `parts::split` splits off (`floor_over/bungalow_rir_extension.csv`).
    let under_room: Vec<bool> = (0..parts.len())
        .map(|pi| !parts[pi].beside_room && room_over(&parts, pi, parts[pi].top).is_some())
        .collect();
    // A room on its own plan is over its outline only: the rest of the part needs its own roof.
    for (k, room) in rooms.iter().enumerate() {
        let Some(outline) = &room.outline else {
            continue;
        };
        let roofs = planes.iter().chain(&party_ceilings).map(|p| &p.pts[..]);
        let cuts: Vec<&[P]> = std::iter::once(&outline[..]).chain(roofs).collect();
        let open = |q: P| !cuts.iter().any(|c| inside(q, c));
        let of_room =
            |pi: &usize| under_room[*pi] && room_over(&parts, *pi, parts[*pi].top) == Some(k);
        if (0..parts.len())
            .filter(of_room)
            .any(|pi| pieces_of(&parts[pi].poly, &cuts, open) > 0)
        {
            let walls = quoted(&room.walls.iter().map(|w| w.name).collect::<Vec<_>>());
            let storey = floor_label(room_at[k].top as i64 + first);
            ctx.errors.push(error("STOREYS", room.walls[0].path(), format!("Part of {storey} has no roof over it, beside the room in the roof with walls {walls}. Draw the roof over that part of {storey}.")));
            return None;
        }
    }
    // Each storey's ceiling height: a floor lies over every storey of a part but its top one,
    // and over the top one under the room in the roof (`floor_over`; the editor's
    // `wallUnderFloorAbove` is the same rule: `each_wall_has_the_floor_zone_the_editor_gives_it`). DESNZ-defined: a
    // conservatory has no separating ceiling, so its walls run to the eaves (HEMIE conservatory
    // roofs take no gap).
    for (pi, part) in parts.iter_mut().enumerate() {
        let (bottom, top) = (part.bottom, part.top);
        part.floor_over = (bottom..=top).map(|s| s < top || under_room[pi]).collect();
        // Under the room in the roof, the floor zone comes off the walls the room is over only:
        // they stand a floor zone higher than those under the loft beside it.
        part.ceilings = (0..part.heights.len())
            .map(|s| {
                // A wall Vulcan stepped for the floor zone has it only where a floor is over it.
                let (low, high) = part.stepped[s];
                let share = if !part.floor_over[s] {
                    high
                } else if s == top - bottom {
                    part.under_room[s]
                } else {
                    1.0 - low
                };
                parts::round_ceiling(
                    part.heights[s]
                        - if conservatory[pi] {
                            0.0
                        } else {
                            storey_gap() * share
                        },
                )
            })
            .collect();
    }
    #[cfg(test)]
    tests::FLOOR_OVER.with(|seen| {
        seen.borrow_mut().extend(
            hemie_walls
                .iter()
                .filter(|w| !conservatory[w.part] && !is_strip(w))
                .map(|w| {
                    (
                        w.source.name.to_string(),
                        parts[w.part].floor_over[w.storey_index] && w.under_room,
                        dist(w.a, w.b),
                    )
                }),
        )
    });
    // Per wall over a conservatory: the length of its edge that holds its area, and the rest, which has no wall.
    let mut inside: BTreeMap<(usize, usize, usize), f64> = BTreeMap::new();
    let mut strip_lengths: BTreeMap<(usize, usize, usize), f64> = BTreeMap::new();
    hemie_walls.retain(|w| {
        if !is_strip(w) {
            return true;
        }
        let part = &parts[w.part];
        let (edge, ceiling) = (edge_of(w), part.ceilings[w.storey_index]);
        let whole = dist(w.a, w.b);
        let share = whole / w.source.length();
        let zone = part.heights[w.storey_index] - ceiling;
        let length = bundles::strip_length(w.source, zone, ceiling)
            .map_or(whole, |l| (l * share).min(whole));
        // A strip no taller than the floor above it has no area in HEMIE.
        if length <= 1e-3 {
            return false;
        }
        if length < whole - 1e-6 {
            inside.insert(edge, whole - length);
        }
        strip_lengths.insert(edge, length);
        true
    });
    let room_parts: Vec<usize> = room_part.iter().flatten().copied().collect();
    parts::share_column_roofs(&parts, &mut roofs, &room_parts);

    // Each part's elements, kept on `ctx` from here so that a later error leaves them: its
    // walls, roofs and party ceilings, room in the roof and dormers, bays, and the openings in
    // them. Its floor joins as it is picked.
    ctx.building_parts = names
        .iter()
        .map(|name| BuildingPartElements {
            name: name.clone(),
            elements: Vec::new(),
        })
        .collect();
    for w in &hemie_walls {
        ctx.part_member(w.part, w.source.path());
    }
    for (pi, part_roofs) in roofs.iter().enumerate() {
        for plane in part_roofs {
            ctx.part_member(pi, plane.path());
        }
    }
    // Each room's walls, and each dormer with the room whose roof holds its host.
    for (room, pi) in rooms.iter().zip(&room_part) {
        for e in pi.iter().flat_map(|_| &room.walls) {
            ctx.part_member(pi.expect("part"), e.path());
        }
    }
    for d in &dormers {
        let id = d.bundle().and_then(|b| b.get("bundle_id"));
        let front = dormers.iter().find(|a| {
            a.bundle().is_some_and(|b| {
                b.get("bundle_id") == id
                    && b.get("role").and_then(Value::as_str) == Some("front-wall-anchor")
            })
        });
        let host = front
            .and_then(|a| a.bundle()?.get("host_element_name"))
            .and_then(Value::as_str);
        let holds = |p: &El| Some(p.name) == host && front.is_some_and(|a| a.is_over(p));
        let on = room_parts
            .iter()
            .copied()
            .find(|&pi| roofs[pi].iter().any(|p| holds(p)));
        if let Some(pi) = on {
            ctx.part_member(pi, d.path());
            continue;
        }
        let anchor = d
            .bundle()
            .and_then(|b| b.get("role"))
            .and_then(Value::as_str)
            == Some("front-wall-anchor");
        // A dormer on another dormer's roof is on no roof HEM:EPC takes: refused, never left out.
        if let (true, Some(on)) = (anchor, dormers.iter().find(|e| Some(e.name) == host)) {
            ctx.errors.push(error("DORMER", d.path(), format!("Dormer '{}' is on '{}', a part of another dormer. HEM:EPC takes a dormer on a roof slope only. Open the dormer and choose a roof slope in On.", d.name, on.name)));
            continue;
        }
        // A dormer on a loft is the loft rule's (`builder::loft_roof_openings`); one on another
        // heated slope is no room's.
        let heated_host = planes.iter().find(|p| holds(p)).filter(|p| heated_slope(p));
        // A heated slope that is no room's is a vaulted ceiling's, which HEM:EPC enters as a loft
        // roof (`roof`): it holds no dormer.
        if let (true, Some(host)) = (anchor, heated_host) {
            ctx.errors.push(error("DORMER", d.path(), format!("Dormer '{}' is on '{}', a slope of a vaulted ceiling. HEM:EPC takes a vaulted ceiling as a loft roof, which holds no dormer. Delete the dormer, or draw the roof as a room in the roof.", d.name, host.name)));
        }
    }
    let bay_roof: Vec<&El> = planes.iter().chain(&bay_roof_walls).copied().collect();
    for (pi, path) in bundles::bay_members(&bays, &hemie_walls, &bay_roof) {
        ctx.part_member(pi, path);
    }
    // An opening is its host's: the wall edge nearest it, else the part listing its host.
    for opening in els
        .iter()
        .filter(|e| e.ty == "BuildingElementTransparent" || e.flag("is_external_door"))
    {
        let Some(host) = opening.host() else {
            continue;
        };
        let host = bay_strips.get(host).copied().unwrap_or(host);
        let m = opening.plan_mid();
        let on_wall = hemie_walls
            .iter()
            .filter(|w| w.source.name == host)
            .min_by(|x, y| seg_dist(m, x.a, x.b).total_cmp(&seg_dist(m, y.a, y.b)))
            .map(|w| w.part);
        let host_path = els.iter().find(|e| e.name == host).map(El::path);
        let part = on_wall.or_else(|| {
            ctx.building_parts
                .iter()
                .position(|p| host_path.as_ref().is_some_and(|h| p.elements.contains(h)))
        });
        if let Some(pi) = part {
            ctx.part_member(pi, opening.path());
        }
    }

    // Reference: the first edge of the reference part's lowest storey (derived from the model).
    // An absent or blank row is no offset; text that is not a number fails, naming the row.
    let offset = match csv
        .get("Metadata")
        .into_iter()
        .flatten()
        .find(|row| row.get("Field").and_then(Value::as_str) == Some("GlobalOrientationOffset"))
        .and_then(|row| row.get("Value"))
    {
        None | Some(Value::Null) => 0.0,
        Some(Value::Number(n)) => n.as_f64()?,
        Some(other) => {
            let text = other
                .as_str()
                .map_or_else(|| other.to_string(), str::to_string);
            match crate::builder::parse_finite(&text) {
                Some(value) => value,
                None => {
                    ctx.errors.push(error("ORIENTATION", "/Metadata/GlobalOrientationOffset".into(), format!("The global orientation offset is '{text}', which is not a number of degrees. Set the orientation offset on the compass.")));
                    return None;
                }
            }
        }
    };
    let base = &parts[0].storeys[0];
    let reference_edge = sub(base[1], base[0]);
    let reference_orientation = (outward_bearing(base[0], base[1]) - offset).rem_euclid(360.0);
    let orient = |edge: P| edge_orientation(reference_orientation, reference_edge, edge);

    // Openings, vents and constructions on storey walls.
    let windows: Vec<&El> = els
        .iter()
        .filter(|e| e.ty == "BuildingElementTransparent")
        .collect();
    let mut placed: BTreeSet<String> = loft_windows.into_iter().collect();
    // Ours: a window in a vaulted ceiling's gable goes on the storey wall below it, which faces
    // the same way (the gable is left out: see `vault_gable`).
    let mut rehost: BTreeMap<&str, &str> = vault_gables
        .iter()
        .filter_map(|g| {
            let m = g.plan_mid();
            let below = walls
                .iter()
                .find(|(w, _)| w.level == g.level - 1 && seg_dist(m, w.pts[0], w.pts[1]) < 0.05)?;
            Some((g.name, below.0.name))
        })
        .collect();
    fn host_of<'a>(o: &El<'a>, rehost: &BTreeMap<&str, &'a str>) -> Option<&'a str> {
        o.host().map(|h| rehost.get(h).copied().unwrap_or(h))
    }
    for (gable, wall) in &rehost {
        let moved: Vec<&str> = windows
            .iter()
            .filter(|w| w.host() == Some(*gable))
            .map(|w| w.name)
            .collect();
        if !moved.is_empty() {
            ctx.notices.push(notice(&windows.iter().find(|w| w.name == moved[0]).expect("window").path(), format!("The windows in the vaulted ceiling's gable '{gable}' ({}) go on the storey wall '{wall}' below it, which faces the same way.", quoted(&moved))));
        }
    }
    // One in the strip of a wall over a bay goes on that wall, which has the strip in it.
    rehost.extend(&bay_strips);
    // A window in a wall above a lower slope has no wall in HEM:EPC (above): refused, with the fix.
    // A vaulted ceiling is a loft roof, which takes no roof window (`roof`), so its fix is a storey wall.
    for x in windows.iter() {
        let Some(wall) = (step_walls.iter()).find(|s| x.host() == Some(s.name)) else {
            continue;
        };
        // A bay's or conservatory's roof: its part's glazing is its own (`conservatory_walls`), so the fix is to delete it.
        let fix = if bundles::roof_part_kind(&els, wall).is_some() {
            "Delete the window."
        } else if vaulted_member(wall, els.iter()) {
            "Move the window to a storey wall."
        } else {
            "Move the window to a storey wall or a roof slope."
        };
        placed.insert(x.name.to_string());
        ctx.errors.push(error("OPENING", x.path(), format!("Window '{}' is in '{}', the outside wall above a lower slope of the roof, which HEM:EPC leaves out. {fix}", x.name, wall.name)));
    }
    for wi in 0..hemie_walls.len() {
        if conservatory[hemie_walls[wi].part] {
            continue;
        }
        let source = hemie_walls[wi].source;
        let kind = wall_kind(source).expect("wall");
        let park_home = is_park_home(ctx.model);
        if park_home && kind != Kind::External {
            ctx.errors.push(error("WALLS", source.path(), format!("'{}' is a party or sheltered wall, but the build type is park home, whose walls are all external. Draw the wall as an external wall, or correct the build type.", source.name)));
        }
        if park_home {
            hemie_walls[wi]
                .value
                .insert("wall_type".into(), json!("park home"));
        }
        let construction_type = match kind {
            Kind::External if park_home => "park_home_wall",
            Kind::External => "external_wall",
            Kind::Party => "party_wall",
            Kind::Sheltered => "sheltered_wall",
        };
        let key = ctx.construction(construction_type, &[source], &[]);
        hemie_walls[wi]
            .value
            .insert("construction".into(), json!(key));
        if let Some(band) = source.get("age_band") {
            hemie_walls[wi]
                .value
                .insert("age_band".into(), band.clone());
        }
        if kind == Kind::Sheltered {
            // A sheltered piece of an unheated conservatory's host wall takes the bundle's space.
            let piece = pieces.iter().find(|(p, _)| std::ptr::eq(p, source));
            match piece.map_or(source.text("adjacent_space_type"), |(_, space)| *space) {
                Some(space) => {
                    hemie_walls[wi].value.insert("adjacent_space_type".into(), json!(space));
                }
                None => ctx.errors.push(error("SHELTERED", format!("{}/adjacent_space_type", source.path()), format!("Sheltered wall '{}' does not state the unheated space it borders. Choose its unheated space type: corridor, garage, roof void or stairwell.", source.name))),
            }
        }
        let (mut win, mut door) = (Vec::new(), Vec::new());
        for opening in windows.iter().chain(&doors) {
            if host_of(opening, &rehost) != Some(source.name) || opening.pts.len() < 2 {
                continue;
            }
            // The edge of its host wall nearest the opening (derived from the model).
            let m = opening.plan_mid();
            let nearest = hemie_walls
                .iter()
                .enumerate()
                .filter(|(_, w)| w.source.name == source.name)
                .min_by(|(_, x), (_, y)| seg_dist(m, x.a, x.b).total_cmp(&seg_dist(m, y.a, y.b)))
                .map(|(i, _)| i);
            if nearest != Some(wi) {
                continue;
            }
            placed.insert(opening.name.to_string());
            if opening.ty == "BuildingElementTransparent" {
                if let Some(mut w) = window(ctx, opening, kind == Kind::External, None) {
                    w[SOURCE] = json!(opening.path());
                    win.push(w);
                }
            } else {
                let door_type = if kind == Kind::External {
                    "external_door"
                } else {
                    "party_or_sheltered_door"
                };
                let key = ctx.construction(door_type, &[opening], &[]);
                let mut d = ctx.with_age_band(
                    &[opening],
                    json!({"width": opening.num("width"), "height": opening.num("height"), "construction": key}),
                );
                if let Some(vents) = systems::host_vents(ctx, opening.name) {
                    d["mechanical_vents"] = vents;
                }
                d[SOURCE] = json!(opening.path());
                door.push(d);
            }
        }
        if kind == Kind::External || !win.is_empty() || !door.is_empty() {
            hemie_walls[wi]
                .value
                .insert("windows".into(), Value::Array(win));
            hemie_walls[wi]
                .value
                .insert("doors".into(), Value::Array(door));
        }
    }
    bundles::conservatory_walls(
        ctx,
        &els,
        &conservatory,
        &mut hemie_walls,
        &windows,
        &doors,
        &mut placed,
    );
    passive_vents(ctx, csv, &mut hemie_walls);
    systems::wall_vents(ctx, &mut hemie_walls, &bay_strips);

    // Floors per part.
    bundles::attach_bays(
        ctx,
        &bays,
        &mut hemie_walls,
        &parts,
        &planes,
        &windows,
        &doors,
        &mut placed,
    );
    join_split_walls(&mut parts, &mut hemie_walls);
    // DESNZ-defined: the wall is its edge length by the storey's ceiling height, less its
    // openings and a bay's opening (its width by the bay height), and may not be negative.
    // Openings drawn to the floor above (full-height glazing) exceed it; stop here, naming them,
    // instead of failing in the run (a question for DESNZ).
    // A wall that the heated space under a lower part's roof is against loses no heat there
    // (`shared_walls`). HEMIE takes no part of a wall's height, so that area goes as a length of the
    // edge with no wall, at the storey's ceiling height: an edge two parts share has none.
    // Per wall: its part, storey and edge, and the length of it (m) that goes.
    let roofs_against = crate::shared_walls::HeatedRoofs::read(csv);
    for w in hemie_walls.iter().filter(|w| !conservatory[w.part]) {
        let ceiling = parts[w.part].ceilings[w.storey_index];
        // A wall with no height is already an error.
        if ceiling <= 0.0 {
            continue;
        }
        let strip = strip_lengths.get(&edge_of(w)).copied();
        let gross = strip.unwrap_or(dist(w.a, w.b)) * ceiling;
        let mut names = Vec::new();
        let mut openings = 0.0;
        for o in ["windows", "doors"].iter().flat_map(|k| {
            w.value
                .get(*k)
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
        }) {
            openings += o["width"].as_f64().unwrap_or(0.0) * o["height"].as_f64().unwrap_or(0.0);
            let path = o[SOURCE].as_str().unwrap_or_default();
            names.push(
                windows
                    .iter()
                    .chain(&doors)
                    .find(|e| e.path() == path)
                    .map_or(path, |e| e.name),
            );
        }
        let mut bay_names = None;
        if let Some(bay) = w.value.get("bay_window") {
            let width = bay["full_opening_width"]
                .as_f64()
                .expect("attach_bays writes the bay's opening width");
            openings += width * bay["bay_height"].as_f64().unwrap_or(ceiling);
            bay_names = bundles::bay_on(&bays, w, &windows).map(|(names, _, _)| names);
        }
        if openings > gross + 1e-6 {
            let (wall, length) = (w.source.name, gross / ceiling);
            let what = match (names.is_empty(), bay_names) {
                (true, Some(bay)) => format!("The bay {bay} takes"),
                (false, Some(bay)) => {
                    format!("The openings {} and the bay {bay} take", quoted(&names))
                }
                (_, None) => format!("The openings {} take", quoted(&names)),
            };
            ctx.errors.push(error("OPENING", w.source.path(), format!("{what} {openings:.2} m² of wall '{wall}', more than the {gross:.2} m² of wall HEM:EPC takes there ({length:.2} m long by the {ceiling} m ceiling height). Make the openings smaller, or measure the openings to the ceiling.")));
            continue;
        }
        // The wall over a conservatory is above the roof beside it.
        if strip.is_some() {
            continue;
        }
        // What this edge holds now: an opening can have moved here from a gable or a joined piece,
        // and the other edges of the drawn wall hold its other openings.
        let passive = w.value.get("passive_vents").and_then(Value::as_array);
        let fans = w.value.get("mechanical_vents").and_then(Value::as_object);
        let against = roofs_against.against(w.source.row, w.a, w.b, &[], Some(ceiling), |o| {
            names.contains(&o.name.as_str())
                || (o.is_vent() && o.host == w.source.name)
                || passive.is_some_and(|v| v.iter().any(|v| v[SOURCE] == vent_path(&o.name)))
                || fans.is_some_and(|v| v.contains_key(&o.name))
        });
        let Some(against) = against else { continue };
        let taken = against.taken(gross - openings);
        if taken > 0.0 {
            inside.insert(edge_of(w), taken / ceiling);
        }
        for message in crate::shared_walls::roof_notices(w.source.name, &against) {
            ctx.notices.push(notice(&w.source.path(), message));
        }
    }
    let grounds: Vec<&El> = els
        .iter()
        .filter(|e| e.ty == "BuildingElementGround")
        .collect();
    // Derived from the model: HEMIE's floor total_area is the ground floor area of the whole dwelling.
    // HEMIE pairs it with each part's own exposed perimeter, which HEM takes as one pair for the
    // whole floor: the assessor can change nothing, so the method note says so (DESNZ question E135).
    // method-note: epc-existing-ground-floor-parts
    let ground_total: f64 = grounds.iter().filter_map(|g| g.num("area")).sum();
    let mut floors_used = BTreeSet::new();
    let mut building_parts = Map::new();
    for (pi, part) in parts.iter().enumerate() {
        let storeys: Vec<Value> = part
            .storeys
            .iter()
            .zip(&part.ceilings)
            .map(
                |(ring, ceiling)| json!({"ceiling_height": ceiling, "floorplan": linear_ring_text(ring)}),
            )
            .collect();
        let part_walls: Vec<Value> = hemie_walls
            .iter()
            .filter(|w| w.part == pi)
            .map(|w| {
                let mut value = w.value.clone();
                value.insert(SOURCE.into(), json!(w.source.path()));
                Value::Object(value)
            })
            .collect();
        let mut bp = Map::new();
        if conservatory[pi] {
            bp.insert("is_non_separated_conservatory".into(), json!(true));
        }
        bp.insert("storeys".into(), Value::Array(storeys));
        // A wall above an open conservatory is no edge of the part's floor.
        let outside_wall = hemie_walls.iter().any(|w| {
            let v = &w.value;
            let is = |key: &str, want: &str| v.get(key).is_some_and(|x| x == want);
            let party = is("wall_type", "party")
                || (is("wall_type", "conservatory") && is("wall_exposure_type", "party"));
            w.part == pi && v.get("storey_index").is_some_and(|x| x == 0) && !party && !is_strip(w)
        });
        bp.insert("walls".into(), Value::Array(part_walls));
        let floor_of = parts::PartFloor {
            walls: bp["walls"].as_array().map_or(&[], Vec::as_slice),
            dwelling: (age_band.as_deref(), region.as_deref()),
            index: pi,
            name: &names[pi],
            bottom: part.bottom,
            level: part.bottom as i64 + first,
            ring: &part.storeys[0],
            no_wall: &|edge| inside.get(&(pi, 0, edge)).copied().unwrap_or(0.0),
            over_conservatory: &|edge| strip_lengths.contains_key(&(pi, 0, edge)),
            basement: basement.as_ref(),
            over_gap: part.over_gap,
            wall: lowest_wall(&hemie_walls, pi),
            outside_wall,
        };
        if let Some(floor) = parts::part_floor(
            ctx,
            &part_floors[pi],
            &floor_of,
            ground_total,
            &mut floors_used,
        ) {
            bp.insert("floor".into(), floor);
        }
        let top_ring = part.storeys.last().expect("storey").clone();
        // Every roof drawn, not only this part's: one slope can run on over a lower part (a catslide).
        let over: Vec<&[P]> = (planes.iter().chain(&party_ceilings))
            .map(|p| &p.pts[..])
            .collect();
        let (ceilings, planes): (Vec<&El>, Vec<&El>) =
            roofs[pi].iter().partition(|e| parts::is_party_ceiling(e));
        let roof = if !ceilings.is_empty() {
            parts::party_ceiling_roof(ctx, &names[pi], &ceilings, &planes, &top_ring)
        } else if planes.is_empty() && roof_part_not_drawn {
            // A roof part the editor could not draw, anywhere in the file, is the fault, named
            // once by the builder (E_ROOF_PART_NOT_DRAWN): no part also says it has no roof.
            None
        } else if let Some(k) = room_part.iter().position(|r| *r == Some(pi)) {
            // The walls of the storey under the room (each wall once, though it can be several
            // outline edges), and its outline: over every part its floors split it into.
            let room_parts: Vec<usize> = if room_split[k].is_empty() {
                vec![pi]
            } else {
                room_split[k].clone()
            };
            let mut storey_walls: Vec<&El> = Vec::new();
            for w in hemie_walls.iter().filter(|w| {
                room_parts.contains(&w.part)
                    && w.storey_index == parts[w.part].storeys.len() - 1
                    && !is_strip(w)
            }) {
                if !storey_walls.iter().any(|e| e.name == w.source.name) {
                    storey_walls.push(w.source);
                }
            }
            let storey_ring = room_outline[k].as_ref().map_or(top_ring, |outline| {
                let level = room_at[k].top as i64 + first;
                let level_walls = on_level(level);
                merge_edges(with_wall_ends(outline, &level_walls), &level_walls).0
            });
            // The storey under the room and those on its own level and above, each with its walls.
            // Another room on its own plan is heated space beside it, as a storey is.
            let last = rooms.iter().map(|r| r.level - first).max().unwrap_or(0) as usize;
            let mut storeys: Vec<(&[P], Vec<&El>)> = Vec::new();
            for s in room_at[k].top..rings.len().max(last + 1) {
                let level = s as i64 + first;
                storeys.extend(rings.get(s).map(|ring| (ring.as_slice(), on_level(level))));
                storeys.extend(rooms.iter().enumerate().filter_map(|(j, r)| {
                    let outline = r.outline.as_deref()?;
                    (j != k && r.level == level).then(|| (outline, r.walls.clone()))
                }));
            }
            ctx.in_roof = true;
            let room = room_in_roof(
                ctx,
                &planes,
                &rooms[k].walls,
                rooms[k].outline.as_deref(),
                &dormers,
                &windows,
                &storey_walls,
                &storeys,
                &storey_ring,
                &(room_parts.iter())
                    .map(|&i| parts[i].poly.clone())
                    .collect::<Vec<_>>(),
                &(split_roofs.iter())
                    .map(|(e, _)| e.pts.clone())
                    .collect::<Vec<_>>(),
                &orient,
                &mut placed,
                &anchors,
            );
            ctx.in_roof = false;
            room
        } else if room_split.iter().any(|split| split.contains(&pi)) {
            None
        } else if conservatory[pi] {
            let gables: Vec<(&El, Kind, P, P)> = hemie_walls
                .iter()
                .filter(|w| w.part == pi)
                .map(|w| (w.source, wall_kind(w.source).expect("wall"), w.a, w.b))
                .collect();
            bundles::conservatory_roof(
                ctx,
                &els,
                &roofs[pi],
                &windows,
                &names[pi],
                &top_ring,
                &orient,
                &gables,
                &mut placed,
            )
        } else {
            // The error goes on the part's first wall: selecting it offers "Select this part".
            let at = hemie_walls
                .iter()
                .find(|w| w.part == pi)
                .map_or_else(|| "/Zone".to_string(), |w| w.source.path());
            ctx.in_roof = true;
            let roof = roof(
                ctx,
                &planes,
                &windows,
                &names[pi],
                &at,
                &top_ring,
                &orient,
                &mut placed,
            );
            ctx.in_roof = false;
            roof
        };
        // A room in the roof answers for its own parts (`room_in_roof`), and a roof part not drawn is its own error.
        if roof.is_some() && !under_room[pi] && !roof_part_not_drawn {
            let top = part.top as i64 + first;
            if let Some(bare) = bare_plan(&part.storeys[part.storeys.len() - 1..], &over) {
                let near = |q: P| {
                    (over
                        .iter()
                        .filter(|r| parts::overlap(r, &part.poly) > parts::FLOOR_OVERLAP))
                    .any(|r| self::inside(q, r) || boundary_dist(q, r) <= EAVES)
                };
                let mut beside: Vec<&El> = (hemie_walls.iter())
                    .filter(|w| w.part == pi && w.level == top && !near(mid(w.a, w.b)))
                    .map(|w| w.source)
                    .collect();
                beside.dedup_by_key(|w| w.name);
                let at =
                    (beside.first()).map_or_else(|| lowest_wall(&hemie_walls, pi), |w| w.path());
                let walls = match &beside.iter().map(|w| w.name).collect::<Vec<_>>()[..] {
                    [] => String::new(),
                    [one] => format!(", beside wall '{one}'"),
                    all => format!(", beside walls {}", quoted(all)),
                };
                no_roof(ctx, &names[pi], at, &format!("{bare:.1} m² of it{walls}"));
            }
        }
        if let Some(roof) = roof {
            bp.insert("roof".into(), roof);
        }
        building_parts.insert(names[pi].clone(), Value::Object(bp));
    }
    parts::unused_floors(ctx, &els, &floors_used);
    // Only once everything else converted: an earlier failure leaves openings unplaced. An
    // opening the loft roof rule (`builder::loft_roof_openings`, E_LOFT_ROOF_OPENING) refuses is
    // not given this advice too: a window it names, or a window in a dormer whose anchor it names.
    let refused: BTreeSet<String> = crate::builder::loft_roof_openings(csv, true)
        .into_iter()
        .map(|(path, _)| path)
        .collect();
    let dormer_anchor = |host: &El| {
        let id = host.bundle()?.get("bundle_id")?;
        els.iter().find(|a| {
            a.bundle().is_some_and(|b| {
                b.get("bundle_id") == Some(id)
                    && b.get("role").and_then(Value::as_str) == Some("front-wall-anchor")
            })
        })
    };
    let loft_covered = |o: &El| {
        refused.contains(&o.path())
            || o.host()
                .and_then(|h| els.iter().find(|e| e.name == h))
                .and_then(dormer_anchor)
                .is_some_and(|a| refused.contains(&a.path()))
    };
    // The loft roof rule refuses windows only: a door there still gets the advice.
    for opening in windows.iter().chain(&doors) {
        let refused = opening.ty == "BuildingElementTransparent" && loft_covered(opening);
        if ctx.errors.is_empty() && !placed.contains(opening.name) && !refused {
            ctx.errors.push(error("OPENING", format!("{}/parent_element", opening.path()), format!("'{}' is not in a storey wall, roof room or roof the converter places. Link the opening to its wall or roof.", opening.name)));
        }
    }

    let mut geometry = Map::new();
    geometry.insert("model_type".into(), json!("hemie"));
    geometry.insert("age_band".into(), json!(age_band));
    geometry.insert("region".into(), json!(region));
    geometry.insert("build_type".into(), model["General"]["build_type"].clone());
    geometry.insert("livingroom_area".into(), zone["livingroom_area"].clone());
    geometry.insert(
        "restofdwelling_area".into(),
        parts::rest_of_dwelling_area(
            ctx,
            &els,
            basement.as_ref(),
            parts
                .iter()
                .flat_map(|p| &p.storeys)
                .map(|ring| signed_area(ring).abs())
                .sum(),
            room_part.iter().any(Option::is_some),
            &zone["livingroom_area"],
            &zone["restofdwelling_area"],
        ),
    );
    geometry.insert(
        "NumberOfHabitableRooms".into(),
        model["NumberOfHabitableRooms"].clone(),
    );
    geometry.insert("reference_building_part".into(), json!(names[0]));
    geometry.insert("reference_orientation".into(), json!(reference_orientation));
    let full_ventilation = &model["InfiltrationVentilation"];
    if let Some(level) = wind_sheltering_level(full_ventilation) {
        geometry.insert("wind_sheltering_level".into(), json!(level));
    }
    match zone_base {
        Some(height) if below_ground(&height) => ctx.errors.push(error("STOREYS", "/InfiltrationVentilation/ventilation_zone_base_height".into(), format!("The ventilation zone base height is {} m, but HEM:EPC takes no storey below the ground. Enter the height of the floor of {} above the ground in Global Settings > Site: 0 m if the floor is below the ground.", (height.as_f64().unwrap_or_default() * 100.0).round() / 100.0, floor_label(first)))),
        Some(height) => {
            geometry.insert("ventilation_zone_base_height".into(), height);
        }
        None => ctx.errors.push(error("STOREYS", "/InfiltrationVentilation/ventilation_zone_base_height".into(), "The model states no ventilation zone base height or storey of dwelling, which HEM:EPC needs. Give the ventilation zone base height in Global Settings > Site, or the storey of dwelling in Global Settings > Property.".into())),
    }
    // DESNZ-defined: a part's base height defaults to the dwelling's; a part that starts higher
    // states its own. With no dwelling base the error is already reported, so 0 stands in.
    let dwelling = geometry
        .get("ventilation_zone_base_height")
        .and_then(Value::as_f64);
    let bases = match parts::base_heights(&parts, dwelling.unwrap_or(0.0)) {
        Ok(bases) => bases,
        Err(fault) => {
            let i = match fault {
                parts::NoBase::Blank(i) | parts::NoBase::Differ(i, ..) => i,
                parts::NoBase::Low { part, .. } => part,
            };
            let level = floor_label(parts[i].bottom as i64 + first);
            // The floors with no walls under it, from the lowest.
            let mut missing: Vec<String> = (0..parts[i].bottom)
                .rev()
                .take_while(|k| rings[*k].is_empty())
                .map(|k| floor_label(k as i64 + first))
                .collect();
            missing.reverse();
            let floors = missing.join(" and ");
            let has = if missing.len() == 1 { "has" } else { "have" };
            let name = &names[i];
            let message = match fault {
                parts::NoBase::Blank(_) => format!("Building part '{name}' starts on {level}, but {floors} {has} no walls under it. Its walls on {level} have no base height. Draw the walls of {floors}, or give its walls on {level} a base height."),
                parts::NoBase::Differ(_, low, high) => format!("Building part '{name}' starts on {level}, but {floors} {has} no walls under it. Its walls on {level} do not all have the same base height ({low:.2} m to {high:.2} m). Draw the walls of {floors}, or give its walls on {level} one base height."),
                parts::NoBase::Low { under, base, top, on: None, .. } => format!("Building part '{name}' starts on {level} at {base:.2} m, but building part '{}' under it reaches {top:.2} m. HEM:EPC needs {} m between them. Draw the walls of the floors between the two parts, or raise the base height of its walls on {level} to {:.2} m or more.", names[under], storey_gap(), parts::least_base(top)),
                parts::NoBase::Low { under, base, top, on: Some(on), .. } => format!("Building part '{name}' starts on {level} at {base:.2} m, on the storeys of building part '{}', but building part '{}' under it reaches {top:.2} m. HEM:EPC needs {} m between them. Make the walls of '{}' lower, or the storeys of '{}' taller.", names[on], names[under], storey_gap(), names[under], names[on]),
            };
            ctx.errors
                .push(error("STOREYS", lowest_wall(&hemie_walls, i), message));
            return None;
        }
    };
    for (pi, part) in parts.iter().enumerate() {
        if part.bottom > 0 {
            building_parts[&names[pi]]["base_height"] = json!(bases[pi]);
        }
    }
    // method-note: epc-tall-window
    // HEM:EPC puts each window's top `window_to_ceiling` (`engine_facts`) below its storey's ceiling, and the run
    // fails when the window's foot is then below the ground (HEMIE's own arithmetic). Such a
    // window goes in at the tallest height the wall takes, wider, with the same area, and a
    // notice names it. With no dwelling base the error is already reported. A bay's walls stand
    // on the wall's base and are the bay's height.
    // (part, the wall's source, the bay window key or the window's source, the height it takes)
    let mut fits: Vec<(usize, String, Result<&str, String>, f64)> = Vec::new();
    if dwelling.is_some() {
        // The notice for a window that fits wider, or with no width to widen, the stop. `room`
        // is the width of the wall or the bay front it is in.
        let said = |ctx: &mut Ctx,
                    path: &str,
                    what: String,
                    height: f64,
                    width: Option<f64>,
                    allowed: f64,
                    room: Option<(f64, &str)>|
         -> bool {
            let Some(width) = width else {
                ctx.errors.push(error("OPENING", format!("{path}/width"), format!("HEM:EPC allows at most {allowed} m for {what}, which is {height:.2} m tall and has no width. Enter its width.")));
                return false;
            };
            let wide = width * height / allowed;
            let wider = match room {
                Some((room, of)) if wide > room + GEOMETRY.outline_tol_m => {
                    format!(" It is then wider than {of}: check its size.")
                }
                _ => String::new(),
            };
            ctx.notices.push(notice(path, format!("HEM:EPC puts the top of each window {} m under its ceiling, so {what}, {height:.2} m tall, would start below the ground. Vulcan enters it {allowed} m tall and {} m wide, with the same area.{wider}", defaults().window_to_ceiling, (wide * 1000.0).round() / 1000.0)));
            true
        };
        for w in hemie_walls
            .iter()
            .filter(|w| w.value.get("wall_type").is_none_or(|t| t != "conservatory"))
        {
            let part = &parts[w.part];
            let below: f64 = part.ceilings[..w.storey_index]
                .iter()
                .map(|c| c + storey_gap())
                .sum();
            let wall_base = bases[w.part] + below;
            let ceiling = part.ceilings[w.storey_index];
            vents_in_range(ctx, &els, w, wall_base - dwelling.unwrap_or(0.0), ceiling);
            for value in w
                .value
                .get("windows")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let Some(height) = value["height"].as_f64() else {
                    continue;
                };
                if window_foot_below_ground(ceiling, wall_base, height) {
                    let path = value[SOURCE].as_str().unwrap_or_default();
                    let name = windows
                        .iter()
                        .find(|e| e.path() == path)
                        .map_or(path, |e| e.name);
                    let allowed = tallest_window(ceiling, wall_base);
                    if said(
                        ctx,
                        path,
                        format!("window '{name}' in wall '{}'", w.source.name),
                        height,
                        value["width"].as_f64(),
                        allowed,
                        Some((dist(w.a, w.b), "its wall")),
                    ) {
                        fits.push((w.part, w.source.path(), Err(path.to_string()), allowed));
                    }
                }
            }
            let (Some(bay), Some((bay_names, front, sides))) = (
                w.value.get("bay_window"),
                bundles::bay_on(&bays, w, &windows),
            ) else {
                continue;
            };
            let bay_height = bay["bay_height"].as_f64().unwrap_or(ceiling);
            for (key, drawn) in [("front_window", front), ("side_window", sides)] {
                let Some(height) = bay[key]["height"].as_f64() else {
                    continue;
                };
                if drawn.is_empty() || !window_foot_below_ground(bay_height, wall_base, height) {
                    continue;
                }
                let names: Vec<&str> = drawn.iter().map(|e| e.name).collect();
                let allowed = tallest_window(bay_height, wall_base);
                let front = bay["front_facet_width"].as_f64();
                if said(
                    ctx,
                    &drawn[0].path(),
                    format!("bay window {} in the bay {bay_names}", quoted(&names)),
                    height,
                    bay[key]["width"].as_f64(),
                    allowed,
                    front
                        .filter(|_| key == "front_window")
                        .map(|f| (f, "the front of the bay")),
                ) {
                    fits.push((w.part, w.source.path(), Ok(key), allowed));
                }
            }
        }
    }
    let fit = |window: Option<&mut Value>, allowed: f64| {
        let Some(window) = window.and_then(Value::as_object_mut) else {
            return;
        };
        let size = |k: &str, w: &Map<String, Value>| w.get(k).and_then(Value::as_f64);
        if let (Some(width), Some(height)) = (size("width", window), size("height", window)) {
            window.insert("width".into(), json!(width * height / allowed));
            window.insert("height".into(), json!(allowed));
        }
    };
    for (part, wall_source, which, allowed) in fits {
        let walls = building_parts
            .get_mut(&names[part])
            .and_then(|p| p.get_mut("walls"))
            .and_then(Value::as_array_mut);
        for wall in walls.into_iter().flatten() {
            if wall.get(SOURCE).and_then(Value::as_str) != Some(wall_source.as_str()) {
                continue;
            }
            match &which {
                Ok(key) => fit(
                    wall.get_mut("bay_window").and_then(|b| b.get_mut(*key)),
                    allowed,
                ),
                Err(source) => {
                    let windows = wall.get_mut("windows").and_then(Value::as_array_mut);
                    for window in windows.into_iter().flatten() {
                        if window.get(SOURCE).and_then(Value::as_str) == Some(source.as_str()) {
                            fit(Some(window), allowed);
                        }
                    }
                }
            }
        }
    }
    leave_out_inside_lengths(&mut building_parts, &names, &parts, &inside);
    if ctx.errors.is_empty() {
        let drawn: Vec<Vec<P>> = split_roofs.iter().map(|(e, _)| e.pts.clone()).collect();
        let sent: Vec<(usize, usize, &[P], &Value)> = (0..parts.len())
            .filter(|i| !conservatory[*i])
            .map(|i| (&parts[i], &building_parts[&names[i]]["roof"]))
            .map(|(p, roof)| (p.bottom, p.top, &p.poly[..], roof))
            .collect();
        if let Some(fault) = plan_fault(&building_parts, dwelling.unwrap_or(0.0), &drawn, &sent) {
            ctx.errors.push(error("PLAN", "/Zone".into(), fault));
        }
    }
    geometry.insert("building_parts".into(), Value::Object(building_parts));
    geometry.insert(
        "constructions".into(),
        Value::Object(std::mem::take(&mut ctx.constructions.by_name)),
    );

    let mut windows = Vec::new();
    placed_windows(&geometry["building_parts"], &mut windows);
    windows.retain(|w| {
        w["construction"]
            .as_str()
            .is_some_and(|key| geometry["constructions"][key]["glazing_type"] == "double")
    });
    let double_glazed = !windows.is_empty();
    let glazing_period = stated_glazing_period(&windows);
    let envelope = envelope::envelope_area(&geometry, air_tested(&full_ventilation["Leaks"]));
    let ventilation = infiltration(
        ctx,
        full_ventilation,
        dwelling_height(&geometry, dwelling),
        envelope,
        double_glazed,
        glazing_period,
    );
    if !ctx.errors.is_empty() {
        return None;
    }
    Some((Value::Object(geometry), ventilation?))
}

// ours: the nation by postcode area (no published table gives it): area level, because district
// boundaries cross national borders and no district table is pinned here. Border areas ask the
// model's stated nation.
// The tables: `hemie_tables.json` `postcode_areas`, which the editor reads too.
// method-note: epc-weather
enum PostcodeNation {
    Derived(&'static str),
    Border,
    Outside,
}

/// A postcode's area and what it gives the nation; None for a malformed postcode or an unknown area.
fn postcode_region(postcode: &str) -> Option<(String, PostcodeNation)> {
    let code: String = postcode
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect::<String>()
        .to_uppercase();
    if !code.is_ascii() {
        return None;
    }
    let (outward, inward) = code.split_at(code.len().checked_sub(3)?);
    let area: String = outward
        .chars()
        .take_while(char::is_ascii_alphabetic)
        .collect();
    let district = &outward[area.len()..];
    let well_formed = (1..=2).contains(&area.len())
        && (1..=2).contains(&district.len())
        && district.starts_with(|c: char| c.is_ascii_digit())
        && district.chars().all(|c| c.is_ascii_alphanumeric())
        && inward.starts_with(|c: char| c.is_ascii_digit())
        && inward[1..].chars().all(|c| c.is_ascii_alphabetic());
    if !well_formed {
        return None;
    }
    let areas = &crate::shared_tables::HEMIE.postcode_areas;
    let region = match area.as_str() {
        "BT" => PostcodeNation::Derived("Northern Ireland"),
        "IM" => PostcodeNation::Derived("Isle of Man"),
        a if holds(&areas.scotland, a) => PostcodeNation::Derived("Scotland"),
        a if holds(&areas.wales, a) => PostcodeNation::Derived("Wales"),
        a if holds(&areas.england, a) => PostcodeNation::Derived("England"),
        a if holds(&areas.border, a) => PostcodeNation::Border,
        a if holds(&areas.outside, a) => PostcodeNation::Outside,
        _ => return None,
    };
    Some((area, region))
}

/// The region from the model's postcode, or in a border area the nation the model states,
/// reported; a missing or unknown postcode, or a border area with no nation, fails naming the field.
fn region(ctx: &mut Ctx) -> Option<String> {
    let postcode = ctx
        .settings
        .raw("Postcode")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let path = "/Metadata/Postcode".to_string();
    let Some((area, derived)) = postcode_region(postcode) else {
        ctx.errors.push(error("POSTCODE", path, if postcode.trim().is_empty() {
            "The model has no postcode, which gives the region. Enter the postcode in Global Settings.".into()
        } else {
            format!("Postcode '{postcode}' is not a postcode in England, Wales, Scotland, Northern Ireland or the Isle of Man, so the region is not known. Check the Postcode in Global Settings.")
        }));
        return None;
    };
    match derived {
        // The Postcode field shows the region it gives.
        PostcodeNation::Derived(region) => return Some(region.into()),
        PostcodeNation::Outside => {
            ctx.errors.push(error("POSTCODE", path, format!("Postcode {area} is outside England, Wales, Scotland, Northern Ireland and the Isle of Man, which HEM:EPC covers. Correct the postcode in Global Settings > Property.")));
            return None;
        }
        PostcodeNation::Border => {}
    }
    let field = format!("{SETTING}nation");
    match ctx.settings.raw(&field).and_then(Value::as_str) {
        Some(nation) if holds(&crate::shared_tables::HEMIE.nations, nation) => Some(nation.into()),
        stated => {
            ctx.errors.push(error("POSTCODE", format!("/Metadata/{field}"), format!("Postcode area {area} spans two nations{}. State the nation under the Postcode in Global Settings.", stated.map_or(String::new(), |s| format!(", and '{s}' is not England, Wales, Scotland or Northern Ireland")))));
            None
        }
    }
}

/// One missing model setting in the words of the editor's fabric defaults (Global Settings,
/// Defaults, Fabric); a row with no editor field yet is named.
/// `needed_by`: the elements that need the fields. The message names up to three.
fn missing_setting_message(row: &str, fields: &BTreeSet<String>, needed_by: &[&str]) -> String {
    const WHERE: &str = "Global Settings > Fabric";
    if let Some(t) = row.strip_prefix(&format!("{SETTING}construction_")) {
        let t = crate::metadata_labels::value_words(t);
        return if fields.is_empty() {
            format!("The {t} fabric default cannot be read. Set the {t} fabric default again in {WHERE}.")
        } else {
            let list: Vec<String> = fields
                .iter()
                .map(|f| crate::metadata_labels::field_words(f))
                .collect();
            // On a window the fields sit under its method choice "Glazing description" (`thermalMethods`): the message
            // names it, so the place it sends the user to shows the label it reads.
            let element = if t == "window" {
                "window, under Glazing description".to_string()
            } else {
                format!("{t} element")
            };
            let mut names: Vec<String> =
                needed_by.iter().take(3).map(|n| format!("'{n}'")).collect();
            if needed_by.len() > 3 {
                names.push(format!("{} more", needed_by.len() - 3));
            }
            let needs = match needed_by.len() {
                0 => String::new(),
                1 => format!(", which {} needs", names[0]),
                _ => format!(", which {} need", joined(&names, "and")),
            };
            format!("The {t} fabric default states no {}{needs}. Choose the {} in {WHERE}, or on each {element}.", joined(&list, "or"), joined(&list, "and"))
        };
    }
    // The other rows (the age band) are fabric defaults too.
    let t = crate::metadata_labels::field_words(row.strip_prefix(SETTING).unwrap_or(row));
    format!("The fabric defaults state no {t}. Choose the {t} in {WHERE}.")
}

/// The order of two plan points: west first, then south.
fn by_place(a: P, b: P) -> std::cmp::Ordering {
    a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1]))
}

/// The length (in 0.1 mm, whole, as the order of the walls moves a sum by a rounding) of the outside
/// `walls` that run the way of the line from `a` to `b`, or square to it (`same_way`).
fn outside_along(a: P, b: P, walls: &[(&El, Kind)]) -> f64 {
    let way = outward_bearing(a, b);
    let total: f64 = walls
        .iter()
        .filter(|(_, kind)| *kind == Kind::External)
        .map(|(w, _)| (w.pts[0], w.pts[1]))
        .filter(|&(c, d)| {
            let gap = (outward_bearing(c, d) - way).rem_euclid(90.0);
            crate::shared_tables::same_way(gap.min(90.0 - gap))
        })
        .map(|(c, d)| dist(c, d))
        .sum();
    (total * 1e4).round()
}

/// The corner of `ring` furthest west, then south.
fn westmost(ring: &[P]) -> P {
    let corners = ring.iter().copied();
    corners.min_by(|a, b| by_place(*a, *b)).expect("an outline")
}

/// method-note: epc-flat-no-door. Whether a model with no door runs once it is beside a heated
/// corridor, whose door RdSAP 10 does not count (§3.7): a flat or maisonette that states nothing by
/// side of the dwelling. The distant shading sides are named from the front door, so a stated band
/// or roof shading needs it.
fn heated_corridor_needs_no_door(ctx: &Ctx) -> bool {
    let flat = ctx.model["General"]["build_type"]
        .as_str()
        .is_some_and(crate::is_flat_or_maisonette);
    let no_side_stated = shading::stated(&ctx.settings).is_ok_and(|sides| {
        !sides.values().any(|side| {
            side.get("shading_fraction").is_some() || side.get("roof_shading").is_some()
        })
    });
    flat && no_side_stated
}

/// The front door: the door marked `is_front_door`, or the model's only door.
fn front_door<'e>(ctx: &mut Ctx, doors: &[&'e El<'e>]) -> Option<&'e El<'e>> {
    let marked: Vec<&El> = doors
        .iter()
        .copied()
        .filter(|d| d.flag("is_front_door"))
        .collect();
    let names = |doors: &[&El]| quoted(&doors.iter().map(|d| d.name).collect::<Vec<_>>());
    match (marked.as_slice(), doors) {
        ([front], _) => Some(front),
        // The only door needs no mark.
        ([], [only]) => Some(only),
        ([], []) => {
            let corridor = ctx.settings.raw(HEAT_LOSS_CORRIDOR).and_then(Value::as_str);
            let fix = match corridor {
                Some("heated_corridor") if heated_corridor_needs_no_door(ctx) => {
                    ctx.no_front_door = true;
                    return None;
                }
                None if heated_corridor_needs_no_door(ctx) => "Draw the front door, or set Heat loss corridor to Heated corridor in Global Settings > Property if the door opens to one.",
                _ => "Draw the front door.",
            };
            // Its own code: the editor starts the Door tool for it.
            ctx.errors.push(error(
                "NO_FRONT_DOOR",
                "/Zone".into(),
                format!("The model has no door. {fix}"),
            ));
            None
        }
        ([], many) => {
            ctx.errors.push(error("FRONT_DOOR", format!("{}/is_front_door", many[0].path()), format!("The model has doors {}, and none is marked as the front door. Mark the front door.", names(many))));
            None
        }
        (many, _) => {
            ctx.errors.push(error(
                "FRONT_DOOR",
                format!("{}/is_front_door", many[0].path()),
                format!(
                    "Doors {} are each marked as the front door. Mark one door only.",
                    names(many)
                ),
            ));
            None
        }
    }
}

/// What is wrong with a window's glazing sections, each fault on the field that fixes it. The rule: the
/// sections share the window's whole width (the stated widths, and an equal share of the rest for each
/// blank one, make 100%), and each has an opening type. HEMIE holds the width (`window.py`
/// `_check_window_section_width_fractions`) only when it runs. The editor shows these errors, and
/// checks no width itself.
fn section_errors(e: &El, sections: Option<&Value>) -> Vec<ValidationError> {
    /// HEMIE takes a total this far from 1; a hair less, so that no rounding is more lenient.
    const TOTAL_TOLERANCE: f64 = 0.02 - 1e-9;
    let sections = sections.and_then(Value::as_array).map_or(&[][..], |s| s);
    let typed = |s: &Value| {
        s.get("window_type")
            .and_then(Value::as_str)
            .is_some_and(|t| !t.is_empty())
    };
    let mut errors = Vec::new();
    if sections.len() < 2 && !sections.first().is_some_and(typed) {
        errors.push(error("OPENING", format!("{}/window_sections", e.path()), format!("Window '{}' does not state its opening type. Choose its opening type on the window.", e.name)));
    } else {
        for (i, _) in sections.iter().enumerate().filter(|(_, s)| !typed(s)) {
            errors.push(error(
                "OPENING",
                format!("{}/window_sections/{i}/window_type", e.path()),
                format!("Choose the opening type of section {}.", i + 1),
            ));
        }
    }
    let on_width = |i: usize, message: String| {
        error(
            "OPENING",
            format!("{}/window_sections/{i}/width_fraction", e.path()),
            message,
        )
    };
    let percent = |fraction: f64| (fraction * 1000.0).round() / 10.0;
    let (mut total, mut last, mut blank, mut wrong) = (0.0, None, Vec::new(), false);
    for (i, section) in sections.iter().enumerate() {
        let Some(width) = section.get("width_fraction").filter(|w| !w.is_null()) else {
            blank.push((i + 1).to_string());
            continue;
        };
        let share = width.as_f64();
        if sections.len() > 1 && !share.is_some_and(|w| w > 0.0 && w <= 1.0) {
            let is = share.map_or("not a number".into(), |w| format!("{}%", percent(w)));
            errors.push(on_width(i, format!("The width of section {} is {is}. Enter a width above 0% and no more than 100%.", i + 1)));
            wrong = true;
        }
        total += share.unwrap_or_default();
        last = Some(i);
    }
    let Some(last) = last.filter(|_| !wrong) else {
        return errors;
    };
    let fills = (total - 1.0).abs() <= TOTAL_TOLERANCE;
    if sections.len() == 1 {
        if !(fills && total <= 1.0) {
            // The editor shows no width for one section, and clears one on open: the opening type's row.
            let is = sections[0]["width_fraction"]
                .as_f64()
                .map_or("'s width is not a number".into(), |w| {
                    format!(" is {}% of the window's width", percent(w))
                });
            errors.push(error(
                "OPENING",
                format!("{}/window_sections", e.path()),
                format!(
                    "The one glazing section{is}. Add a glazing section, then remove that section."
                ),
            ));
        }
    } else if blank.is_empty() {
        if !fills {
            errors.push(on_width(
                last,
                format!(
                    "The section widths add up to {}%. Change the widths to add up to 100%.",
                    percent(total)
                ),
            ));
        }
    } else if total >= 1.0 - 1e-9 {
        let (which, have) = if blank.len() == 1 {
            ("section", "has")
        } else {
            ("sections", "have")
        };
        errors.push(on_width(last, format!("The section widths add up to {}%, so {which} {} {have} no width. Change the widths to add up to less than 100%.", percent(total), and_list(&blank))));
    }
    errors
}

/// A window, and whether it is in an external element (a wall, roof or bay) rather than a party or
/// sheltered wall. `construction`: the key of the one construction of the group HEM:EPC takes it
/// in (`window_construction`), else its own.
fn window(
    ctx: &mut Ctx,
    e: &El,
    in_external_element: bool,
    construction: Option<&str>,
) -> Option<Value> {
    // DESNZ-defined: the opening type has no default, so the window must state it. The rest of
    // the window is still checked, so that one pass names everything it lacks.
    let sections = e.get("window_sections");
    ctx.errors.extend(section_errors(e, sections));
    let key = match construction {
        Some(key) => key.to_string(),
        None => window_construction(ctx, &[e], in_external_element),
    };
    let mut w = ctx.with_age_band(
        &[e],
        json!({"width": e.num("width"), "height": e.num("height"), "window_sections": sections, "construction": key}),
    );
    // The window's own age, else the window row's; with neither, HEMIE takes the wall's (`wall.py`).
    if w.get("age_band").is_none() {
        if let Some(band) = ctx.settings.window_age_band() {
            w["age_band"] = band;
        }
    }
    // Derived from the model: background vents drawn in this window.
    let mut vents = Vec::new();
    for row in window_vents(ctx.settings.csv, e.name) {
        let name = row.get("Name").and_then(Value::as_str).unwrap_or_default();
        match row.get("area_cm2").and_then(Value::as_f64) {
            Some(area) => vents.push(json!({"area": area, SOURCE: vent_path(name)})),
            None => {
                ctx.errors.push(error("VENT", json_pointer(&["InfiltrationVentilation", name]), format!("Air vent '{name}' in window '{}' has no area. HEM:EPC gives each air vent an area. Enter the area of the air vent.", e.name)));
            }
        }
    }
    if !vents.is_empty() {
        w["passive_vents"] = Value::Array(vents);
    }
    if let Some(vents) = systems::host_vents(ctx, e.name) {
        w["mechanical_vents"] = vents;
    }
    // Derived from the model: a window with a vent drawn in it has a trickle vent (HEMIE takes none as no trickle vent).
    if window_vents(ctx.settings.csv, e.name).next().is_some() {
        w["has_trickle_vent"] = json!(true);
    } else if e.get("has_trickle_vent").and_then(Value::as_bool) == Some(true) {
        // An older file's stated flag, with no vent drawn: the run takes no trickle vent, and says so.
        ctx.notices.push(notice(&e.path(), format!("Window '{}' is marked as having a trickle vent, but no air vent is drawn in it. The calculation uses none. To include one, add a trickle vent to '{}', with its area.", e.name, e.name)));
    }
    // The assessor's choice, else from the window's storey (method-note: epc-window-security-risk).
    if let Some(risk) = security::security_risk(ctx, e) {
        w["is_security_risk"] = json!(risk);
    }
    shading::close(ctx, e, &mut w);
    sections.is_some().then_some(w)
}

/// A window's fields that HEMIE uses only in a party or sheltered wall (`window.py`).
const UNREAD_IN_EXTERNAL: [&str; 2] = ["areal_heat_capacity", "mass_distribution_class"];

/// The one construction of a window, or of glazing HEM:EPC takes as one window (a bay's front, its
/// sides, a conservatory wall or roof): stated U-values that differ go in weighted by width × height
/// (`construction_by_area`, which names a glazing with no size). In an external element HEMIE also
/// takes its g-value and frame area fraction (`window.py` `_external_window_building_element`): each
/// is stated, or comes from the glazing type or the frame material. The editor shows that value in the
/// blank field, and on the chip that goes back to it from a stated one. In a party or sheltered wall
/// HEMIE uses neither, but there alone it uses the heat capacity and mass distribution, so elsewhere
/// a stated one is not read, and a notice says so on its window (`UNREAD_IN_EXTERNAL`).
fn window_construction(ctx: &mut Ctx, windows: &[&El], in_external_element: bool) -> String {
    let unread: &[&str] = if in_external_element {
        &UNREAD_IN_EXTERNAL
    } else {
        &[]
    };
    // Only a value stated on the window itself: the Window row's is a default for every window.
    for (e, field) in windows
        .iter()
        .flat_map(|e| unread.iter().map(move |field| (e, *field)))
        .filter(|(e, field)| e.get(field).is_some_and(|v| v.as_str() != Some("")))
    {
        let words = crate::metadata_labels::field_words(field);
        ctx.notices.push(SchemaOmission {
            code: crate::target_mappings::TARGET_UNUSED_INPUT.into(),
            ..notice(
                &format!("{}/{field}", e.path()),
                format!("Window '{}': HEM:EPC uses a window's {words} only in a party wall or a wall to an unheated space, so the run leaves it out. Remove the value.", e.name),
            )
        });
    }
    let size = Some(["width", "height"].as_slice());
    let key = ctx.construction_by_area("window", windows, &[], size, unread);
    if !in_external_element {
        return key;
    }
    let c = &ctx.constructions.by_name[&key];
    let has = |k: &str| c.get(k).is_some_and(|v| !v.is_null());
    // Asked for with a documented U- and g-value too.
    if !has("frame_material") && !has("frame_area_fraction") {
        ctx.settings.lacks("window", "frame_material", windows);
    }
    let tables = &crate::shared_tables::HEMIE;
    for (field, given_by, from, values) in [
        (
            "frame_area_fraction",
            "frame_material",
            "the frame material",
            &tables.frame_area_fraction.by_frame_material,
        ),
        (
            "g_value",
            "glazing_type",
            "the glazing type",
            &tables.g_value.by_glazing_type,
        ),
    ] {
        let given = c.get(given_by).and_then(Value::as_str);
        let value = values.iter().find(|(v, _)| Some(v.as_str()) == given);
        let Some((_, value)) = value else {
            continue;
        };
        for e in windows {
            let stated = e.get(field).is_some();
            // The Window row states it: that is what the blank field takes.
            if has(field) && !stated {
                continue;
            }
            ctx.derived.push(crate::DerivedDefault {
                from: Some(from.into()),
                stated,
                path: json_pointer(&["Window Elements", e.name]),
                field: field.into(),
                value: json!(value),
            });
        }
    }
    key
}

/// Derived from the model: the Vulcan ground floor type and the element's documented U-value.
fn floor(ctx: &mut Ctx, g: &El, total_area: f64) -> Option<Value> {
    if is_park_home(ctx.model) {
        let key = ctx.construction("park_home_floor", &[g], &[]);
        return Some(ctx.with_age_band(
            &[g],
            json!({"floor_type": "park home", "construction": key}),
        ));
    }
    let (floor_type, construction_type) = match g.text("floor_type") {
        Some("Slab_no_edge_insulation") => (
            "slab no edge insulation",
            "not_edge_insulated_ground_attached_floor",
        ),
        Some("Slab_edge_insulation") => (
            "slab with edge insulation",
            "edge_insulated_ground_attached_floor",
        ),
        Some("Suspended_floor") => ("suspended", "suspended_floor"),
        Some("Heated_basement") => ("heated basement", "heated_basement_floor"),
        Some("Unheated_basement") => ("unheated basement", "unheated_basement_floor"),
        None => {
            ctx.errors.push(error(
                "FLOOR",
                format!("{}/floor_type", g.path()),
                format!(
                    "'{}' has no floor type. Choose the floor type on the floor.",
                    g.name
                ),
            ));
            return None;
        }
        other => {
            // Only an imported or hand-edited file holds a type the editor does not offer.
            ctx.errors.push(error("FLOOR", format!("{}/floor_type", g.path()), format!("Ground floor '{}' has floor type '{}', which Vulcan does not know. Choose its Floor type: {}.", g.name, other.unwrap_or_default(), choices(&ground_floor_labels(), "; "))));
            return None;
        }
    };
    let mut extra = Vec::new();
    if construction_type == "edge_insulated_ground_attached_floor" {
        match edge_insulation(ctx, g) {
            Some(edge) => {
                let kinds: Vec<&str> = edge
                    .as_object()
                    .into_iter()
                    .flat_map(|kinds| kinds.keys().map(String::as_str))
                    .collect();
                ctx.constructions.evidence.insert(
                    format!("{}{}", g.path(), json_pointer(&["edge_insulation"])),
                    format!(
                        "'{}' states its edge insulation: {}",
                        g.name,
                        kinds.join(", ")
                    ),
                );
                extra.push(("edge_insulation", edge))
            }
            None if ctx
                .row_for(construction_type, &[g])
                .contains_key("edge_insulation") => {}
            // DESNZ-defined: edge insulation known to be present with no details takes the
            // standard configuration (vertical, 0.26 m deep, 25 mm mineral wool; HEMIE's
            // EdgeInsulationVertical defaults). The editor
            // shows these as the fields' placeholders.
            None => extra.push(("edge_insulation", json!({"vertical": {}}))),
        }
    }
    let band = floor_band(ctx, g);
    // Decided before the construction is registered, from the element's own thickness or else
    // the setting's, so the assumption gives this floor its own construction rather than
    // changing one it shares with an insulated floor.
    let stated = g.get("insulation_thickness").cloned().or_else(|| {
        ctx.row_for(construction_type, &[g])
            .remove("insulation_thickness")
    });
    // method-note: epc-floor-construction-resistance. The floor's construction resistance (its
    // build-up's) goes to HEMIE as insulation of a stated conductivity on HEMIE's own material
    // resistance for the floor type, so HEMIE's resistance is the floor's. HEMIE has no field for
    // the resistance itself, and it pairs a U-value with the resistance it builds: from the age
    // band, HEM then stops when the two disagree (`r_vi should be greater than zero`).
    let resistance = g.num("thermal_resistance_floor_construction");
    // The floor's resistance goes as insulation of HEMIE's own default conductivity: any value
    // gives the same resistance, and this one keeps the thickness HEMIE shows plausible.
    let (limits, conductivity) = (
        floor_limits(),
        floor_limits().insulation_thermal_conductivity,
    );
    // An element's own thickness wins; the fabric default's gives way to the element's resistance.
    let mut derive_u = false;
    let from_resistance = match (resistance, g.get("insulation_thickness")) {
        (Some(r), None) => {
            let material = limits.deck_resistance(floor_type);
            derive_u = r >= material;
            if r < material {
                ctx.notices.push(notice(&format!("{}/thermal_resistance_floor_construction", g.path()), format!("'{}' states a construction resistance of {r} m²K/W, less than the {material} m²K/W HEM:EPC gives a suspended floor's deck. The run uses {material} m²K/W.", g.name)));
            }
            let mm = ((r - material).max(0.0) * conductivity * 1000.0 * 1e6).round() / 1e6;
            extra.push(("insulation_thermal_conductivity", json!(conductivity)));
            ctx.constructions.evidence.insert(
                format!(
                    "{}{}",
                    g.path(),
                    json_pointer(&["thermal_resistance_floor_construction"])
                ),
                format!("'{}' states its construction resistance: {r} m²K/W", g.name),
            );
            Some(mm)
        }
        (Some(_), Some(_)) => {
            ctx.notices.push(notice(&format!("{}/insulation_thickness", g.path()), format!("'{}' states an insulation thickness and a construction resistance. HEM:EPC uses the insulation thickness.", g.name)));
            None
        }
        _ => None,
    };
    let uninsulated = match from_resistance.or_else(|| stated.as_ref().and_then(Value::as_f64)) {
        Some(thickness) => thickness == 0.0,
        // HEMIE's default by age band (`engine_facts` `floor_insulation_mm`).
        None => band
            .as_deref()
            .and_then(band_index)
            .is_some_and(|i| defaults().floor_insulation_mm[i] == 0.0),
    };
    if floor_type != "suspended" && uninsulated {
        extra.push(("insulation_thickness", json!(UNINSULATED_FLOOR_MM)));
    } else if let Some(mm) = from_resistance {
        extra.push(("insulation_thickness", json!(mm)));
    }
    // A floor that states its construction resistance (its build-up's) and no U-value takes the
    // U-value the floor calculation gives from the whole storey's ground floor, as on a new build
    // (`builder.rs` `derive_ground_u_values`).
    // Only when HEMIE takes that resistance: else HEMIE works the U-value out itself.
    if g.get("u_value").is_none() && derive_u {
        if let Some(u) = ctx.model["Zone"][g.zone]["BuildingElement"][g.name]["u_value"].as_f64() {
            ctx.constructions.evidence.insert(
                format!("{}{}", g.path(), json_pointer(&["u_value"])),
                format!("'{}' takes its U-value {u} from its construction resistance and the whole ground floor", g.name),
            );
            extra.push(("u_value", json!(u)));
        }
    }
    let key = ctx.construction(construction_type, &[g], &extra);
    // method-note: epc-floor-u-value-limit. HEMIE (0.18.1 `floor.py`) sends a stated
    // U-value with the resistance it builds, its material's plus the insulation's (by age band,
    // `insulation_thickness`, when not stated), and HEM stops when the U-value is too high for it
    // (`engine_facts`, `u_value_limit`). Said on the floor, or on the
    // value that gives the U-value, rather than when the run stops.
    let c = &ctx.constructions.by_name[&key];
    if let Some(u) = c.get("u_value").and_then(Value::as_f64) {
        if let Some(r) = floor_resistance(c, floor_type, band.as_deref()) {
            let most = limits.u_value_limit(r);
            if u >= most {
                let on = |field: &str| format!("{}{}", g.path(), json_pointer(&[field]));
                let stated_r = if from_resistance.is_some() {
                    Some((
                        "thermal_resistance_floor_construction",
                        "a construction resistance",
                    ))
                } else if g.get("insulation_thickness").is_some() {
                    Some(("insulation_thickness", "an insulation thickness"))
                } else {
                    None
                };
                let (path, message) = match (g.get("u_value").is_some() || derive_u, stated_r) {
                    (true, Some((field, what))) => (on(field), format!("Ground floor '{}' has U-value {u} and {what} that gives {r:.2} m²K/W, which HEM:EPC cannot take together: that resistance allows a U-value below {most:.2} only. Change one of the two values.", g.name)),
                    (true, None) => (on("u_value"), format!("Ground floor '{}' has U-value {u}, but HEM:EPC takes its construction resistance as {r:.2} m²K/W, which allows a U-value below {most:.2} only. Give the floor's construction resistance or insulation thickness, or check the U-value.", g.name)),
                    (false, stated_r) => {
                        let fix = if stated_r.is_some() { "" } else { ", or give the floor's construction resistance or insulation thickness" };
                        (format!("/Metadata/{SETTING}construction_{construction_type}"), format!("The {} fabric default has U-value {u}, but HEM:EPC takes the construction resistance of ground floor '{}' as {r:.2} m²K/W, which allows a U-value below {most:.2} only. Change the U-value in Global Settings > Fabric{fix}.", crate::metadata_labels::value_words(construction_type), g.name))
                    }
                };
                ctx.errors.push(error("FLOOR", path, message));
            }
        }
    }
    Some(ctx.with_age_band(
        &[g],
        json!({"floor_type": floor_type, "construction": key, "total_area": total_area}),
    ))
}

/// A floor's age band: its own, else the model's.
fn floor_band(ctx: &Ctx, g: &El) -> Option<String> {
    g.text("age_band")
        .or_else(|| {
            ctx.settings
                .raw(&format!("{SETTING}age_band"))
                .and_then(Value::as_str)
        })
        .map(str::to_string)
}

/// Derived from the model: the floor's edge insulation items (horizontal width, vertical depth,
/// each with its thermal resistance, or its thickness, material and thermal conductivity) in the
/// existing-building form, as stated; None when it states none.
fn edge_insulation(ctx: &mut Ctx, g: &El) -> Option<Value> {
    let mut edge = Map::new();
    for item in g.get("edge_insulation")?.as_array()? {
        let kind = item["type"].as_str().unwrap_or_default();
        let size = if kind == "horizontal" {
            "width"
        } else {
            "depth"
        };
        let mut value = Map::new();
        if let Some(r) = item["edge_thermal_resistance"].as_f64() {
            value.insert("thermal_resistance".into(), json!(r));
        }
        for field in [size, "thickness", "thermal_conductivity"] {
            if let Some(v) = item[field].as_f64() {
                value.insert(field.into(), json!(v));
            }
        }
        if let Some(material) = item["material"].as_str() {
            // HEMIE takes an edge insulation material's conductivity from its own table
            // (`insulation_conductivity`), which has none for XPS: the conductivity of HEMIE's wall
            // material XPS stands in.
            // method-note: epc-xps-conductivity
            // A stated resistance needs none.
            let xps = engine_facts::material_conductivity("XPS")
                .expect("HEMIE's wall materials include XPS");
            if material == "XPS"
                && !value.contains_key("thermal_conductivity")
                && !value.contains_key("thermal_resistance")
            {
                value.insert("thermal_conductivity".into(), json!(xps));
                ctx.notices.push(notice(&g.path(), format!("Ground floor '{}': its XPS {kind} edge insulation states no thermal conductivity, so it takes the default {xps} W/m·K. State the thermal conductivity to change the default.", g.name)));
            }
            value.insert("material".into(), json!(material));
        }
        if matches!(kind, "horizontal" | "vertical") {
            edge.insert(kind.into(), Value::Object(value));
        }
    }
    (!edge.is_empty()).then_some(Value::Object(edge))
}

/// Derived from the model: U from an element's construction resistance and HEM's surface
/// resistances (BS EN ISO 13789 coefficients: radiative 5.13, convective 2.5 sideways, 5.0
/// upwards, 0.7 downwards; outside 20 + 4.14).
fn u_from_r(construction_type: &str, r: f64) -> f64 {
    let h_ci = match construction_type {
        t if t.ends_with("_roof") => 5.0,
        t if t.ends_with("_floor") => 0.7,
        _ => 2.5,
    };
    1.0 / (r + 1.0 / (5.13 + h_ci) + 1.0 / (20.0 + 4.14))
}

/// The U-value a wall's construction gives HEMIE, when the converter knows it: its build-up's
/// resistance, its own U-value or resistance, else the model's setting (as `construction` ranks
/// them). None when HEMIE works it out from the wall type and age band.
fn known_u(ctx: &mut Ctx, construction_type: &str, e: &El) -> Option<f64> {
    let resistance = e
        .get("vulcan_assembly_v1")
        .and_then(|b| b.get("thermalResistanceConstruction_m2K_W"))
        .and_then(Value::as_f64)
        .or_else(|| {
            e.num("u_value")
                .is_none()
                .then(|| e.num("thermal_resistance_construction"))
                .flatten()
        });
    match (resistance, e.num("u_value")) {
        (Some(r), _) => Some(u_from_r(construction_type, r)),
        (None, Some(u)) => Some(u),
        (None, None) => ctx
            .row_for(construction_type, &[e])
            .get("u_value")
            .and_then(Value::as_f64),
    }
}

/// The roof part (from the geometry editor) all the planes belong to: its shape and pitch
/// choice, when every plane is a member of the same one and they agree on both.
fn roof_part<'a>(planes: &[&El<'a>]) -> Option<(&'a str, Option<&'a Value>)> {
    let tags: Vec<&Value> = planes
        .iter()
        .map(|p| p.get("hemie_bundle").filter(|t| t["kind"] == "roof"))
        .collect::<Option<_>>()?;
    let first = tags.first()?;
    tags.iter()
        .all(|t| {
            t["bundle_id"] == first["bundle_id"]
                && t["shape"] == first["shape"]
                && t.get("pitch_choice") == first.get("pitch_choice")
        })
        .then(|| {
            (
                first["shape"].as_str().unwrap_or_default(),
                first.get("pitch_choice").filter(|v| !v.is_null()),
            )
        })
}

/// The pitched roof's slope orientation: an edge orientation of the top storey's minimum
/// rectangle, as HEMIE requires (DESNZ-defined). The plane's own orientation only picks which
/// side (rule: slope orientation comes from the ring).
fn slope(top_ring: &[P], toward: f64, orient: &dyn Fn(P) -> f64) -> (f64, P) {
    let rect = min_rectangle(top_ring);
    (0..4)
        .map(|i| {
            let (a, b) = (rect[i], rect[(i + 1) % 4]);
            let d = unit(sub(b, a));
            (orient(sub(b, a)), [d[1], -d[0]])
        })
        .min_by(|x, y| bearing_gap(x.0, toward).total_cmp(&bearing_gap(y.0, toward)))
        .expect("four edges")
}

/// The path of the Use choice of the roof part `member` is in: its anchor, the member that holds
/// its parameters, among `planes` (every plane or anchor of the model: the anchor can be over another
/// wing than `member`). None for a room drawn by hand.
fn use_choice(planes: &[&El], member: &El) -> Option<String> {
    let roof = |e: &El| {
        e.get("hemie_bundle")
            .filter(|t| t["kind"] == "roof")
            .map(|t| t["bundle_id"].clone())
    };
    let id = roof(member)?;
    (planes.iter())
        .find(|p| {
            roof(p).as_ref() == Some(&id)
                && p.get("hemie_bundle")
                    .is_some_and(|t| t["parameters"].is_object())
        })
        .map(|anchor| crate::json_pointer_child(&anchor.path(), "use"))
}

/// Ours: the way down a roof plane, square to its eaves: the outward side of its longest edge that
/// faces nearer the way the plane does (`toward`, `nearer`) than the way square to it. A plane's own minimum rectangle
/// (`slope`) can lie along a hip: a triangle has as small a rectangle on one of its slanted sides
/// as on its eaves.
fn eaves_way(pts: &[P], toward: f64, orient: &dyn Fn(P) -> f64) -> (f64, P) {
    let ring = if signed_area(pts) < 0.0 {
        pts.iter().rev().copied().collect()
    } else {
        pts.to_vec()
    };
    let sides: Vec<(f64, P, f64)> = edges(&ring)
        .filter(|(a, b)| dist(*a, *b) > GEOMETRY.outline_tol_m)
        .map(|(a, b)| {
            let d = unit(sub(b, a));
            (orient(sub(b, a)), [d[1], -d[0]], dist(a, b))
        })
        .collect();
    // The longest edge nearer the plane's way than 45° (`nearer`): a short jog in the eaves that faces nearer
    // that way is not the eaves. With none (a plane at its edges' corners), the nearest way.
    let near = |x: &&(f64, P, f64)| nearer(bearing_gap(x.0, toward));
    let gap = |x: &&(f64, P, f64)| bearing_gap(x.0, toward);
    let side = (sides.iter().filter(near))
        .max_by(|x, y| x.2.total_cmp(&y.2))
        .or_else(|| sides.iter().min_by(|x, y| gap(x).total_cmp(&gap(y))))
        .expect("a heated slope has an area, so edges");
    (side.0, side.1)
}

fn roof_windows(
    ctx: &mut Ctx,
    windows: &[&El],
    hosts: &[&El],
    placed: &mut BTreeSet<String>,
) -> Vec<Value> {
    // A roof plane two parts share places its windows in the first.
    let unplaced: Vec<&&El> = windows
        .iter()
        .filter(|w| {
            let on = |h: &&El| w.host() == Some(h.name) && w.is_over(h);
            hosts.iter().any(on) && !placed.contains(w.name)
        })
        .collect();
    unplaced
        .into_iter()
        .filter_map(|w| {
            placed.insert(w.name.to_string());
            window(ctx, w, true, None)
        })
        .collect()
}

/// `at`: the path of an element of the part (its first wall), for an error on the part's roof.
// Each argument is one of the part's own inputs, as for `room_in_roof`.
#[allow(clippy::too_many_arguments)]
fn roof(
    ctx: &mut Ctx,
    planes: &[&El],
    windows: &[&El],
    part: &str,
    at: &str,
    top_ring: &[P],
    orient: &dyn Fn(P) -> f64,
    placed: &mut BTreeSet<String>,
) -> Option<Value> {
    let (flat, pitched): (Vec<&El>, Vec<&El>) =
        planes.iter().partition(|p| p.num("pitch") == Some(0.0));
    let heated: Vec<&El> = pitched
        .iter()
        .copied()
        .filter(|p| !p.flag("is_unheated_pitched_roof"))
        .collect();
    // ours (interim): HEMIE has no vaulted ceiling (heated slopes over a storey), so it is
    // entered as a loft roof whose documented U keeps the slopes' heat loss over the plan
    // footprint HEMIE applies it to. That needs one U-value from the slopes.
    let stating: Vec<&El> = (pitched.iter().copied())
        .filter(|p| !p.build_up_refused())
        .collect();
    let vault_u = match heated.first().filter(|_| !stating.is_empty()) {
        None => None,
        Some(p) => {
            let us: Vec<Option<f64>> = stating
                .iter()
                .map(|e| {
                    e.num("u_value").or_else(|| {
                        e.num("thermal_resistance_construction")
                            .map(|r| u_from_r("unheated_pitched_roof", r))
                    })
                })
                .collect();
            // The roof part's name when every slope is in that one part (its anchor carries the
            // name), else the slope's own.
            let tags: Option<Vec<&Value>> = pitched
                .iter()
                .map(|e| e.get("hemie_bundle").filter(|t| t["kind"] == "roof"))
                .collect();
            let who = tags
                .filter(|t| t.iter().all(|x| x["bundle_id"] == t[0]["bundle_id"]))
                .and_then(|t| t.iter().find_map(|x| x["bundle_name"].as_str()))
                .map_or_else(
                    || format!("roof '{}' and the slopes with it", p.name),
                    |n| format!("{n}'s slopes"),
                );
            match us[0] {
                Some(u) if us.iter().all(|x| *x == Some(u)) => Some((u, p.name, p.path())),
                _ => {
                    // The fix names the slopes with no U-value: the slopes the assessor sees
                    // may already have one (a hip end or a slope over the loft may not).
                    let blank: Vec<&str> = stating
                        .iter()
                        .zip(&us)
                        .filter(|(_, u)| u.is_none())
                        .map(|(e, _)| e.name)
                        .collect();
                    let give = if blank.len() == pitched.len() {
                        who.clone()
                    } else {
                        quoted(&blank)
                    };
                    let message = if us.contains(&None) {
                        format!("Give {give} a U-value: HEM:EPC has no default for a vaulted ceiling (heated slopes over a storey).")
                    } else {
                        format!("Give {who} one U-value: HEM:EPC takes a vaulted ceiling (heated slopes over a storey) as one loft roof.")
                    };
                    ctx.errors.push(error("ROOF", p.path(), message));
                    return None;
                }
            }
        }
    };
    let result = if !flat.is_empty() && !pitched.is_empty() {
        // Over separate areas they split the part (`parts::split`).
        ctx.errors.push(error("ROOF", flat[0].path(), format!("Building part '{part}' has flat roof '{}' and pitched roof '{}'. HEM:EPC gives each building part one roof. {}", flat[0].name, pitched[0].name, parts::unsplit_roofs(&flat, &pitched, top_ring))));
        None
    } else if !flat.is_empty() {
        let park_home = is_park_home(ctx.model);
        let construction_type = if park_home {
            "park_home_flat_roof"
        } else {
            "flat_roof"
        };
        let key = ctx.construction(construction_type, &flat, &[]);
        let roof_type = if park_home {
            "Park Home Flat".to_string()
        } else {
            format!("{} Flat", roof_kind(ctx.insulation_location(), true))
        };
        let lights = roof_windows(ctx, windows, &flat, placed);
        Some(ctx.with_age_band(
            &flat,
            json!({"roof_type": roof_type, "construction": key, "windows": lights}),
        ))
    } else if !pitched.is_empty() {
        if let Some(slope) = pitched.iter().find(|p| {
            windows
                .iter()
                .any(|w| w.host() == Some(p.name) && w.is_over(p) && !placed.contains(w.name))
        }) {
            // Loft windows are left out above, so this is a vaulted ceiling's slope.
            ctx.errors.push(error("ROOF", slope.path(), format!("Roof '{}' is a vaulted ceiling with a roof window. HEM:EPC takes a vaulted ceiling as a loft roof, which has no windows. Delete the roof window, or draw the roof as a room in the roof.", slope.name)));
            return None;
        }
        let measured = sloped_measurements(ctx, &pitched)?;
        let part_pitch = roof_part(&pitched);
        let two_pitch = part_pitch
            .map(|(shape, _)| shape)
            .filter(|shape| matches!(*shape, "mansard" | "gambrel"));
        // Derived from the model: a roof part drawn at a picked category goes as that category;
        // one with no pick sends no pitch (HEMIE applies its own); otherwise a custom pitch.
        let category = match part_pitch {
            Some((_, choice)) if two_pitch.is_none() => match choice {
                None => Some(None),
                Some(Value::String(c)) => Some(Some(c.as_str())),
                Some(_) => None,
            },
            _ => None,
        };
        let sides = slope_sides(measured.iter().map(|m| m.orientation));
        let away = slope_away();
        let pitch_type = match sides.as_slice() {
            [_] => "mono",
            [a, b] if bearing_gap(*a, *b) > away => "dual",
            [_, _] => {
                // Slopes that face two ways over separate areas split the part (`parts::split`).
                let way = |k: usize| -> Vec<&El> {
                    pitched
                        .iter()
                        .zip(&measured)
                        .filter(|(_, m)| nearer(bearing_gap(sides[k], m.orientation)))
                        .map(|(p, _)| *p)
                        .collect()
                };
                ctx.errors.push(error("ROOF", pitched[0].path(), format!("The pitched roof of building part '{part}' has slopes that face two ways that are not opposite. HEM:EPC takes mono or dual pitched roofs. {}", parts::unsplit_roofs(&way(0), &way(1), top_ring))));
                return None;
            }
            _ => {
                // ours: HEMIE has no hipped roof, so a hipped roof
                // is dual pitch, reported.
                if two_pitch.is_none() {
                    ctx.notices.push(notice(
                        &pitched[0].path(),
                        format!(
                            "Building part '{part}': HEM:EPC takes the hipped roof of {} slopes as a dual pitch roof.",
                            sides.len()
                        ),
                    ));
                }
                "dual"
            }
        };
        // method-note: epc-roof-dual-pitch
        // ours: HEMIE takes one pitch per roof, so a mansard or gambrel roof (two pitches) is
        // dual at the area-weighted mean pitch, reported.
        if let Some(shape) = two_pitch {
            ctx.notices.push(notice(
                &pitched[0].path(),
                format!("Building part '{part}': HEM:EPC takes the {shape} roof as a dual pitch roof, at the average pitch of its slopes, weighted by area."),
            ));
        }
        let main = &measured[largest(&measured)];
        let (slope_orientation, _) = slope(top_ring, main.orientation, orient);
        // ours: one pitch per roof, the area-weighted mean of its
        // planes, reported.
        let (area, weighted) = measured
            .iter()
            .fold((0.0, 0.0), |(a, w), m| (a + m.area, w + m.area * m.pitch));
        // Slopes of one pitch, as the notice shows it, and one picked category have nothing to average.
        let given = |k: usize| {
            let picked = pitched[k].get("hemie_bundle");
            let picked = picked.and_then(|t| t["pitch_choice"].as_str());
            (format!("{:.1}", measured[k].pitch), picked)
        };
        let differ = (1..measured.len()).any(|k| given(k) != given(0));
        if differ && category.is_none() {
            let planes: Vec<String> = pitched
                .iter()
                .zip(&measured)
                .enumerate()
                .map(|(k, (p, m))| {
                    let picked = given(k)
                        .1
                        .map_or(String::new(), |c| format!(" ({c} picked)"));
                    format!("'{}' {}° over {} m²{picked}", p.name, m.pitch, m.area)
                })
                .collect();
            ctx.notices.push(notice(
                &pitched[0].path(),
                format!(
                    "Building part '{part}': HEM:EPC takes one pitch for the roof: {:.1}°, the average of {}, weighted by area.",
                    weighted / area,
                    planes.join(", ")
                ),
            ));
        }
        rectangularity_notice(ctx, part, &pitched[0].path(), top_ring);
        let park_home = is_park_home(ctx.model);
        let thatched = ctx.agreed(&pitched, "thatched") == Some(&json!(true));
        let construction_type = match (park_home, thatched) {
            (true, _) => "park_home_pitched_roof",
            (false, true) => "thatched_roof",
            (false, false) => "unheated_pitched_roof",
        };
        let mut extra = Vec::new();
        // method-note: epc-vaulted-ceiling
        if let Some((u_slope, name, vaulted)) = vault_u {
            let plan: f64 = measured
                .iter()
                .map(|m| m.area * m.pitch.to_radians().cos())
                .sum();
            let u = u_slope * area / plan;
            extra.push(("u_value", json!(u)));
            // What the roof does not take as stated (`construction_by_area`).
            let keys = element_override_keys(construction_type);
            let unused: Vec<&str> = pitched
                .iter()
                .filter(|p| !heated_slope(p))
                .filter(|p| {
                    (keys.iter().filter(|k| !SURFACE.contains(k)))
                        .any(|k| p.get(k).is_some() && p.get(k) != heated[0].get(k))
                })
                .map(|p| p.name)
                .collect();
            let mut also = String::new();
            if heated.iter().any(|p| {
                states_roof_location(p)
                    && p.text("insulation_location") != Some(roof_locations(false).1)
            }) {
                also.push_str(" The insulation of the heated slopes is entered at the rafters.");
            }
            if !unused.is_empty() {
                also.push_str(&format!(" The insulation details of {} are not used: HEM:EPC takes one insulation for the roof, that of its heated slopes.", quoted(&unused)));
            }
            ctx.notices.push(notice(&vaulted, format!("Building part '{part}': vaulted ceiling '{name}' entered as a loft roof with the slopes' heat loss (U {u_slope:.2} × slope area ÷ plan area = {u:.3}; interim). The heated volume under the slopes is not counted.{also}")));
        }
        let key = ctx.construction(construction_type, &pitched, &extra);
        let roof_type = match (park_home, thatched) {
            (true, _) => "Park Home Pitched".to_string(),
            (false, true) => "Thatched Pitched (Unheated)".to_string(),
            (false, false) => format!(
                "{} Pitched (Unheated)",
                roof_kind(ctx.insulation_location(), false)
            ),
        };
        let mut roof = json!({"roof_type": roof_type, "construction": key, "pitch_type": pitch_type,
            "slope_orientation": slope_orientation});
        match category {
            Some(Some(c)) => roof["pitch"] = json!(c),
            Some(None) => {}
            None => {
                roof["pitch"] = json!("Custom");
                roof["custom_pitch"] = json!(weighted / area);
            }
        }
        Some(ctx.with_age_band(&pitched, roof))
    } else {
        no_roof(ctx, part, at.into(), "it");
        None
    };
    result
}

/// The error for a building part with no roof over `over`: "it", or some of it. A house's lacks its roof: its own code,
/// and the editor starts the Roof tool. A flat's or maisonette's (or one whose build type is not chosen) may lack a
/// party ceiling instead, which the Roof tool does not draw: the error stays on the wall `at`.
fn no_roof(ctx: &mut Ctx, part: &str, at: String, over: &str) {
    let house = ctx.model["General"]["build_type"]
        .as_str()
        .is_some_and(|t| !crate::is_flat_or_maisonette(t));
    ctx.errors.push(if house {
        error("NO_ROOF", at, format!("Building part '{part}' has no roof drawn over {over}. Draw its roof."))
    } else {
        error("ROOF", at, format!("Building part '{part}' has no roof or party ceiling drawn over {over}. Draw its roof, or the party ceiling of a flat with a dwelling above."))
    });
}

/// The ways a pitched roof's slopes face: each slope joins the first way nearer than 45° to its
/// own orientation (`nearer`). One way is mono, two opposite ways dual, three or more hipped.
fn slope_sides(orientations: impl Iterator<Item = f64>) -> Vec<f64> {
    let mut sides: Vec<f64> = Vec::new();
    for o in orientations {
        if !sides.iter().any(|s| nearer(bearing_gap(*s, o))) {
            sides.push(o);
        }
    }
    sides
}

struct Sloped {
    area: f64,
    pitch: f64,
    orientation: f64,
}

/// Each pitched plane's area, pitch and own orientation; a missing one is an error per plane.
fn sloped_measurements(ctx: &mut Ctx, planes: &[&El]) -> Option<Vec<Sloped>> {
    let measured: Vec<Option<Sloped>> = planes
        .iter()
        .map(|p| {
            let area = ctx.need(p, "area");
            let orientation = ctx.need(p, "orientation360");
            Some(Sloped {
                area: area?,
                pitch: p.num("pitch").expect("a roof plane states its pitch"),
                orientation: orientation?,
            })
        })
        .collect();
    measured.into_iter().collect()
}

/// The index of the largest plane.
fn largest(planes: &[Sloped]) -> usize {
    (0..planes.len())
        .max_by(|&a, &b| planes[a].area.total_cmp(&planes[b].area))
        .expect("one plane or more")
}

/// A room drawn by hand slopes two ways where a heated slope faces away (`slope_away`) from its
/// ridge slope (`ridge_slope`). The editor's `slopesOneWayOf` gives the opposite for a roof part's
/// room (`tests/fixtures/angle_limits.json` holds cases both read).
fn slopes_two_ways(planes: &[Sloped]) -> bool {
    let ridge = planes[ridge_slope(planes)].orientation;
    (planes.iter()).any(|m| bearing_gap(m.orientation, ridge) > slope_away())
}

/// Ours: the slope a room in the roof's ridge runs along: the largest of the way that, with the way
/// opposite, has the most area. A short hipped room's hip can be its largest slope.
fn ridge_slope(planes: &[Sloped]) -> usize {
    // The area of the planes that run the way plane k does or the opposite way, and how many.
    let pair = |k: usize| -> (f64, usize) {
        let way = planes[k].orientation;
        let near = |m: &Sloped, to: f64| nearer(bearing_gap(m.orientation, to));
        (planes.iter())
            .filter(|m| near(m, way) || near(m, way + 180.0))
            .fold((0.0, 0), |(area, n), m| (area + m.area, n + 1))
    };
    let pairs: Vec<(f64, usize)> = (0..planes.len()).map(pair).collect();
    let top = *pairs
        .iter()
        .max_by(|a, b| a.0.total_cmp(&b.0))
        .expect("one plane or more");
    // The ways whose areas are within their planes' rounding (each area is saved to 0.01 m²) of
    // the most go to the larger plane, the last of equal ones: a lean-to whose hip ends meet at
    // the house has two hips of the area of its one main slope.
    (0..planes.len())
        .filter(|&k| top.0 - pairs[k].0 <= 0.005 * (top.1 + pairs[k].1) as f64)
        .reduce(|best, k| {
            if planes[k].area >= planes[best].area {
                k
            } else {
                best
            }
        })
        .expect("one plane or more")
}

/// Rule: HEMIE sizes a pitched roof from the top storey's minimum rectangle (DESNZ-defined), so
/// a non-rectangular part gets a notice.
fn rectangularity_notice(ctx: &mut Ctx, part: &str, at: &str, ring: &[P]) {
    let rect = min_rectangle(ring);
    let fill = signed_area(ring) / signed_area(&rect);
    if fill < 0.99 {
        ctx.notices.push(notice(at, format!("Building part '{part}' is not rectangular ({:.0}% of its minimum rectangle). HEM:EPC sizes its pitched roof from that rectangle.", fill * 100.0)));
    }
}

/// The extent of `points` along `axis` (a unit vector).
fn along(points: &mut dyn Iterator<Item = P>, axis: P) -> f64 {
    let values: Vec<f64> = points.map(|p| dot(p, axis)).collect();
    values.iter().copied().fold(f64::MIN, f64::max)
        - values.iter().copied().fold(f64::MAX, f64::min)
}

/// Ours: building part names, as the user named them in the editor, for the parts in order (the
/// reference part first), from each part's conservatory name and the name of the floor it takes
/// (`parts::part_floors`), which makes it a part. The reference part is "Main" (the editor keeps
/// that name for it); a conservatory takes its name; another part takes its floor's name. HEMIE
/// keys parts by name, so a floor name that is blank, "Main", a conservatory's, or another part's
/// floor's too (one floor under two parts: an L-shaped floor, or parts a roof splits) names no
/// part, and that part takes the next "Extension N" no part is named.
fn part_names(conservatories: &[Option<String>], floors: &[Option<&str>]) -> Vec<String> {
    let named = |name: &str| {
        !name.trim().is_empty()
            && name != MAIN_PART
            && !conservatories.iter().flatten().any(|c| c == name)
            && floors.iter().flatten().filter(|&&f| f == name).count() == 1
    };
    let mut names: Vec<Option<String>> = (0..floors.len())
        .map(|i| match (i, &conservatories[i], floors[i]) {
            (0, _, _) => Some(MAIN_PART.to_string()),
            (_, Some(name), _) => Some(name.clone()),
            (_, None, Some(floor)) => named(floor).then(|| floor.to_string()),
            _ => None,
        })
        .collect();
    let mut extensions = 0;
    for i in 0..names.len() {
        while names[i].is_none() {
            extensions += 1;
            let name = format!("Extension {extensions}");
            if !names.contains(&Some(name.clone())) {
                names[i] = Some(name);
            }
        }
    }
    names.into_iter().flatten().collect()
}

/// The span across `u` (a unit vector) of the `segments` where they cross the line across the
/// ridge at `level` along `v`: the farthest crossing from the nearest. None with fewer than two
/// crossings or no span. A segment along that line (a square gable at the level) does not cross it.
fn span_at(segments: &[(P, P)], u: P, v: P, level: f64) -> Option<f64> {
    // At a step exactly at `level`, both pieces end on the line, so the span takes the wider side.
    let crossings: Vec<f64> = segments
        .iter()
        .filter_map(|&(a, b)| {
            let (da, db) = (dot(a, v) - level, dot(b, v) - level);
            (da * db <= 0.0 && da != db).then(|| dot(add(a, scale(sub(b, a), da / (da - db))), u))
        })
        .collect();
    let span = crossings.iter().copied().fold(f64::MIN, f64::max)
        - crossings.iter().copied().fold(f64::MAX, f64::min);
    (crossings.len() >= 2 && span.is_finite() && span > GEOMETRY.outline_tol_m).then_some(span)
}

/// The extent along `v` of `points`, as (least, most).
fn extent_along(points: impl Iterator<Item = P>, v: P) -> (f64, f64) {
    points.fold((f64::MAX, f64::MIN), |(lo, hi), p| {
        (lo.min(dot(p, v)), hi.max(dot(p, v)))
    })
}

/// The size of a plan made of the `rings` (pieces that do not overlap), as (width, length). The
/// width is the plan's span across `u` (a unit vector) at the middle of its extent along the
/// ridge; the length is its area over that width, so width x length is its area. None when the
/// plan has no span there.
/// method-note: epc-room-in-roof-width
fn plan_size(rings: &[Vec<P>], u: P) -> Option<(f64, f64)> {
    let v = [-u[1], u[0]];
    let (lo, hi) = extent_along(rings.iter().flatten().copied(), v);
    let segments: Vec<(P, P)> = rings.iter().flat_map(|r| edges(r)).collect();
    let width = span_at(&segments, u, v, (lo + hi) / 2.0)?;
    let area: f64 = rings.iter().map(|r| signed_area(r).abs()).sum();
    (area > 0.0).then(|| (width, area / width))
}

/// The size of a room in the roof from its walls, as `plan_size` gives it, over the floor its
/// walls bound: the outline they close (a notch in from a gable keeps its own area), with the walls
/// of the storey beside the room (`RoofRoom::outline`); else, where they leave gaps (knee wall
/// pieces out of line, no gable at an end), the floor between the walls on each side, where every
/// line across the ridge between the room's ends meets them; else the convex hull of the wall ends,
/// when every end is on it; else, for one open chain of walls, the floor it bounds with the line
/// between its ends along a storey wall `against` (`chain_of_walls`). None for any other walls: no
/// floor is known.
fn room_size(walls: &[&El], outline: Option<&[P]>, against: &[&El], u: P) -> Option<(f64, f64)> {
    if let Ok(ring) = ring_of_walls(walls) {
        return plan_size(&[ring], u);
    }
    if let Some(outline) = outline {
        return plan_size(&[outline.to_vec()], u);
    }
    let v = [-u[1], u[0]];
    let segments: Vec<(P, P)> = walls.iter().map(|w| (w.pts[0], w.pts[1])).collect();
    // The span is linear between the levels of the wall ends and of the crossings of two walls,
    // so its middle value on each interval gives that interval's area exactly.
    let mut levels: Vec<f64> = segments
        .iter()
        .flat_map(|(a, b)| [dot(*a, v), dot(*b, v)])
        .collect();
    for (i, &(a, b)) in segments.iter().enumerate() {
        for &(c, d) in &segments[i + 1..] {
            let (e, f) = (sub(b, a), sub(d, c));
            let den = cross(e, f);
            if den.abs() > 1e-12 {
                let t = cross(sub(c, a), f) / den;
                levels.push(dot(add(a, scale(e, t)), v));
            }
        }
    }
    let (lo, hi) = extent_along(walls.iter().flat_map(|w| w.pts.clone()), v);
    levels.retain(|l| (lo..=hi).contains(l));
    levels.sort_by(f64::total_cmp);
    levels.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
    let swept: Option<f64> = levels
        .windows(2)
        .map(|w| Some(span_at(&segments, u, v, (w[0] + w[1]) / 2.0)? * (w[1] - w[0])))
        .sum();
    if let (Some(area), Some(width)) = (swept, span_at(&segments, u, v, (lo + hi) / 2.0)) {
        return Some((width, area / width));
    }
    let ends: Vec<P> = walls.iter().flat_map(|w| w.pts.clone()).collect();
    let hull = convex_hull(&ends);
    let convex = ends
        .iter()
        .all(|p| edges(&hull).any(|(a, b)| seg_dist(*p, a, b) <= GEOMETRY.outline_tol_m));
    if convex {
        return plan_size(&[hull], u);
    }
    // An open chain of walls that is not convex (an L against the house): its floor up to the wall
    // it stands against.
    plan_size(&[chain_of_walls(walls, against).ok()?], u)
}

/// Why an open chain of walls closes no floor (`chain_of_walls`).
#[derive(Debug, PartialEq)]
enum Chain {
    /// The walls are not one open chain.
    NotOne,
    /// The outline they close is not simple: two sides that do not meet at a corner cross or
    /// touch, or two sides that meet fold back along each other.
    Crossing,
    /// The line between the chain's ends does not run along storey walls for its whole length: the
    /// walls at the chain's two ends, by name.
    Open(String, String),
}

/// The corners of `walls` that join end to end in one open chain, in order: the floor they bound
/// with the line between the chain's two ends, where that line runs along the storey walls
/// `against` (the house wall a room over an extension stands against) for its whole length, and
/// the outline they close is simple.
fn chain_of_walls(walls: &[&El], against: &[&El]) -> Result<Vec<P>, Chain> {
    let mut nodes = Vec::new();
    let mut links = Vec::new();
    let named: Vec<&&El> = walls.iter().filter(|w| w.pts.len() >= 2).collect();
    for wall in &named {
        let (a, b) = (
            node_at(&mut nodes, wall.pts[0], GEOMETRY.outline_tol_m),
            node_at(&mut nodes, wall.pts[1], GEOMETRY.outline_tol_m),
        );
        if a == b {
            return Err(Chain::NotOne);
        }
        links.push((a, b));
    }
    let degree = |n: usize| links.iter().filter(|(a, b)| *a == n || *b == n).count();
    let ends: Vec<usize> = (0..nodes.len()).filter(|&n| degree(n) == 1).collect();
    if links.len() < 2 || ends.len() != 2 || (0..nodes.len()).any(|n| degree(n) > 2) {
        return Err(Chain::NotOne);
    }
    let (mut order, mut used) = (vec![ends[0]], vec![false; links.len()]);
    let mut at = ends[0];
    while let Some(i) =
        (0..links.len()).find(|&i| !used[i] && (links[i].0 == at || links[i].1 == at))
    {
        used[i] = true;
        at = if links[i].0 == at {
            links[i].1
        } else {
            links[i].0
        };
        order.push(at);
    }
    if used.contains(&false) {
        return Err(Chain::NotOne);
    }
    let ring: Vec<P> = order.iter().map(|&n| nodes[n]).collect();
    // The closing line runs along storey walls for its whole length: the walls on its line (both
    // ends within the tolerance of it), each as the stretch of the line it covers, leave no gap
    // wider than twice the tolerance.
    let (a, b) = (ring[ring.len() - 1], ring[0]);
    let (way, length) = (unit(sub(b, a)), dist(a, b));
    let off = |p: P| cross(way, sub(p, a)).abs();
    let mut covered: Vec<(f64, f64)> = (against.iter())
        .flat_map(|w| w.pts.windows(2))
        .filter(|s| off(s[0]) <= GEOMETRY.outline_tol_m && off(s[1]) <= GEOMETRY.outline_tol_m)
        .map(|s| {
            let (t0, t1) = (dot(sub(s[0], a), way), dot(sub(s[1], a), way));
            (t0.min(t1), t0.max(t1))
        })
        .collect();
    covered.sort_by(|x, y| x.0.total_cmp(&y.0));
    let mut reach = 0.0;
    for (from, to) in covered {
        if from > reach + 2.0 * GEOMETRY.outline_tol_m {
            break;
        }
        reach = f64::max(reach, to);
    }
    let along = reach >= length - 2.0 * GEOMETRY.outline_tol_m;
    let sides: Vec<(P, P)> = edges(&ring).collect();
    let n = sides.len();
    let apart = |(a, b): (P, P), (c, d): (P, P)| {
        !segments_cross(a, b, c, d)
            && [
                seg_dist(a, c, d),
                seg_dist(b, c, d),
                seg_dist(c, a, b),
                seg_dist(d, a, b),
            ]
            .iter()
            .all(|g| *g > GEOMETRY.outline_tol_m)
    };
    // Two sides that meet at a corner and fold back along each other: the far end of one is on
    // the other.
    let folds = |(a, b): (P, P), (_, d): (P, P)| {
        seg_dist(a, b, d) <= GEOMETRY.outline_tol_m || seg_dist(d, a, b) <= GEOMETRY.outline_tol_m
    };
    let simple = (0..n).all(|i| {
        !folds(sides[i], sides[(i + 1) % n])
            && (i + 2..n)
                .filter(|&j| !(i == 0 && j == n - 1))
                .all(|j| apart(sides[i], sides[j]))
    });
    if !simple {
        return Err(Chain::Crossing);
    }
    if !along {
        let at = |end: usize| {
            let i = (0..links.len()).find(|&i| links[i].0 == end || links[i].1 == end);
            i.map_or_else(String::new, |i| named[i].name.to_string())
        };
        return Err(Chain::Open(at(ends[0]), at(ends[1])));
    }
    Ok(ring)
}

/// Whether segments a-b and c-d cross at a point inside both.
fn segments_cross(a: P, b: P, c: P, d: P) -> bool {
    let side = |p: P, q: P, r: P| cross(sub(q, p), sub(r, p));
    side(a, b, c) * side(a, b, d) < 0.0 && side(c, d, a) * side(c, d, b) < 0.0
}

/// Derived from the model: a room's full width across the ridge (`u`, a unit vector): the extent of
/// the storey under it. Ours, as the room's width (question E151): where that width by the room's
/// `length`, the area HEMIE takes for the room's roof, is not the area `plan` of the parts under the
/// room (an L, or a strip of loft past the room's end), the width that gives that area, so no roof
/// is missing or counted twice.
/// method-note: epc-room-in-roof-width
fn room_full_width(top_ring: &[P], plan: f64, u: P, length: f64) -> f64 {
    let extent = along(&mut top_ring.iter().copied(), u);
    if (extent * length - plan).abs() <= parts::FLOOR_OVERLAP {
        extent
    } else {
        plan / length
    }
}

/// A wall's top Vulcan stepped for the floor zone (`floorZoneWallShape`), over its piece a→b on a
/// storey outline: the top's mean height over the piece, and the share of the piece the step
/// raises (the floor zone over it). None when a point of the top has no height.
fn floor_zone_step(w: &El, a: P, b: P) -> Option<(f64, f64)> {
    let points: Vec<(f64, f64)> = (w.get("geometry_face")?.get("top_profile")?.as_array()?)
        .iter()
        .map(|q| Some((q["t"].as_f64()?, q["h"].as_f64()?)))
        .collect::<Option<_>>()?;
    if points.len() < 2 {
        return None;
    }
    let (low, high) = points
        .iter()
        .fold((f64::MAX, f64::MIN), |(lo, hi), (_, h)| {
            (lo.min(*h), hi.max(*h))
        });
    let along = sub(w.pts[1], w.pts[0]);
    let at = |q: P| (dot(sub(q, w.pts[0]), along) / dot(along, along)).clamp(0.0, 1.0);
    let (t0, t1) = (at(a).min(at(b)), at(a).max(at(b)));
    // The mean of the top over t0..t1, segment by segment (each straight).
    let mean = if t1 - t0 < 1e-9 {
        None
    } else {
        let area: f64 = points
            .windows(2)
            .filter_map(|s| {
                let ((u0, h0), (u1, h1)) = (s[0], s[1]);
                let (lo, hi) = (u0.max(t0), u1.min(t1));
                let at = |t: f64| h0 + (h1 - h0) * (t - u0) / (u1 - u0);
                (hi - lo > 1e-12).then(|| (hi - lo) * (at(lo) + at(hi)) / 2.0)
            })
            .sum();
        Some(area / (t1 - t0))
    }
    .unwrap_or(low);
    let raised = if high - low > 1e-9 {
        ((mean - low) / (high - low)).clamp(0.0, 1.0)
    } else {
        0.0
    };
    // To the micrometre, as a ceiling height: the step's 1 µm rise is no height of its own.
    Some((parts::round_ceiling(mean), raised))
}

/// A wall whose top rises to a peak and falls (a gable), not one of one height (a lean-to's high wall).
/// Ours: where the sloped sides of a gable's top, run on, meet: its top for a gable that rises to
/// a point, the ridge over a half-hip's gable, which stops below it. None for a top that does not
/// rise from both ends.
fn gable_apex(e: &El) -> Option<f64> {
    let points: Vec<(f64, f64)> = (e.get("geometry_face")?.get("top_profile")?.as_array()?)
        .iter()
        .map(|q| Some((q["t"].as_f64()? * e.length(), q["h"].as_f64()?)))
        .collect::<Option<_>>()?;
    let [(x0, h0), (x1, h1), ..] = points[..] else {
        return None;
    };
    let [.., (y1, k1), (y0, k0)] = points[..] else {
        return None;
    };
    let (rise, fall) = ((h1 - h0) / (x1 - x0), (k1 - k0) / (y0 - y1));
    // The two sides meet at x: h0 + rise (x - x0) = k0 + fall (y0 - x).
    (rise > 0.0 && fall > 0.0).then(|| {
        let x = (k0 + fall * y0 - h0 + rise * x0) / (rise + fall);
        h0 + rise * (x - x0)
    })
}

/// A wall whose drawn top varies in height by more than outline_tol_m along it (a gable's top rises toward
/// the ridge; a knee wall's is level).
fn peaked(e: &El) -> bool {
    let heights: Vec<f64> = (e.get("geometry_face"))
        .and_then(|f| f.get("top_profile"))
        .and_then(Value::as_array)
        .map_or_else(Vec::new, |profile| {
            profile.iter().filter_map(|q| q["h"].as_f64()).collect()
        });
    let (lo, hi) =
        (heights.iter()).fold((f64::MAX, f64::MIN), |(lo, hi), h| (lo.min(*h), hi.max(*h)));
    hi - lo > GEOMETRY.outline_tol_m
}

/// Ours: a room in the roof spans the wings of an L or T plan (or more wings) when its floor runs
/// across the ridge (`u`) for at least this many times the width its slopes give: an L's arm or a
/// T's stem does; a notch, a skewed knee wall or knee walls that close in toward an end do not.
const WING: f64 = 1.5;

/// The floor of a room in the roof that is not convex, as its area and its extent across the ridge
/// (`u`), or None for a convex floor (one wing). The floor is the outline its walls close, else (no
/// knee walls) the top storey under its heated slopes; it is not convex where it falls short of its
/// convex hull. A box would take a convex floor with a skewed end or sides that are not parallel
/// (the address estimate draws such storeys) for wings.
fn wings_floor(walls: &[&El], heated: &[&El], top_ring: &[P], u: P) -> Option<(f64, f64)> {
    let (area, across, short) = if let Ok(ring) = ring_of_walls(walls) {
        let (lo, hi) = extent_along(ring.iter().copied(), u);
        let area = signed_area(&ring).abs();
        (area, hi - lo, signed_area(&convex_hull(&ring)).abs() - area)
    } else {
        let rings: Vec<Vec<P>> = std::iter::once(top_ring.to_vec())
            .chain(heated.iter().map(|p| p.pts.clone()))
            .collect();
        let area = parts::plan_area(&rings, |on| on[0] && on[1..].contains(&true));
        // The floor's corners: the storey's corners under a heated slope, the slopes' corners over
        // the storey, and the points where their edges cross.
        let under = |p: &P| heated.iter().any(|h| inside_or_on(*p, &h.pts));
        let crossings = edges(top_ring).flat_map(|(a, b)| {
            (heated.iter().flat_map(|h| edges(&h.pts))).filter_map(move |(c, d)| {
                let (way, other) = (sub(b, a), sub(d, c));
                let turn = cross(way, other);
                let (t, s) = (cross(sub(c, a), other) / turn, cross(sub(c, a), way) / turn);
                ((0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&s))
                    .then(|| add(a, scale(way, t)))
            })
        });
        let corners: Vec<P> = (top_ring.iter())
            .chain(heated.iter().flat_map(|h| h.pts.iter()))
            .copied()
            .filter(|p| inside_or_on(*p, top_ring) && under(p))
            .chain(crossings)
            .collect();
        let (lo, hi) = extent_along(corners.iter().copied(), u);
        (
            area,
            (hi - lo).max(0.0),
            signed_area(&convex_hull(&corners)).abs() - area,
        )
    };
    (short > parts::FLOOR_OVERLAP).then_some((area, across))
}

/// Ours, the one rule for what no roof covers: the plan area (m²), if any, of the outlines `under` that no outline
/// `over` them covers, which HEMIE would take as under the part's one roof (a room's loft: `room_full_width`). None up
/// to the larger of 1 m² and 2%, as `plan_fault`, or where every gap is within an eaves (`EAVES`) of
/// a roof: the strip behind a roof drawn short of a wall is the roof's.
fn bare_plan(under: &[Vec<P>], over: &[&[P]]) -> Option<f64> {
    let bare = |by: f64| {
        let rings: Vec<Vec<P>> = (under.iter().cloned())
            .chain(over.iter().map(|ring| parts::grown(ring, by)))
            .collect();
        let n = under.len();
        parts::plan_area(&rings, |on| {
            on[..n].contains(&true) && !on[n..].contains(&true)
        })
    };
    let plan: f64 = under.iter().map(|ring| signed_area(ring).abs()).sum();
    let drawn = bare(0.0);
    (drawn > f64::max(1.0, 0.02 * plan) && bare(EAVES) > parts::FLOOR_OVERLAP).then_some(drawn)
}

/// How the pieces of a room in the roof's wall came to be one wall (`room_in_roof`).
#[derive(Clone, Copy, PartialEq)]
enum Pieces {
    /// Drawn at the wall's place, in one line.
    Drawn,
    /// Knee wall pieces on one side, not in one line.
    OutOfLine,
    /// The storey wall under an end with no gable drawn.
    StandIn,
}

/// A wall's mean height: from its drawn shape (`shared_walls` reads it), else its height.
fn face_height(ctx: &mut Ctx, e: &El) -> Option<f64> {
    match crate::shared_walls::face_mean_height(e.row) {
        Some(Ok(height)) => Some(height),
        Some(Err(())) => {
            ctx.errors.push(error(
                "ROOM_IN_ROOF",
                e.path(),
                format!(
                    "The shape of '{}' cannot be read. Draw its shape again.",
                    e.name
                ),
            ));
            None
        }
        None => ctx.need(e, "height"),
    }
}

/// Half the 45° widest turn of a minimum rectangle from a plane's direction: a rectangle turned
/// this far or more lies along a hip, not the eaves.
const HIP_TURN: f64 = 22.5;

/// The way across a room's ridge slope (`pts`, facing `toward`): the plane's minimum rectangle
/// (its eaves can be off square by the drawing's rounding) unless that rectangle is turned from
/// the plane's direction by HIP_TURN or more, as on a triangle slope with hips; then the plane's
/// eaves (`eaves_way`).
fn room_axis(pts: &[P], toward: f64, orient: &dyn Fn(P) -> f64) -> P {
    let (way, square) = slope(pts, toward, orient);
    if bearing_gap(way, toward) < HIP_TURN {
        square
    } else {
        eaves_way(pts, toward, orient).1
    }
}

#[allow(clippy::too_many_arguments)]
fn room_in_roof(
    ctx: &mut Ctx,
    planes: &[&El],
    walls: &[&El],
    outline: Option<&[P]>,
    dormers: &[&El],
    windows: &[&El],
    storey_walls: &[&El],
    storeys: &[(&[P], Vec<&El>)],
    top_ring: &[P],
    under: &[Vec<P>],
    roofs: &[Vec<P>],
    orient: &dyn Fn(P) -> f64,
    placed: &mut BTreeSet<String>,
    anchors: &[&El],
) -> Option<Value> {
    let (unheated, heated): (Vec<&El>, Vec<&El>) = planes
        .iter()
        .filter(|p| p.num("pitch") != Some(0.0))
        .partition(|p| p.flag("is_unheated_pitched_roof"));
    // Flat planes in a roof room: the flat ceiling under the ridge (checked below).
    let ceilings: Vec<&El> = planes
        .iter()
        .copied()
        .filter(|p| p.num("pitch") == Some(0.0))
        .collect();
    // A wall with no length has no direction, so it is neither a gable nor a knee wall.
    if let Some(w) =
        (walls.iter()).find(|w| dist(w.pts[0], w.pts[1]) < GEOMETRY.min_bearing_segment_m)
    {
        ctx.errors.push(error("ROOM_IN_ROOF", w.path(), format!("Wall '{}' of the room in the roof has no length. Delete the wall, or draw the wall again.", w.name)));
        return None;
    }
    if heated.is_empty() {
        ctx.errors.push(error("ROOM_IN_ROOF", "/Zone".into(), "The room in the roof has no heated slope over it. Draw its heated roof slopes over the room.".into()));
        return None;
    }
    let measured = sloped_measurements(ctx, &heated)?;
    let i = ridge_slope(&measured);
    let main = heated[i];
    // HEMIE's slope orientation is the ring's (`slope`). The room's walls, size and ends are
    // measured square to its ridge as drawn: across its ridge slope (below). On a plan
    // whose minimum rectangle is turned from the ridge (two party walls that meet at a corner),
    // the ring's axis takes the room's gables for knee walls.
    let (slope_orientation, _) = slope(top_ring, measured[i].orientation, orient);
    let toward = measured[i].orientation;
    let u = room_axis(&main.pts, toward, orient);
    let v = [-u[1], u[0]];
    let room_centre = centroid(&walls.iter().flat_map(|w| w.pts.clone()).collect::<Vec<_>>());
    let side = |p: P| dot(sub(p, room_centre), u);
    // Rule: gables and knee walls on the roof-level floor are room-in-roof elements. A wall
    // across the ridge is a gable; a wall along it is a knee wall (derived from the model).
    let crosses = |w: &El| across_ridge(w.pts[0], w.pts[1], u);
    let (mut gables, mut knees): (Vec<&El>, Vec<&El>) = walls.iter().partition(|w| crosses(w));
    // method-note: epc-room-in-roof-walls. A room over the wings of an L or T plan has a bent
    // ridge: an outside gable along the ridge as drawn ends a wing. HEMIE's room has a gable at each
    // end of its ridge only (`RoomInRoof.walls`), so the room's gables are its peaked walls, one at
    // each end, and its other walls are knee walls. A third end with a gable has no wall in HEMIE
    // (question E117). A party gable is a gable: its wall type does not change the room's shape.

    // A dual pitched room, with no high wall, or a mono one. A roof part the editor draws (its anchor
    // holds the parameters) slopes the way the editor drew its room (`roofPart.ts` `roofRoom`), which
    // it writes on that anchor (`room_slopes`): one owner, so the run never reads the planes another
    // way than the drawing. A room drawn by hand, or under planes saved as drawn (`drawn`), is dual
    // where a heated slope faces away from the ridge slope, by the same angle test (`slopesOneWay`): a
    // lean-to's hip ends face sideways and its stepped eaves face the same way, so it is mono
    // whatever its size.
    let anchor = walls.iter().find_map(|w| roof_part_id(w)).and_then(|id| {
        (anchors.iter()).find(|p| {
            roof_part_id(p) == Some(id)
                && p.get("hemie_bundle")
                    .is_some_and(|t| t["parameters"]["drawn"] != true)
        })
    });
    let both_sides = match anchor {
        Some(anchor) => {
            let tag = &anchor.get("hemie_bundle").expect("an anchor's tag")["room_slopes"];
            match tag.as_str() {
                Some("mono") => false,
                Some("dual") => true,
                _ => {
                    let name = (anchor.get("hemie_bundle"))
                        .and_then(|t| t["bundle_name"].as_str())
                        .unwrap_or(anchor.name);
                    let at = use_choice(anchors, anchor).unwrap_or_else(|| anchor.path());
                    ctx.errors.push(error("ROOM_IN_ROOF", at, format!("Vulcan cannot find which way the room under '{name}' slopes. Open the model in the Vulcan editor, fix the problem the editor shows for '{name}', and save the model.")));
                    return None;
                }
            }
        }
        None => slopes_two_ways(&measured),
    };
    // A wall along the ridge whose top is not level (`peaked`) is a piece of an end, whatever its
    // direction: a knee wall's top is level. On a floor with wings it ends a wing; on one wing it is
    // a piece of the room's own end skewed off square (a party end drawn in pieces). A room that
    // slopes one way has no gable along its high side: there its wall's top runs up to the room's
    // height wherever the storey is skewed off the slope, which is not level but ends nothing.
    // `side` is positive under the slope (the knee walls HEMIE's mono form counts, below).
    let wings = wings_floor(walls, &heated, top_ring, u);
    let end_piece = |k: &El| peaked(k) && (both_sides || side(k.plan_mid()) >= 0.0);
    let wing_gables: Vec<&El> = (knees.iter().copied()).filter(|k| end_piece(k)).collect();
    let bent = wings.is_some() && !wing_gables.is_empty();
    if bent {
        let end = |toward: P| {
            (gables.iter()).any(|g| peaked(g) && dot(sub(g.plan_mid(), room_centre), toward) > 0.0)
        };
        // Pieces of one end (a gable drawn round a jog) meet at a corner and run nearer each
        // other's way than the way square to it: one end. A wall that meets another square to it
        // ends another wing.
        let one_end = |a: &El, b: &El| {
            let meet =
                (a.pts.iter()).any(|p| b.pts.iter().any(|q| dist(*p, *q) < GEOMETRY.outline_tol_m));
            // At 45° a piece is another wing's end, at every bearing (`nearer`).
            let db = unit(sub(b.pts[1], b.pts[0]));
            meet && nearer_line(a.pts[0], a.pts[1], db)
        };
        let mut end_of: Vec<usize> = (0..wing_gables.len()).collect();
        for i in 0..wing_gables.len() {
            for j in 0..i {
                if one_end(wing_gables[i], wing_gables[j]) {
                    let (from, to) = (end_of[i], end_of[j]);
                    end_of
                        .iter_mut()
                        .filter(|e| **e == from)
                        .for_each(|e| *e = to);
                }
            }
        }
        // A piece of a gable across the ridge is part of that end.
        let at_end = |w: &El| (gables.iter()).any(|g| peaked(g) && one_end(w, g));
        let wing_ends = (0..wing_gables.len())
            .filter(|i| end_of[*i] == *i)
            .filter(|i| !(0..wing_gables.len()).any(|j| end_of[j] == *i && at_end(wing_gables[j])))
            .count();
        let ends = usize::from(end(v)) + usize::from(end(scale(v, -1.0))) + wing_ends;
        if ends > 2 {
            let names: Vec<&str> = (walls.iter())
                .filter(|w| {
                    let named = |list: &[&El]| list.iter().any(|g| g.name == w.name);
                    peaked(w) && (named(&gables) || named(&wing_gables))
                })
                .map(|w| w.name)
                .collect();
            // At the roof's Use choice, where the editor shows it. A room drawn by hand has none: its gable.
            let at = use_choice(anchors, wing_gables[0]).unwrap_or_else(|| wing_gables[0].path());
            ctx.errors.push(error("ROOM_THIRD_GABLE", at, format!("The room in the roof has gables at more than two ends: {}. HEM:EPC takes a room in the roof with gables at two ends only, so HEM:EPC cannot calculate this room yet. The question of how to enter this room is with DESNZ.", and_list(&names.iter().map(|n| format!("'{n}'")).collect::<Vec<_>>()))));
            return None;
        }
        (gables, knees) = walls.iter().partition(|w| peaked(w));
    } else {
        (gables, knees) = walls.iter().partition(|w| crosses(w) || end_piece(w));
    }
    // Ours: the room's width is its width across the ridge at the middle of its length, and its
    // length is its floor area over that width. HEMIE takes the room's floor area as width x
    // length; on a plan that is not a rectangle the room is wider at one end or its gables are
    // not square to the ridge, and its widest extent across, or its full extent along, the
    // ridge would add floor area that is not drawn (question E151).
    let against: Vec<&El> = (storeys.iter())
        .flat_map(|(_, walls)| walls.iter().copied())
        .chain(storey_walls.iter().copied())
        .collect();
    let Some((mut width, mut length)) = room_size(walls, outline, &against, u) else {
        let names = quoted(&walls.iter().map(|w| w.name).collect::<Vec<_>>());
        let message = match chain_of_walls(walls, &against) {
            Err(Chain::Crossing) => format!("The walls of the room in the roof, {names}, cross. Move the room's walls so they meet only at corners."),
            Err(Chain::Open(a, b)) => format!("The room in the roof has an open side from '{a}' to '{b}' that runs along no wall. Draw a wall from the end of '{a}' to the end of '{b}'."),
            _ => format!("The walls of the room in the roof, {names}, do not show where its floor is. Draw the knee walls along each side of the room, and the gables end to end with the knee walls."),
        };
        ctx.errors.push(error("ROOM_IN_ROOF", main.path(), message));
        return None;
    };
    let plan: f64 = under.iter().map(|ring| signed_area(ring).abs()).sum();
    // Derived from the model: a flat plane lying between the heated slopes, under the ridge, or
    // in a mono room between the slope and its high wall, is the room's flat ceiling. DESNZ-defined: a roof with a flat section anywhere else is not
    // covered.
    let across = |e: &El| {
        let values: Vec<f64> = e.pts.iter().map(|p| dot(*p, u)).collect();
        (
            values.iter().copied().fold(f64::MAX, f64::min),
            values.iter().copied().fold(f64::MIN, f64::max),
        )
    };
    // A roof part's: its anchor holds the parameters the editor draws it from.
    #[cfg(test)]
    if let Some(bundle) = (main.get("hemie_bundle"))
        .and_then(|t| t.get("bundle_id"))
        .filter(|id| {
            planes.iter().any(|p| {
                p.get("hemie_bundle")
                    .is_some_and(|t| t.get("bundle_id") == Some(*id) && t["parameters"].is_object())
            })
        })
        .and_then(Value::as_str)
    {
        tests::ROOM_DUAL.with(|seen| seen.borrow_mut().push((bundle.to_string(), both_sides)));
    }
    // DESNZ-defined: HEMIE's mono room is one slope from one eaves line to its high wall. A gable
    // across the ridge between the room's ends is a step in its eaves (a lean-to deeper at one
    // end), whose wall over the step has no place in that form (question E151): refused, before
    // any area is lost. A step runs in from the room's convex hull to its inner corner; a piece of
    // an end drawn in pieces (a party end skewed off square) lies on the hull, so it is no step.
    // A step less than about outline_tol_m deep, or within about outline_tol_m of an end of the room, is off the hull
    // by less than outline_tol_m and is taken as eaves in one line: it changes the room's inputs by less
    // than the drawing's tolerance.
    // method-note: epc-room-in-roof-walls, epc-room-in-roof-width. HEMIE's back wall is one wall, as
    // long as the room. A high wall that steps by up to `high_wall_step` is that wall, so the room is
    // as long as its high wall and as wide as its floor area over that length, wherever the step is.
    // A deeper step is refused: it has a wall and a ceiling height that HEMIE's room has no place for
    // (question E151).
    let mut high = HighWall::default();
    if !both_sides && !bent {
        high = high_wall(&knees, walls, planes, u);
        // To the centimetre, as the message gives it.
        let depth = (high.depth * 100.0).round() / 100.0;
        let limit = high_wall_step();
        if depth > limit + 1e-6 {
            let step = and_list(&high.places());
            let (at, message) = match use_choice(anchors, main) {
                Some(at) => (at, format!("The room in the roof slopes one way, and its high side steps {depth:.2} m {step}, more than {limit:.2} m. HEM:EPC takes a room that slopes one way with its high wall in one line. Draw the walls under the high side in one line, or set Use to Loft.")),
                None => (main.path(), format!("The room in the roof slopes one way, and its high side steps {depth:.2} m {step}, more than {limit:.2} m. HEM:EPC takes a room that slopes one way with its high wall in one line. Draw the walls under the high side in one line.")),
            };
            ctx.errors.push(error("ROOM_IN_ROOF", at, message));
            return None;
        }
        if !high.steps.is_empty() {
            (width, length) = (width * length / high.length, high.length);
        }
        let in_step = |w: &&El| high.drawn().any(|s| std::ptr::eq(s, *w));
        gables.retain(|w| !in_step(w));
        knees.retain(|w| !in_step(w));
        let along_v = |e: &El| dot(e.plan_mid(), v);
        let ends = (walls.iter().map(|w| along_v(w)))
            .fold((f64::MAX, f64::MIN), |(lo, hi), x| (lo.min(x), hi.max(x)));
        let hull = hull_of(walls);
        let off_hull = |g: &El| {
            g.pts
                .iter()
                .any(|p| boundary_dist(*p, &hull) > GEOMETRY.outline_tol_m)
        };
        let steps: Vec<&str> = (gables.iter())
            .filter(|g| {
                along_v(g) > ends.0 + GEOMETRY.outline_tol_m
                    && along_v(g) < ends.1 - GEOMETRY.outline_tol_m
                    && off_hull(g)
            })
            .map(|g| g.name)
            .collect();
        if !steps.is_empty() {
            // At the roof's Use choice, where the editor shows it and Loft is one fix. A room drawn
            // by hand (`clear_room`) has no Use: its slope, and the one fix.
            let step = quoted(&steps);
            let (at, message) = match use_choice(anchors, main) {
                Some(at) => (at, format!("The room in the roof slopes one way, and its eaves step at {step}. HEM:EPC takes a room that slopes one way with its eaves in one line. Draw the walls under the eaves in one line, or set Use to Loft.")),
                None => (main.path(), format!("The room in the roof slopes one way, and its eaves step at {step}. HEM:EPC takes a room that slopes one way with its eaves in one line. Draw the walls under the eaves in one line.")),
            };
            ctx.errors.push(error("ROOM_IN_ROOF", at, message));
            return None;
        }
    }
    let between = |e: &El| {
        // Not over the room: another part's roof beside it.
        let hull = hull_of(walls);
        if !over_plan(outline.unwrap_or(&hull), e) {
            return false;
        }
        // Dual: a heated slope on each side of it across the ridge, by their middles, which
        // holds where an eaves is not parallel to the ridge (the slope then spans the ceiling's
        // range across it). The eaves void behind a set-in knee wall has a slope on one side.
        if both_sides {
            let at = side(centroid(&e.pts));
            return heated.iter().any(|h| side(centroid(&h.pts)) < at)
                && heated.iter().any(|h| side(centroid(&h.pts)) > at);
        }
        let (lo, hi) = across(e);
        let slope_below = heated
            .iter()
            .any(|h| across(h).1 <= lo + GEOMETRY.outline_tol_m);
        let slope_above = heated
            .iter()
            .any(|h| across(h).0 >= hi - GEOMETRY.outline_tol_m);
        // Mono (HEMIE's single-slope form): the ceiling runs from the slope to the high wall.
        let wall_at = |x: f64| {
            knees
                .iter()
                .any(|k| (across(k).0 - x).abs() <= GEOMETRY.outline_tol_m)
        };
        (slope_below && (slope_above || wall_at(hi))) || (slope_above && wall_at(lo))
    };
    for c in &ceilings {
        if !between(c) {
            ctx.errors.push(error("ROOM_IN_ROOF", c.path(), format!("Flat roof '{}' is over the building part with the room in the roof, but it is not a flat ceiling between the room's two slopes, or between its one slope and its high wall. If the flat roof is the roof of an extension, draw the extension's own floor so that the floor does not reach under the room in the roof. Draw any other flat roof there as slopes.", c.name)));
            return None;
        }
    }
    // Derived from the model: unheated slopes between the heated ones are the small loft over
    // a flat ceiling, as a roof part draws it; their width across the ridge is the ceiling's.
    // Loft beyond the ends of a room shorter than its roof is not over the room.
    let along_v: Vec<f64> = walls
        .iter()
        .flat_map(|w| w.pts.iter().map(|p| dot(*p, v)))
        .collect();
    let (v_lo, v_hi) = (
        along_v.iter().copied().fold(f64::MAX, f64::min),
        along_v.iter().copied().fold(f64::MIN, f64::max),
    );
    let over_room = |e: &El| {
        (v_lo - GEOMETRY.outline_tol_m..=v_hi + GEOMETRY.outline_tol_m)
            .contains(&dot(centroid(&e.pts), v))
    };
    // A heated slope past the end of the room is the roof of a part of its own (`parts::split`). Where
    // the area under it makes no part, HEMIE has no place for it.
    let past: Vec<&El> = heated
        .iter()
        .copied()
        .filter(|p| {
            let others: Vec<Vec<P>> = roofs.iter().filter(|r| **r != p.pts).cloned().collect();
            [(v, v_hi), (scale(v, -1.0), -v_lo)]
                .iter()
                .any(|(way, end)| parts::runs_past(&p.pts, *way, *end, top_ring, &others))
        })
        .collect();
    if let Some(first) = past.first() {
        let names = quoted(&past.iter().map(|p| p.name).collect::<Vec<_>>());
        let (what, under) = if past.len() == 1 {
            (format!("Roof {names} is a heated slope"), "it")
        } else {
            (format!("Roofs {names} are heated slopes"), "them")
        };
        ctx.errors.push(error("ROOM_IN_ROOF", first.path(), format!("{what} past the end of the room in the roof, and Vulcan cannot make the area under {under} a building part. Draw the gable of the room at the end of the slopes, or draw the slopes past the room as a loft.")));
        return None;
    }
    let over: Vec<&El> = unheated
        .iter()
        .copied()
        .filter(|p| between(p) && over_room(p))
        .collect();
    // Ours, as the room's width: the ceiling's width at the middle of its length (question E151).
    let pieces = if ceilings.is_empty() {
        &over
    } else {
        &ceilings
    };
    let ceiling_width = if pieces.is_empty() {
        0.0
    } else {
        let rings: Vec<Vec<P>> = pieces.iter().map(|c| c.pts.clone()).collect();
        let Some((ceiling, across)) = plan_size(&rings, u) else {
            ctx.errors.push(error("ROOM_IN_ROOF", pieces[0].path(), format!("The flat ceiling of the room in the roof, {}, has no width across the ridge at the middle of its length. Draw the flat ceiling between the room's slopes.", quoted(&pieces.iter().map(|c| c.name).collect::<Vec<_>>()))));
            return None;
        };
        // As the room's width where its high wall steps: the ceiling's area over the room's length.
        if high.steps.is_empty() {
            ceiling
        } else {
            ceiling * across / length
        }
    };
    let left = [-u[1], u[0]];
    let gable = |toward: P| -> Vec<&El> {
        gables
            .iter()
            .copied()
            .filter(|g| dot(sub(g.plan_mid(), room_centre), toward) > 0.0)
            .collect()
    };
    // method-note: epc-hipped-end-gable. HEMIE takes no hipped
    // room in the roof, and needs a gable wall at each end of the ridge. HEMIE's heated slope
    // runs the room's full length, so its area already covers the hip (a hipped roof's area is
    // its footprint's over the cosine of the pitch, as a gabled one's slopes are). An end of the
    // ridge with a heated hip slope and no gable is a hip end: its knee wall is entered as the
    // gable there (`hip_gable`).
    let hip_end = |toward: P| -> Option<Vec<&El>> {
        let hips: Vec<&El> = heated
            .iter()
            .zip(&measured)
            .filter(|(p, m)| {
                let gap = bearing_gap(m.orientation, measured[i].orientation);
                // Not facing away from the ridge slope, by the room's own test (above).
                let away = slope_away();
                !nearer(gap) && gap <= away && dot(sub(centroid(&p.pts), room_centre), toward) > 0.0
            })
            .map(|(p, _)| *p)
            .collect();
        (!hips.is_empty() && gable(toward).iter().all(|g| !g.has_profile())).then_some(hips)
    };
    let ends = [hip_end(left), hip_end(scale(left, -1.0))];
    let at_hip = |g: &El| {
        [left, scale(left, -1.0)]
            .iter()
            .zip(&ends)
            .any(|(toward, hip)| {
                hip.is_some() && dot(sub(g.plan_mid(), room_centre), *toward) > 0.0
            })
    };
    // Derived from the model: with no wall shaped to the roof at an end, the room's top is the top
    // of its heated slopes, the measured max ceiling height, as a gable's top is. A plain end wall
    // stops at the eaves of a hip, so its own height is the room's only where no slope states one.
    let ridge = || -> Option<f64> {
        let floor = walls[0].num("base_height")?;
        Some(
            heated
                .iter()
                .filter_map(|p| slope_top(p))
                .reduce(f64::max)?
                - floor,
        )
    };
    // A plain end wall of a room on its own plan stops at its knee walls (`clear_room`).
    let shaped = gables
        .iter()
        .filter(|g| !at_hip(g) && (g.has_profile() || outline.is_none()));
    let Some(gable_top) = shaped
        .filter_map(|g| g.top_height())
        .reduce(f64::max)
        .or_else(ridge)
    else {
        ctx.errors.push(error(
            "ROOM_IN_ROOF",
            main.path(),
            "The room in the roof has no gable wall, so its height is not known. Draw its gables."
                .into(),
        ));
        return None;
    };
    // Derived from the model: the room's highest point is its flat ceiling, measured from the
    // room's floor, else the top of its gables (the ridge).
    let max_height = if ceilings.is_empty() {
        gable_top
    } else {
        let floor = ctx.need(walls[0], "base_height");
        let tops: Option<Vec<f64>> = ceilings
            .iter()
            .map(|c| ctx.need(c, "base_height"))
            .collect();
        tops?.into_iter().fold(f64::MIN, f64::max) - floor?
    };
    // DESNZ-defined: the mean knee wall height, zero with no knee walls.
    // DESNZ-defined, as HEMIE's mono form: a mono room's back wall is its full-height wall
    // (HEMIE gives it the maximum ceiling height), so only the walls under the slope count.
    // The knee walls on each side (front first); pieces on one side are one wall (`room_wall`),
    // of their length-weighted height.
    let (front, back): (Vec<&El>, Vec<&El>) = knees.iter().partition(|k| side(k.plan_mid()) >= 0.0);
    let under_slope: Vec<&[&El]> = [front.as_slice(), back.as_slice()]
        .into_iter()
        .take(if both_sides { 2 } else { 1 })
        .filter(|pieces| !pieces.is_empty())
        .collect();
    let mut side_heights = Vec::new();
    for pieces in &under_slope {
        let heights: Vec<Option<f64>> = pieces
            .iter()
            .map(|k| ctx.need(k, "height").map(|h| vertical(k, h)))
            .collect();
        if let [height] = heights[..] {
            // One wall: its own height, not rounded through its length.
            side_heights.push(height);
            continue;
        }
        let lengths: f64 = pieces.iter().map(|k| k.length()).sum();
        let weighted: Option<f64> = pieces
            .iter()
            .zip(heights)
            .map(|(k, h)| Some(h? * k.length()))
            .sum();
        side_heights.push(weighted.map(|w| w / lengths));
    }
    let knee_height = if under_slope.is_empty() {
        0.0
    } else {
        side_heights.iter().copied().sum::<Option<f64>>()? / under_slope.len() as f64
    };
    if max_height <= knee_height {
        let highest = |of: &[&El], top: &dyn Fn(&El) -> Option<f64>| {
            let tops = of
                .iter()
                .filter_map(|e| Some((e.name.to_string(), top(e)?)));
            tops.max_by(|a, b| a.1.total_cmp(&b.1))
                .map(|(name, _)| name)
        };
        let name = highest(&ceilings, &|c| c.num("base_height"))
            .or_else(|| {
                let counts = |g: &El| g.has_profile() || outline.is_none();
                highest(&gables, &|g| counts(g).then(|| g.top_height())?)
            })
            .unwrap_or_else(|| main.name.to_string());
        // The message is on the highest knee wall, the wall to lower, by its upright height as above.
        let height = |k: &&&El| k.num("height").map_or(f64::MIN, |h| vertical(k, h));
        let knee = under_slope
            .iter()
            .flat_map(|p| p.iter())
            .max_by(|a, b| height(a).total_cmp(&height(b)));
        let at = knee.map_or_else(|| main.path(), |k| k.path());
        ctx.errors.push(error("ROOM_IN_ROOF", at, format!("The room in the roof is {max_height:.2} m high at '{name}', and its knee walls are {knee_height:.2} m high. The room must be higher than its knee walls. Raise '{name}', or lower the knee walls.")));
        return None;
    }
    // method-note: epc-room-in-roof-width. A room that slopes both ways over the wings of an L or
    // T plan is as wide as a wing: the width its slopes' pitch gives from its knee walls up to its
    // max ceiling height, on each side, with its flat ceiling; with no flat ceiling, up to the
    // apex of its gables (a half-hip's gable stops below it). Its length is its floor area over
    // that width.
    let top = if ceilings.is_empty() {
        (gables.iter())
            .filter(|g| !at_hip(g))
            .filter_map(|g| gable_apex(g))
            .fold(max_height, f64::max)
    } else {
        max_height
    };
    let rise = (top - knee_height) / measured[i].pitch.to_radians().tan();
    let wing = 2.0 * rise + ceiling_width;
    // A room with a gable at the end of a wing has a bent ridge: it is over wings.
    let over =
        |(_, across): &(f64, f64)| both_sides && wing > 0.0 && (bent || *across >= WING * wing);
    let (width, length) = match wings.filter(over) {
        Some((area, _)) => (wing, area / wing),
        None => (width, length),
    };
    // A storey up to `ROOM_ROUNDING` wider than the room has no loft beside it: the room is as
    // wide as its storey, so its roof covers the storey and no strip of loft is left.
    let full = if high.steps.is_empty() {
        room_full_width(top_ring, plan, u, length)
    } else {
        plan / length
    };
    let (width, full_width) = if full > width + ROOM_ROUNDING {
        (width, full)
    } else {
        (width.max(full), width.max(full))
    };
    // method-note: epc-room-in-roof-walls
    // HEMIE takes one wall at each end and on each side, and sizes it from the room's
    // measurements, not from the wall drawn. Pieces drawn there (a gable split at a chimney, a
    // knee wall split in two, in one line or not) are that one wall, with a notice naming what
    // Vulcan did: the wall type of most of their area (E118 asks how to enter a wall of two
    // types); where their constructions or age bands differ, the largest piece's, with the
    // U-value that loses the pieces' heat when each piece's U-value is known. Pieces at different
    // pitches stop. A stand-in (`Pieces::StandIn`) is the storey wall under an end with no gable:
    // its type and construction, not its windows. `what` names the wall's place.
    let room_wall = |ctx: &mut Ctx,
                     pieces: &[&El],
                     what: &str,
                     how: Pieces,
                     placed: &mut BTreeSet<String>|
     -> Option<Value> {
        let kind_of = |p: &El| wall_kind(p).expect("roof-room walls are wall lines");
        let names = and_list(
            &pieces
                .iter()
                .map(|p| format!("'{}'", p.name))
                .collect::<Vec<_>>(),
        );
        // Each piece's area, measured only where it decides something: a mix of wall types, or
        // pieces that differ.
        let measure = |ctx: &mut Ctx| -> Option<Vec<f64>> {
            pieces
                .iter()
                .map(|k| Some(k.length() * face_height(ctx, k)?))
                .collect()
        };
        let mut distinct: Vec<Kind> = Vec::new();
        for p in pieces {
            if !distinct.contains(&kind_of(p)) {
                distinct.push(kind_of(p));
            }
        }
        let mut areas: Option<Vec<f64>> = None;
        let kind = if let [only] = distinct[..] {
            only
        } else {
            // The wall type of most of the area; on a tie, the first piece's.
            let measured = measure(ctx)?;
            let share = |k: Kind| -> f64 {
                pieces
                    .iter()
                    .zip(&measured)
                    .filter(|(p, _)| kind_of(p) == k)
                    .map(|(_, a)| a)
                    .sum()
            };
            let kind = distinct.iter().copied().fold(distinct[0], |best, k| {
                if share(k) > share(best) {
                    k
                } else {
                    best
                }
            });
            areas = Some(measured);
            kind
        };
        let own: Vec<usize> = (0..pieces.len())
            .filter(|&i| kind_of(pieces[i]) == kind)
            .collect();
        let construction_type = match kind {
            Kind::External => "external_wall",
            Kind::Party => "party_wall",
            Kind::Sheltered => "sheltered_wall",
        };
        let first = pieces[own[0]];
        if own
            .iter()
            .any(|&i| pieces[i].get("pitch") != first.get("pitch"))
        {
            let differs = crate::metadata_labels::field_words("pitch");
            ctx.errors.push(error("ROOM_IN_ROOF", pieces[0].path(), format!("{names} make the {what} of the room in the roof, but they differ in {differs}. HEM:EPC takes one wall there. Give these walls the same {differs}, or draw these walls as one wall.")));
            return None;
        }
        let mut notes = Vec::new();
        if distinct.len() > 1 {
            let article = if kind == Kind::External { "an" } else { "a" };
            notes.push(format!("HEM:EPC takes one wall type there, so Vulcan entered it as {article} {} wall, the type of most of its area.", kind.wall_type()));
        }
        // Whether the pieces build one construction: each is built to compare, then the model
        // and its notices go back as they were, so only the construction taken is registered,
        // with only its notices. A piece's errors are faults in what it states: they stay, once.
        let (saved, notices_at, errors_at) = (
            ctx.constructions.clone(),
            ctx.notices.len(),
            ctx.errors.len(),
        );
        let keys: Vec<String> = own
            .iter()
            .map(|&i| ctx.construction(construction_type, &[pieces[i]], &[]))
            .collect();
        let trial = std::mem::replace(&mut ctx.constructions, saved);
        ctx.notices.truncate(notices_at);
        let trial_errors = ctx.errors.split_off(errors_at);
        let construction_differs = keys.iter().any(|k| *k != keys[0]);
        let band_differs = own
            .iter()
            .any(|&i| pieces[i].get("age_band") != first.get("age_band"));
        let (largest, key) = if !construction_differs && !band_differs {
            let own_pieces: Vec<&El> = own.iter().map(|&i| pieces[i]).collect();
            (first, ctx.construction(construction_type, &own_pieces, &[]))
        } else {
            let areas = match areas {
                Some(areas) => areas,
                None => measure(ctx)?,
            };
            // The largest piece of that type; on a tie, the first.
            let at = (0..own.len()).fold(0, |best, j| {
                if areas[own[j]] > areas[own[best]] {
                    j
                } else {
                    best
                }
            });
            let largest = pieces[own[at]];
            let resistance = if kind == Kind::Sheltered {
                defaults().roof_void_resistance
            } else {
                0.0
            };
            let total: f64 = own.iter().map(|&i| areas[i]).sum();
            // Each piece's heat loss through the roof void behind it, when its U-value is known.
            let loss: Option<f64> = (kind != Kind::Party)
                .then(|| {
                    own.iter()
                        .map(|&i| {
                            let u = known_u(ctx, construction_type, pieces[i])?;
                            Some(areas[i] / (1.0 / u + resistance))
                        })
                        .sum()
                })
                .flatten();
            let differs = match (construction_differs, band_differs) {
                (true, true) => "construction and age band",
                (true, false) => "construction",
                _ => "age band",
            };
            let taken = format!("They differ in {differs}, so the wall takes the construction and age band of '{}', the largest piece", largest.name);
            let key = match loss
                .map(|loss| 1.0 / (total / loss - resistance))
                .filter(|u| u.is_finite() && *u > 0.0)
            {
                Some(u) => {
                    notes.push(format!(
                        "{taken}, with U-value {u:.3}, which loses the same heat as the pieces."
                    ));
                    let key =
                        ctx.construction(construction_type, &[largest], &[("u_value", json!(u))]);
                    // The U-value comes from every piece's U-value or build-up: each is stated
                    // evidence, and the largest piece's layers do not go, nor a notice that
                    // says they do.
                    if let Some(c) = ctx
                        .constructions
                        .by_name
                        .get_mut(&key)
                        .and_then(Value::as_object_mut)
                    {
                        c.remove("layers");
                    }
                    let lead = format!("'{}' (", largest.name);
                    ctx.constructions.layered.retain(|l| !l.starts_with(&lead));
                    for &i in &own {
                        for field in [
                            "vulcan_assembly_v1",
                            "u_value",
                            "thermal_resistance_construction",
                        ] {
                            let at = format!("{}{}", pieces[i].path(), json_pointer(&[field]));
                            if let Some(said) = trial.evidence.get(&at) {
                                ctx.constructions.evidence.insert(at, said.clone());
                            }
                        }
                    }
                    key
                }
                None => {
                    notes.push(format!("{taken}."));
                    ctx.construction(construction_type, &[largest], &[])
                }
            };
            (largest, key)
        };
        for e in trial_errors {
            if !ctx.errors[errors_at..].contains(&e) {
                ctx.errors.push(e);
            }
        }
        let lead = match how {
            Pieces::StandIn => Some(format!("The room in the roof has no {what}, so Vulcan entered {names}, the wall under it, as that wall. If the gable is different, draw the gable.")),
            Pieces::OutOfLine if pieces.len() > 1 => Some(format!("Vulcan joined {names} into one {what} of the room in the roof. They are not in one line, so the wall takes their mean height, weighted by length. If one is a dormer's wall, delete the dormer's walls and roof, then add the dormer with the Dormer shape.")),
            _ if pieces.len() > 1 => Some(format!("Vulcan joined {names} into one {what} of the room in the roof.")),
            _ => None,
        };
        if let Some(lead) = lead {
            let path = if how == Pieces::StandIn {
                main.path()
            } else {
                pieces[0].path()
            };
            let text = std::iter::once(lead)
                .chain(notes)
                .collect::<Vec<_>>()
                .join(" ");
            ctx.notices.push(notice(&path, text));
        }
        let mut value = json!({"wall_type": kind.wall_type(), "construction": key});
        if let Some(band) = largest.get("age_band") {
            value["age_band"] = band.clone();
        }
        if kind == Kind::Sheltered {
            // Derived from the model: behind a roof room's sheltered wall is the roof void; a
            // storey wall standing in borders the space it states (with none, the storey wall's
            // own check stops the run).
            let stated = (how == Pieces::StandIn)
                .then(|| largest.text("adjacent_space_type"))
                .flatten();
            value["adjacent_space_type"] = json!(stated.unwrap_or("roof void"));
        }
        // A leaning wall states its pitch; HEMIE takes 90° otherwise.
        if leaning(largest) {
            value["pitch"] = json!(largest.num("pitch"));
        }
        // A stand-in's windows stay in the storey wall.
        let lights: Vec<Value> = windows
            .iter()
            .filter(|_| how != Pieces::StandIn)
            .filter(|x| pieces.iter().any(|p| x.host() == Some(p.name)))
            .filter_map(|x| {
                placed.insert(x.name.to_string());
                window(ctx, x, kind == Kind::External, None)
            })
            .collect();
        if kind == Kind::External || !lights.is_empty() {
            value["windows"] = Value::Array(lights);
            value["doors"] = json!([]);
        }
        Some(value)
    };
    // The hip end's gable, as HEMIE sizes a gable: the knee wall height across the room's width,
    // and the slope from it to the max ceiling height (HEMIE `RoomInRoof._set_wall_dimensions`).
    let gable_area =
        knee_height * width + (max_height - knee_height) * (width + ceiling_width) / 2.0;
    // method-note: epc-hipped-end-gable. The hip end is the knee wall under the
    // hip, entered as the gable at that end. The gable takes that knee wall's construction (its
    // type, age band and heat capacity) with the U-value that makes its heat loss the knee
    // walls': A_gable / (1/U_gable + R) = sum of A_knee / (1/U_knee + R), R the roof void's
    // resistance behind a sheltered wall and 0 for an external one, each area net of the knee
    // walls' windows, which go on the gable. When a knee wall under the hip has no known U-value
    // the gable takes that construction as it is, and HEMIE's U-value for it over the gable's
    // area. With no knee wall under the hip the end loses no heat: a solid party wall.
    let hip_gable = |ctx: &mut Ctx,
                     toward: P,
                     facing: f64,
                     placed: &mut BTreeSet<String>|
     -> Option<Value> {
        let under = gable(toward);
        let Some(first) = under.first().copied() else {
            ctx.notices.push(notice(&main.path(), "Room in the roof: hip end with no knee wall under it, entered as a solid party wall, which loses no heat; the heated slope covers the hip (approximation; hipped room in the roof).".into()));
            return Some(solid_party_wall(ctx));
        };
        let end = compass(facing);
        // A party wall loses heat by its own construction, so the end is that wall, entered as
        // the gable (`room_wall`: pieces of other types there stop the run, naming them).
        if under.iter().any(|k| wall_kind(k) == Some(Kind::Party)) {
            // HEMIE sizes the gable itself, and a party wall construction takes no U-value to
            // scale its heat loss to the drawn area, so the notice gives both areas.
            let drawn: f64 = under
                .iter()
                .map(|k| Some(k.length() * ctx.need(k, "height")?))
                .sum::<Option<f64>>()?;
            ctx.notices.push(notice(&first.path(), format!("HEM:EPC enters the {end} hip end as a party gable wall of {gable_area:.1} m², not the {drawn:.1} m² drawn. If the party wall goes up to the roof, draw a gable there.")));
            return room_wall(
                ctx,
                &under,
                &format!("gable wall at the {end} end"),
                Pieces::Drawn,
                placed,
            );
        }
        let resistance = |kind: Kind| {
            if kind == Kind::Sheltered {
                defaults().roof_void_resistance
            } else {
                0.0
            }
        };
        let kind = wall_kind(first).expect("roof-room walls are wall lines");
        let glazing = |ctx: &mut Ctx, k: &El| -> Option<f64> {
            windows
                .iter()
                .filter(|x| x.host() == Some(k.name))
                .map(|x| Some(ctx.need(x, "width")? * ctx.need(x, "height")?))
                .sum()
        };
        let (mut loss, mut knee_area, mut glazed, mut exact) = (0.0, 0.0, 0.0, true);
        for k in &under {
            let kind = wall_kind(k).expect("roof-room walls are wall lines");
            let construction_type = match kind {
                Kind::External => "external_wall",
                Kind::Sheltered => "sheltered_wall",
                Kind::Party => unreachable!("an end with a party wall is a party gable above"),
            };
            // The heat loss is the wall's own (slant) area; HEMIE takes the vertical height.
            let area = k.length() * ctx.need(k, "height")?;
            let lights = glazing(ctx, k)?;
            knee_area += area;
            glazed += lights;
            match known_u(ctx, construction_type, k) {
                Some(u) => loss += (area - lights) / (1.0 / u + resistance(kind)),
                None => exact = false,
            }
        }
        let construction_type = if kind == Kind::Sheltered {
            "sheltered_wall"
        } else {
            "external_wall"
        };
        // The gable's net area (HEMIE takes the windows off it) loses the knee walls' net heat,
        // unless they lose more than that area can with the roof void behind it.
        let matched = exact
            .then(|| 1.0 / ((gable_area - glazed) / loss - resistance(kind)))
            .filter(|u| u.is_finite() && *u > 0.0);
        let key = if let Some(u) = matched {
            ctx.notices.push(notice(&main.path(), format!("Room in the roof: hip end entered as a gable wall with U-value {u:.3}, which loses the heat of the knee walls under the hip; the heated slope covers the hip (approximation; hipped room in the roof).")));
            ctx.construction(construction_type, &[first], &[("u_value", json!(u))])
        } else {
            // A knee wall with no known U-value, or knee walls that lose more heat than the gable
            // can carry: HEMIE gives the gable the U-value of the knee wall's construction and age
            // band, over the gable's area.
            let extra = gable_area - knee_area;
            let (amount, more) = if extra >= 0.0 {
                (extra, "more")
            } else {
                (-extra, "less")
            };
            ctx.notices.push(notice(&first.path(), format!("Room in the roof: the {end} hip end is entered as a gable wall with the construction of {}, so it counts {amount:.1} m² {more} wall than the knee wall under the hip (approximation).", quoted(&under.iter().map(|k| k.name).collect::<Vec<_>>()))));
            ctx.construction(construction_type, &[first], &[])
        };
        let mut value = ctx.with_age_band(
            &[first],
            json!({"wall_type": kind.wall_type(), "construction": key}),
        );
        if kind == Kind::Sheltered {
            value["adjacent_space_type"] = json!("roof void");
        } else {
            value["windows"] = json!([]);
            value["doors"] = json!([]);
        }
        // The knee walls' windows go on the gable entered at their end, which faces the same way.
        let mut names = Vec::new();
        let mut lights = Vec::new();
        for k in &under {
            for x in windows.iter().filter(|x| x.host() == Some(k.name)) {
                placed.insert(x.name.to_string());
                names.push(x.name);
                lights.extend(window(ctx, x, kind == Kind::External, None));
            }
        }
        if !names.is_empty() {
            value["windows"] = Value::Array(lights);
            value["doors"] = json!([]);
            ctx.notices.push(notice(&main.path(), format!("Room in the roof: the windows in the knee wall under the {end} hip end ({}) go on the gable wall entered at that end.", quoted(&names))));
        }
        Some(value)
    };
    // HEMIE takes one gable wall per end, with one construction and its own windows. It faces
    // the left gable 270 degrees round from the slope orientation, the right one 90. Messages
    // name each end and side the way the drawn slope faces, as the user sees it.
    let drawn_facing = measured[i].orientation;
    let (left_facing, right_facing) = (drawn_facing + 270.0, drawn_facing + 90.0);
    let at_end = |facing: f64| format!("gable wall at the {} end", compass(facing));
    // method-note: epc-room-in-roof-walls
    // An end with no gable and no hip takes the storey wall under it: the top storey's walls
    // across the ridge at that end (their type and construction; HEMIE sizes the gable).
    let end_wall = |ctx: &mut Ctx,
                    toward: P,
                    facing: f64,
                    hip: bool,
                    placed: &mut BTreeSet<String>|
     -> Option<Value> {
        if hip {
            return hip_gable(ctx, toward, facing, placed);
        }
        // The storey walls across the ridge that close the room's end: they meet the room's end
        // to within a rounding gap and lie across the room's span over the ridge. A wall set in
        // from the end, further out (an extension's), or beside the room (an L storey's) is not
        // under the room's end.
        let out = |p: P| dot(sub(p, room_centre), toward);
        let room_end = walls
            .iter()
            .flat_map(|w| &w.pts)
            .map(|p| out(*p))
            .fold(f64::MIN, f64::max);
        let room_lo = walls.iter().map(|w| across(w).0).fold(f64::MAX, f64::min);
        let room_hi = walls.iter().map(|w| across(w).1).fold(f64::MIN, f64::max);
        // A wall drawn a little off square to the ridge spans a range along it: its gap is from
        // the room's end to the nearest point of that range.
        let gap = |w: &El| {
            let (a, b) = (out(w.pts[0]), out(w.pts[1]));
            (a.min(b) - room_end).max(room_end - a.max(b)).max(0.0)
        };
        // A step in a knee wall: a wall across the ridge, not at the room's end, whose two ends
        // meet knee walls. HEMIE has no wall there. A gable piece set back from the end is still
        // part of the gable.
        let on_knee = |p: P| {
            knees
                .iter()
                .any(|k| k.pts.iter().any(|q| dist(*q, p) <= GEOMETRY.outline_tol_m))
        };
        let (steps, drawn): (Vec<&El>, Vec<&El>) = gable(toward)
            .into_iter()
            .partition(|g| gap(g) > GEOMETRY.outline_tol_m && g.pts.iter().all(|p| on_knee(*p)));
        let at_the_end = drawn.iter().any(|g| gap(g) <= GEOMETRY.outline_tol_m);
        let runs = |names: &[&str]| if names.len() > 1 { "run" } else { "runs" };
        if !steps.is_empty() {
            let names: Vec<&str> = steps.iter().map(|g| g.name).collect();
            if !at_the_end {
                ctx.errors.push(error("ROOM_IN_ROOF", steps[0].path(), format!("{} {} across the room in the roof, not at its end, and the room has no {}. Draw the gable at that end.", quoted(&names), runs(&names), at_end(facing))));
                return None;
            }
            for x in windows
                .iter()
                .filter(|x| steps.iter().any(|g| x.host() == Some(g.name)))
            {
                placed.insert(x.name.to_string());
                ctx.errors.push(error("ROOM_IN_ROOF", x.path(), format!("Window '{}' is in '{}', a step in a knee wall, which HEM:EPC leaves out of the room in the roof. Move the window to a knee wall or a gable.", x.name, x.host().unwrap_or_default())));
            }
            ctx.notices.push(notice(&steps[0].path(), format!("{} {} across the room in the roof, not at its end. HEM:EPC has no wall there, so Vulcan leaves it out of the room's walls.", quoted(&names), runs(&names))));
        }
        if !drawn.is_empty() {
            if !at_the_end {
                let names: Vec<&str> = drawn.iter().map(|g| g.name).collect();
                ctx.errors.push(error("ROOM_IN_ROOF", drawn[0].path(), format!("{} {} across the room in the roof, not at its end, and the room has no {}. Draw the gable at that end.", quoted(&names), runs(&names), at_end(facing))));
                return None;
            }
            return room_wall(ctx, &drawn, &at_end(facing), Pieces::Drawn, placed);
        }
        let under: Vec<&El> = storey_walls
            .iter()
            .copied()
            .filter(|w| {
                let (lo, hi) = across(w);
                across_ridge(w.pts[0], w.pts[1], u)
                    && gap(w) <= ROOM_ROUNDING
                    && hi.min(room_hi) - lo.max(room_lo) > GEOMETRY.outline_tol_m
            })
            .collect();
        if under.is_empty() {
            ctx.errors.push(error("ROOM_IN_ROOF", main.path(), format!("The room in the roof has no {}, and no storey wall under that end. Draw the gable there: an outside wall, a wall to an unheated space, or a party wall where the area past the gable is heated.", at_end(facing))));
            return None;
        }
        room_wall(ctx, &under, &at_end(facing), Pieces::StandIn, placed)
    };
    let ends_value = (
        end_wall(ctx, left, left_facing, ends[0].is_some(), placed)?,
        end_wall(
            ctx,
            scale(left, -1.0),
            right_facing,
            ends[1].is_some(),
            placed,
        )?,
    );
    let mut roof = Map::new();
    roof.insert("roof_type".into(), json!("Room In Roof"));
    if let Some(band) = ctx.agreed(&heated, "age_band") {
        roof.insert("age_band".into(), band.clone());
    }
    // DESNZ-defined (HEMIE `_validate_roof_room`): a mono room has a back wall (its high wall);
    // a dual room with knee walls has one under each slope. Here before HEMIE, so the message
    // names the walls and the fix.
    // method-note: epc-room-in-roof-walls. Along the high side of a mono room, each length has a
    // wall drawn, or the house's heated storey behind it (a lean-to: its roof abuts the house). All
    // drawn: the wall as drawn. All with the storey behind: a solid party wall, which loses no heat
    // (HEM `building_element.rs`: a solid party wall cavity is adiabatic); the house wall stays the
    // house's. HEMIE takes one wall there, so a mix stops.
    let mut abutted = false;
    if !both_sides {
        let slopes: Vec<&El> = planes
            .iter()
            .copied()
            .filter(|p| !parts::is_loft(p))
            .collect();
        // With no base height on any of them, `convert` has stopped ("The knee walls and gables of
        // the room in the roof state no base height").
        let floor = walls
            .iter()
            .filter_map(|w| w.num("base_height"))
            .reduce(f64::min)?;
        // A step drawn at a slant is part of the length its high wall covers.
        let drawn_back: Vec<&El> = back.iter().copied().chain(high.drawn()).collect();
        let (length, behind, (height, low)) = storeys_behind(
            ctx,
            top_ring,
            &slopes,
            &drawn_back,
            u,
            (v_lo, v_hi),
            floor,
            storeys,
        )?;
        let drawn = drawn_along(&drawn_back, v, (v_lo, v_hi)).min(length);
        let open = length - drawn - behind;
        let on = floor_label(walls[0].level);
        let long = format!("The high side of the room in the roof is {length:.1} m long");
        let one_wall =
            "HEM:EPC takes one wall type on that side, so Vulcan cannot enter this room.";
        abutted = behind > GEOMETRY.outline_tol_m
            && drawn <= GEOMETRY.outline_tol_m
            && open <= GEOMETRY.outline_tol_m;
        let message = if behind > GEOMETRY.outline_tol_m && !abutted {
            Some(format!("{long}, and {:.1} m of it is past the walls of {on}. {one_wall} If the plan is wrong, correct the walls of {on} or of the extension.", length - behind))
        } else if abutted
            && height
                < max_height - crate::shared_tables::GEOMETRY.room_above_storey_behind_m - 1e-6
        {
            Some(format!("The room in the roof is {max_height:.2} m high at its high side, and the storey behind it goes up only {:.2} m from the room's floor. {one_wall} If the drawing is wrong, correct the base height or height of {} there, or the room's Max ceiling height.", height.max(0.0), if low.is_empty() { format!("the walls of {on}") } else { format!("{low} or of the walls of {on}") }))
        } else if !abutted && (back.is_empty() || open > GEOMETRY.outline_tol_m) {
            let fix = if walls.iter().any(|w| roof_part_id(w).is_some()) {
                let gable =
                    "Set that edge of the roof to gable on the plan, or draw its roof part again.";
                if storeys.get(1).is_some_and(|(_, walls)| !walls.is_empty()) {
                    format!("{gable} If the house is against that side, correct the walls of {on} instead.")
                } else {
                    gable.to_string()
                }
            } else {
                "Draw that wall.".to_string()
            };
            Some(if drawn > GEOMETRY.outline_tol_m {
                format!("{long}, and {open:.1} m of it has no wall. {fix}")
            } else {
                format!("The room in the roof slopes one way and has no wall under its high side. {fix}")
            })
        } else {
            None
        };
        if let Some(message) = message {
            ctx.errors.push(error("ROOM_IN_ROOF", main.path(), message));
            return None;
        }
    }
    if both_sides && front.is_empty() != back.is_empty() {
        let one: Vec<&str> = front.iter().chain(&back).map(|k| k.name).collect();
        // A gable along the open side is a knee wall drawn to a peak (`peaked`): the new wall takes its place.
        let open = |w: &&&El| !crosses(w) && (side(w.plan_mid()) >= 0.0) == front.is_empty();
        let peaks: Vec<&str> = gables.iter().filter(open).map(|w| w.name).collect();
        let these = quoted(&one);
        let or = if peaks.is_empty() {
            format!(". If the building has no wall there, remove {these} and set the base height of the roof slopes to the top of the storey wall below.")
        } else {
            format!(", in place of {}.", quoted(&peaks))
        };
        ctx.errors.push(error("ROOM_IN_ROOF", main.path(), format!("HEM:EPC takes knee walls on both sides of a room in the roof or on neither, and this room has {these} on one side only. Draw a knee wall on the other side{or}")));
        return None;
    }
    let footprint = convex_hull(&walls.iter().flat_map(|w| w.pts.clone()).collect::<Vec<_>>());
    let over: Vec<&[P]> = (roofs.iter().map(Vec::as_slice))
        .chain([&footprint[..]])
        .collect();
    if let Some(bare) = bare_plan(under, &over) {
        ctx.errors.push(error("ROOM_IN_ROOF", main.path(), format!("No roof is drawn over {bare:.1} m² of the storey beside the room in the roof. Draw a loft over that area.")));
        return None;
    }
    roof.insert(
        "pitch_type".into(),
        json!(if both_sides { "dual" } else { "mono" }),
    );
    roof.insert("slope_orientation".into(), json!(slope_orientation));
    roof.insert("width".into(), json!(width));
    roof.insert("length".into(), json!(length));
    // Derived from the model: the roof room's walls lie within the drawing tolerance of the
    // top storey, so the roof space is at least as wide as the room (HEMIE requires it).
    roof.insert("full_width".into(), json!(full_width));
    roof.insert("maximum_ceiling_height".into(), json!(max_height));
    if ceiling_width > 0.0 {
        roof.insert("ceiling_width".into(), json!(ceiling_width));
    }
    roof.insert("average_knee_wall_height".into(), json!(knee_height));
    let (left_gable, right_gable) = ends_value;
    roof.insert("left_gable_wall".into(), left_gable);
    roof.insert("right_gable_wall".into(), right_gable);
    for (key, pieces, facing) in [
        ("front_knee_wall", &front, drawn_facing),
        ("back_wall", &back, drawn_facing + 180.0),
    ] {
        let Some(first) = pieces.first() else {
            continue;
        };
        // Pieces on one side not in one line along the ridge are one wall all the same. A one-way
        // room's high wall takes the room's maximum ceiling height (HEMIE's mono form), not theirs.
        let high = !both_sides && key == "back_wall";
        let how = if !high
            && pieces
                .iter()
                .flat_map(|k| &k.pts)
                .any(|p| (dot(sub(*p, first.pts[0]), u)).abs() > GEOMETRY.outline_tol_m)
        {
            Pieces::OutOfLine
        } else {
            Pieces::Drawn
        };
        let wall = if high { "high wall" } else { "knee wall" };
        let what = format!("{wall} on the {} side", compass(facing));
        roof.insert(key.into(), room_wall(ctx, pieces, &what, how, placed)?);
    }
    // HEMIE has no wall across a step in the high wall.
    for step in &high.steps {
        let (place, depth) = (step.place(), step.depth.abs());
        // The part across the ridge only: the room's length holds the run of a step drawn at a slant.
        let height = if step.drawn.is_empty() {
            max_height
        } else {
            let areas = (step.drawn.iter()).map(|w| Some(w.length() * face_height(ctx, w)?));
            let area: f64 = areas.sum::<Option<f64>>()?;
            area / step.drawn.iter().map(|w| w.length()).sum::<f64>()
        };
        let area = depth * height;
        ctx.notices.push(notice(&step.walls.0.path(), format!("The high wall of the room in the roof steps {depth:.2} m {place}. HEM:EPC has no wall across the step, so Vulcan leaves {area:.1} m² of wall out of the room's walls.")));
        for x in windows {
            if let Some(w) = step.drawn.iter().find(|w| x.host() == Some(w.name)) {
                placed.insert(x.name.to_string());
                ctx.errors.push(error("ROOM_IN_ROOF", x.path(), format!("Window '{}' is in '{}', a step in the high wall, which HEM:EPC leaves out of the room in the roof. Move the window to the high wall or a gable.", x.name, w.name)));
            }
        }
    }
    if abutted {
        ctx.notices.push(notice(&main.path(), "Room in the roof: the house's heated storey is behind the high side, so Vulcan enters a solid party wall there, which loses no heat.".into()));
        roof.insert("back_wall".into(), solid_party_wall(ctx));
    }
    // Slopes with no insulation stated take HEMIE's band default; in bands A to D that is none,
    // and with none they take `NO_INSULATION_ROOF_U` (`roof_zero_insulation`).
    let key = ctx.construction("heated_pitched_roof", &heated, &[]);
    roof.insert("heated_pitched_roof_construction".into(), json!(key));
    // DESNZ-defined: the surfaces above a flat ceiling or behind a void take the unheated
    // pitched roof construction.
    let unheated: Vec<&El> = unheated.into_iter().chain(ceilings).collect();
    if !unheated.is_empty() {
        let key = ctx.construction("unheated_pitched_roof", &unheated, &[]);
        roof.insert("unheated_pitched_roof_construction".into(), json!(key));
    } else if full_width > width {
        // HEMIE requires the construction for the sheltered space beside a room narrower than
        // its roof (`roof.sheltered_width`). No unheated slope is drawn there: the model's setting.
        let mut c = ctx.settings.row_of_no_element("unheated_pitched_roof");
        c.insert("construction_type".into(), json!("unheated_pitched_roof"));
        ctx.enter_zero_insulation("unheated_pitched_roof", &heated, &mut c);
        let key = ctx.constructions.add(c);
        roof.insert("unheated_pitched_roof_construction".into(), json!(key));
    }
    for (slope_side, in_slope) in [
        ("in_slope_orientation", true),
        ("opposite_slope_orientation", false),
    ] {
        let hosts: Vec<&El> = heated
            .iter()
            .copied()
            .filter(|p| (side(centroid(&p.pts)) >= 0.0) == in_slope)
            .collect();
        let lights = roof_windows(ctx, windows, &hosts, placed);
        roof.insert(format!("windows_{slope_side}"), Value::Array(lights));
        let mut dormer_values = Vec::new();
        for anchor in dormers.iter().filter(|d| {
            d.bundle()
                .and_then(|b| b.get("role"))
                .and_then(Value::as_str)
                == Some("front-wall-anchor")
        }) {
            let bundle = anchor.bundle().expect("bundle");
            let on = bundle.get("host_element_name").and_then(Value::as_str);
            let Some(host) = (hosts.iter()).find(|h| on == Some(h.name) && anchor.is_over(h))
            else {
                continue;
            };
            if let Some(d) = dormer(ctx, anchor, bundle, host, dormers, windows, placed) {
                dormer_values.push(d);
            }
        }
        roof.insert(format!("dormers_{slope_side}"), Value::Array(dormer_values));
    }
    Some(Value::Object(roof))
}

/// A step in a one-way room's high wall: how far it goes across the ridge (m, signed), the walls on
/// each side of it, and the walls drawn across it, if any.
struct HighStep<'a> {
    depth: f64,
    walls: (&'a El<'a>, &'a El<'a>),
    drawn: Vec<&'a El<'a>>,
}

impl HighStep<'_> {
    /// Where the step is: at the walls drawn across it, else between the walls on each side.
    fn place(&self) -> String {
        if self.drawn.is_empty() {
            format!(
                "between '{}' and '{}'",
                self.walls.0.name, self.walls.1.name
            )
        } else {
            format!(
                "at {}",
                quoted(&self.drawn.iter().map(|w| w.name).collect::<Vec<_>>())
            )
        }
    }
}

/// The high wall of a room that slopes one way: its steps, its length along the ridge (m), and how far
/// apart across the ridge its steps put any two of its walls (m).
#[derive(Default)]
struct HighWall<'a> {
    steps: Vec<HighStep<'a>>,
    length: f64,
    depth: f64,
}

impl<'a> HighWall<'a> {
    fn drawn(&self) -> impl Iterator<Item = &'a El<'a>> + '_ {
        self.steps.iter().flat_map(|s| s.drawn.iter().copied())
    }
    fn places(&self) -> Vec<String> {
        self.steps.iter().map(HighStep::place).collect()
    }
}

/// The high wall of a room that slopes one way, from its walls in order along the ridge. A wall is
/// along the ridge within `high_side_deg` of it (`angle_limits`), and is on the high side where
/// it is up the slope (`-u`) from the middle of the roof over the room there. From one such wall to the next, the step is the
/// move across the ridge from the end of one to the start of the next, with a wall drawn across it or
/// not. A wall that runs a little off the ridge is no step, so a high wall that drifts has only the
/// depth of its steps. A move within `outline_tol_m` with no wall drawn is no step.
fn high_wall<'a>(knees: &[&'a El<'a>], walls: &[&'a El<'a>], planes: &[&El], u: P) -> HighWall<'a> {
    let v = [-u[1], u[0]];
    let along_ridge = |w: &El| high_side_line(w.pts[0], w.pts[1], u);
    let on_high_side = |w: &El| {
        let at = dot(w.plan_mid(), v);
        let roof = (planes.iter().filter(|p| !parts::is_loft(p)))
            .flat_map(|p| edges(&p.pts))
            .filter_map(|(a, b)| {
                let (from, to) = (dot(a, v), dot(b, v));
                ((from > at) != (to > at))
                    .then(|| add(a, scale(sub(b, a), (at - from) / (to - from))))
            });
        let (top, low) = extent_along(roof, u);
        top < low && dot(w.plan_mid(), u) < (top + low) / 2.0
    };
    // Each wall on the high side, from its start to its end along the ridge.
    let mut line: Vec<(&El, P, P)> = (knees.iter().copied())
        .filter(|w| along_ridge(w) && on_high_side(w))
        .map(|w| {
            let (a, b) = (w.pts[0], w.pts[1]);
            if dot(a, v) <= dot(b, v) {
                (w, a, b)
            } else {
                (w, b, a)
            }
        })
        .collect();
    line.sort_by(|a, b| dot(a.1, v).total_cmp(&dot(b.1, v)));
    let mut high = HighWall::default();
    let (mut at, mut near, mut far) = (0.0f64, 0.0f64, 0.0f64);
    for pair in line.windows(2) {
        let ((a, _, end), (b, start, _)) = (pair[0], pair[1]);
        let depth = dot(sub(start, end), u);
        // The walls across the step lie between the two ends.
        let between = |p: &P, way: P| {
            let (lo, hi) = extent_along([end, start].into_iter(), way);
            (lo - GEOMETRY.outline_tol_m..=hi + GEOMETRY.outline_tol_m).contains(&dot(*p, way))
        };
        let drawn: Vec<&El> = (walls.iter().copied())
            .filter(|w| !along_ridge(w) && w.pts.iter().all(|p| between(p, u) && between(p, v)))
            .collect();
        if !drawn.is_empty() || depth.abs() > GEOMETRY.outline_tol_m {
            at += depth;
            (near, far) = (near.min(at), far.max(at));
            high.steps.push(HighStep {
                depth,
                walls: (a, b),
                drawn,
            });
        }
    }
    high.depth = far - near;
    if let Some(first) = line.first() {
        let ends = line.iter().map(|(_, _, end)| dot(*end, v));
        high.length = ends.fold(f64::MIN, f64::max) - dot(first.1, v);
    }
    high
}

/// How much of `span` along `v` the walls cover (m).
fn drawn_along(walls: &[&El], v: P, span: (f64, f64)) -> f64 {
    walls
        .iter()
        .map(|w| {
            let wall = extent_along(w.pts.iter().copied(), v);
            (wall.1.min(span.1) - wall.0.max(span.0)).max(0.0)
        })
        .sum()
}

/// The length (m) of a one-way room's high side, how much of it has no wall drawn (`back`) and the
/// house's heated storeys behind it, and the least height above the room's `floor` that they reach
/// there, with the names of the walls under the house's that stop it there, if any. At each length
/// within the room's ends (`span`, along the ridge), the high side is the first edge of the outline
/// under the room (`ring`) up the slope (`-u`) from its `slopes`. An end at an angle to the ridge (a
/// skewed plan) is not part of the high side. The storey behind an edge is one whose outline is just
/// outside it, with a wall along it; what kind of wall does not count, since it says what is outside
/// the house, here the room. `storeys` are the outlines and walls from the storey under the room up.
/// None when no wall of a storey states a base height, which is an error.
#[allow(clippy::too_many_arguments)]
fn storeys_behind(
    ctx: &mut Ctx,
    ring: &[P],
    slopes: &[&El],
    back: &[&El],
    u: P,
    span: (f64, f64),
    floor: f64,
    storeys: &[(&[P], Vec<&El>)],
) -> Option<(f64, f64, (f64, String))> {
    let v = [-u[1], u[0]];
    let ((under, under_walls), above) = storeys.split_first()?;
    let house_walls: Vec<&El> = above.iter().flat_map(|(_, walls)| walls.clone()).collect();
    let outline: Vec<(P, P)> = edges(&with_wall_ends(ring, &house_walls)).collect();
    // Where a line up the slope at `at` along the ridge crosses an edge: how far down the slope.
    let crossing = |(a, b): (P, P), at: f64| {
        let (from, to) = (dot(a, v), dot(b, v));
        ((from > at) != (to > at))
            .then(|| dot(a, u) + (at - from) / (to - from) * (dot(b, u) - dot(a, u)))
    };
    let mut cuts: Vec<f64> = outline
        .iter()
        .map(|(a, _)| *a)
        .chain(slopes.iter().flat_map(|p| p.pts.clone()))
        .map(|p| dot(p, v).clamp(span.0, span.1))
        .chain([span.0, span.1])
        .collect();
    cuts.sort_by(f64::total_cmp);
    // The edges of the high side: each edge's length there, and how much of it has no wall drawn.
    let mut high: BTreeMap<usize, (f64, f64)> = BTreeMap::new();
    // The editor can draw a roof straight past a recess in the house's wall, so a slope can stop
    // short of the edge. A roof that reaches no edge of the high side is not against the house.
    let mut reaches = false;
    for on in cuts.windows(2).map(|c| (c[0], c[1])) {
        let at = (on.0 + on.1) / 2.0;
        // The lowest stretch of slope: one past another wing starts further up.
        let Some((low, top)) = slopes
            .iter()
            .filter_map(|p| {
                let mut across: Vec<f64> = edges(&p.pts).filter_map(|e| crossing(e, at)).collect();
                across.sort_by(|x, y| y.total_cmp(x));
                Some((*across.first()?, *across.get(1)?))
            })
            .max_by(|x, y| x.0.total_cmp(&y.0))
        else {
            continue;
        };
        let Some((i, edge)) = outline
            .iter()
            .enumerate()
            .filter_map(|(i, e)| Some((i, crossing(*e, at)?)))
            .filter(|(_, edge)| *edge < (low + top) / 2.0)
            .max_by(|x, y| x.1.total_cmp(&y.1))
        else {
            continue;
        };
        reaches |= slopes
            .iter()
            .flat_map(|p| edges(&p.pts))
            .any(|e| crossing(e, at).is_some_and(|y| y - edge <= roof_step() + 1e-6));
        let (length, rest) = high.entry(i).or_default();
        *length += on.1 - on.0;
        *rest += on.1 - on.0 - drawn_along(back, v, on).min(on.1 - on.0);
    }
    let (mut length, mut behind, mut height) = (span.1 - span.0, 0.0, (f64::MAX, String::new()));
    for (i, (along, rest)) in high {
        let (a, b) = outline[i];
        let d = unit(sub(b, a));
        // The ring is counter-clockwise: outside is on the right.
        let out = [d[1], -d[0]];
        if -dot(out, u) < limit_cos(GEOMETRY.angle_limits.along_ridge_deg) {
            length -= along;
            continue;
        }
        let beyond = add(mid(a, b), scale(out, 2.0 * GEOMETRY.outline_tol_m));
        let mut last = under_walls.first()?.level;
        let house: Vec<(&El, &[&El])> = above
            .iter()
            .filter_map(|(ring, walls)| {
                let wall = wall_on_edge(a, b, walls).filter(|_| inside(beyond, ring))?;
                Some((wall, walls.as_slice()))
            })
            // A level with no storey there ends them: the one over it stands on nothing behind the room.
            .take_while(|(wall, _)| {
                let follows = wall.level <= last + 1;
                last = wall.level;
                follows
            })
            .collect();
        if house.is_empty() || !reaches {
            continue;
        }
        behind += rest;
        if rest <= GEOMETRY.outline_tol_m {
            continue;
        }
        // A wall that states no base height takes its storey's.
        let foot = |w: &El, walls: &[&El]| {
            w.num("base_height").or_else(|| {
                let stated = walls.iter().filter_map(|w| w.num("base_height"));
                stated.reduce(f64::min)
            })
        };
        let no_base = |(w, walls): &&(&El, &[&El])| foot(w, walls).is_none();
        let mut bare = house.iter().find(no_base);
        // A house floor over the room's floor: the strip between has the house's walls of the
        // storey under the room behind it, where that storey goes on past the edge.
        let first = foot(house[0].0, house[0].1);
        let mut below: Vec<(&El, &[&El])> = Vec::new();
        if first.is_some_and(|first| first > floor + GEOMETRY.outline_tol_m)
            && inside(beyond, under)
        {
            let walls = under_walls.iter();
            below.extend(
                walls
                    .filter(|w| inside_or_on(w.plan_mid(), above[0].0))
                    .map(|w| (*w, under_walls.as_slice())),
            );
        }
        bare = bare.or_else(|| below.iter().find(no_base));
        if let Some((w, _)) = bare {
            let on = floor_label(w.level);
            ctx.errors.push(error("WALLS", format!("{}/base_height", w.path()), format!("Some walls of {on} state no base height, so Vulcan cannot tell whether the house is as high as the room in the roof beside it. Give the walls of {on} a base height.")));
            return None;
        }
        // With no wall height, `convert` has given the error (`ctx.need`).
        let top = |w: &El, walls: &[&El]| Some(foot(w, walls)? + vertical(w, w.lowest_top()?));
        let (mut reach, mut joint) = (floor, GEOMETRY.outline_tol_m);
        // Each storey stands on the one under it with a floor zone between, both as drawn (`outline_tol_m`).
        let floor_zone = storey_gap() + 2.0 * GEOMETRY.outline_tol_m;
        if !below.is_empty() {
            let tops = below.iter().map(|(w, walls)| top(w, walls));
            reach = tops
                .collect::<Option<Vec<f64>>>()?
                .into_iter()
                .fold(f64::MAX, f64::min);
            joint = floor_zone;
        }
        for (w, walls) in &house {
            if foot(w, walls)? > reach + joint {
                break;
            }
            reach = reach.max(top(w, walls)?);
            joint = floor_zone;
        }
        if reach - floor < height.0 {
            let mut short = Vec::new();
            for (w, walls) in &below {
                if first? > top(w, walls)? + floor_zone {
                    short.push(w.name);
                }
            }
            height = (reach - floor, quoted(&short));
        }
    }
    Some((length, behind, height))
}

/// A room in the roof's wall with heated space behind it: a solid party wall, which loses no heat.
fn solid_party_wall(ctx: &mut Ctx) -> Value {
    let mut c = ctx.settings.row_of_no_element("party_wall");
    c.insert("construction_type".into(), json!("party_wall"));
    c.insert("party_wall_type".into(), json!("solid"));
    let key = ctx.constructions.add(c);
    json!({"wall_type": Kind::Party.wall_type(), "construction": key, NO_DWELLING_BEHIND: true})
}

/// A dormer bundle as a HEMIE dormer (derived from the bundle's own parameters).
fn dormer<'e>(
    ctx: &mut Ctx,
    anchor: &El,
    bundle: &Value,
    host: &El,
    members: &[&El],
    windows: &[&'e El<'e>],
    placed: &mut BTreeSet<String>,
) -> Option<Value> {
    let parameters = &bundle["parameters"];
    let (pitch_type, pitch_key) = match parameters["dormerType"].as_str() {
        // Derived from the model: HEMIE takes no pitch for a flat dormer roof.
        Some("flat") => ("flat", ""),
        Some("mono-pitch") => ("mono", "dormerRoofPitch"),
        // Derived from the model: a gable-fronted dormer has two slopes either side of a ridge.
        Some("gable-front") => ("dual", "gableRoofPitch"),
        // method-note: epc-roof-dual-pitch
        // ours: HEMIE has no hipped dormer, so a hip dormer is
        // dual pitch, reported.
        Some("hip") => {
            ctx.notices.push(notice(
                &anchor.path(),
                format!(
                    "{}: HEM:EPC takes the hip dormer as a dual pitch dormer.",
                    anchor.name
                ),
            ));
            ("dual", "gableRoofPitch")
        }
        // The editor offers only the shapes above (`DORMER_SHAPE_LABELS`): another is an imported
        // or hand-edited row.
        other => {
            ctx.errors.push(error(
                "DORMER",
                format!("{}/dormer_shape", anchor.path()),
                format!(
                    "Dormer '{}' has {}. Choose its Dormer shape: {}.",
                    anchor.name,
                    other.map_or_else(
                        || "no shape".to_string(),
                        |t| format!("shape '{t}', which Vulcan does not know")
                    ),
                    choices(&DORMER_SHAPE_LABELS, ", ")
                ),
            ));
            return None;
        }
    };
    // Derived from the model: the bundle's own measurements; the dormer face is its front wall
    // rectangle (the gable above it comes from the roof).
    let measured = |key: &str| parameters[key].as_f64();
    // ours: a pitch left blank is not sent, so HEMIE applies its own default.
    let pitch = if pitch_type == "flat" {
        None
    } else {
        measured(pitch_key)
    };
    let Some(height) = measured("frontWallHeight") else {
        ctx.errors.push(error(
            "DORMER",
            format!("{}/front_wall_height", anchor.path()),
            format!(
                "Dormer '{}' does not state its front wall height. Open the dormer and set its front wall height.",
                anchor.name
            ),
        ));
        return None;
    };
    let width = ctx.need(anchor, "width");
    let (anchor_base, host_base) = (
        ctx.need(anchor, "base_height"),
        ctx.need(host, "base_height"),
    );
    let (width, mut base) = (width?, anchor_base? - host_base?);
    // method-note: epc-dormer-base
    // HEMIE measures a dormer up from its slope's base and takes no negative start; the start
    // sets only the heights of the dormer's walls, windows and roof, not their areas.
    if base < 0.0 {
        ctx.notices.push(notice(&anchor.path(), format!("Dormer '{}' starts {:.2} m below the base of roof '{}'. HEM:EPC measures a dormer up from the base of its roof slope, so Vulcan enters it at the base of the slope.", anchor.name, -base, host.name)));
        base = 0.0;
    }
    let front_name = bundle["window_name"].as_str();
    let Some(front) = windows.iter().find(|w| Some(w.name) == front_name) else {
        ctx.errors.push(error(
            "DORMER",
            format!("{}/front_window", anchor.path()),
            format!(
                "Dormer '{}' has no front window. HEM:EPC requires one. Open the dormer and set Front window to Yes.",
                anchor.name
            ),
        ));
        return None;
    };
    placed.insert(front.name.to_string());
    let front_window = window(ctx, front, true, None)?;
    // DESNZ-defined: one side window serves both cheek walls, or none.
    let cheek = |role: &str| {
        members.iter().find(|m| {
            m.bundle().is_some_and(|b| {
                b["bundle_id"] == bundle["bundle_id"] && b["role"].as_str() == Some(role)
            })
        })
    };
    let side = |role: &str| -> Vec<&El> {
        cheek(role).map_or(Vec::new(), |c| {
            windows
                .iter()
                .copied()
                .filter(|w| w.host() == Some(c.name))
                .collect()
        })
    };
    let side_window = match (&side("left-cheek-wall")[..], &side("right-cheek-wall")[..]) {
        ([], []) => None,
        ([x], [y]) => {
            placed.insert(x.name.to_string());
            placed.insert(y.name.to_string());
            let (wx, wy) = (window(ctx, x, true, None)?, window(ctx, y, true, None)?);
            // The left cheek is HEMIE's right side wall (the front's bearing + 90°).
            match shared_side_window(
                (&quoted(&[y.name]), wy),
                (&quoted(&[x.name]), &wx),
                "dormer",
                &format!("Dormer '{}'", anchor.name),
            ) {
                Ok((shared, approximated)) => {
                    if let Some(message) = approximated {
                        ctx.notices.push(notice(&x.path(), message));
                    }
                    Some(shared)
                }
                Err(message) => {
                    ctx.errors.push(error("DORMER", x.path(), message));
                    return None;
                }
            }
        }
        _ => {
            ctx.errors.push(error("DORMER", format!("{}/side_windows", anchor.path()), format!("The side walls of dormer '{}' do not each have one window. Give both sides the same window, or neither a window.", anchor.name)));
            return None;
        }
    };
    let key = ctx.construction("external_wall", &[anchor], &[]);
    let mut value = json!({"dormer_width": width, "dormer_height": height, "dormer_base_height": base,
        "wall_construction": key, "roof_pitch_type": pitch_type, "front_window": front_window});
    if let Some(side_window) = side_window {
        value["side_window"] = side_window;
    }
    if let Some(pitch) = pitch {
        value["roof_pitch"] = json!(pitch);
    }
    Some(ctx.with_age_band(&[anchor], value))
}

/// The passive vents whose parent element is `window`; a fan there is a mechanical vent
/// (`systems::host_vents`).
fn window_vents<'r>(csv: &'r Rows, window: &'r str) -> impl Iterator<Item = &'r Row> {
    csv.get("Ventilation Systems")
        .into_iter()
        .flatten()
        .filter(move |row| {
            row.get("Type").and_then(Value::as_str) == Some("Vents")
                && row.get("parent_element").and_then(Value::as_str) == Some(window)
        })
}

/// A background vent's place in the HEM model, its provenance (HEMIE renames it by its host).
fn vent_path(name: &str) -> String {
    json_pointer(&["InfiltrationVentilation", "Vents", name])
}

/// Background vents become passive vents in the wall they sit in (derived from the model); a
/// vent drawn in a window goes with that window.
fn passive_vents(ctx: &mut Ctx, csv: &Rows, walls: &mut [HemieWall]) {
    let windows: BTreeSet<&str> = elements(csv)
        .iter()
        .filter(|e| e.ty == "BuildingElementTransparent")
        .map(|e| e.name)
        .collect();
    for row in csv.get("Ventilation Systems").into_iter().flatten() {
        if row.get("Type").and_then(Value::as_str) == Some("Vents")
            && row
                .get("parent_element")
                .and_then(Value::as_str)
                .is_some_and(|host| windows.contains(host))
        {
            continue;
        }
        let name = row.get("Name").and_then(Value::as_str).unwrap_or_default();
        let path = json_pointer(&["InfiltrationVentilation", name]);
        match row.get("Type").and_then(Value::as_str) {
            Some("Vents") => {
                let (pts, level) = parse_coords(row);
                let area = row.get("area_cm2").and_then(Value::as_f64);
                let host = pts.first().and_then(|p| {
                    walls
                        .iter_mut()
                        .filter(|w| w.level == level && seg_dist(*p, w.a, w.b) <= GEOMETRY.outline_tol_m)
                        // A wall over a conservatory has the internal wall under it on its line.
                        .filter(|w| bundles::host_split(w.source).is_none_or(|(_, piece)| piece != "strip") || row.get("parent_element").and_then(Value::as_str).is_none_or(|host| host.is_empty() || host == w.source.name))
                        // The wall it is linked to, else an outside wall before a party wall, the nearest first.
                        .min_by(|x, y| {
                            let rank = |w: &HemieWall| (row.get("parent_element").and_then(Value::as_str) != Some(w.source.name), wall_kind(w.source) == Some(Kind::Party));
                            rank(x).cmp(&rank(y)).then(seg_dist(*p, x.a, x.b).total_cmp(&seg_dist(*p, y.a, y.b)))
                        })
                });
                // Each fault on its own field, so the editor's own message on that field shows it once.
                if area.is_none() {
                    ctx.errors.push(error("VENT", format!("{path}/area_cm2"), format!("Air vent '{name}' has no area. Enter the area of the air vent.")));
                }
                match (host, area) {
                    (Some(w), Some(area)) => {
                        let list = w.value.entry("passive_vents").or_insert_with(|| json!([]));
                        list.as_array_mut()
                            .expect("array")
                            .push(json!({"area": area, SOURCE: vent_path(name)}));
                    }
                    (Some(_), None) => {}
                    (None, _) => ctx.errors.push(error("VENT", format!("{path}/parent_element"), format!("Air vent '{name}' is more than {tol} m from every storey wall. HEM:EPC places each air vent in a wall. Place the air vent in a wall.", tol = GEOMETRY.outline_tol_m))),
                }
            }
            // Mechanical ventilation and its vents: `systems`.
            Some("MechanicalVentilation" | "MechanicalVentilationTerminal" | "MechanicalVentilationDuctwork") => {}
            // The editor writes only the types above: another is an imported or hand-edited row.
            other => ctx.errors.push(error("VENT", path, format!("Ventilation '{name}' has {}, which Vulcan does not convert for HEM:EPC. Delete the ventilation, or add the ventilation again as an {} or a {}.", other.filter(|t| !t.is_empty()).map_or_else(|| "no type".to_string(), |t| format!("type '{t}'")), VENTILATION_LABELS[0], VENTILATION_LABELS[1]))),
        }
    }
}

/// The HEMIE InfiltrationVentilation Geometry needs: the model's ventilation inputs and its air
/// test, or with none the inputs of HEMIE's leakage estimate (`leakage_estimate_inputs`).
/// Derived from the model as HEMIE's `calculate_dwelling_height` derives it: the height from the
/// dwelling's base to the top of its highest storey, over every building part. A room in the roof
/// is not a storey there, so it adds nothing.
fn dwelling_height(geometry: &Map<String, Value>, dwelling: Option<f64>) -> f64 {
    geometry["building_parts"]
        .as_object()
        .into_iter()
        .flat_map(|parts| parts.values())
        .map(|part| {
            let ceilings: Vec<f64> = part["storeys"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|s| s["ceiling_height"].as_f64())
                .collect();
            let base = part["base_height"]
                .as_f64()
                .map_or(0.0, |b| b - dwelling.unwrap_or(0.0));
            base + ceilings.iter().sum::<f64>() + storey_gap() * (ceilings.len() as f64 - 1.0)
        })
        .fold(0.0, f64::max)
}

/// Whether the model has an air test: with no result, HEMIE estimates the leakage.
fn air_tested(leaks: &Value) -> bool {
    !leaks["test_result"].is_null()
}

fn infiltration(
    ctx: &mut Ctx,
    full: &Value,
    drawn_height: f64,
    envelope: Result<f64, String>,
    double_glazed: bool,
    glazing_period: Option<&'static str>,
) -> Option<Value> {
    let mut iv = Map::new();
    iv.insert("model_type".into(), json!("hemie"));
    // The assessor's values: an existing building's absent shield class, noise nuisance and air
    // test rows leave no template value in the model (`existing_building_optional_rows`).
    // DESNZ-defined: HEMIE takes shield class from the terrain
    // class and noise nuisance as No; the other three are required Metadata rows, whose absence
    // the required-row check already names.
    for (key, required) in [
        ("cross_vent_possible", true),
        ("terrain_class", true),
        ("altitude", true),
        ("shield_class", false),
        ("noise_nuisance", false),
    ] {
        match full.get(key).filter(|v| !v.is_null()) {
            Some(v) => {
                iv.insert(key.into(), v.clone());
            }
            // Blank noise nuisance takes HEMIE's No; the editor asks it only once stated.
            None if required || key == "noise_nuisance" => {}
            None => ctx.notices.push(default_shown(
                &format!("/InfiltrationVentilation/{key}"),
                "No shield class is given, so Vulcan takes it from the terrain class.".into(),
            )),
        }
    }
    // Derived from the model: passive ducts (chimneys, flues) in their full form, which the
    // HEMIE form accepts.
    if let Some(ducts) = full.get("PassiveDucts").filter(|v| !v.is_null()) {
        iv.insert("PassiveDucts".into(), ducts.clone());
    }
    let leaks = &full["Leaks"];
    let stated = |key: &str| leaks.get(key).filter(|v| !v.is_null());
    let mut out = Map::new();
    if air_tested(leaks) {
        // Derived from the model: the measured air test the assessor stated.
        for key in ["test_result", "test_pressure"] {
            match stated(key) {
                Some(v) => {
                    out.insert(key.into(), v.clone());
                }
                None => ctx.errors.push(error(
                    "AIR_TEST",
                    format!("/InfiltrationVentilation/Leaks/{key}"),
                    format!(
                        "The air test states no {words}. {} the {words} in Global Settings > Air test.",
                        crate::metadata_labels::verb(&format!("AirPermeability_{key}")),
                        words = crate::metadata_labels::field_words(key),
                    ),
                )),
            }
        }
    } else {
        let properties = leakage_estimate_inputs(ctx, double_glazed, glazing_period);
        out.insert("infiltration_properties".into(), properties);
    }
    // Derived from the model when not stated; a stated height wins.
    match stated("ventilation_zone_height") {
        Some(v) => {
            out.insert("ventilation_zone_height".into(), v.clone());
        }
        // The editor shows the derived height in the field.
        None => {
            let height = (drawn_height * 1000.0).round() / 1000.0;
            out.insert("ventilation_zone_height".into(), json!(height));
        }
    }
    // The air test report's envelope area when the assessor states it. Otherwise derived from the
    // model (`envelope`): the area HEMIE 0.18.3 derives from this Geometry, without party walls, and
    // with an air test the party elements too.
    // The schema requires the area, and the pinned HEMIE puts a fixed one in place of a blank.
    // method-note: epc-air-leakage-area
    let stated_area = ctx
        .settings
        .raw("AirPermeability_env_area")
        .and(stated("env_area"));
    // The editor shows the derived area in the Envelope area field, and resets to it.
    if let Ok(area) = &envelope {
        ctx.derived.push(crate::DerivedDefault {
            from: None,
            stated: false,
            path: "/InfiltrationVentilation/Leaks".into(),
            field: "env_area".into(),
            value: json!((area * 1000.0).round() / 1000.0),
        });
    }
    match (stated_area, envelope) {
        (Some(v), _) => {
            out.insert("env_area".into(), v.clone());
        }
        (None, Ok(area)) => {
            out.insert("env_area".into(), json!((area * 1000.0).round() / 1000.0));
        }
        // With other errors, the fault that stops the area is already reported.
        (None, Err(_)) if !ctx.errors.is_empty() => {}
        (None, Err(fault)) => ctx.errors.push(error(
            "AIR_TEST",
            "/InfiltrationVentilation/Leaks/env_area".into(),
            format!("Vulcan cannot work out the envelope area {fault}. Enter the envelope area in Global Settings > Air test."),
        )),
    }
    iv.insert("Leaks".into(), Value::Object(out));
    Some(Value::Object(iv))
}

/// The windows HEMIE's main glazing type reads: those in every wall (bay, room-in-roof and dormer
/// walls too) and roof, except a conservatory's, whose glazing is a fraction, not windows.
fn placed_windows<'a>(value: &'a Value, out: &mut Vec<&'a Value>) {
    match value {
        Value::Object(o) if o.contains_key("window_sections") => out.push(value),
        Value::Object(o)
            if o.get("wall_type").is_some_and(|t| t == "conservatory")
                || o.get("roof_type")
                    .and_then(Value::as_str)
                    .is_some_and(|t| t.starts_with("Conservatory")) => {}
        Value::Object(o) => o.values().for_each(|v| placed_windows(v, out)),
        Value::Array(a) => a.iter().for_each(|v| placed_windows(v, out)),
        _ => {}
    }
}

/// method-note: epc-dwelling-dimensions. The dwelling inputs the
/// pinned Orchestrator hides from its schema and otherwise sets to 1 (building length and width,
/// ground floor area, storeys in dwelling), which the EPC wrapper sizes the hot water pipework
/// from. Length and width are the sides of the footprint's minimum rectangle and the ground floor
/// area its lowest floor, as HEMIE's later Geometry derives them: on an existing building from
/// each building part's first storey, on a new build from the drawn ground floors, or with none
/// (a flat over another dwelling) from the lowest storey's floors of any type. Storeys on an
/// existing building are HEMIE's (`calculate_storeys_in_dwelling`), which the guidance says HEMIE
/// derives, so a stated number is not used there; on a new build they come from the model. The
/// host adds only a field the job input lacks, after validation. With no footprint, a notice
/// says the run keeps the Orchestrator's 1. If DESNZ exposes or derives them, delete this.
pub(crate) fn hidden_dwelling_inputs(
    model: &Value,
    csv: &Rows,
    notices: &mut Vec<SchemaOmission>,
) -> Option<Value> {
    let area = |rings: &[Vec<P>]| rings.iter().map(|r| signed_area(r).abs()).sum::<f64>();
    let (points, ground_floor_area, storeys) = if model["Zone"]["model_type"] == "hemie" {
        let parts: Vec<&Value> = model["Zone"]["building_parts"]
            .as_object()
            .into_iter()
            .flat_map(Map::values)
            .collect();
        let dwelling = model["Zone"]["ventilation_zone_base_height"].as_f64();
        let firsts: Vec<(Option<f64>, Vec<P>)> = parts
            .iter()
            .filter_map(|part| {
                let ring = linear_ring(part["storeys"][0]["floorplan"].as_str()?)?;
                Some((part["base_height"].as_f64().or(dwelling), ring))
            })
            .collect();
        let lowest = firsts.iter().filter_map(|(base, _)| *base).reduce(f64::min);
        let ground: Vec<Vec<P>> = firsts
            .iter()
            .filter(|(base, _)| *base == lowest)
            .map(|(_, ring)| ring.clone())
            .collect();
        // HEMIE's count: the distinct base heights of every building part's storeys, each the
        // part's base plus the ceiling heights and storey gaps below it. A room in roof is not
        // a storey.
        let mut bases: Vec<f64> = Vec::new();
        for part in &parts {
            let Some(base) = part["base_height"].as_f64().or(dwelling) else {
                continue;
            };
            let mut below = 0.0;
            for storey in part["storeys"].as_array().into_iter().flatten() {
                if !bases.contains(&(base + below)) {
                    bases.push(base + below);
                }
                below += storey["ceiling_height"].as_f64().unwrap_or(0.0) + storey_gap();
            }
        }
        (
            firsts.into_iter().flat_map(|(_, ring)| ring).collect(),
            area(&ground),
            (!bases.is_empty()).then_some(bases.len()),
        )
    } else {
        let floors: Vec<El> = elements(csv)
            .into_iter()
            .filter(|e| e.pts.len() >= 3)
            .filter(|e| e.ty == "BuildingElementGround" || e.num("pitch") == Some(180.0))
            .collect();
        let lowest = floors.iter().map(|e| e.level).min();
        let grounds: Vec<Vec<P>> = if floors.iter().any(|e| e.ty == "BuildingElementGround") {
            floors
                .into_iter()
                .filter(|e| e.ty == "BuildingElementGround")
                .map(|e| e.pts)
                .collect()
        } else {
            floors
                .into_iter()
                .filter(|e| Some(e.level) == lowest)
                .map(|e| e.pts)
                .collect()
        };
        (
            grounds.concat(),
            area(&grounds),
            // The full form: a model in the HEMIE form counts its parts' storeys above.
            crate::epc_mappings::storeys(csv, false),
        )
    };
    if points.len() < 3 || ground_floor_area <= 0.0 {
        notices.push(notice("/Zone", "The drawing has no floor to take the dwelling's length, width and ground floor area from, so the run sizes the hot water pipework from the EPC's own 1 m by 1 m. Draw the dwelling's lowest floor.".into()));
        return None;
    }
    let rect = min_rectangle(&points);
    let (a, b) = (dist(rect[0], rect[1]), dist(rect[1], rect[2]));
    let mut inputs = json!({
        "building_length": a.max(b),
        "building_width": a.min(b),
        "ground_floor_area": ground_floor_area,
    });
    if let Some(storeys) = storeys {
        inputs["General"] = json!({"storeys_in_dwelling": storeys});
    }
    Some(inputs)
}

/// The points of a `LINEARRING (x y, ...)` floorplan, without the closing point.
fn linear_ring(wkt: &str) -> Option<Vec<P>> {
    let inner = wkt.strip_prefix("LINEARRING (")?.strip_suffix(')')?;
    let mut ring: Vec<P> = inner
        .split(',')
        .map(|p| {
            let mut v = p.split_whitespace().map(crate::builder::parse_finite);
            Some([v.next()??, v.next()??])
        })
        .collect::<Option<_>>()?;
    if ring.len() > 1 && ring.first() == ring.last() {
        ring.pop();
    }
    Some(ring)
}

/// Settings rows for the three leakage-estimate inputs the existing-building input cannot derive
/// from the drawing (HEMIE's `GeometryInfiltrationProperties`).
pub(crate) const OPEN_FIREPLACES: &str = "HEMIE_number_of_open_fireplaces";
pub(crate) const DOUBLE_GLAZING_PERIOD: &str = "HEMIE_double_glazing_installation_period";
pub(crate) const HEAT_LOSS_CORRIDOR: &str = "HEMIE_heat_loss_corridor";

/// The installation period that the double-glazed `windows` state by their age bands (their own or
/// the window row's), when each states one and all give the same period. Band I ends in 2002 (2006 in
/// Northern Ireland), so it gives none; nor does a wall's or the dwelling's band, which does not say
/// when the windows were fitted.
fn stated_glazing_period(windows: &[&Value]) -> Option<&'static str> {
    let period = |w: &&Value| match w["age_band"].as_str()? {
        "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" => Some("double_glazing_pre_2002"),
        "J" | "K" | "L" | "M" => Some("double_glazing_post_2002"),
        _ => None,
    };
    let first = period(windows.first()?)?;
    windows
        .iter()
        .all(|w| period(w) == Some(first))
        .then_some(first)
}

/// method-note: epc-no-air-test. With no air test the
/// assessor gives only the open fireplaces, the double-glazing installation period (when the
/// windows are double glazed) and, for a flat or maisonette, the heat loss corridor; HEMIE
/// derives every other infiltration property from the Geometry and estimates a Pulse test. The
/// pinned Orchestrator cannot pass this form to the wrapper, so the HEM:EPC host resolves it with
/// HEMIE's own functions before the run. If DESNZ answers differently, only that host step
/// changes: these inputs are HEMIE's.
fn leakage_estimate_inputs(
    ctx: &mut Ctx,
    double_glazed: bool,
    glazing_period: Option<&'static str>,
) -> Value {
    let mut properties = Map::new();
    let path = |row: &str| format!("/Metadata/{row}");
    match ctx.settings.raw(OPEN_FIREPLACES).map(|v| match v {
        Value::String(s) => crate::builder::parse_number::<u64>(s),
        other => other.as_u64(),
    }) {
        Some(Some(count)) => {
            properties.insert("number_of_open_fireplaces".into(), json!(count));
        }
        _ => ctx.errors.push(error("AIR_TEST", path(OPEN_FIREPLACES), "No air test is stated, so HEM:EPC estimates the airtightness. Enter the number of open fireplaces (0 or more) in Global Settings > Air test, or enter the air test result.".into())),
    }
    if double_glazed {
        let own = ctx
            .settings
            .raw(DOUBLE_GLAZING_PERIOD)
            .and_then(Value::as_str);
        // The editor shows the windows' period in the field, and resets to it.
        if let Some(period) = glazing_period {
            ctx.derived.push(crate::DerivedDefault {
                from: None,
                stated: own.is_some(),
                path: "/InfiltrationVentilation/Leaks".into(),
                field: "double_glazing_installation_period".into(),
                value: json!(period),
            });
        }
        match own.or(glazing_period) {
            Some(period) => {
                properties.insert("double_glazing_installation_period".into(), json!(period));
            }
            None => ctx.errors.push(error("AIR_TEST", path(DOUBLE_GLAZING_PERIOD), "No air test is stated and the windows are double glazed. Enter when the double glazing was installed in Global Settings > Air test (unknown is an option).".into())),
        }
    }
    if ctx.model["General"]["build_type"]
        .as_str()
        .is_some_and(crate::is_flat_or_maisonette)
    {
        match ctx.settings.raw(HEAT_LOSS_CORRIDOR).and_then(Value::as_str) {
            Some(corridor) => {
                properties.insert("heat_loss_corridor".into(), json!(corridor));
            }
            None => ctx.errors.push(error("AIR_TEST", path(HEAT_LOSS_CORRIDOR), "No air test is stated. Choose the heat loss corridor of the flat or maisonette in Global Settings > Property.".into())),
        }
    }
    Value::Object(properties)
}

#[cfg(test)]
mod tests {
    use super::*;
    thread_local! {
        /// Each converted storey wall piece: its wall, whether it has a floor zone over it
        /// (`Part::floor_over`), and its length.
        pub(super) static FLOOR_OVER: std::cell::RefCell<Vec<(String, bool, f64)>> =
            const { std::cell::RefCell::new(Vec::new()) };
        /// Each wall whose pitch the conversion checks against the wall range.
        pub(super) static PITCH_CHECKED: std::cell::RefCell<Vec<String>> =
            const { std::cell::RefCell::new(Vec::new()) };
        /// Each room in the roof drawn as a roof part: its roof's bundle id, and whether its
        /// heated slopes face two ways (`room_in_roof`, dual).
        pub(super) static ROOM_DUAL: std::cell::RefCell<Vec<(String, bool)>> =
            const { std::cell::RefCell::new(Vec::new()) };
    }

    /// Each case at an angle limit in `tests/fixtures/angle_limits.json`, which the editor's
    /// `angleLimits.test.ts` reads too, at every 7° of bearing: a line or slope drawn at a limit
    /// goes one way at every bearing, and the way the editor takes.
    #[test]
    fn angle_limit_cases() {
        let table: Value =
            serde_json::from_str(include_str!("../tests/fixtures/angle_limits.json")).unwrap();
        let way = |deg: f64| [deg.to_radians().sin(), deg.to_radians().cos()];
        for bearing in (0..52).map(|k| f64::from(k) * 7.0) {
            for case in table["lines"].as_array().unwrap() {
                let off = case["off_deg"].as_f64().unwrap();
                let (line, wall) = (way(bearing), way(bearing + off));
                let (a, b) = ([3.0, 4.0], add([3.0, 4.0], scale(wall, 2.5)));
                // `u` is the way across a ridge along `line`.
                let u = [line[1], -line[0]];
                let got = match case["rule"].as_str().unwrap() {
                    "along_ridge" => !across_ridge(a, b, u),
                    "high_side" => high_side_line(a, b, u),
                    "nearer" => {
                        let lined = nearer_line(a, b, line);
                        assert_eq!(nearer(bearing_gap(bearing, bearing + off)), lined, "{case}");
                        lined
                    }
                    "same_way" => {
                        crate::shared_tables::same_way(bearing_gap(bearing, bearing + off))
                    }
                    "party_side" => crate::epc_mappings::party_one_side(line, wall),
                    "party_opposite" => crate::epc_mappings::party_opposite(line, wall),
                    // A rule of the editor's alone (`angleLimits.test.ts`).
                    "faces" | "join_along" => continue,
                    rule => panic!("{rule}"),
                };
                assert_eq!(json!(got), case["within"], "{case} at {bearing}°");
            }
            for case in table["slopes"].as_array().unwrap() {
                let slopes: Vec<Sloped> = (case["slopes"].as_array().unwrap().iter())
                    .map(|s| Sloped {
                        orientation: (s[0].as_f64().unwrap() + bearing).rem_euclid(360.0),
                        area: s[1].as_f64().unwrap(),
                        pitch: 30.0,
                    })
                    .collect();
                assert_eq!(
                    json!(slopes_two_ways(&slopes)),
                    case["two_ways"],
                    "{case} at {bearing}°"
                );
            }
        }
    }

    /// The directories of the existing-building fixtures in `community/` the parity tables read.
    const EXISTING_FIXTURE_DIRS: [&str; 11] = [
        "apps/cli/src/__tests__/fixtures",
        "crates/vulcan-model-transform/tests/fixtures",
        "crates/vulcan-model-transform/tests/fixtures/bay_roofs",
        "crates/vulcan-model-transform/tests/fixtures/building_parts",
        "crates/vulcan-model-transform/tests/fixtures/conservatory_roofs",
        "crates/vulcan-model-transform/tests/fixtures/epc_full_input/existing",
        "crates/vulcan-model-transform/tests/fixtures/floor_over",
        "crates/vulcan-model-transform/tests/fixtures/rooms_per_part",
        "crates/vulcan-model-transform/tests/fixtures/saved_bays",
        "packages/geometry-editor/src/geometry/__fixtures__/conservatory_footprints",
        "packages/geometry-editor/src/geometry/__fixtures__/roofs",
    ];

    /// Each existing-building fixture in `EXISTING_FIXTURE_DIRS`: its path from `community/`, and its text.
    fn existing_fixtures() -> Vec<(String, String)> {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
        EXISTING_FIXTURE_DIRS
            .iter()
            .flat_map(|dir| {
                let mut names: Vec<String> = std::fs::read_dir(format!("{root}/{dir}"))
                    .unwrap()
                    .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                    .filter(|n| n.ends_with(".csv"))
                    .collect();
                names.sort();
                names.into_iter().map(move |name| format!("{dir}/{name}"))
            })
            .map(|path| {
                let text = std::fs::read_to_string(format!("{root}/{path}")).unwrap();
                (path, text)
            })
            .filter(|(_, text)| text.contains("IsExistingBuilding,TRUE"))
            .collect()
    }

    /// Which way each room in the roof drawn as a roof part slopes, across the existing-building
    /// fixtures in `community/`: as its anchor states (`room_slopes`, `room_in_roof`). The table
    /// `tests/fixtures/room_slopes.json` holds the answers, and the editor's
    /// `roomSlopesParity.test.ts` draws each room again and finds the same (`slopesOneWay`), so no
    /// fixture states a way the draw does not draw. ROOM_SLOPES_WRITE=1 writes the table.
    #[test]
    fn each_room_slopes_the_way_the_editor_draws_it() {
        let table_path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/room_slopes.json"
        );
        let mut table = Map::new();
        for (path, text) in existing_fixtures() {
            ROOM_DUAL.with(|seen| seen.borrow_mut().clear());
            run(&text);
            let rooms: Map<String, Value> = ROOM_DUAL
                .with(|seen| seen.take())
                .into_iter()
                .map(|(bundle, dual)| (bundle, json!(if dual { "dual" } else { "mono" })))
                .collect();
            if !rooms.is_empty() {
                table.insert(path, Value::Object(rooms));
            }
        }
        let text = serde_json::to_string_pretty(&Value::Object(table)).unwrap() + "\n";
        if std::env::var("ROOM_SLOPES_WRITE").is_ok() {
            std::fs::write(table_path, &text).unwrap();
        }
        assert_eq!(
            std::fs::read_to_string(table_path).unwrap_or_default(),
            text,
            "ROOM_SLOPES_WRITE=1 writes the table"
        );
    }

    /// The editor's room rule (`room_in_roof_errors_json`) on a saved model's rows gives the errors
    /// the conversion's room rule gives, and no others: a high side that steps, a third gable, and a
    /// room HEM:EPC takes. The editor's `roomRuleFixes.test.ts` holds the rows it sends to the same.
    #[test]
    fn the_editors_room_rule_gives_the_conversions_room_errors() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/rooms_per_part");
        for (name, code) in [
            (
                "lean_to_part_turned_30.csv",
                Some("E_EPC_HEMIE_ROOM_IN_ROOF"),
            ),
            (
                "t_room_three_gables.csv",
                Some("E_EPC_HEMIE_ROOM_THIRD_GABLE"),
            ),
            ("lean_to_alone.csv", None),
            ("lean_to_step_200_mm.csv", None),
        ] {
            let text = std::fs::read_to_string(format!("{dir}/{name}")).unwrap();
            let (_, errors, _) = run(&text);
            let room: Vec<Value> = (errors.iter())
                .filter(|e| ROOM_RULE_CODES.contains(&e.code.as_str()))
                .map(|e| json!({ "code": e.code, "path": e.path, "message": e.message }))
                .collect();
            assert_eq!(
                room.first().map(|e| e["code"].as_str().unwrap()),
                code,
                "{name}"
            );
            let rows = crate::parser::CSVParser::new().parse_csv(&text).unwrap();
            let answer = room_in_roof_errors_json(&serde_json::to_string(&rows).unwrap()).unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&answer).unwrap(),
                Value::Array(room),
                "{name}"
            );
        }
        assert!(room_in_roof_errors_json("[]").is_err());
        let bad = json!({"Exposed Elements": [{"Name": "W", "Type": "BuildingElementOpaque", "coords": "0,0|1,0,0"}]});
        assert_eq!(
            room_in_roof_errors_json(&bad.to_string()),
            Err("a coords cell has the point '0,0'".into())
        );
    }

    /// Which storey walls have a floor zone over them (a storey or a room in the roof above), by
    /// the most of their length over their building parts, across the existing-building fixtures
    /// in `community/`. The table `tests/fixtures/floor_over_walls.json` holds the answers, and the
    /// editor's `floorOverParity.test.ts` gives each wall the same (`wallUnderFloorAbove`).
    /// FLOOR_OVER_WRITE=1 writes the table.
    #[test]
    fn each_wall_has_the_floor_zone_the_editor_gives_it() {
        let table_path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/floor_over_walls.json"
        );
        let mut table = Map::new();
        for (path, text) in existing_fixtures() {
            let walls = floor_over_walls(&text);
            if !walls.is_empty() {
                table.insert(path, json!(walls));
            }
        }
        let text = serde_json::to_string_pretty(&Value::Object(table)).unwrap() + "\n";
        if std::env::var("FLOOR_OVER_WRITE").is_ok() {
            std::fs::write(table_path, &text).unwrap();
        }
        assert_eq!(
            std::fs::read_to_string(table_path).unwrap_or_default(),
            text,
            "FLOOR_OVER_WRITE=1 writes the table"
        );
    }

    /// The storey walls of a run, each with whether most of it has a floor zone over it.
    fn floor_over_walls(text: &str) -> BTreeMap<String, bool> {
        FLOOR_OVER.with(|seen| seen.borrow_mut().clear());
        run(text);
        let mut lengths: BTreeMap<String, f64> = BTreeMap::new();
        for (wall, over, length) in FLOOR_OVER.with(|seen| seen.take()) {
            *lengths.entry(wall).or_default() += if over { length } else { -length };
        }
        lengths.into_iter().map(|(w, by)| (w, by > 0.0)).collect()
    }

    /// A fitted roof detached (its members lose their `hemie_bundle`, and each heated slope keeps its Use) leaves the floor
    /// zone over the same walls. `detachedRoofs.test.ts` holds the same on random plans, in the editor and here.
    #[test]
    fn a_detached_roof_leaves_the_floor_zone_over_the_same_walls() {
        let fitted: Vec<_> = (existing_fixtures().into_iter())
            .filter(|(path, text)| {
                path.contains("/floor_over/")
                    && text.contains(r#""kind"":""roof""#)
                    && !text.contains(r#""kind"":""bay""#)
                    && !text.contains(r#""kind"":""conservatory""#)
            })
            .collect();
        assert!(fitted.len() > 11, "{}", fitted.len());
        for (path, text) in fitted {
            let used = |u: &str| text.contains(&format!(r#""use"":""{u}""#));
            assert!(!(used("room") && used("vaulted")), "{path}: one Use");
            let roof_use = if used("vaulted") { "vaulted" } else { "room" };
            // Detach takes out another part's roof over the room (`run_on`), and the tags of the rest.
            let tag = format!(r#"""roof_use"":""{roof_use}"",""was_bundle""#);
            let detached: String = (text.lines())
                .filter(|row| !row.contains(r#""run_on"":""loft""#))
                .map(|row| row.replace(r#"""hemie_bundle""#, &tag) + "\n")
                .collect();
            assert!(!detached.contains("hemie_bundle"), "{path}");
            assert_eq!(
                floor_over_walls(&detached),
                floor_over_walls(&text),
                "{path}"
            );
        }
    }

    /// A room in the roof drawn on the bungalow (`floor_over/bungalow_rir_*.csv`, as the editor
    /// saves it): each building part's storey ceiling heights and whether its roof holds the room.
    fn parts_of(name: &str) -> Vec<(Vec<f64>, bool)> {
        let path = format!(
            "{}/tests/fixtures/floor_over/{name}",
            env!("CARGO_MANIFEST_DIR")
        );
        let (model, errors, _) = run(&std::fs::read_to_string(path).unwrap());
        assert!(errors.is_empty(), "{name}: {errors:?}");
        model["Zone"]["building_parts"]
            .as_object()
            .unwrap()
            .values()
            .map(|part| {
                let ceilings = part["storeys"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|s| s["ceiling_height"].as_f64().unwrap())
                    .collect();
                (ceilings, part["roof"]["roof_type"] == "Room In Roof")
            })
            .collect()
    }

    /// HEM:EPC as before: the room's storey is 2.4 m high whether the room runs the roof's length,
    /// is shorter (a 4 m room in the middle, its side walls stepped up under it only) or sits over
    /// one wing of an L (the wing's walls a floor zone higher than the main part's).
    #[test]
    fn a_room_in_the_roof_keeps_its_storeys_ceiling_height() {
        for name in [
            "bungalow_rir_whole.csv",
            "bungalow_rir_length.csv",
            "bungalow_rir_wing.csv",
        ] {
            assert_eq!(parts_of(name), [(vec![2.4], true)], "{name}");
        }
    }

    /// The bungalow's room in the roof stands on 2.65 m walls (`bungalow_rir_whole.csv`): its
    /// storey ceiling heights with the west wall drawn `height` m high instead.
    fn ceilings_with_west_wall(height: &str) -> Vec<f64> {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/floor_over/bungalow_rir_whole.csv"
        );
        let text = std::fs::read_to_string(path).unwrap();
        let drawn = text.replacen(
            "Wall (W),Zone 1,BuildingElementOpaque,15.25,,7.12,2.65,",
            &format!("Wall (W),Zone 1,BuildingElementOpaque,15.25,,7.12,{height},"),
            1,
        );
        assert!(drawn.contains(&format!("15.25,,7.12,{height},270,")));
        let (model, errors, _) = run(&drawn);
        assert!(errors.is_empty(), "{errors:?}");
        model["Zone"]["building_parts"]
            .as_object()
            .unwrap()
            .values()
            .flat_map(|p| p["storeys"].as_array().unwrap().clone())
            .map(|s| s["ceiling_height"].as_f64().unwrap())
            .collect()
    }

    /// The floor zone comes off a wall under the room only where its top meets the room's floor
    /// (within half a cm: 0.004 m short is, 0.006 m is not). The west wall is 7.12 m of the storey's 36.4 m: a wall that stops below
    /// the floor keeps its height, so a 2.4 m wall under the 2.65 m floor leaves the storey 2.4 m,
    /// and a 2.6 m one raises it by 0.2 x 7.12 / 36.4 m.
    #[test]
    fn a_wall_under_the_room_that_stops_below_its_floor_keeps_its_height() {
        assert_eq!(ceilings_with_west_wall("2.65"), [2.4]);
        let near = ceilings_with_west_wall("2.646");
        assert!(
            (near[0] - (2.4 - 0.004 * 7.12 / 36.4)).abs() < 1e-4,
            "{near:?}"
        );
        // 0.006 m short is past the half cm: no floor zone.
        let past = ceilings_with_west_wall("2.644");
        assert!(
            (past[0] - (2.4 + 0.244 * 7.12 / 36.4)).abs() < 1e-4,
            "{past:?}"
        );
        let short = ceilings_with_west_wall("2.6");
        assert!(
            (short[0] - (2.4 + 0.2 * 7.12 / 36.4)).abs() < 1e-4,
            "{short:?}"
        );
        assert_eq!(ceilings_with_west_wall("2.4"), [2.4]);
    }

    /// The whole-roof room converts to the HEM:EPC input that main gave before the floor zone came
    /// off the walls under the loft (`bungalow_rir_whole.hemie.json`, written by main's converter).
    /// The No of its ground-floor windows has an earlier editor's mark, which shows no pick: they take Yes.
    #[test]
    fn a_whole_roof_room_converts_as_before() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/floor_over");
        let text = std::fs::read_to_string(format!("{dir}/bungalow_rir_whole.csv")).unwrap();
        let (model, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            serde_json::to_string_pretty(&model).unwrap() + "\n",
            std::fs::read_to_string(format!("{dir}/bungalow_rir_whole.hemie.json")).unwrap()
        );
    }

    /// A floor drawn under the loft beside the room (beside a 4 m room in the middle, and under
    /// the main part of an L with the room over its wing) is beside the room: its part splits off
    /// with a pitched roof, as a lower extension's own floor does. The room's footprint leaves out
    /// the loft (`room_footprint`). Each part is 2.4 m high.
    #[test]
    fn a_floor_under_the_loft_beside_the_room_is_its_own_building_part() {
        let mut length = parts_of("bungalow_rir_length_floors.csv");
        length.sort_by_key(|(_, room)| *room);
        assert_eq!(
            length,
            [(vec![2.4], false), (vec![2.4], false), (vec![2.4], true)]
        );
        let mut wing = parts_of("bungalow_rir_wing_floors.csv");
        wing.sort_by_key(|(_, room)| *room);
        assert_eq!(wing, [(vec![2.4], false), (vec![2.4], true)]);
    }

    /// A house with a one-storey rear extension, its west wall one 9 m wall along both
    /// (`hemie_rear_extension_shared.csv`), as the editor draws it: the house's ground walls at
    /// the 2.8 m ceiling height plus the 0.25 m floor zone, the extension's at 2.8 m, and the west
    /// wall stepped up under the first floor only (`floorZoneWallShape`), so 2.8 m along the
    /// extension (t 0 to 1/3) and 3.05 m along the house. Its ground storey ceiling heights by
    /// part, and the notices.
    fn rear_extension_with_west_wall(west: &str) -> (Vec<f64>, Vec<String>) {
        let text = include_str!("../tests/fixtures/hemie_rear_extension_shared.csv");
        let mut drawn = text.to_string();
        for name in ["Main S", "Main E", "Main N"] {
            drawn = drawn.replacen(
                &format!("{name},Z,BuildingElementOpaque,1,90,1,2.8,"),
                &format!("{name},Z,BuildingElementOpaque,1,90,1,3.05,"),
                1,
            );
        }
        let flat = r#"West,Z,BuildingElementOpaque,1,90,1,2.8,0,0,FALSE,FALSE,,"0,9,0|0,0,0","{""age_band"":""B""}""#;
        assert!(drawn.contains(flat));
        let drawn = drawn.replacen(flat, west, 1);
        let (model, errors, notices) = run(&drawn);
        assert!(errors.is_empty(), "{errors:?}");
        let notices = notices.into_iter().map(|n| n.message).collect();
        let mut ceilings: Vec<f64> = model["Zone"]["building_parts"]
            .as_object()
            .unwrap()
            .values()
            .map(|p| p["storeys"][0]["ceiling_height"].as_f64().unwrap())
            .collect();
        ceilings.sort_by(f64::total_cmp);
        (ceilings, notices)
    }

    /// Each piece of a wall the storey above is over in part takes its stepped top over its own
    /// length: the house's 6 m piece stands 3.05 m (2.8 m under the floor zone), the extension's
    /// 3 m piece 2.8 m. So both parts are 2.8 m high, with no notice of walls at two heights.
    /// The same with the first floor short of the wall's south end. The wall whole at 3.05 m, as
    /// the floor zone over most of it gave it before, raised the extension to
    /// (3 × 3.05 + 7 × 2.8) / 10 = 2.875 m.
    #[test]
    fn a_wall_the_storey_above_is_over_in_part_gives_each_part_its_ceiling_height() {
        let stepped = r#"West,Z,BuildingElementOpaque,26.7,90,9,2.97,0,0,FALSE,FALSE,,"0,9,0|0,0,0","{""age_band"":""B"",""geometry_face"":{""kind"":""profiled-line-face"",""top_profile"":[{""t"":0,""h"":2.8},{""t"":0.333333,""h"":2.8},{""t"":0.333334,""h"":3.05},{""t"":1,""h"":3.05}],""bottom_profile"":[{""t"":0,""h"":0},{""t"":1,""h"":0}],""set_by"":""floor-zone""}}""#;
        let (ceilings, notices) = rear_extension_with_west_wall(stepped);
        assert_eq!(ceilings, [2.8, 2.8]);
        assert!(
            !notices.iter().any(|n| n.contains("length-weighted mean")),
            "{notices:?}"
        );
        // The first floor stopping 1.5 m short of the south end too: the house's piece stands 2.8 m
        // there, where no floor zone comes off, so the house keeps its 2.8 m.
        let short = stepped.replace(
            r#"{""t"":1,""h"":3.05}"#,
            r#"{""t"":0.833333,""h"":3.05},{""t"":0.833334,""h"":2.8},{""t"":1,""h"":2.8}"#,
        );
        assert_ne!(short, stepped);
        let (ceilings, notices) = rear_extension_with_west_wall(&short);
        assert_eq!(ceilings, [2.8, 2.8]);
        assert!(
            !notices.iter().any(|n| n.contains("length-weighted mean")),
            "{notices:?}"
        );
        let whole = r#"West,Z,BuildingElementOpaque,1,90,1,3.05,0,0,FALSE,FALSE,,"0,9,0|0,0,0","{""age_band"":""B""}""#;
        let (ceilings, notices) = rear_extension_with_west_wall(whole);
        assert_eq!(ceilings, [2.8, 2.875]);
        assert!(
            notices.iter().any(|n| n.contains("length-weighted mean")),
            "{notices:?}"
        );
    }

    /// A stepped top with a point that has no height fails the run and names the wall.
    #[test]
    fn a_stepped_top_with_no_height_fails() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/floor_over/bungalow_rir_length.csv"
        );
        let text = std::fs::read_to_string(path).unwrap();
        let broken = text.replacen(r#"{""t"":0,""h"":2.4}"#, r#"{""t"":0}"#, 1);
        assert_ne!(broken, text);
        let (_, errors, _) = run(&broken);
        assert!(
            errors.iter().any(|e| e
                .message
                .starts_with("'Wall (S)' has a stepped top with a point that has no height")),
            "{errors:?}"
        );
    }

    pub(super) const HEADER: &str = "Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json";
    pub(super) const SETTINGS: &str = r#"IsExistingBuilding,TRUE
HEMIE_age_band,I
Postcode,MK40 1AA
HEMIE_construction_external_wall,"{""wall_construction_type"":""cavity""}""#;

    pub(super) fn wall(name: &str, level: i64, a: P, b: P, height: f64) -> String {
        format!(
            "{name},Z,BuildingElementOpaque,1,90,1,{height},0,0,FALSE,FALSE,,\"{},{},{level}|{},{},{level}\",",
            a[0], a[1], b[0], b[1]
        )
    }

    pub(super) fn plane(
        name: &str,
        level: i64,
        pts: &[P],
        pitch: f64,
        orientation: f64,
        unheated: bool,
    ) -> String {
        let coords: Vec<String> = pts
            .iter()
            .map(|p| format!("{},{},{level}", p[0], p[1]))
            .collect();
        let flag = if unheated { "TRUE" } else { "FALSE" };
        format!(
            "{name},Z,BuildingElementOpaque,10,{pitch},1,1,{orientation},5.6,{flag},FALSE,,\"{}\",",
            coords.join("|")
        )
    }

    /// The walls of a box from `corners`, one per edge, on each listed floor.
    pub(super) fn box_walls(corners: &[P], levels: &[i64]) -> Vec<String> {
        levels
            .iter()
            .flat_map(|&level| {
                (0..corners.len()).map(move |i| {
                    wall(
                        &format!("W{level}{i}"),
                        level,
                        corners[i],
                        corners[(i + 1) % corners.len()],
                        2.8,
                    )
                })
            })
            .collect()
    }

    pub(super) const BOX: [P; 4] = [[0.0, 0.0], [8.0, 0.0], [8.0, 6.0], [0.0, 6.0]];

    pub(super) fn ground(corners: &[P]) -> String {
        let coords: Vec<String> = corners
            .iter()
            .map(|p| format!("{},{},0", p[0], p[1]))
            .collect();
        format!("Ground Elements\nName,Zone,Type,area,floor_type,coords\nFloor,Z,BuildingElementGround,48,Slab_no_edge_insulation,\"{}\"", coords.join("|"))
    }

    pub(super) fn gable_roof() -> Vec<String> {
        vec![
            plane(
                "Roof S",
                2,
                &[[0.0, 0.0], [8.0, 0.0], [8.0, 3.0], [0.0, 3.0]],
                40.0,
                180.0,
                true,
            ),
            plane(
                "Roof N",
                2,
                &[[0.0, 3.0], [8.0, 3.0], [8.0, 6.0], [0.0, 6.0]],
                40.0,
                0.0,
                true,
            ),
        ]
    }

    /// The model with its front door in the middle of W00, the south wall of floor 0.
    pub(super) fn csv(settings: &str, exposed: &[String], extra: &str) -> String {
        format!(
            "Metadata,,\n{settings}\n\nZone,,\nName,Type\nZ,Zone\n\nExposed Elements\n{HEADER}\n{}\n{}\n\n{extra}\n",
            exposed.join("\n"),
            door("Front", "W00", [3.5, 0.0], [4.5, 0.0]),
        )
    }

    /// A door row's extra_json marking it as the front door.
    const FRONT_DOOR: &str = r#""{""is_front_door"":true}""#;

    pub(super) fn door(name: &str, host: &str, a: P, b: P) -> String {
        format!(
            "{name},Z,BuildingElementOpaque,2,90,1,2,0,0,FALSE,TRUE,{host},\"{},{},0|{},{},0\",",
            a[0], a[1], b[0], b[1]
        )
    }

    pub(super) fn full_input() -> Value {
        json!({
            "Zone": {"Z": {"livingroom_area": 20.0, "restofdwelling_area": 76.0}},
            "General": {"build_type": "detached"},
            "NumberOfHabitableRooms": 3,
            "InfiltrationVentilation": {"cross_vent_possible": false, "terrain_class": "Suburban", "altitude": 0, "ventilation_zone_base_height": 0,
                "Leaks": {"test_pressure": "Standard", "test_result": 5, "env_area": 200, "ventilation_zone_height": 5.6}}
        })
    }

    #[test]
    fn a_construction_with_no_element_values_traces_to_its_setting_row() {
        let rows = crate::parser::CSVParser::new()
            .parse_csv(&house(gable_roof()))
            .expect("csv");
        let mut model = full_input();
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        let (_, provenance) = map_existing_building(
            &mut model,
            &rows,
            &json!({}),
            &mut errors,
            &mut notices,
            &mut Vec::new(),
            &mut Vec::new(),
        )
        .expect("converts");
        assert!(errors.is_empty(), "{errors:#?}");
        let constructions = model["Zone"]["constructions"].as_object().unwrap();
        let setting_only = constructions
            .iter()
            .find(|(_, c)| c.as_object().unwrap().len() <= 2)
            .map(|(key, c)| {
                (
                    key.clone(),
                    c["construction_type"].as_str().unwrap().to_string(),
                )
            });
        let (key, kind) = setting_only.expect("a construction from its setting alone");
        assert_eq!(
            provenance[&format!("/Zone/constructions/{key}")],
            format!("/Metadata/HEMIE_construction_{kind}")
        );
    }

    /// The converted model, its errors and its provenance, as `vent row -> model node`.
    pub(super) fn run_traced(
        text: &str,
    ) -> (Value, Vec<ValidationError>, BTreeMap<String, String>) {
        let rows = crate::parser::CSVParser::new()
            .parse_csv(text)
            .expect("csv");
        let mut model = full_input();
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        let provenance = map_existing_building(
            &mut model,
            &rows,
            &json!({}),
            &mut errors,
            &mut notices,
            &mut Vec::new(),
            &mut Vec::new(),
        )
        .map(|(_, p)| p)
        .unwrap_or_default();
        let vents = provenance
            .into_iter()
            .filter(|(_, row)| row.starts_with("/InfiltrationVentilation/Vents/"))
            .map(|(node, row)| (row, node))
            .collect();
        (model, errors, vents)
    }

    pub(super) fn run(text: &str) -> (Value, Vec<ValidationError>, Vec<SchemaOmission>) {
        run_on(text, full_input())
    }

    pub(super) fn run_on(
        text: &str,
        mut model: Value,
    ) -> (Value, Vec<ValidationError>, Vec<SchemaOmission>) {
        let rows = crate::parser::CSVParser::new()
            .parse_csv(text)
            .expect("csv");
        fabric_row::drawn_types_are_the_conversions(&model, &rows);
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        map_existing_building(
            &mut model,
            &rows,
            &json!({}),
            &mut errors,
            &mut notices,
            &mut Vec::new(),
            &mut Vec::new(),
        );
        (model, errors, notices)
    }

    /// The values the conversion derives for blank inputs, with its errors.
    pub(super) fn run_derived(text: &str) -> (Vec<crate::DerivedDefault>, Vec<ValidationError>) {
        let rows = crate::parser::CSVParser::new()
            .parse_csv(text)
            .expect("csv");
        let (mut errors, mut derived) = (Vec::new(), Vec::new());
        map_existing_building(
            &mut full_input(),
            &rows,
            &json!({}),
            &mut errors,
            &mut Vec::new(),
            &mut Vec::new(),
            &mut derived,
        );
        (derived, errors)
    }

    /// The building parts the conversion finds, each with its element names.
    pub(super) fn run_parts(text: &str) -> Vec<(String, Vec<String>)> {
        let rows = crate::parser::CSVParser::new()
            .parse_csv(text)
            .expect("csv");
        let (mut errors, mut notices, mut parts) = (Vec::new(), Vec::new(), Vec::new());
        let mut model = full_input();
        map_existing_building(
            &mut model,
            &rows,
            &json!({}),
            &mut errors,
            &mut notices,
            &mut parts,
            &mut Vec::new(),
        );
        parts
            .into_iter()
            .map(|p| {
                let mut names: Vec<String> = p
                    .elements
                    .iter()
                    .map(|path| path.rsplit('/').next().unwrap().to_string())
                    .collect();
                names.sort();
                (p.name, names)
            })
            .collect()
    }

    pub(super) fn house(exposed_extra: Vec<String>) -> String {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(exposed_extra);
        csv(SETTINGS, &exposed, &ground(&BOX))
    }

    /// A roof part the editor could not draw (its anchor row has the parameters and no plane) is
    /// one fault with one message: the builder's E_ROOF_PART_NOT_DRAWN reaches HEM:EPC, and no
    /// building part also says it has no roof. A part with no roof and no roof part still says so.
    #[test]
    fn a_roof_part_not_drawn_is_one_message_not_a_part_with_no_roof() {
        let anchor = r#"Roof 1,Z,BuildingElementOpaque,,,,,,,,FALSE,,,"{""hemie_bundle"":{""bundle_id"":""roof-1"",""bundle_name"":""Roof 1"",""kind"":""roof"",""parameters"":{""level"":1,""use"":""room"",""pitchChoice"":40},""role"":""slope:W10""}}""#;
        let codes = |text: String| {
            let rows = crate::parser::CSVParser::new()
                .parse_csv(&text)
                .expect("csv");
            let mut builder = crate::builder::JSONBuilder::from_json_inputs(
                include_str!("../../../data/schemas/hem_epc_orchestrator_input.schema.json"),
                include_str!("../../../data/defaults/defaults_template_epc.json"),
                crate::ModelProfile::Epc,
                &crate::VersionMetadata {
                    hem_core_version: "2.0.0a4".into(),
                    wrapper_version: Some("0.13.2".into()),
                },
            )
            .expect("EPC builder");
            builder.set_product_database(
                crate::epc_products::ProductDatabase::parse(&crate::epc_products::tests::pinned())
                    .unwrap(),
            );
            let _ = builder.build_json(&rows);
            builder
                .take_non_fatal_errors()
                .into_iter()
                .filter(|e| e.code.contains("ROOF"))
                .map(|e| (e.code, e.path))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            codes(house(vec![anchor.to_string()])),
            [(
                "E_ROOF_PART_NOT_DRAWN".to_string(),
                "/Zone/Z/BuildingElement/Roof 1".to_string()
            )]
        );
        assert_eq!(
            codes(house(vec![])),
            // On the part's first wall, which offers "Select this part".
            [(
                "E_EPC_HEMIE_NO_ROOF".to_string(),
                "/Zone/Z/BuildingElement/W00".to_string()
            )]
        );
    }

    /// With no envelope area stated, the leakage takes the one HEMIE derives from the Geometry
    /// sent: the 8 m by 6 m two-storey box's walls (28 m by the 2.55 m and 2.8 m ceiling heights),
    /// ground floor and loft ceiling. A stated one wins. The editor gets the derived one either way, for
    /// its reset.
    #[test]
    fn the_envelope_area_is_hemies_unless_the_assessor_states_it() {
        // 28 × (2.55 + 2.8) + 48 + 48.
        let hemie = json!(245.8);
        let text = house(gable_roof());
        let mut model = full_input();
        model["InfiltrationVentilation"]["Leaks"]
            .as_object_mut()
            .unwrap()
            .remove("env_area");
        let (model, errors, _) = run_on(&text, model);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(model["InfiltrationVentilation"]["Leaks"]["env_area"], hemie);
        let stated = text.replacen(
            "IsExistingBuilding,TRUE",
            "IsExistingBuilding,TRUE\nAirPermeability_env_area,123",
            1,
        );
        let mut model = full_input();
        model["InfiltrationVentilation"]["Leaks"]["env_area"] = json!(123);
        let (model, _, _) = run_on(&stated, model);
        assert_eq!(
            model["InfiltrationVentilation"]["Leaks"]["env_area"],
            json!(123)
        );
        let (derived, _) = run_derived(&stated);
        assert!(
            derived
                .iter()
                .any(|d| d.field == "env_area" && d.value == hemie),
            "{derived:#?}"
        );
    }

    /// With an air test, the area Vulcan derives has the party elements too; with none, it is
    /// HEMIE's. A stated area wins, and the editor gets the area of the state it is in.
    #[test]
    fn an_air_tests_envelope_area_includes_the_party_elements() {
        let leaks = |text: &str, tested: bool, stated: Option<f64>| {
            let mut model = full_input();
            let input = model["InfiltrationVentilation"]["Leaks"]
                .as_object_mut()
                .unwrap();
            input.remove("env_area");
            if !tested {
                input.remove("test_result");
                input.remove("test_pressure");
            }
            let mut text = text.replacen(
                "IsExistingBuilding,TRUE",
                "IsExistingBuilding,TRUE\nHEMIE_number_of_open_fireplaces,0\nHEMIE_double_glazing_installation_period,double_glazing_post_2002",
                1,
            );
            if let Some(area) = stated {
                input.insert("env_area".into(), json!(area));
                let row = format!("IsExistingBuilding,TRUE\nAirPermeability_env_area,{area}");
                text = text.replacen("IsExistingBuilding,TRUE", &row, 1);
            }
            let (model, errors, _) = run_on(&text, model);
            assert!(errors.is_empty(), "{errors:#?}");
            model["InfiltrationVentilation"]["Leaks"]["env_area"]
                .as_f64()
                .unwrap()
        };
        let party = |sides: &[&str]| {
            house(gable_roof())
                .lines()
                .map(|line| {
                    if sides.iter().any(|s| {
                        line.starts_with(&format!("W0{s},")) || line.starts_with(&format!("W1{s},"))
                    }) {
                        line.replace("BuildingElementOpaque", "BuildingElementPartyWall")
                    } else {
                        line.to_string()
                    }
                })
                .collect::<Vec<_>>()
                .join("\n")
        };
        let (detached, side) = (245.8, 6.0 * (2.55 + 2.8));
        for sides in [&[][..], &["1"], &["1", "3"]] {
            let text = party(sides);
            let untested = detached - side * sides.len() as f64;
            assert!(
                (leaks(&text, false, None) - untested).abs() < 1e-6,
                "{sides:?}"
            );
            // Every side counts: the box has one tested area, whoever is next door.
            assert!(
                (leaks(&text, true, None) - detached).abs() < 1e-6,
                "{sides:?}"
            );
            assert_eq!(leaks(&text, true, Some(123.0)), 123.0);
        }
        // `run_derived` has a test.
        let (derived, _) = run_derived(&party(&["1", "3"]));
        let shown = derived.iter().find(|d| d.field == "env_area").unwrap();
        assert_eq!(shown.value, json!(detached));
        // The high side of an extension's room in the roof is against the house's own storey:
        // HEMIE takes it as a party wall, but the test's envelope does not have it.
        let extension = include_str!("../tests/fixtures/rooms_per_part/extension_room.csv");
        assert_eq!(leaks(extension, true, None), leaks(extension, false, None));
        let (model, _, _) = run(extension);
        assert!(!model.to_string().contains("__vulcan"), "{model:#}");
    }

    /// A geometry fault is reported once: the envelope area it also stops is not a second error.
    #[test]
    fn a_geometry_fault_is_not_reported_again_as_the_envelope_area() {
        // Another error (a window with no opening type) does not blank the editor's Envelope
        // area field.
        let patio = r#"Patio,Z,BuildingElementTransparent,2.4,90,1,2.4,90,0,FALSE,FALSE,W01,"8,2,0|8,3,0","{""frame_material"":""wood or PVC"",""glazing_type"":""single""}""#;
        let (derived, errors) = run_derived(&house([gable_roof(), vec![patio.into()]].concat()));
        assert!(!errors.is_empty());
        assert!(
            derived.iter().any(|d| d.field == "env_area"),
            "{derived:#?}"
        );
        let mut model = full_input();
        model["InfiltrationVentilation"]["Leaks"]
            .as_object_mut()
            .unwrap()
            .remove("env_area");
        let (_, errors, _) = run_on(
            &house(
                [
                    gable_roof(),
                    vec![wall("Odd", 0, [0.0, 0.0], [8.0, 0.0], 0.0)],
                ]
                .concat(),
            ),
            model,
        );
        assert!(!errors.is_empty());
        assert!(
            !errors.iter().any(|e| e.code.ends_with("AIR_TEST")),
            "{errors:#?}"
        );
    }

    /// An internal wall is not an existing-building input: one notice says the existing-building
    /// EPC leaves it out, and nothing else changes.
    #[test]
    fn an_internal_wall_is_left_out_of_the_existing_building_epc_with_one_notice() {
        let partition = "Partition,Z,BuildingElementAdjacentConditionedSpace,16.8,90,6,2.8,0,0,FALSE,FALSE,,\"4,0,0|4,6,0\",";
        let (without, _, before) = run(&house(gable_roof()));
        let (model, errors, notices) = run(&house([gable_roof(), vec![partition.into()]].concat()));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(model, without);
        let added: Vec<&str> = notices
            .iter()
            .map(|n| n.message.as_str())
            .filter(|m| !before.iter().any(|b| b.message == *m))
            .collect();
        assert_eq!(added, ["HEM:EPC does not use the internal wall. It sets the internal wall mass from the floor area."]);
        let second = partition.replace("Partition,", "Partition 2,");
        let (_, _, two) = run(&house(
            [gable_roof(), vec![partition.into(), second]].concat(),
        ));
        assert!(two.iter().any(|n| n.message == "HEM:EPC does not use the 2 internal walls. It sets the internal wall mass from the floor area."), "{two:#?}");
    }

    /// A model with no walls has no rooms: the error is the new build's E_EPC_NO_ZONE, which the editor answers
    /// with the wall tool. Its message says what this model lacks: walls (a zone row is there).
    #[test]
    fn a_model_with_no_walls_asks_for_the_walls_as_a_model_with_no_zone_does() {
        let (_, errors, _) = run(&csv(SETTINGS, &[], &ground(&BOX)));
        let walls: Vec<_> = errors.iter().filter(|e| e.path == "/Zone").collect();
        assert_eq!(walls.len(), 1, "{errors:#?}");
        assert_eq!(walls[0].code, "E_EPC_NO_ZONE");
        assert_eq!(
            walls[0].message,
            "The model has no walls. Draw the dwelling's walls on the plan."
        );
    }

    #[test]
    fn a_conversion_that_stops_unsaid_reports_one_error() {
        let mut errors = Vec::new();
        report_silent_stop(true, &mut errors);
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].code, "E_EPC_HEMIE_STOREYS");
        assert_eq!(errors[0].message, STOPPED_UNSAID);
        // A stop that reported its own error, or a conversion that ran, adds nothing.
        report_silent_stop(true, &mut errors);
        assert_eq!(errors.len(), 1);
        let mut none = Vec::new();
        report_silent_stop(false, &mut none);
        assert!(none.is_empty());
    }

    #[test]
    fn openings_larger_than_the_wall_below_the_ceiling_stop_naming_them() {
        // 6 m by 2.6 m of glazing in a 6 m wall whose ceiling height is 2.55 m.
        let glazing = "G,Z,BuildingElementTransparent,15.6,90,6,2.6,90,0,FALSE,FALSE,W01,\"8,0,0|8,6,0\",\"{\"\"window_sections\"\":[{\"\"window_type\"\":\"\"full opening\"\"}]}\"";
        let (_, errors, _) = run(&house([gable_roof(), vec![glazing.into()]].concat()));
        assert!(
            errors.iter().any(|e| e.code == "E_EPC_HEMIE_OPENING"
                && e.path.ends_with("/W01")
                && e.message.starts_with(
                    "The openings 'G' take 15.60 m² of wall 'W01', more than the 15.30 m²"
                )),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_window_too_tall_for_its_wall_is_entered_at_the_tallest_height_and_wider() {
        // The ground storey's ceiling height is 2.55 m and the dwelling sits on the ground, so a
        // window may be at most 2.3 m tall. 2.3 m fits as drawn; 2.4 m by 1 m goes in 2.3 m tall
        // and 2.4 / 2.3 m wide.
        let patio = |height: f64| {
            format!("Patio,Z,BuildingElementTransparent,{},90,1,{height},90,0,FALSE,FALSE,W01,\"8,2,0|8,3,0\",\"{{\"\"window_sections\"\":[{{\"\"window_type\"\":\"\"full opening\"\"}}],\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"single\"\"}}\"", height)
        };
        // The house's only window.
        let window_of = |model: &Value| {
            model["Zone"]["building_parts"]["Main"]["walls"]
                .as_array()
                .unwrap()
                .iter()
                .flat_map(|w| w["windows"].as_array().into_iter().flatten())
                .next()
                .cloned()
                .unwrap()
        };
        let (model, fits, notices) = run(&house([gable_roof(), vec![patio(2.3)]].concat()));
        assert!(fits.is_empty(), "{fits:#?}");
        assert_eq!(
            (
                window_of(&model)["height"].clone(),
                window_of(&model)["width"].clone()
            ),
            (json!(2.3), json!(1.0))
        );
        assert!(!notices.iter().any(|n| n.path.ends_with("/Patio")));
        let (model, errors, notices) = run(&house([gable_roof(), vec![patio(2.4)]].concat()));
        assert!(errors.is_empty(), "{errors:#?}");
        let w = window_of(&model);
        assert_eq!(w["height"], 2.3);
        assert!(
            (w["width"].as_f64().unwrap() - 2.4 / 2.3).abs() < 1e-12,
            "{w:#}"
        );
        let said: Vec<_> = notices
            .iter()
            .filter(|n| n.path.ends_with("/Patio"))
            .map(|n| n.message.as_str())
            .collect();
        assert_eq!(said, ["HEM:EPC puts the top of each window 0.25 m under its ceiling, so window 'Patio' in wall 'W01', 2.40 m tall, would start below the ground. Vulcan enters it 2.3 m tall and 1.043 m wide, with the same area."]);
        // A window that is then wider than its 6 m wall: the notice says so.
        let wide = patio(2.5)
            .replacen(",2.5,90,1,", ",14.5,90,5.8,", 1)
            .replace("8,2,0|8,3,0", "8,0.1,0|8,5.9,0");
        let (_, errors, notices) = run(&house([gable_roof(), vec![wide]].concat()));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(
            notices.iter().any(|n| n.path.ends_with("/Patio")
                && n.message.ends_with(
                    "6.304 m wide, with the same area. It is then wider than its wall: check its size."
                )),
            "{notices:#?}"
        );
        // With no width to widen it, the error is on the window's width.
        let narrow = patio(2.4).replacen(",90,1,2.4,", ",90,,2.4,", 1);
        let (_, errors, _) = run(&house([gable_roof(), vec![narrow]].concat()));
        assert!(
            errors.iter().any(
                |e| e.path.ends_with("/Patio/width") && e.message.ends_with("Enter its width.")
            ),
            "{errors:#?}"
        );
    }

    /// An error whose fix names one control goes to that control: its path ends with the field.
    #[test]
    fn an_error_that_names_one_control_is_on_that_field() {
        let text = house(gable_roof());
        let w00 = "W00,Z,BuildingElementOpaque,1,90,1,2.8,";
        assert!(text.contains(w00));
        for (changed, path) in [
            (text.replace(w00, "W00,Z,BuildingElementPartyWall,1,130,1,2.8,"), "/W00/pitch"),
            (text.replace(w00, "W00,Z,BuildingElementOpaque,1,90,1,0.1,"), "/W00/height"),
            (
                text.replacen(w00, "W00,Z,BuildingElementPartyWall,1,90,1,2.8,", 1)
                    .replacen(
                        ",\"0,0,0|8,0,0\",",
                        ",\"0,0,0|8,0,0\",\"{\"\"party_wall_cavity_type\"\":\"\"lined\"\"}\"",
                        1,
                    ),
                "/W00/party_wall_cavity_type",
            ),
            (
                text.replace(w00, "W00,Z,BuildingElementAdjacentUnconditionedSpace_Simple,1,90,1,2.8,"),
                "/W00/adjacent_space_type",
            ),
            (
                csv(
                    SETTINGS,
                    &[
                        box_walls(&BOX, &[0, 1]),
                        gable_roof(),
                        vec!["Floor,Z,BuildingElementAdjacentUnconditionedSpace_Simple,48,180,,,0,0,FALSE,FALSE,,\"0,0,0|8,0,0|8,6,0|0,6,0\",".into()],
                    ]
                    .concat(),
                    "",
                ),
                "/Floor/adjacent_space_type",
            ),
        ] {
            assert_ne!(changed, text);
            let (_, errors, _) = run(&changed);
            assert!(
                errors.iter().any(|e| e.path.ends_with(path)),
                "{path}: {errors:#?}"
            );
        }
    }

    #[test]
    fn the_tallest_window_named_is_one_hemie_accepts() {
        // 2.03 - 0.25 - 1.78 is -2.2e-16 in floats, and HEMIE refuses it: the limit is 1.779 m.
        assert!(window_foot_below_ground(2.03, 0.0, 1.78));
        assert_eq!(tallest_window(2.03, 0.0), 1.779);
        // For every ceiling and storey base to the cm, the named height passes and 1 mm more fails.
        for ceiling in (200..=400).map(|cm| f64::from(cm) / 100.0) {
            for wall_base in (0..=900).step_by(7).map(|cm| f64::from(cm) / 100.0) {
                let allowed = tallest_window(ceiling, wall_base);
                assert!(!window_foot_below_ground(ceiling, wall_base, allowed));
                let more = ((allowed * 1000.0).round() + 1.0) / 1000.0;
                assert!(
                    window_foot_below_ground(ceiling, wall_base, more),
                    "{ceiling} {wall_base}"
                );
            }
        }
    }

    /// The ceiling heights HEMIE takes, from the lowest storey up.
    fn ceilings(text: &str) -> Vec<f64> {
        let (model, errors, notices) = run(text);
        assert!(errors.is_empty(), "{errors:#?}");
        // No notice repeats them: the floor picker shows each storey's ceiling height.
        assert!(
            !notices.iter().any(|n| n.message.contains("ceiling height")),
            "{notices:#?}"
        );
        model["Zone"]["building_parts"]["Main"]["storeys"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["ceiling_height"].as_f64().unwrap())
            .collect()
    }

    /// The floor zone sits only between storeys: a storey with a storey drawn over it takes its
    /// wall height less the floor zone as its ceiling height; under a roof, the ceiling height is
    /// the wall height, and the roof sits on the walls.
    #[test]
    fn the_floor_zone_sits_only_between_storeys() {
        // Two storeys of 2.4 m walls (a saved model's old default).
        let two = house(gable_roof()).replace(",1,2.8,0,0,", ",1,2.4,0,0,");
        assert_eq!(ceilings(&two), [2.15, 2.4]);
        // A DESNZ archetype's 2.0 m ceilings: the editor draws walls of 2.25 m, then 2.0 m.
        let walls: Vec<String> = box_walls(&BOX, &[0, 1])
            .into_iter()
            .map(|w| {
                let h = if w.starts_with("W0") { "2.25" } else { "2" };
                w.replace(",1,2.8,0,0,", &format!(",1,{h},0,0,"))
            })
            .collect();
        let archetype = csv(SETTINGS, &[walls, gable_roof()].concat(), &ground(&BOX));
        assert_eq!(ceilings(&archetype), [2.0, 2.0]);
        // One storey (a bungalow or a flat): 2.4 m walls give a 2.4 m ceiling.
        let roof: Vec<String> = gable_roof()
            .iter()
            .map(|p| p.replace(",2|", ",1|").replace(",2\"", ",1\""))
            .collect();
        let one = csv(
            SETTINGS,
            &[box_walls(&BOX, &[0]), roof].concat(),
            &ground(&BOX),
        )
        .replace(",1,2.8,0,0,", ",1,2.4,0,0,");
        assert_eq!(ceilings(&one), [2.4]);
    }

    #[test]
    fn a_leaning_wall_takes_its_stated_pitch() {
        let text = house(gable_roof()).replace(
            "W00,Z,BuildingElementOpaque,1,90,",
            "W00,Z,BuildingElementOpaque,1,80,",
        );
        assert_ne!(text, house(gable_roof()));
        let (model, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        let walls = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap();
        let pitches: Vec<&Value> = walls.iter().filter_map(|w| w.get("pitch")).collect();
        assert_eq!(pitches, [&json!(80.0)], "{walls:#?}");
        // Its drawn height runs along the slope: the storey takes its vertical height, so the
        // ground storey is lower than the 2.55 m it has with a vertical wall.
        let storeys = model["Zone"]["building_parts"]["Main"]["storeys"]
            .as_array()
            .unwrap();
        let ground = storeys[0]["ceiling_height"].as_f64().unwrap();
        assert!(ground > 2.5 && ground < 2.55, "{storeys:#?}");
        assert_eq!(storeys[1]["ceiling_height"], 2.8);
        // A face that leans out with its outside turned down, as an overhang or a jetty, runs.
        let (_, errors, _) = run(&text.replace(",1,80,", ",1,130,"));
        assert!(errors.is_empty(), "{errors:#?}");
        // The EPC wrapper takes a party wall only up to 120°: at 130° it fails, naming it.
        let party = text.replace(
            "W00,Z,BuildingElementOpaque,1,80,",
            "W00,Z,BuildingElementPartyWall,1,130,",
        );
        assert_ne!(party, text);
        let (_, errors, _) = run(&party);
        let pitch: Vec<&str> = errors
            .iter()
            .filter(|e| e.message.starts_with("'W00' has pitch"))
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(pitch, ["'W00' has pitch 130°. HEM:EPC takes a party wall pitch from 60° to 120°. Correct its pitch, or draw a roof or a floor for a flatter surface."]);
        // The wrapper takes a party wall at both ends of its range, 60° included.
        for pitch in ["120", "60"] {
            let (_, errors, _) = run(&party.replace(",1,130,", &format!(",1,{pitch},")));
            assert!(
                errors
                    .iter()
                    .all(|e| !e.message.starts_with("'W00' has pitch")),
                "{pitch}: {errors:#?}"
            );
        }
        // The EPC wrapper and HEM take a wall over 60° and under 180° only: others fail, naming it.
        for pitch in ["60", "180", "200"] {
            let (_, errors, _) = run(&text.replace(",1,80,", &format!(",1,{pitch},")));
            assert_eq!(errors.len(), 1, "{errors:#?}");
            assert!(
                errors[0]
                    .message
                    .starts_with(&format!("'W00' has pitch {pitch}°")),
                "{errors:#?}"
            );
        }
        // A room in the roof's gable or knee wall takes its pitch the same way.
        let mut exposed = heated_roof();
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]).replace(",1,90,", ",1,80,"));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let (model, errors, _) = run(&house(exposed));
        assert_eq!(errors, Vec::<ValidationError>::new());
        let roof = &model["Zone"]["building_parts"]["Main"]["roof"];
        let pitches = ["left_gable_wall", "right_gable_wall"].map(|k| roof[k].get("pitch"));
        assert_eq!(pitches, [Some(&json!(80.0)), None], "{roof:#}");
    }

    #[test]
    fn with_no_ventilation_zone_height_the_drawn_height_is_used() {
        let mut model = full_input();
        model["InfiltrationVentilation"]["Leaks"]
            .as_object_mut()
            .unwrap()
            .remove("ventilation_zone_height");
        let (model, errors, notices) = run_on(&house(gable_roof()), model);
        assert!(errors.is_empty(), "{errors:#?}");
        // The 2.55 m ground storey, the 0.25 m between storeys and the 2.8 m top storey: the
        // drawn height. The loft is not heated.
        assert_eq!(
            model["InfiltrationVentilation"]["Leaks"]["ventilation_zone_height"],
            5.6
        );
        // The editor shows the derived height in the field: no notice repeats it.
        assert!(!notices
            .iter()
            .any(|n| n.path.ends_with("ventilation_zone_height")));
    }

    #[test]
    fn a_slab_with_edge_insulation_takes_the_floors_edge_insulation() {
        let edge = |extra: &str| {
            ground(&BOX)
                .replace("floor_type,coords", "floor_type,coords,extra_json")
                .replace("Slab_no_edge_insulation", "Slab_edge_insulation")
                .replace("|0,6,0\"", &format!("|0,6,0\",{extra}"))
        };
        let exposed = [box_walls(&BOX, &[0, 1]), gable_roof()].concat();
        // Present with no details: the standard configuration (the editor shows it as placeholders).
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &edge("")));
        assert!(errors.is_empty(), "{errors:#?}");
        let key = model["Zone"]["building_parts"]["Main"]["floor"]["construction"]
            .as_str()
            .unwrap();
        assert_eq!(
            model["Zone"]["constructions"][key]["edge_insulation"],
            json!({"vertical": {}})
        );
        let stated = r#""{""edge_insulation"":[{""type"":""vertical"",""depth"":0.5,""edge_thermal_resistance"":1.2},{""type"":""horizontal"",""width"":1,""edge_thermal_resistance"":1}]}""#;
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &edge(stated)));
        assert!(errors.is_empty(), "{errors:#?}");
        let key = model["Zone"]["building_parts"]["Main"]["floor"]["construction"]
            .as_str()
            .unwrap();
        assert_eq!(
            model["Zone"]["constructions"][key]["edge_insulation"],
            json!({"vertical": {"depth": 0.5, "thermal_resistance": 1.2}, "horizontal": {"width": 1.0, "thermal_resistance": 1.0}})
        );
        // By thickness and material, with a conductivity where known: sent as stated.
        let stated = r#""{""edge_insulation"":[{""type"":""vertical"",""thickness"":0.05,""material"":""EPS""},{""type"":""horizontal"",""width"":0.6,""thickness"":0.03,""material"":""PIR"",""thermal_conductivity"":0.022}]}""#;
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &edge(stated)));
        assert!(errors.is_empty(), "{errors:#?}");
        let key = model["Zone"]["building_parts"]["Main"]["floor"]["construction"]
            .as_str()
            .unwrap();
        assert_eq!(
            model["Zone"]["constructions"][key]["edge_insulation"],
            json!({"vertical": {"thickness": 0.05, "material": "EPS"}, "horizontal": {"width": 0.6, "thickness": 0.03, "material": "PIR", "thermal_conductivity": 0.022}})
        );
        // HEMIE's edge insulation table has no conductivity for XPS: it takes the default, reported.
        let xps = r#""{""edge_insulation"":[{""type"":""vertical"",""material"":""XPS""}]}""#;
        let (model, errors, notices) = run(&csv(SETTINGS, &exposed, &edge(xps)));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(model["Zone"]["constructions"]
            .as_object()
            .unwrap()
            .values()
            .any(|c| c["edge_insulation"]["vertical"]
                == json!({"material": "XPS", "thermal_conductivity": 0.036})));
        assert!(notices.iter().any(|n| n.message
            == "Ground floor 'Floor': its XPS vertical edge insulation states no thermal conductivity, so it takes the default 0.036 W/m·K. State the thermal conductivity to change the default."));
        let with_conductivity = xps.replace(r#""XPS""#, r#""XPS"",""thermal_conductivity"":0.034"#);
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &edge(&with_conductivity)));
        assert!(errors.is_empty(), "{errors:#?}");
        // A stated resistance needs no conductivity.
        let with_resistance = xps.replace(r#""XPS""#, r#""XPS"",""edge_thermal_resistance"":1.2"#);
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &edge(&with_resistance)));
        assert!(errors.is_empty(), "{errors:#?}");
    }

    /// HEMIE rejects every finish of a stucco or aggregate paint park home wall
    /// (`unsupported`, wall_construction.py:231-236): the wall states the refusal, not HEMIE's.
    #[test]
    fn a_park_home_wall_of_aggregate_paint_stops_naming_the_wall() {
        let mut model = full_input();
        model["General"]["build_type"] = json!("park home");
        let mut exposed = box_walls(&BOX, &[0]);
        exposed[0] = exposed[0].replace(
            "\",",
            "\",\"{\"\"surface_material\"\":\"\"Stucco / Aggregate paint\"\",\"\"finish\"\":\"\"White\"\"}\"",
        );
        exposed.push(plane("Roof", 1, &BOX, 0.0, 0.0, false));
        let (_, errors, _) = run_on(&csv(SETTINGS, &exposed, &ground(&BOX)), model);
        assert!(
            errors.iter().any(|e| e.code == "E_EPC_HEMIE_CONSTRUCTION"
                && e.path.ends_with("/W00")
                && e.message.contains(
                    "rejects every finish of a stucco or aggregate paint park home wall"
                )),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_park_home_takes_park_home_walls_floor_and_roof() {
        let mut model = full_input();
        model["General"]["build_type"] = json!("park home");
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.push(plane("Roof", 1, &BOX, 0.0, 0.0, false));
        let (model, errors, _) = run_on(&csv(SETTINGS, &exposed, &ground(&BOX)), model);
        assert!(errors.is_empty(), "{errors:#?}");
        let main = &model["Zone"]["building_parts"]["Main"];
        let constructions = &model["Zone"]["constructions"];
        let construction =
            |key: &Value| constructions[key.as_str().unwrap()]["construction_type"].clone();
        assert!(main["walls"]
            .as_array()
            .unwrap()
            .iter()
            .all(|w| w["wall_type"] == "park home"
                && construction(&w["construction"]) == "park_home_wall"));
        assert_eq!(main["floor"]["floor_type"], "park home");
        assert_eq!(
            construction(&main["floor"]["construction"]),
            "park_home_floor"
        );
        assert_eq!(main["roof"]["roof_type"], "Park Home Flat");
        assert_eq!(
            construction(&main["roof"]["construction"]),
            "park_home_flat_roof"
        );
    }

    #[test]
    fn a_two_storey_box_is_one_part_with_anticlockwise_storeys() {
        let (model, errors, _) = run(&house(gable_roof()));
        assert!(errors.is_empty(), "{errors:#?}");
        let main = &model["Zone"]["building_parts"]["Main"];
        assert_eq!(
            model["Zone"]["building_parts"].as_object().unwrap().len(),
            1
        );
        assert_eq!(
            main["storeys"][0]["floorplan"],
            "LINEARRING (0 0, 8 0, 8 6, 0 6, 0 0)"
        );
        // The first edge faces south.
        assert_eq!(model["Zone"]["reference_orientation"], 180.0);
        // Only the storey with a storey above leaves out the floor zone.
        for (storey, expected) in [(0, 2.55), (1, 2.8)] {
            let ceiling = main["storeys"][storey]["ceiling_height"].as_f64().unwrap();
            assert!((ceiling - expected).abs() < 1e-9, "{ceiling}");
        }
        assert_eq!(main["walls"].as_array().unwrap().len(), 8);
        assert_eq!(main["roof"]["pitch_type"], "dual");
        assert_eq!(main["floor"]["total_area"], 48.0);
        assert_eq!(model["InfiltrationVentilation"]["Leaks"]["test_result"], 5);
    }

    /// An open chain of walls that is not convex (an L against the house) bounds its floor with the
    /// line between its ends, only where that line runs along a storey wall and the outline it closes
    /// is simple: the thin L (two wings 20 x 3 m) is 111 m²; with no wall along that line, and for a
    /// chain whose sides cross, no floor is known.
    #[test]
    fn an_open_chain_of_walls_closes_along_the_wall_it_stands_against() {
        let size = |chain: &[P], against: &[(P, P)]| {
            let mut rows: Vec<String> = (chain.windows(2).enumerate())
                .map(|(i, s)| wall(&format!("W{i}"), 0, s[0], s[1], 2.8))
                .collect();
            rows.extend(
                (against.iter().enumerate())
                    .map(|(i, (a, b))| wall(&format!("H{i}"), 0, *a, *b, 2.8)),
            );
            let rows = crate::parser::CSVParser::new()
                .parse_csv(&csv(SETTINGS, &rows, ""))
                .unwrap();
            let els = elements(&rows);
            let (room, house): (Vec<&El>, Vec<&El>) = (els.iter())
                .filter(|e| wall_kind(e).is_some())
                .partition(|e| e.name.starts_with('W'));
            // Across x: lines across the ridge meet the open chain once only, so no other rule
            // finds its floor.
            let size = room_size(&room, None, &house, [0.0, 1.0]);
            let why = chain_of_walls(&room, &house).err();
            (size.map(|(w, l)| (w * l * 1e6).round() / 1e6), why)
        };
        let thin_l = [
            [20.0, 6.0],
            [20.0, 26.0],
            [17.0, 26.0],
            [17.0, 9.0],
            [0.0, 9.0],
            [0.0, 6.0],
        ];
        let house = [([0.0, 6.0], [20.0, 6.0])];
        assert_eq!(size(&thin_l, &house), (Some(111.0), None));
        assert_eq!(
            size(&thin_l, &[]),
            (None, Some(Chain::Open("W0".into(), "W4".into())))
        );
        // The house wall in two pieces: a gap of up to twice the tolerance is closed, a wider one
        // is an open side, wherever along the line it is (x 1.25 was a point the old rule tested).
        let gap = |at: f64, wide: f64| {
            let (from, to) = (at - wide / 2.0, at + wide / 2.0);
            size(
                &thin_l,
                &[([0.0, 6.0], [from, 6.0]), ([to, 6.0], [20.0, 6.0])],
            )
        };
        for at in [1.25, 10.0] {
            assert_eq!(gap(at, 0.15), (Some(111.0), None), "{at}");
            let open = Chain::Open("W0".into(), "W4".into());
            assert_eq!(gap(at, 0.3), (None, Some(open)), "{at}");
        }
        // A wall that folds back along the one before it: no floor.
        let folded = [[0.0, 0.0], [10.0, 0.0], [5.0, 0.0]];
        assert_eq!(
            size(&folded, &[([5.0, 0.0], [0.0, 0.0])]).1,
            Some(Chain::Crossing)
        );
        // Its side from (17, 3) to (25, 3) crosses the side from (20, 0) to (20, 20).
        let crossed = [
            [0.0, 0.0],
            [20.0, 0.0],
            [20.0, 20.0],
            [17.0, 20.0],
            [17.0, 3.0],
            [25.0, 3.0],
            [25.0, -2.0],
        ];
        assert_eq!(
            size(&crossed, &[([25.0, -2.0], [0.0, 0.0])]),
            (None, Some(Chain::Crossing))
        );
    }

    /// Walls that close round the floor give its own area: a notch in from a gable end (36 m²,
    /// where the span across the ridge would count the notch, 40 m²), and an L whose last wall
    /// stops 0.05 m short (32 m², where no line across the ridge would meet a wall in the gap).
    #[test]
    fn a_closed_outline_keeps_its_own_area() {
        let size = |segments: &[(P, P)]| {
            let walls: Vec<String> = segments
                .iter()
                .enumerate()
                .map(|(i, (a, b))| wall(&format!("W{i}"), 0, *a, *b, 2.8))
                .collect();
            let rows = crate::parser::CSVParser::new()
                .parse_csv(&csv(SETTINGS, &walls, ""))
                .unwrap();
            let els = elements(&rows);
            let refs: Vec<&El> = els.iter().filter(|e| wall_kind(e).is_some()).collect();
            let (width, length) = room_size(&refs, None, &[], [1.0, 0.0]).unwrap();
            (width * length * 1e9).round() / 1e9
        };
        let ring = |corners: &[P]| -> Vec<(P, P)> {
            (0..corners.len())
                .map(|i| (corners[i], corners[(i + 1) % corners.len()]))
                .collect()
        };
        let notched = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 5.0],
            [5.0, 5.0],
            [5.0, 3.0],
            [3.0, 3.0],
            [3.0, 5.0],
            [0.0, 5.0],
        ];
        assert_eq!(size(&ring(&notched)), 36.0);
        let mut l = ring(&[
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 3.0],
            [4.0, 3.0],
            [4.0, 5.0],
            [0.0, 5.0],
        ]);
        l[5].0 = [0.0, 4.95];
        assert_eq!(size(&l), 32.0);
    }

    #[test]
    fn walls_drawn_clockwise_still_give_an_anticlockwise_ring() {
        let corners: Vec<P> = BOX.iter().rev().copied().collect();
        let walls = box_walls(&corners, &[0]);
        let rows = crate::parser::CSVParser::new()
            .parse_csv(&csv(SETTINGS, &walls, ""))
            .unwrap();
        let els = elements(&rows);
        let refs: Vec<&El> = els.iter().filter(|e| wall_kind(e).is_some()).collect();
        let ring = ring_of_walls(&refs).unwrap();
        assert!(signed_area(&ring) > 0.0);
        // An open outline names the walls at its open ends.
        let (open, at) = ring_of_walls(&refs[..3]).unwrap_err();
        assert!(open.contains("'W00'") && open.contains("'W02'"), "{open}");
        assert_eq!(at, refs[0].path());
    }

    /// The outline message for the box's ground storey with an extension of floor `ext` drawn
    /// against it, if any.
    fn outline_message(walls: &[String], ext: &[P]) -> Option<String> {
        let coords: Vec<String> = ext.iter().map(|p| format!("{},{},0", p[0], p[1])).collect();
        let floors = format!(
            "{}\nExt floor,Z,BuildingElementGround,6,Slab_no_edge_insulation,\"{}\"",
            ground(&BOX),
            coords.join("|")
        );
        let (_, errors, _) = run(&csv(SETTINGS, walls, &floors));
        // Every storey error, so a test cannot pass by filtering one out.
        let mut messages = errors
            .iter()
            .filter(|e| e.code == "E_EPC_HEMIE_STOREYS")
            .map(|e| e.message.clone());
        let message = messages.next();
        assert!(messages.next().is_none(), "{errors:#?}");
        message
    }

    /// The walls with ground wall `name`, from `pts[0]` to the last point, split at the points
    /// between: pieces numbered in order, '<name>', '<name> (2)', '<name> (3)' and on.
    fn split(walls: &[String], name: &str, pts: &[P]) -> Vec<String> {
        let mut walls = without(walls, &[name]);
        for (i, ends) in pts.windows(2).enumerate() {
            let piece = if i == 0 {
                name.to_string()
            } else {
                format!("{name} ({})", i + 1)
            };
            walls.push(wall(&piece, 0, ends[0], ends[1], 2.8));
        }
        walls
    }

    /// Whether the ground walls close one outline.
    fn ring_ok(walls: &[String]) -> bool {
        let rows = crate::parser::CSVParser::new()
            .parse_csv(&csv(SETTINGS, walls, ""))
            .unwrap();
        let els = elements(&rows);
        let refs: Vec<&El> = els.iter().filter(|e| wall_kind(e).is_some()).collect();
        ring_of_walls(&refs).is_ok()
    }

    fn without(walls: &[String], names: &[&str]) -> Vec<String> {
        walls
            .iter()
            .filter(|w| !names.iter().any(|n| w.starts_with(&format!("{n},"))))
            .cloned()
            .collect()
    }

    #[test]
    fn an_extension_against_a_wall_converts_once_the_wall_is_split_where_the_message_says() {
        let ext: [P; 4] = [[5.0, 0.0], [5.0, -3.0], [7.0, -3.0], [7.0, 0.0]];
        let mut walls = box_walls(&BOX, &[0]);
        walls.extend([
            wall("Ext W", 0, ext[0], ext[1], 2.8),
            wall("Ext S", 0, ext[1], ext[2], 2.8),
            wall("Ext E", 0, ext[2], ext[3], 2.8),
        ]);
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("'Ext W', 'Ext E' end part-way along 'W00'. Use Split wall on 'W00' at the end of each of 'Ext W', 'Ext E'."), "{message}");
        let walls = split(
            &walls,
            "W00",
            &[[0.0, 0.0], [5.0, 0.0], [7.0, 0.0], [8.0, 0.0]],
        );
        // Split but the piece between the splits kept: the message names it.
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("'W00 (2)' is inside the outline: walls are drawn on both sides of it. Delete 'W00 (2)'."), "{message}");
        assert!(ring_ok(&without(&walls, &["W00 (2)"])));
    }

    #[test]
    fn an_extension_flush_with_a_side_converts_by_the_split_then_the_named_delete() {
        // 'Ext E' meets the box's corner, so only 'Ext W' is a T.
        let ext: [P; 4] = [[5.0, 0.0], [5.0, -3.0], [8.0, -3.0], [8.0, 0.0]];
        let mut walls = box_walls(&BOX, &[0]);
        walls.extend([
            wall("Ext W", 0, ext[0], ext[1], 2.8),
            wall("Ext S", 0, ext[1], ext[2], 2.8),
            wall("Ext E", 0, ext[2], ext[3], 2.8),
        ]);
        let message = outline_message(&walls, &ext).unwrap();
        assert!(
            message.ends_with(
                "'Ext W' ends part-way along 'W00'. Use Split wall on 'W00' at the end of 'Ext W'."
            ),
            "{message}"
        );
        let walls = split(&walls, "W00", &[[0.0, 0.0], [5.0, 0.0], [8.0, 0.0]]);
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("'W00 (2)' is inside the outline: walls are drawn on both sides of it. Delete 'W00 (2)'."), "{message}");
        assert!(ring_ok(&without(&walls, &["W00 (2)"])));
    }

    #[test]
    fn an_extension_round_a_corner_converts_by_both_splits_then_the_named_deletes() {
        let ext: [P; 6] = [
            [5.0, 0.0],
            [5.0, -2.0],
            [10.0, -2.0],
            [10.0, 3.0],
            [8.0, 3.0],
            [8.0, 0.0],
        ];
        let mut walls = box_walls(&BOX, &[0]);
        walls.extend([
            wall("Ext A", 0, ext[0], ext[1], 2.8),
            wall("Ext B", 0, ext[1], ext[2], 2.8),
            wall("Ext C", 0, ext[2], ext[3], 2.8),
            wall("Ext D", 0, ext[3], ext[4], 2.8),
        ]);
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("'Ext A', 'Ext D' end part-way along 'W00', 'W01'. Use Split wall on 'W00' at the end of 'Ext A', and on 'W01' at the end of 'Ext D'."), "{message}");
        let walls = split(
            &split(&walls, "W00", &[[0.0, 0.0], [5.0, 0.0], [8.0, 0.0]]),
            "W01",
            &[[8.0, 0.0], [8.0, 3.0], [8.0, 6.0]],
        );
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("'W00 (2)', 'W01' are inside the outline: walls are drawn on both sides of them. Delete 'W00 (2)', 'W01'."), "{message}");
        assert!(ring_ok(&without(&walls, &["W00 (2)", "W01"])));
    }

    /// Ground walls for an extension's corners, named '<name> A', 'B' and on.
    fn ext_walls(name: &str, pts: &[P]) -> Vec<String> {
        pts.windows(2)
            .enumerate()
            .map(|(i, e)| {
                wall(
                    &format!("{name} {}", (b'A' + i as u8) as char),
                    0,
                    e[0],
                    e[1],
                    2.8,
                )
            })
            .collect()
    }

    #[test]
    fn two_extensions_on_one_wall_convert_by_the_splits_then_each_named_delete() {
        // The 1 m outside piece between the extensions is the shortest, and stays.
        let one: [P; 4] = [[1.0, 0.0], [1.0, -3.0], [4.0, -3.0], [4.0, 0.0]];
        let two: [P; 4] = [[5.0, 0.0], [5.0, -3.0], [7.0, -3.0], [7.0, 0.0]];
        let mut walls = box_walls(&BOX, &[0]);
        walls.extend(ext_walls("One", &one));
        walls.extend(ext_walls("Two", &two));
        let message = outline_message(&walls, &one).unwrap();
        assert!(message.ends_with("'One A', 'One C', 'Two A', 'Two C' end part-way along 'W00'. Use Split wall on 'W00' at the end of each of 'One A', 'One C', 'Two A', 'Two C'."), "{message}");
        let walls = split(
            &walls,
            "W00",
            &[
                [0.0, 0.0],
                [1.0, 0.0],
                [4.0, 0.0],
                [5.0, 0.0],
                [7.0, 0.0],
                [8.0, 0.0],
            ],
        );
        let message = outline_message(&walls, &one).unwrap();
        assert!(message.ends_with("'W00 (2)' is inside the outline: walls are drawn on both sides of it. Delete 'W00 (2)'."), "{message}");
        let walls = without(&walls, &["W00 (2)"]);
        let message = outline_message(&walls, &one).unwrap();
        assert!(message.ends_with("'W00 (4)' is inside the outline: walls are drawn on both sides of it. Delete 'W00 (4)'."), "{message}");
        assert!(ring_ok(&without(&walls, &["W00 (4)"])));
    }

    #[test]
    fn two_flush_extensions_at_the_ends_of_a_wall_keep_the_piece_between_them() {
        let one: [P; 4] = [[0.0, 0.0], [0.0, -3.0], [2.0, -3.0], [2.0, 0.0]];
        let two: [P; 4] = [[6.0, 0.0], [6.0, -3.0], [8.0, -3.0], [8.0, 0.0]];
        let mut walls = box_walls(&BOX, &[0]);
        walls.extend(ext_walls("One", &one));
        walls.extend(ext_walls("Two", &two));
        let message = outline_message(&walls, &one).unwrap();
        assert!(message.ends_with("'One C', 'Two A' end part-way along 'W00'. Use Split wall on 'W00' at the end of each of 'One C', 'Two A'."), "{message}");
        let walls = split(
            &walls,
            "W00",
            &[[0.0, 0.0], [2.0, 0.0], [6.0, 0.0], [8.0, 0.0]],
        );
        let message = outline_message(&walls, &one).unwrap();
        assert!(
            message.ends_with(
                "'W00' is inside the outline: walls are drawn on both sides of it. Delete 'W00'."
            ),
            "{message}"
        );
        let walls = without(&walls, &["W00"]);
        let message = outline_message(&walls, &one).unwrap();
        assert!(message.ends_with("'W00 (3)' is inside the outline: walls are drawn on both sides of it. Delete 'W00 (3)'."), "{message}");
        assert!(ring_ok(&without(&walls, &["W00 (3)"])));
    }

    #[test]
    fn a_house_wrapped_on_three_sides_converts_by_deleting_the_walls_inside() {
        // The walls inside (14 m) are as long as the house's own outside walls left (14 m).
        let ext: [P; 6] = [
            [0.0, 3.0],
            [-1.0, 3.0],
            [-1.0, -1.0],
            [9.0, -1.0],
            [9.0, 3.0],
            [8.0, 3.0],
        ];
        let mut walls = box_walls(&BOX, &[0]);
        walls.extend(ext_walls("Ext", &ext));
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("'Ext A', 'Ext E' end part-way along 'W03', 'W01'. Use Split wall on 'W03' at the end of 'Ext A', and on 'W01' at the end of 'Ext E'."), "{message}");
        let walls = split(
            &split(&walls, "W03", &[[0.0, 6.0], [0.0, 3.0], [0.0, 0.0]]),
            "W01",
            &[[8.0, 0.0], [8.0, 3.0], [8.0, 6.0]],
        );
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("'W03 (2)', 'W00', 'W01' are inside the outline: walls are drawn on both sides of them. Delete 'W03 (2)', 'W00', 'W01'."), "{message}");
        assert!(ring_ok(&without(&walls, &["W00", "W01", "W03 (2)"])));
    }

    #[test]
    fn a_detached_garage_on_the_floor_leaves_the_house_walls_outside() {
        // The garage is the leftmost part: the house's own outer boundary is still walked, and the
        // assessor is asked which outline is not part of the dwelling.
        let ext: [P; 4] = [[5.0, 0.0], [5.0, -3.0], [7.0, -3.0], [7.0, 0.0]];
        let mut walls = box_walls(&BOX, &[0]);
        walls.extend(ext_walls("Ext", &ext));
        walls.extend(ext_walls(
            "Garage",
            &[
                [-10.0, 0.0],
                [-6.0, 0.0],
                [-6.0, 4.0],
                [-10.0, 4.0],
                [-10.0, 0.0],
            ],
        ));
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("'Ext A', 'Ext C' end part-way along 'W00'. Use Split wall on 'W00' at the end of each of 'Ext A', 'Ext C'."), "{message}");
        let walls = split(
            &walls,
            "W00",
            &[[0.0, 0.0], [5.0, 0.0], [7.0, 0.0], [8.0, 0.0]],
        );
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("'W00 (2)' is inside the outline: walls are drawn on both sides of it. Delete 'W00 (2)'."), "{message}");
        let walls = without(&walls, &["W00 (2)"]);
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("The walls on this floor form 2 outlines: 'W01', 'W02', 'W03', 'Ext A', 'Ext B', 'Ext C', 'W00', 'W00 (3)'; 'Garage A', 'Garage B', 'Garage C', 'Garage D'. A floor takes one outline: delete the walls that are not part of the dwelling, or join them to the others."), "{message}");
        assert!(ring_ok(&without(
            &walls,
            &["Garage A", "Garage B", "Garage C", "Garage D"]
        )));
    }

    /// The house's ground walls with 'W00' split at `xs` and the pieces at `sheltered` set as
    /// unheated boundary walls.
    fn sheltered_pieces(xs: &[f64], sheltered: &[&str]) -> Vec<String> {
        let pts: Vec<P> = xs.iter().map(|x| [*x, 0.0]).collect();
        let mut walls = split(&box_walls(&BOX, &[0]), "W00", &pts);
        for w in walls
            .iter_mut()
            .filter(|w| sheltered.iter().any(|n| w.starts_with(&format!("{n},"))))
        {
            *w = w.replace(
                "BuildingElementOpaque",
                "BuildingElementAdjacentUnconditionedSpace_Simple",
            );
        }
        walls
    }

    #[test]
    fn a_porch_beside_a_garage_against_the_house_names_each_side() {
        // Porch x 2 to 4 and garage x 4 to 7 share the wall at x 4; both are unheated.
        let mut walls = sheltered_pieces(&[0.0, 2.0, 4.0, 7.0, 8.0], &["W00 (2)", "W00 (3)"]);
        walls.extend(ext_walls("Porch", &[[2.0, 0.0], [2.0, -3.0], [4.0, -3.0]]));
        walls.push(wall("Shared", 0, [4.0, 0.0], [4.0, -3.0], 2.8));
        walls.extend(ext_walls("Garage", &[[4.0, -3.0], [7.0, -3.0], [7.0, 0.0]]));
        let ext = [[2.0, 0.0], [2.0, -3.0], [7.0, -3.0], [7.0, 0.0]];
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("Walls are drawn on both sides of 'W00 (2)'. Delete the walls on the side outside the dwelling, for example an unheated porch. One side: 'Porch A', 'Porch B'. The other side: 'W00 (4)', 'W01', 'W02', 'W03', 'W00'."), "{message}");
        let walls = without(&walls, &["Porch A", "Porch B"]);
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("Walls are drawn on both sides of 'W00 (3)'. Delete the walls on the side outside the dwelling, for example an unheated porch. One side: 'Shared', 'Garage A', 'Garage B'. The other side: 'W00 (4)', 'W01', 'W02', 'W03', 'W00', 'W00 (2)'."), "{message}");
        assert!(ring_ok(&without(
            &walls,
            &["Shared", "Garage A", "Garage B"]
        )));
    }

    #[test]
    fn a_porch_with_a_store_against_its_front_names_each_side() {
        // Porch x 2 to 6, the store against its front at x 3 to 5; both are unheated.
        let mut walls = sheltered_pieces(&[0.0, 2.0, 6.0, 8.0], &["W00 (2)"]);
        walls.extend(ext_walls(
            "Porch",
            &[
                [2.0, 0.0],
                [2.0, -3.0],
                [3.0, -3.0],
                [5.0, -3.0],
                [6.0, -3.0],
                [6.0, 0.0],
            ],
        ));
        walls.extend(ext_walls(
            "Store",
            &[[3.0, -3.0], [3.0, -5.0], [5.0, -5.0], [5.0, -3.0]],
        ));
        let ext = [[2.0, 0.0], [2.0, -3.0], [6.0, -3.0], [6.0, 0.0]];
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("Walls are drawn on both sides of 'W00 (2)'. Delete the walls on the side outside the dwelling, for example an unheated porch. One side: 'Porch A', 'Porch B', 'Porch D', 'Porch E'. The other side: 'W00 (3)', 'W01', 'W02', 'W03', 'W00'."), "{message}");
        // The store keeps the porch wall behind it, apart from the house.
        let walls = without(&walls, &["Porch A", "Porch B", "Porch D", "Porch E"]);
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("The walls on this floor form 2 outlines: 'W01', 'W02', 'W03', 'W00', 'W00 (2)', 'W00 (3)'; 'Porch C', 'Store A', 'Store B', 'Store C'. A floor takes one outline: delete the walls that are not part of the dwelling, or join them to the others."), "{message}");
        assert!(ring_ok(&without(
            &walls,
            &["Porch C", "Store A", "Store B", "Store C"]
        )));
    }

    #[test]
    fn a_house_beside_a_larger_outbuilding_asks_which_outline_is_the_dwelling() {
        // The L-shaped outbuilding has more walls than the house: neither is taken as the dwelling.
        let l: [P; 7] = [
            [10.0, 0.0],
            [16.0, 0.0],
            [16.0, 6.0],
            [13.0, 6.0],
            [13.0, 3.0],
            [10.0, 3.0],
            [10.0, 0.0],
        ];
        let mut walls = box_walls(&BOX, &[0]);
        walls.extend(ext_walls("Barn", &l));
        let message = outline_message(&walls, &l[..6]).unwrap();
        assert!(message.ends_with("The walls on this floor form 2 outlines: 'W00', 'W01', 'W02', 'W03'; 'Barn A', 'Barn B', 'Barn C', 'Barn D', 'Barn E', 'Barn F'. A floor takes one outline: delete the walls that are not part of the dwelling, or join them to the others."), "{message}");
        assert!(ring_ok(&without(
            &walls,
            &["Barn A", "Barn B", "Barn C", "Barn D", "Barn E", "Barn F"]
        )));
    }

    #[test]
    fn a_porch_against_a_sheltered_wall_converts_by_deleting_the_porch_walls() {
        // An unheated porch drawn against the house, the wall behind it set as unheated boundary:
        // the assessor chooses the porch walls, and that wall stays.
        let ext: [P; 4] = [[5.0, 0.0], [5.0, -3.0], [7.0, -3.0], [7.0, 0.0]];
        let mut walls = split(
            &box_walls(&BOX, &[0]),
            "W00",
            &[[0.0, 0.0], [5.0, 0.0], [7.0, 0.0], [8.0, 0.0]],
        );
        for w in walls.iter_mut().filter(|w| w.starts_with("W00 (2),")) {
            *w = w.replace(
                "BuildingElementOpaque",
                "BuildingElementAdjacentUnconditionedSpace_Simple",
            );
        }
        walls.extend([
            wall("Ext W", 0, ext[0], ext[1], 2.8),
            wall("Ext S", 0, ext[1], ext[2], 2.8),
            wall("Ext E", 0, ext[2], ext[3], 2.8),
        ]);
        let message = outline_message(&walls, &ext).unwrap();
        assert!(message.ends_with("Walls are drawn on both sides of 'W00 (2)'. Delete the walls on the side outside the dwelling, for example an unheated porch. One side: 'Ext W', 'Ext S', 'Ext E'. The other side: 'W00 (3)', 'W01', 'W02', 'W03', 'W00'."), "{message}");
        assert!(ring_ok(&without(&walls, &["Ext W", "Ext S", "Ext E"])));
    }

    #[test]
    fn a_lower_storey_larger_than_the_one_above_is_its_own_part() {
        // An L-shaped ground floor under a box: the column split gives the box part with two
        // storeys and a one-storey extension sharing an edge with no wall.
        let l: [P; 6] = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 9.0],
            [5.0, 9.0],
            [5.0, 6.0],
            [0.0, 6.0],
        ];
        let mut exposed = box_walls(&l, &[0]);
        exposed.extend(box_walls(&BOX, &[1]));
        exposed.extend(gable_roof());
        exposed.push(plane(
            "Flat",
            1,
            &[[5.0, 6.0], [8.0, 6.0], [8.0, 9.0], [5.0, 9.0]],
            0.0,
            0.0,
            false,
        ));
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&l)));
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = &model["Zone"]["building_parts"];
        assert_eq!(parts["Main"]["storeys"].as_array().unwrap().len(), 2);
        let extension = &parts["Extension 1"];
        assert_eq!(
            extension["storeys"][0]["floorplan"],
            "LINEARRING (8 9, 5 9, 5 6, 8 6, 8 9)"
        );
        // Three walls; the edge shared with the main part has none.
        assert_eq!(extension["walls"].as_array().unwrap().len(), 3);
        assert_eq!(extension["roof"]["roof_type"], "Unknown Flat");
        // The main part's ground storey keeps the vertex where the extension starts.
        let ring = parts["Main"]["storeys"][0]["floorplan"].as_str().unwrap();
        assert!(ring.contains("5 6"), "{ring}");
    }

    #[test]
    fn slope_orientation_comes_from_the_ring_not_the_plane() {
        // The planes' own orientations are 7 degrees off the drawing; the slope takes the ring's.
        let roof = vec![
            plane(
                "Roof S",
                2,
                &[[0.0, 0.0], [8.0, 0.0], [8.0, 3.0], [0.0, 3.0]],
                40.0,
                173.0,
                true,
            ),
            plane(
                "Roof N",
                2,
                &[[0.0, 3.0], [8.0, 3.0], [8.0, 6.0], [0.0, 6.0]],
                40.0,
                353.0,
                true,
            ),
        ];
        let (model, errors, _) = run(&house(roof));
        assert!(errors.is_empty(), "{errors:#?}");
        let slope = model["Zone"]["building_parts"]["Main"]["roof"]["slope_orientation"]
            .as_f64()
            .unwrap();
        assert!(slope == 180.0 || slope == 0.0, "{slope}");
    }

    #[test]
    fn a_hipped_roof_is_dual_pitch_with_a_notice() {
        let roof = vec![
            plane(
                "Hip S",
                2,
                &[[0.0, 0.0], [8.0, 0.0], [5.0, 3.0], [3.0, 3.0]],
                40.0,
                180.0,
                true,
            ),
            plane(
                "Hip E",
                2,
                &[[8.0, 0.0], [8.0, 6.0], [5.0, 3.0]],
                40.0,
                90.0,
                true,
            ),
            plane(
                "Hip N",
                2,
                &[[8.0, 6.0], [0.0, 6.0], [3.0, 3.0], [5.0, 3.0]],
                40.0,
                0.0,
                true,
            ),
            plane(
                "Hip W",
                2,
                &[[0.0, 6.0], [0.0, 0.0], [3.0, 3.0]],
                40.0,
                270.0,
                true,
            ),
        ];
        let (model, errors, notices) = run(&house(roof));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            model["Zone"]["building_parts"]["Main"]["roof"]["pitch_type"],
            "dual"
        );
        assert!(notices.iter().any(|n| n.message
            == "Building part 'Main': HEM:EPC takes the hipped roof of 4 slopes as a dual pitch roof."));
        // Every slope is at 40°: there is no average to say.
        assert!(!notices
            .iter()
            .any(|n| n.message.contains("takes one pitch")));
    }

    /// A gable wall on the roof room's floor: a wall with a sloped top profile.
    pub(super) fn gable(name: &str, a: P, b: P) -> String {
        wall(name, 2, a, b, 0.0)
            + r#""{""geometry_face"":{""top_profile"":[{""t"":0,""h"":0},{""t"":0.5,""h"":2.5},{""t"":1,""h"":0}]}}""#
    }

    pub(super) fn heated_roof() -> Vec<String> {
        gable_roof()
            .into_iter()
            .map(|p| p.replace(",TRUE,FALSE,,", ",FALSE,FALSE,,"))
            .collect()
    }

    /// A room 4 cm narrower than its storey (a plan at a bearing rounded to the centimetre) has no
    /// loft beside it (`ROOM_ROUNDING`): it is as wide as the storey, with no unheated roof, so the
    /// model's setting is not taken and no roof area is lost.
    #[test]
    fn a_room_a_few_centimetres_narrower_than_its_storey_has_no_loft_beside_it() {
        let mut exposed = heated_roof();
        exposed.push(gable("G W", [0.0, 0.02], [0.0, 5.98]));
        exposed.push(gable("G E", [8.0, 0.02], [8.0, 5.98]));
        let (model, errors, _) = run(&house(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(room["full_width"], room["width"], "{room:#}");
        assert_eq!(room["width"], json!(6.0), "{room:#}");
        assert!(
            room.get("unheated_pitched_roof_construction").is_none(),
            "{room:#}"
        );
    }

    /// A room narrower than the roof has a sheltered space beside it, which HEMIE requires the
    /// unheated pitched roof construction for: with no unheated slope drawn, the model's setting.
    #[test]
    fn a_room_narrower_than_its_roof_takes_the_unheated_roof_setting() {
        let mut exposed = heated_roof();
        exposed.push(gable("G W", [0.0, 0.5], [0.0, 5.5]));
        exposed.push(gable("G E", [8.0, 0.5], [8.0, 5.5]));
        let loft = r#"HEMIE_construction_unheated_pitched_roof,"{""insulation_location"":""at_joists"",""insulation_thickness"":200.0}""#;
        let csv = house(exposed).replacen("Postcode,", &format!("{loft}\nPostcode,"), 1);
        let (model, errors, _) = run(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert!(
            room["full_width"].as_f64() > room["width"].as_f64(),
            "{room:#}"
        );
        let key = room["unheated_pitched_roof_construction"]
            .as_str()
            .expect("construction");
        let construction = &model["Zone"]["constructions"][key];
        assert_eq!(
            construction["insulation_location"], "at_joists",
            "{construction:#}"
        );
        assert_eq!(construction["insulation_thickness"], 200.0);

        // A setting of 0 mm is no insulation, which HEMIE refuses as a thickness, as on a drawn loft.
        let (model, errors, _) = run(&csv.replace("200.0", "0.0"));
        assert!(errors.is_empty(), "{errors:#?}");
        let none = &model["Zone"]["constructions"][key];
        assert_eq!(
            (&none["u_value"], &none["insulation_thickness"]),
            (&json!(NO_INSULATION_ROOF_U), &Value::Null)
        );
    }

    #[test]
    fn a_room_with_a_knee_wall_on_one_side_only_is_refused_before_hemie() {
        // HEMIE takes knee walls on both sides of a dual room or on neither
        // (`_validate_roof_room`): one side alone names the wall and the fix.
        let mut exposed = heated_roof();
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        exposed.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        let (_, errors, _) = run(&house(exposed.clone()));
        assert!(
            errors
                .iter()
                .any(|e| e.message == "HEM:EPC takes knee walls on both sides of a room in the roof or on neither, and this room has 'K S' on one side only. Draw a knee wall on the other side. If the building has no wall there, remove 'K S' and set the base height of the roof slopes to the top of the storey wall below."),
            "{errors:#?}"
        );
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        let (_, errors, _) = run(&house(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
    }

    #[test]
    fn gables_without_knee_walls_are_a_room_in_the_roof_with_knee_height_zero() {
        let mut exposed = heated_roof();
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let (model, errors, _) = run(&house(exposed.clone()));
        assert!(errors.is_empty(), "{errors:#?}");
        let main = &model["Zone"]["building_parts"]["Main"];
        let room = &main["roof"];
        assert_eq!(room["roof_type"], "Room In Roof");
        assert_eq!(room["pitch_type"], "dual");
        assert_eq!(room["average_knee_wall_height"], 0.0);
        assert_eq!(room["maximum_ceiling_height"], 2.5);
        assert!(room.get("front_knee_wall").is_none() && room.get("back_wall").is_none());
        assert_eq!(main["storeys"].as_array().unwrap().len(), 2);
        // The derived ventilation zone height is HEMIE's: the two storeys, not the room in the roof.
        let mut input = full_input();
        input["InfiltrationVentilation"]["Leaks"]
            .as_object_mut()
            .unwrap()
            .remove("ventilation_zone_height");
        let (model, errors, _) = run_on(&house(exposed), input);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            model["InfiltrationVentilation"]["Leaks"]["ventilation_zone_height"],
            5.35
        );
    }

    #[test]
    fn a_vaulted_first_floor_with_gables_and_full_height_eaves_walls_fails_as_vaulted() {
        let profile =
            r#""{""geometry_face"":{""top_profile"":[{""h"":2.8},{""h"":5},{""h"":2.8}]}}""#;
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.push(wall("E S", 1, [0.0, 0.0], [8.0, 0.0], 2.8));
        exposed.push(wall("G E", 1, [8.0, 0.0], [8.0, 6.0], 2.8) + profile);
        exposed.push(wall("E N", 1, [8.0, 6.0], [0.0, 6.0], 2.8));
        exposed.push(wall("G W", 1, [0.0, 6.0], [0.0, 0.0], 2.8) + profile);
        exposed.extend(heated_roof());
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0]
                .message
                .starts_with("Give roof 'Roof S' and the slopes with it a U-value: HEM:EPC has no default for a vaulted ceiling"),
            "{}",
            errors[0].message
        );
    }

    /// Heated slopes of a hipped room in the roof, each with a U-value of 0.25.
    fn hipped_room_slopes(west_hip: bool) -> Vec<String> {
        let u = r#""{""u_value"":0.25}""#;
        let w = if west_hip { 3.0 } else { 0.0 };
        let mut slopes = vec![
            plane(
                "R S",
                2,
                &[[0.0, 0.0], [8.0, 0.0], [5.0, 3.0], [w, 3.0]],
                40.0,
                180.0,
                false,
            ),
            plane(
                "R N",
                2,
                &[[8.0, 6.0], [0.0, 6.0], [w, 3.0], [5.0, 3.0]],
                40.0,
                0.0,
                false,
            ),
            plane(
                "R E",
                2,
                &[[8.0, 0.0], [8.0, 6.0], [5.0, 3.0]],
                40.0,
                90.0,
                false,
            ),
        ];
        if west_hip {
            slopes.push(plane(
                "R W",
                2,
                &[[0.0, 6.0], [0.0, 0.0], [3.0, 3.0]],
                40.0,
                270.0,
                false,
            ));
        }
        // The hips are smaller than the main slopes, which set the ridge direction.
        slopes
            .into_iter()
            .map(|p| {
                p.replacen(
                    "BuildingElementOpaque,10,",
                    if p.starts_with("R S") || p.starts_with("R N") {
                        "BuildingElementOpaque,20,"
                    } else {
                        "BuildingElementOpaque,10,"
                    },
                    1,
                ) + u
            })
            .collect()
    }

    /// A knee wall 1.1 m high with U-value 0.3.
    fn knee(name: &str, a: P, b: P, tag: bool) -> String {
        let row = wall(name, 2, a, b, 1.1).replace(",1.1,0,0,", ",1.1,0,5.6,");
        if tag {
            row + r#""{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-1"",""role"":""knee""},""u_value"":0.3}""#
        } else {
            row + r#""{""u_value"":0.3}""#
        }
    }

    /// The room's heat loss (W/K) as HEMIE sizes its parts: the heated slopes (U 0.25) from the
    /// measurements, each knee wall the room's length by the knee height, each gable its
    /// rectangle facsimile; behind a sheltered wall, the roof void's resistance.
    fn room_ua(model: &Value) -> f64 {
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        let f = |key: &str| room[key].as_f64().unwrap_or(0.0);
        let (w, l, hv, hw, wc) = (
            f("width"),
            f("length"),
            f("maximum_ceiling_height"),
            f("average_knee_wall_height"),
            f("ceiling_width"),
        );
        let slopes = l * ((w - wc).powi(2) + 4.0 * (hv - hw).powi(2)).sqrt() * 0.25;
        let gable = hw * w + (hv - hw) * (w + wc) / 2.0;
        let walls: f64 = [
            ("front_knee_wall", l * hw),
            ("back_wall", l * hw),
            ("left_gable_wall", gable),
            ("right_gable_wall", gable),
        ]
        .iter()
        .filter(|(side, _)| room.get(*side).is_some())
        .map(|(side, area)| {
            let c = room_construction(model, side);
            match room[*side]["wall_type"].as_str().unwrap() {
                "party" => 0.0,
                "sheltered" => area / (1.0 / c["u_value"].as_f64().unwrap() + 0.5),
                _ => area * c["u_value"].as_f64().unwrap(),
            }
        })
        .sum();
        slopes + walls
    }

    /// The slopes' heat loss alone, as `room_ua` sizes them.
    fn slopes_ua(model: &Value) -> f64 {
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        let f = |key: &str| room[key].as_f64().unwrap_or(0.0);
        f("length")
            * ((f("width") - f("ceiling_width")).powi(2)
                + 4.0 * (f("maximum_ceiling_height") - f("average_knee_wall_height")).powi(2))
            .sqrt()
            * 0.25
    }

    /// The room's construction at `side`.
    fn room_construction<'a>(model: &'a Value, side: &str) -> &'a Value {
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        &model["Zone"]["constructions"][room[side]["construction"].as_str().unwrap()]
    }

    /// The hip end is the knee wall under the hip, entered as an external gable that takes the
    /// knee wall's construction with the U-value that gives the knee wall's heat loss.
    #[test]
    fn a_hipped_room_in_the_roof_enters_its_hip_end_as_a_gable_with_the_knee_walls_heat_loss() {
        let mut exposed = hipped_room_slopes(false);
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        exposed.push(knee("K E", [8.0, 0.0], [8.0, 6.0], false));
        let (model, errors, notices) = run(&house(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(room["roof_type"], "Room In Roof");
        assert_eq!(room["maximum_ceiling_height"], 2.5);
        assert_eq!(room["average_knee_wall_height"], 1.1);
        let hip = ["left_gable_wall", "right_gable_wall"]
            .into_iter()
            .find(|side| room_construction(&model, side).get("u_value").is_some())
            .unwrap();
        assert_eq!(room[hip]["wall_type"], "external");
        // 6 m by 1.1 m of knee wall at U 0.3 on HEMIE's gable, 1.1 × 6 + (2.5 - 1.1) × 6 / 2.
        let u = room_construction(&model, hip)["u_value"].as_f64().unwrap();
        assert!((u - 6.0 * 1.1 * 0.3 / 10.8).abs() < 1e-9, "{u}");
        // The knee wall's construction (the model's cavity wall) but for the U-value.
        let mut c = room_construction(&model, hip).clone();
        c.as_object_mut().unwrap().remove("u_value");
        let knee = room_construction(&model, "front_knee_wall").clone();
        let mut knee_without_u = knee.clone();
        knee_without_u.as_object_mut().unwrap().remove("u_value");
        assert_eq!(c, knee_without_u);
        assert_eq!(
            notices
                .iter()
                .filter(|n| n.message.starts_with(
                    "Room in the roof: hip end entered as a gable wall with U-value 0.183"
                ))
                .count(),
            1,
            "{notices:#?}"
        );
    }

    /// A party wall under a hip end makes that end a party gable with its construction.
    #[test]
    fn a_party_wall_under_a_hip_end_is_entered_as_a_party_gable() {
        let mut exposed = hipped_room_slopes(false);
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        exposed.push(
            knee("K E", [8.0, 0.0], [8.0, 6.0], false)
                .replace("BuildingElementOpaque", "BuildingElementPartyWall"),
        );
        let (model, errors, notices) = run(&house(exposed));
        assert_eq!(errors, Vec::<ValidationError>::new());
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        let types = ["left_gable_wall", "right_gable_wall"].map(|k| room[k]["wall_type"].clone());
        assert!(types.contains(&json!("party")), "{room:#}");
        let hip: Vec<_> = notices
            .iter()
            .filter(|n| n.message.contains("hip end"))
            .map(|n| n.message.as_str())
            .collect();
        assert_eq!(hip, ["HEM:EPC enters the east hip end as a party gable wall of 10.8 m², not the 6.6 m² drawn. If the party wall goes up to the roof, draw a gable there."]);
    }

    /// With no known U-value on its knee wall, the hip end's gable is entered with the knee
    /// wall's construction as it is, so HEMIE gives it that construction's U-value.
    #[test]
    fn a_hip_end_knee_wall_with_no_known_u_value_puts_its_construction_on_the_gable() {
        let mut exposed = hipped_room_slopes(false);
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        exposed.push(
            knee("K E", [8.0, 0.0], [8.0, 6.0], false)
                .replace(r#""{""u_value"":0.3}""#, r#""{""age_band"":""B""}""#),
        );
        let (model, errors, notices) = run(&house(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        let hip = ["left_gable_wall", "right_gable_wall"]
            .into_iter()
            .find(|side| room[side]["age_band"] == "B")
            .unwrap();
        assert_eq!(room[hip]["wall_type"], "external");
        let c = room_construction(&model, hip);
        assert!(c.get("u_value").is_none(), "{c:#?}");
        let mut knee = room_construction(&model, "front_knee_wall").clone();
        knee.as_object_mut().unwrap().remove("u_value");
        assert_eq!(c, &knee);
        // HEMIE's gable, 1.1 × 6 + (2.5 - 1.1) × 6 / 2 = 10.8 m², over the 6 m by 1.1 m knee wall.
        let hip_notices: Vec<_> = notices
            .iter()
            .filter(|n| n.message.contains("hip end"))
            .collect();
        assert_eq!(hip_notices.len(), 1, "{notices:#?}");
        assert_eq!(hip_notices[0].code, "W_TARGET_INPUT");
        assert_eq!(hip_notices[0].message, "Room in the roof: the east hip end is entered as a gable wall with the construction of 'K E', so it counts 4.2 m² more wall than the knee wall under the hip (approximation).");
    }

    /// Knee walls under a hip that lose more heat than the gable's area can carry with the roof
    /// void behind it: the gable takes the knee wall's construction as it is, over its own area.
    #[test]
    fn a_hip_end_whose_knee_walls_lose_more_than_the_gable_can_carry_takes_their_construction() {
        let mut exposed = hipped_room_slopes(false);
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        // 6 m by 2.6 m at U 5 behind the roof void loses 15.6 / (0.2 + 0.5) = 22.3 W/K; the
        // 10.8 m² gable can carry at most 10.8 / 0.5 = 21.6 W/K.
        exposed.push(
            knee("K E", [8.0, 0.0], [8.0, 6.0], false)
                .replace(
                    "BuildingElementOpaque",
                    "BuildingElementAdjacentUnconditionedSpace_Simple",
                )
                .replacen(",1.1,", ",2.6,", 1)
                .replace(r#""{""u_value"":0.3}""#, r#""{""u_value"":5}""#),
        );
        let sheltered =
            r#"HEMIE_construction_sheltered_wall,"{""wall_construction_type"":""cavity""}""#;
        let csv = house(exposed).replacen("Postcode,", &format!("{sheltered}\nPostcode,"), 1);
        let (model, errors, notices) = run(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        let hip = ["left_gable_wall", "right_gable_wall"]
            .into_iter()
            .find(|side| room[side]["wall_type"] == "sheltered")
            .unwrap();
        assert_eq!(room_construction(&model, hip)["u_value"], 5.0);
        assert!(
            notices.iter().any(|n| n.message
                == "Room in the roof: the east hip end is entered as a gable wall with the construction of 'K E', so it counts 4.8 m² less wall than the knee wall under the hip (approximation)."),
            "{notices:#?}"
        );
    }

    /// The geometry editor's knee walls carry no U-value: a roof part hipped all round converts.
    #[test]
    fn an_editor_drawn_hipped_room_with_no_knee_wall_u_value_converts() {
        let mut exposed = hipped_room_slopes(true);
        for (name, a, b) in [
            ("K S", [0.0, 0.0], [8.0, 0.0]),
            ("K E", [8.0, 0.0], [8.0, 6.0]),
            ("K N", [8.0, 6.0], [0.0, 6.0]),
            ("K W", [0.0, 6.0], [0.0, 0.0]),
        ] {
            exposed.push(knee(name, a, b, true).replace(r#",""u_value"":0.3"#, ""));
        }
        let (model, errors, notices) = run(&house(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        for side in ["left_gable_wall", "right_gable_wall"] {
            assert!(
                room_construction(&model, side).get("u_value").is_none(),
                "{side}"
            );
        }
        let ends: Vec<_> = notices
            .iter()
            .filter(|n| n.message.contains("hip end is entered as a gable wall"))
            .map(|n| n.message.as_str())
            .collect();
        assert_eq!(ends, vec![
            "Room in the roof: the west hip end is entered as a gable wall with the construction of 'K W', so it counts 4.3 m² more wall than the knee wall under the hip (approximation).",
            "Room in the roof: the east hip end is entered as a gable wall with the construction of 'K E', so it counts 4.3 m² more wall than the knee wall under the hip (approximation).",
        ], "{notices:#?}");
    }

    /// A window in a hip-end knee wall goes on the gable entered there, which faces the same
    /// way; the gable's U-value keeps the knee wall's net heat loss.
    #[test]
    fn a_window_in_a_hip_end_knee_wall_goes_on_its_gable() {
        let mut exposed = hipped_room_slopes(false);
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        exposed.push(knee("K E", [8.0, 0.0], [8.0, 6.0], false));
        exposed.push("Win E,Z,BuildingElementTransparent,0.5,90,1,0.5,90,5.8,FALSE,FALSE,K E,\"8,2,2|8,3,2\",\"{\"\"window_sections\"\":[{\"\"window_type\"\":\"\"full opening\"\"}]}\"".into());
        let settings = format!("{SETTINGS}\nHEMIE_construction_window,\"{{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"single\"\"}}\"");
        let mut walls = box_walls(&BOX, &[0, 1]);
        walls.extend(exposed);
        let (model, errors, notices) = run(&csv(&settings, &walls, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        let hip = ["left_gable_wall", "right_gable_wall"]
            .into_iter()
            .find(|side| room_construction(&model, side).get("u_value").is_some())
            .unwrap();
        let lights = room[hip]["windows"].as_array().unwrap();
        assert_eq!(lights.len(), 1);
        assert_eq!(lights[0]["width"], 1.0);
        // (6 × 1.1 - 0.5) m² of knee wall at U 0.3 on (10.8 - 0.5) m² of gable.
        let u = room_construction(&model, hip)["u_value"].as_f64().unwrap();
        assert!((u - (6.0 * 1.1 - 0.5) * 0.3 / 10.3).abs() < 1e-9, "{u}");
        assert!(
            notices.iter().any(|n| n.message == "Room in the roof: the windows in the knee wall under the east hip end ('Win E') go on the gable wall entered at that end."),
            "{notices:#?}"
        );
    }

    /// A roof part's room with common walls, hipped all round: its knee walls make it a room in
    /// the roof, the max ceiling height is the top of its heated slopes.
    #[test]
    fn a_roof_parts_hipped_common_room_with_knee_walls_is_a_room_in_the_roof() {
        let mut exposed = hipped_room_slopes(true);
        exposed.push(knee("K S", [0.0, 0.0], [8.0, 0.0], true));
        exposed.push(knee("K E", [8.0, 0.0], [8.0, 6.0], true));
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], true));
        exposed.push(knee("K W", [0.0, 6.0], [0.0, 0.0], true));
        let (model, errors, notices) = run(&house(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(room["roof_type"], "Room In Roof");
        assert_eq!(room["average_knee_wall_height"], 1.1);
        let h = room["maximum_ceiling_height"].as_f64().unwrap();
        assert!((h - 3.0 * 40f64.to_radians().tan()).abs() < 1e-9, "{h}");
        for side in ["left_gable_wall", "right_gable_wall"] {
            assert_eq!(room[side]["wall_type"], "external", "{side}");
        }
        assert_eq!(
            notices
                .iter()
                .filter(|n| n.message.starts_with("Room in the roof: hip end"))
                .count(),
            2
        );
    }

    /// A roof part's room in the roof stays a room in the roof with knee walls of 1.8 m or more:
    /// the assessor chose it, and HEMIE takes any knee wall height (`RoomInRoof`
    /// `average_knee_wall_height`).
    #[test]
    fn a_roof_parts_room_with_knee_walls_of_2_m_is_a_room_in_the_roof() {
        let tall = |row: String| row.replacen(",1.1,0,5.6,", ",2,0,5.6,", 1);
        let mut exposed = hipped_room_slopes(true);
        exposed.push(tall(knee("K S", [0.0, 0.0], [8.0, 0.0], true)));
        exposed.push(tall(knee("K E", [8.0, 0.0], [8.0, 6.0], true)));
        exposed.push(tall(knee("K N", [8.0, 6.0], [0.0, 6.0], true)));
        exposed.push(tall(knee("K W", [0.0, 6.0], [0.0, 0.0], true)));
        let (model, errors, _) = run(&house(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(room["roof_type"], "Room In Roof");
        assert_eq!(room["average_knee_wall_height"], 2.0);
    }

    /// HEMIE sizes the heated slope over the room's full length, so a hipped room's slopes are
    /// those of the gable-ended room on the same footprint (a hipped roof's area is its
    /// footprint's over the cosine of the pitch, as a gabled one's slopes are). The hip ends add
    /// only the knee walls under them.
    #[test]
    fn a_hipped_room_has_the_slopes_of_the_gable_ended_room_and_its_knee_walls_heat_loss() {
        let u = r#""{""u_value"":0.25}""#;
        let mut gabled: Vec<String> = [
            (
                "R S",
                [[0.0, 0.0], [8.0, 0.0], [8.0, 3.0], [0.0, 3.0]],
                180.0,
            ),
            ("R N", [[8.0, 6.0], [0.0, 6.0], [0.0, 3.0], [8.0, 3.0]], 0.0),
        ]
        .iter()
        .map(|(name, pts, orientation)| plane(name, 2, pts, 40.0, *orientation, false) + u)
        .collect();
        let ridge = 3.0 * 40f64.to_radians().tan();
        let profile = format!(
            r#""{{""geometry_face"":{{""top_profile"":[{{""h"":1.1}},{{""h"":{ridge}}},{{""h"":1.1}}]}}}}""#
        );
        gabled.push(
            wall("G W", 2, [0.0, 6.0], [0.0, 0.0], 1.1).replace(",1.1,0,0,", ",1.1,0,5.6,")
                + profile.as_str(),
        );
        gabled.push(
            wall("G E", 2, [8.0, 0.0], [8.0, 6.0], 1.1).replace(",1.1,0,0,", ",1.1,0,5.6,")
                + profile.as_str(),
        );
        gabled.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        gabled.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        let mut hipped = hipped_room_slopes(true);
        for (name, a, b) in [
            ("K S", [0.0, 0.0], [8.0, 0.0]),
            ("K E", [8.0, 0.0], [8.0, 6.0]),
            ("K N", [8.0, 6.0], [0.0, 6.0]),
            ("K W", [0.0, 6.0], [0.0, 0.0]),
        ] {
            hipped.push(knee(name, a, b, true));
        }
        let room = |exposed: Vec<String>| {
            let (model, errors, _) = run(&house(exposed));
            assert!(errors.is_empty(), "{errors:#?}");
            model
        };
        let (gabled, hipped) = (room(gabled), room(hipped));
        let (g, h) = (
            &gabled["Zone"]["building_parts"]["Main"]["roof"],
            &hipped["Zone"]["building_parts"]["Main"]["roof"],
        );
        for key in [
            "pitch_type",
            "width",
            "length",
            "full_width",
            "average_knee_wall_height",
        ] {
            assert_eq!(g[key], h[key], "{key}");
        }
        let (gh, hh) = (
            g["maximum_ceiling_height"].as_f64().unwrap(),
            h["maximum_ceiling_height"].as_f64().unwrap(),
        );
        assert!((gh - hh).abs() < 1e-6, "{gh} {hh}");
        // The gable-ended room is as it was: its gables take their own construction.
        for side in ["left_gable_wall", "right_gable_wall"] {
            let c = room_construction(&gabled, side);
            assert_eq!(c["construction_type"], "external_wall", "{side}");
            assert!(c.get("u_value").is_none(), "{side}: {c}");
        }
        // The hipped room loses the heat of its slopes and its knee walls, all four 1.1 m high
        // at U 0.3: no more (the hip slopes are in the slopes), no less (the hip-end strips).
        let strips = (8.0 + 6.0 + 8.0 + 6.0) * 1.1 * 0.3;
        let (ua, expected) = (room_ua(&hipped), slopes_ua(&hipped) + strips);
        assert!((ua - expected).abs() < 1e-6, "{ua} {expected}");
    }

    /// Set in, the knee walls are sheltered walls next to the roof void: the gable at a hip end
    /// is sheltered too, and loses the strip's heat through the void's resistance.
    #[test]
    fn a_hipped_set_in_room_loses_the_heat_of_its_sheltered_knee_walls() {
        let mut exposed = hipped_room_slopes(true);
        for (name, a, b) in [
            ("K S", [0.0, 0.0], [8.0, 0.0]),
            ("K E", [8.0, 0.0], [8.0, 6.0]),
            ("K N", [8.0, 6.0], [0.0, 6.0]),
            ("K W", [0.0, 6.0], [0.0, 0.0]),
        ] {
            exposed.push(
                knee(name, a, b, true)
                    .replace(
                        "BuildingElementOpaque",
                        "BuildingElementAdjacentUnconditionedSpace_Simple",
                    )
                    .replace(r#",""u_value"":0.3"#, ""),
            );
        }
        // The knee walls take the model's sheltered wall, U 0.4.
        let sheltered = r#"HEMIE_construction_sheltered_wall,"{""wall_construction_type"":""cavity"",""u_value"":0.4}""#;
        let csv = house(exposed).replacen("Postcode,", &format!("{sheltered}\nPostcode,"), 1);
        let (model, errors, _) = run(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        for side in ["left_gable_wall", "right_gable_wall"] {
            assert_eq!(room[side]["wall_type"], "sheltered", "{side}");
            assert_eq!(room[side]["adjacent_space_type"], "roof void", "{side}");
        }
        let strips = (8.0 + 6.0 + 8.0 + 6.0) * 1.1 / (1.0 / 0.4 + 0.5);
        let (ua, expected) = (room_ua(&model), slopes_ua(&model) + strips);
        assert!((ua - expected).abs() < 1e-6, "{ua} {expected}");
    }

    #[test]
    fn unheated_slopes_over_a_room_in_the_roof_give_its_flat_ceiling_width() {
        let mut exposed = vec![
            plane(
                "R S",
                2,
                &[[0.0, 0.0], [8.0, 0.0], [8.0, 2.6], [0.0, 2.6]],
                40.0,
                180.0,
                false,
            ),
            plane(
                "O S",
                2,
                &[[0.0, 2.6], [8.0, 2.6], [8.0, 3.0], [0.0, 3.0]],
                40.0,
                180.0,
                true,
            ),
            plane(
                "R N",
                2,
                &[[8.0, 6.0], [0.0, 6.0], [0.0, 3.4], [8.0, 3.4]],
                40.0,
                0.0,
                false,
            ),
            plane(
                "O N",
                2,
                &[[8.0, 3.4], [0.0, 3.4], [0.0, 3.0], [8.0, 3.0]],
                40.0,
                0.0,
                true,
            ),
        ];
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let (model, errors, _) = run(&house(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert!(
            (room["ceiling_width"].as_f64().unwrap() - 0.8).abs() < 1e-9,
            "{room:#?}"
        );
        assert!(room.get("unheated_pitched_roof_construction").is_some());
    }

    /// A roof part's set-in room in the roof, as the editor draws it: void, room and ceiling
    /// slopes, sheltered knee walls and gables between them, all members of the part. The void
    /// slopes are at `void_pitch` (gentler than the room's when its slope is lowered).
    fn editor_drawn_set_in_room(void_pitch: f64) -> Value {
        let (model, errors, _) = run(&set_in_room_csv(set_in_room_rows(void_pitch)));
        assert!(errors.is_empty(), "{errors:#?}");
        model["Zone"]["building_parts"]["Main"]["roof"].clone()
    }

    /// The rows of `editor_drawn_set_in_room`; each piece's role is `<kind>:<side>`, as drawn.
    pub(super) fn set_in_room_rows(void_pitch: f64) -> Vec<String> {
        let tag = |role: &str| {
            format!(
                r#""{{""hemie_bundle"":{{""kind"":""roof"",""bundle_id"":""roof-1"",""role"":""{role}""}}}}""#
            )
        };
        let mut exposed = Vec::new();
        for (side, (y0, y1, y2, y3), orientation) in [
            ("S", (0.0, 1.0, 2.5, 3.0), 180.0),
            ("N", (6.0, 5.0, 3.5, 3.0), 0.0),
        ] {
            let piece = |name: &str, a: f64, b: f64, unheated: bool, pitch: f64| {
                let (a, b) = if side == "S" { (a, b) } else { (b, a) };
                let pts = if side == "S" {
                    [[0.0, a], [8.0, a], [8.0, b], [0.0, b]]
                } else {
                    [[8.0, b], [0.0, b], [0.0, a], [8.0, a]]
                };
                plane(
                    &format!("{name} {side}"),
                    2,
                    &pts,
                    pitch,
                    orientation,
                    unheated,
                ) + tag(&format!("{}:{side}", name.to_lowercase())).as_str()
            };
            exposed.push(piece("Void", y0, y1, true, void_pitch));
            exposed.push(piece("Slope", y1, y2, false, 45.0));
            exposed.push(piece("Over", y2, y3, true, 45.0));
            let (a, b) = if side == "S" {
                ([0.0, 1.0], [8.0, 1.0])
            } else {
                ([8.0, 5.0], [0.0, 5.0])
            };
            exposed.push(
                wall(&format!("Knee {side}"), 2, a, b, 1.0)
                    .replace(",1.0,0,0,", ",1.0,0,5.6,")
                    .replace(",1,0,0,", ",1,0,5.6,")
                    .replace(
                        "BuildingElementOpaque",
                        "BuildingElementAdjacentUnconditionedSpace_Simple",
                    )
                    + tag(&format!("knee:{side}:set-in")).as_str(),
            );
        }
        for (name, a, b) in [
            ("Gable W", [0.0, 5.0], [0.0, 1.0]),
            ("Gable E", [8.0, 1.0], [8.0, 5.0]),
        ] {
            exposed.push(
                wall(name, 2, a, b, 2.5).replace(",2.5,0,0,", ",2.5,0,5.6,")
                    + r#""{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-1"",""role"":""x""},""geometry_face"":{""top_profile"":[{""t"":0,""h"":1},{""t"":0.375,""h"":2.5},{""t"":0.625,""h"":2.5},{""t"":1,""h"":1}]}}""#,
            );
        }
        exposed
    }

    fn set_in_room_csv(exposed: Vec<String>) -> String {
        let sheltered =
            r#"HEMIE_construction_sheltered_wall,"{""wall_construction_type"":""cavity""}""#;
        house(exposed).replacen("Postcode,", &format!("{sheltered}\nPostcode,"), 1)
    }

    /// A room under the whole roof keeps the storey's extent across the ridge, to the bit, at any
    /// bearing. Where that extent by the room's length is not the plan under the room (an L of
    /// 64 m² under an 8 m room: 10 m across), the width gives that plan.
    #[test]
    fn a_rooms_full_width_by_its_length_is_the_plan_under_it() {
        for degrees in 0..180 {
            let a = (degrees as f64 * 0.5 + 0.37).to_radians();
            let (c, s) = (a.cos(), a.sin());
            let at = |x: f64, y: f64| [3.1 + x * c - y * s, -7.9 + x * s + y * c];
            let ring = [at(0.0, 0.0), at(8.37, 0.0), at(8.37, 6.13), at(0.0, 6.13)];
            let u = [-s, c];
            assert_eq!(
                room_full_width(&ring, signed_area(&ring), u, 8.37).to_bits(),
                along(&mut ring.iter().copied(), u).to_bits(),
                "{degrees}"
            );
        }
        let l = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 10.0],
            [4.0, 10.0],
            [4.0, 6.0],
            [0.0, 6.0],
        ];
        assert_eq!(room_full_width(&l, 64.0, [0.0, 1.0], 8.0), 8.0);
    }

    /// A bungalow, with 2.4 m walls under heated slopes on F2 over an unheated garage beside F1, not
    /// over F1: no room in the roof, but a storey with a vaulted ceiling over the garage, as before
    /// rooms drawn by hand. Drawn over F1 and the garage, it is no room either.
    #[test]
    fn walls_under_heated_slopes_not_over_the_storey_below_are_no_room() {
        let garage = include_str!("../tests/fixtures/hemie_room_over_garage.csv");
        let over_both = garage
            .replace("\"5,0,1|8,0,1\"", "\"0,0,1|8,0,1\"")
            .replace("\"8,6,1|5,6,1\"", "\"8,6,1|0,6,1\"")
            .replace("\"5,6,1|5,0,1\"", "\"0,6,1|0,0,1\"");
        for csv in [garage.to_string(), over_both] {
            let (model, errors, _) = run(&csv);
            assert!(errors.is_empty(), "{errors:#?}");
            let parts = model["Zone"]["building_parts"].as_object().expect("parts");
            let rooms = parts
                .values()
                .filter(|p| p["roof"]["roof_type"] == "Room In Roof");
            assert_eq!(rooms.count(), 0, "{model:#}");
        }
    }

    /// The editor's set-in room with 5 cm of eaves beside each knee wall (an address estimate's
    /// semi, saved and opened): the void is not the loft over the flat ceiling, so the ceiling keeps
    /// its own width. Before, the void passed as a ceiling between a slope and a wall, and the
    /// ceiling took the roof's full width, wider than the room.
    #[test]
    fn a_set_in_rooms_thin_eaves_void_is_not_its_ceiling() {
        let (model, errors, _) = run(include_str!(
            "../tests/fixtures/hemie_set_in_room_sliver_eaves.csv"
        ));
        assert!(
            errors.iter().all(|e| !e.code.contains("ROOM_IN_ROOF")),
            "{errors:#?}"
        );
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        let mut roofs = parts.values().map(|p| &p["roof"]);
        let roof = roofs.find(|r| r["roof_type"] == "Room In Roof").unwrap();
        let round = |k: &str| (roof[k].as_f64().unwrap() * 1e9).round() / 1e9;
        assert_eq!(
            (round("width"), round("ceiling_width")),
            (8.3, 3.0),
            "{roof}"
        );
    }

    /// Each part's name, from its conservatory name and its floor's name; a name no part may
    /// have, or two parts would have, gives the next "Extension N" no part is named.
    #[test]
    fn part_names_are_the_users_and_unique() {
        let c = |name: &str| Some(name.to_string());
        let names = |conservatories: &[Option<String>], floors: &[Option<&str>]| {
            part_names(conservatories, floors)
        };
        // Main whatever its floor; an extension by its floor; a conservatory by its name.
        assert_eq!(
            names(
                &[None, None, c("Sun")],
                &[Some("Ground"), Some("Kitchen"), Some("C floor")]
            ),
            ["Main", "Kitchen", "Sun"]
        );
        // A floor named "Extension 1" names its part, and the next part takes Extension 2.
        assert_eq!(
            names(
                &[None, None, None],
                &[Some("Ground"), Some("Extension 1"), None]
            ),
            ["Main", "Extension 1", "Extension 2"]
        );
        // Named as a conservatory, "Main", blank, or the floor of two parts: no name.
        assert_eq!(
            names(
                &[None, None, c("Sun"), None, None, None],
                &[
                    Some("Ground"),
                    Some("Sun"),
                    None,
                    Some("Main"),
                    Some(" "),
                    Some("Ground")
                ]
            ),
            [
                "Main",
                "Extension 1",
                "Sun",
                "Extension 2",
                "Extension 3",
                "Extension 4"
            ]
        );
    }

    /// A plan's width is its span on the line through the middle of its length, wherever its
    /// centroid is: in this thin triangle the centroid's line misses the triangle at that middle,
    /// and the plan's full extent across, 10 m, is not its width. A plan with no span has no size.
    #[test]
    fn a_plans_width_is_its_span_at_the_middle_of_its_length() {
        let (width, length) =
            plan_size(&[vec![[0.0, 0.0], [1.0, 0.0], [20.0, 10.0]]], [0.0, 1.0]).unwrap();
        assert!((width - (5.0 - 90.0 / 19.0)).abs() < 1e-9, "{width}");
        assert!((width * length - 5.0).abs() < 1e-9, "{length}");
        assert_eq!(
            plan_size(&[vec![[0.0, 0.0], [4.0, 0.0], [8.0, 0.0]]], [0.0, 1.0]),
            None
        );
    }

    /// A room in the roof on a plan that is not a rectangle sends its width at the middle of its
    /// length, and its floor area over that width as its length: HEMIE takes the room's floor area
    /// as width x length. Wider at one end (the north knee wall 3.5 m from the south one at the
    /// west gable, 4.5 m at the east), the widest extent, 4.5 m, added 4 m² of floor; with gables
    /// not square to the ridge (7 m knee walls, the north one 1 m east), the full extent along the
    /// ridge, 8 m, did. The flat ceiling's width is measured in the same way. Address estimates
    /// sent 4.30 m for a room whose lodged area gives 3.76 m.
    #[test]
    fn a_room_not_a_rectangle_keeps_its_floor_area() {
        let size = |moves: &[(&str, &str)]| {
            let rows = set_in_room_rows(45.0)
                .into_iter()
                .map(|row| moves.iter().fold(row, |r, (a, b)| r.replace(a, b)))
                .collect::<Vec<_>>();
            assert!(rows.iter().any(|r| r.contains(moves[0].1)));
            let (model, errors, _) = run(&set_in_room_csv(rows));
            assert!(errors.is_empty(), "{errors:#?}");
            let roof = &model["Zone"]["building_parts"]["Main"]["roof"];
            [&roof["width"], &roof["length"], &roof["ceiling_width"]]
                .map(|x| (x.as_f64().unwrap() * 1e6).round() / 1e6)
        };
        let wider = [
            ("\"8,5,2|0,5,2\"", "\"8,5.5,2|0,4.5,2\""),
            ("\"0,5,2|0,1,2\"", "\"0,4.5,2|0,1,2\""),
            ("\"8,1,2|8,5,2\"", "\"8,1,2|8,5.5,2\""),
        ];
        assert_eq!(size(&wider), [4.0, 8.0, 1.0]);
        let slanted = [
            ("\"8,5,2|0,5,2\"", "\"8,5,2|1,5,2\""),
            ("\"0,1,2|8,1,2\"", "\"0,1,2|7,1,2\""),
            ("\"0,5,2|0,1,2\"", "\"1,5,2|0,1,2\""),
            ("\"8,1,2|8,5,2\"", "\"7,1,2|8,5,2\""),
        ];
        assert_eq!(size(&slanted), [4.0, 7.0, 1.0]);
        // The north slope's edge over the flat ceiling not parallel to the ridge (3.3 m to 3.7 m):
        // the slope spans the ceiling's range across the ridge, and the loft over the ceiling is
        // still between the slopes.
        let skewed_ceiling = [
            ("8,3.5,2|0,3.5,2|0,3,2", "8,3.7,2|0,3.3,2|0,3,2"),
            ("0,3.5,2|8,3.5,2", "0,3.3,2|8,3.7,2"),
        ];
        assert_eq!(size(&skewed_ceiling), [4.0, 8.0, 1.0]);
        // Notched: the north knee wall steps in by 0.5 m over the west 3 m of the room. The floor
        // is 30.5 m², not the 31.25 m² of its convex hull, and 4 m wide at the middle.
        let mut rows = set_in_room_rows(45.0);
        let knee = rows
            .iter()
            .find(|r| r.starts_with("Knee N,"))
            .unwrap()
            .clone();
        let piece = |name: &str, at: &str| {
            knee.replacen("Knee N,", &format!("{name},"), 1)
                .replace("\"8,5,2|0,5,2\"", at)
        };
        rows.push(piece("Knee N west", "\"3,4.5,2|0,4.5,2\""));
        let rows: Vec<String> = rows
            .into_iter()
            .map(|r| {
                r.replace("\"8,5,2|0,5,2\"", "\"8,5,2|3,5,2\"")
                    .replace("\"0,5,2|0,1,2\"", "\"0,4.5,2|0,1,2\"")
            })
            .collect();
        let (model, errors, _) = run(&set_in_room_csv(rows));
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &model["Zone"]["building_parts"]["Main"]["roof"];
        let (width, length) = (
            roof["width"].as_f64().unwrap(),
            roof["length"].as_f64().unwrap(),
        );
        assert!((width - 4.0).abs() < 1e-9, "{roof:#}");
        assert!((width * length - 30.5).abs() < 1e-9, "{roof:#}");
        // No gable at the east end, and knee walls that close in toward it (north 5.5 m to 4.5 m,
        // south 0 m to 1 m, their lines meeting past the end): the floor is the trapezoid between
        // them, (5.5 + 3.5) / 2 x 8 = 36 m², 4.5 m wide at the middle.
        let rows: Vec<String> = set_in_room_rows(45.0)
            .into_iter()
            .filter(|r| !r.starts_with("Gable E,"))
            .map(|r| {
                r.replace("\"8,5,2|0,5,2\"", "\"8,4.5,2|0,5.5,2\"")
                    .replace("\"0,1,2|8,1,2\"", "\"0,0,2|8,1,2\"")
                    .replace("\"0,5,2|0,1,2\"", "\"0,5.5,2|0,0,2\"")
            })
            .collect();
        let (model, errors, _) = run(&set_in_room_csv(rows));
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &model["Zone"]["building_parts"]["Main"]["roof"];
        let (width, length) = (
            roof["width"].as_f64().unwrap(),
            roof["length"].as_f64().unwrap(),
        );
        assert!((width - 4.5).abs() < 1e-9, "{roof:#}");
        assert!((width * length - 36.0).abs() < 1e-9, "{roof:#}");
        // North knee wall pieces out of line that overlap and cross at x 6: the floor's north edge
        // is the farther piece each side of the crossing, so the floor is 16 + 8 + 4.125 + 4.375
        // = 32.5 m², 4 m wide at the middle. The south knee wall's line meets 'K N2' at x -10,
        // past the room's end, which is no edge of the floor.
        let mut exposed = heated_roof();
        exposed.push(self::knee("K S", [0.0, 1.0], [8.0, 1.0], false));
        exposed.push(self::knee("K N1", [7.0, 5.0], [0.0, 5.0], false));
        exposed.push(self::knee("K N2", [8.0, 5.5], [4.0, 4.5], false));
        exposed.push(gable("G W", [0.0, 5.0], [0.0, 1.0]));
        exposed.push(gable("G E", [8.0, 1.0], [8.0, 5.5]));
        let (roof, errors, _) = roof_room(exposed);
        assert!(errors.is_empty(), "{errors:#?}");
        let (width, length) = (
            roof["width"].as_f64().unwrap(),
            roof["length"].as_f64().unwrap(),
        );
        assert!((width - 4.0).abs() < 1e-9, "{roof:#}");
        assert!((width * length - 32.5).abs() < 1e-9, "{roof:#}");
    }

    /// Walls that show no floor (knee walls on one side only, with a step in them, so the wall
    /// ends are not a convex outline) and a flat ceiling with no width are each refused by name.
    #[test]
    fn a_room_with_no_floor_or_ceiling_width_is_refused() {
        let mut exposed = heated_roof();
        exposed.push(knee("K N1", [8.0, 6.0], [3.0, 6.0], false));
        exposed.push(knee("K N2", [3.0, 5.5], [0.0, 5.5], false));
        exposed.push(gable("G W", [0.0, 5.5], [0.0, 0.0]));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let (_, errors, _) = roof_room(exposed);
        assert!(
            errors.iter().any(|e| e.code == "E_EPC_HEMIE_ROOM_IN_ROOF"
                && e.message.contains("do not show where its floor is")),
            "{errors:#?}"
        );
        let rows: Vec<String> = set_in_room_rows(45.0)
            .into_iter()
            .map(|r| {
                r.replace(
                    "\"0,2.5,2|8,2.5,2|8,3,2|0,3,2\"",
                    "\"0,2.97,2|8,2.97,2|8,3,2|0,3,2\"",
                )
                .replace(
                    "\"8,3.5,2|0,3.5,2|0,3,2|8,3,2\"",
                    "\"8,3.03,2|0,3.03,2|0,3,2|8,3,2\"",
                )
            })
            .collect();
        assert_eq!(
            rows.iter()
                .filter(|r| r.contains(",2.97,") || r.contains(",3.03,"))
                .count(),
            2
        );
        let (_, errors, _) = run(&set_in_room_csv(rows));
        assert!(
            errors.iter().any(|e| e.code == "E_EPC_HEMIE_ROOM_IN_ROOF"
                && e.message.starts_with(
                    "The flat ceiling of the room in the roof, 'Over S', 'Over N', has no width"
                )),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_roof_parts_set_in_room_reads_its_measurements_back() {
        let room = &editor_drawn_set_in_room(45.0);
        assert_eq!(room["roof_type"], "Room In Roof", "{room:#}");
        for (key, value) in [
            ("width", 4.0),
            ("full_width", 6.0),
            ("maximum_ceiling_height", 2.5),
            ("ceiling_width", 1.0),
            ("average_knee_wall_height", 1.0),
        ] {
            assert!(
                (room[key].as_f64().unwrap() - value).abs() < 1e-9,
                "{key}: {room:#}"
            );
        }
    }

    /// A room shorter than its roof, as a roof part draws it: common knee walls and the room's
    /// slopes over x 2 to 6 of the 8 m ridge, loft slopes at each end, and a sheltered wall to the loft
    /// to the loft at each end of the room. The loft slopes beside the knee walls are not the
    /// small loft over the flat ceiling.
    #[test]
    fn a_room_shorter_than_its_roof_is_sent_at_its_own_length() {
        let tag = |role: &str| {
            format!(
                r#""{{""hemie_bundle"":{{""kind"":""roof"",""bundle_id"":""roof-1"",""role"":""{role}""}}}}""#
            )
        };
        let mut exposed = Vec::new();
        for (side, y, mid, orientation) in [("S", 0.0, 2.5, 180.0), ("N", 6.0, 3.5, 0.0)] {
            let piece = |role: &str, x: [f64; 2], y: [f64; 2], unheated: bool| {
                plane(
                    &format!("{role} {side} {}", x[0]),
                    2,
                    &[[x[0], y[0]], [x[1], y[0]], [x[1], y[1]], [x[0], y[1]]],
                    45.0,
                    orientation,
                    unheated,
                ) + tag(&format!("{role}:{side}")).as_str()
            };
            exposed.push(piece("slope", [2.0, 6.0], [y, mid], false));
            exposed.push(piece("over", [2.0, 6.0], [mid, 3.0], true));
            exposed.push(piece("loft", [0.0, 2.0], [y, 3.0], true));
            exposed.push(piece("loft", [6.0, 8.0], [y, 3.0], true));
            let (a, b) = if side == "S" {
                ([2.0, 0.0], [6.0, 0.0])
            } else {
                ([6.0, 6.0], [2.0, 6.0])
            };
            exposed.push(
                wall(&format!("Knee {side}"), 2, a, b, 1.0).replace(",1,0,0,", ",1,0,5.6,")
                    + tag(&format!("knee:{side}")).as_str(),
            );
        }
        for (name, a, b) in [
            ("End W", [2.0, 6.0], [2.0, 0.0]),
            ("End E", [6.0, 0.0], [6.0, 6.0]),
        ] {
            exposed.push(
                wall(name, 2, a, b, 2.5)
                    .replace(",2.5,0,0,", ",2.5,0,5.6,")
                    .replace("BuildingElementOpaque", "BuildingElementAdjacentUnconditionedSpace_Simple")
                    + r#""{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-1"",""role"":""gable:loft""},""geometry_face"":{""top_profile"":[{""t"":0,""h"":1},{""t"":0.4166,""h"":2.5},{""t"":0.5833,""h"":2.5},{""t"":1,""h"":1}]}}""#,
            );
        }
        let (model, errors, _) = run(&set_in_room_csv(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        for (key, value) in [
            ("length", 4.0),
            ("width", 6.0),
            ("ceiling_width", 1.0),
            ("average_knee_wall_height", 1.0),
        ] {
            assert!(
                (room[key].as_f64().unwrap() - value).abs() < 1e-9,
                "{key}: {room:#}"
            );
        }
        assert_eq!(
            room["left_gable_wall"]["adjacent_space_type"], "roof void",
            "{room:#}"
        );
    }

    /// A shorter room against a party gable, as a roof part draws it with Room position: the
    /// room's slopes over x 0 to 4 of the 8 m ridge, loft beyond. The party gable is the room's
    /// end wall there, a party wall; the other end is a sheltered wall to the roof void.
    #[test]
    fn a_room_against_a_party_gable_ends_in_it_and_in_a_wall_to_the_loft() {
        let tag = |role: &str| {
            format!(
                r#""{{""hemie_bundle"":{{""kind"":""roof"",""bundle_id"":""roof-1"",""role"":""{role}""}}}}""#
            )
        };
        let mut exposed = Vec::new();
        for (side, y, mid, orientation) in [("S", 0.0, 2.5, 180.0), ("N", 6.0, 3.5, 0.0)] {
            let piece = |role: &str, x: [f64; 2], y: [f64; 2], unheated: bool| {
                plane(
                    &format!("{role} {side} {}", x[0]),
                    2,
                    &[[x[0], y[0]], [x[1], y[0]], [x[1], y[1]], [x[0], y[1]]],
                    45.0,
                    orientation,
                    unheated,
                ) + tag(&format!("{role}:{side}")).as_str()
            };
            exposed.push(piece("slope", [0.0, 4.0], [y, mid], false));
            exposed.push(piece("over", [0.0, 4.0], [mid, 3.0], true));
            exposed.push(piece("loft", [4.0, 8.0], [y, 3.0], true));
            let (a, b) = if side == "S" {
                ([0.0, 0.0], [4.0, 0.0])
            } else {
                ([4.0, 6.0], [0.0, 6.0])
            };
            exposed.push(
                wall(&format!("Knee {side}"), 2, a, b, 1.0).replace(",1,0,0,", ",1,0,5.6,")
                    + tag(&format!("knee:{side}")).as_str(),
            );
        }
        for (name, a, b, ty, role) in [
            (
                "Party W",
                [0.0, 6.0],
                [0.0, 0.0],
                "BuildingElementPartyWall",
                "gable:W",
            ),
            (
                "End E",
                [4.0, 0.0],
                [4.0, 6.0],
                "BuildingElementAdjacentUnconditionedSpace_Simple",
                "gable:loft",
            ),
        ] {
            exposed.push(
                wall(name, 2, a, b, 2.5)
                    .replace(",2.5,0,0,", ",2.5,0,5.6,")
                    .replace("BuildingElementOpaque", ty)
                    + format!(r#""{{""hemie_bundle"":{{""kind"":""roof"",""bundle_id"":""roof-1"",""role"":""{role}""}},""geometry_face"":{{""top_profile"":[{{""t"":0,""h"":1}},{{""t"":0.4166,""h"":2.5}},{{""t"":0.5833,""h"":2.5}},{{""t"":1,""h"":1}}]}}}}""#).as_str(),
            );
        }
        let (model, errors, _) = run(&set_in_room_csv(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert!(
            (room["length"].as_f64().unwrap() - 4.0).abs() < 1e-9,
            "{room:#}"
        );
        let ends = [&room["left_gable_wall"], &room["right_gable_wall"]];
        let party: Vec<_> = ends.iter().filter(|g| g["wall_type"] == "party").collect();
        let loft: Vec<_> = ends
            .iter()
            .filter(|g| g["wall_type"] == "sheltered" && g["adjacent_space_type"] == "roof void")
            .collect();
        assert_eq!((party.len(), loft.len()), (1, 1), "{room:#}");
    }

    /// A lowered room slope puts a kink in the void: the void's pitch feeds none of HEMIE's
    /// measurements, so the room sent is the same.
    #[test]
    fn a_set_in_rooms_void_pitch_does_not_change_the_room_sent() {
        let straight = editor_drawn_set_in_room(45.0);
        for void_pitch in [33.69, 20.0] {
            assert_eq!(
                editor_drawn_set_in_room(void_pitch),
                straight,
                "void at {void_pitch}°"
            );
        }
    }

    /// The room in the roof `room_in_roof` sends, with its errors and notices.
    fn roof_room(exposed: Vec<String>) -> (Value, Vec<ValidationError>, Vec<SchemaOmission>) {
        let (model, errors, notices) = run(&house(exposed));
        (
            model["Zone"]["building_parts"]["Main"]["roof"].clone(),
            errors,
            notices,
        )
    }

    /// F0 as the lowest storey (an ordinary ground floor on it) takes a room in the roof on F1 as
    /// a room in the roof, as the same drawing does one floor up.
    #[test]
    fn a_room_in_the_roof_over_an_f0_storey_is_a_room_in_the_roof() {
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend(heated_roof());
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
        let text = csv(SETTINGS, &exposed, &ground(&BOX));
        // The roof, the gables and the storey's walls are on one floor lower than the above.
        let shift = |text: &str| {
            let mut text = text.to_string();
            for level in [0, 1, 2] {
                for end in ["|", "\""] {
                    text = text.replace(&format!(",{level}{end}"), &format!(",{}{end}", level - 1));
                }
            }
            text
        };
        let (one_up, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        let (model, errors, _) = run(&shift(&text));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert!(room.get("width").is_some(), "{room:#}");
        assert_eq!(room, &one_up["Zone"]["building_parts"]["Main"]["roof"]);
        assert_eq!(
            model["Zone"]["building_parts"]["Main"]["storeys"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    /// A gable drawn as two pieces of one construction is one gable wall, the same as one piece.
    #[test]
    fn a_gable_drawn_as_pieces_alike_is_joined_into_one_gable_wall() {
        let mut exposed = heated_roof();
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let mut one = exposed.clone();
        one.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(gable("G W1", [0.0, 0.0], [0.0, 3.0]));
        exposed.push(gable("G W2", [0.0, 3.0], [0.0, 6.0]));
        let (pieces, errors, notices) = roof_room(exposed);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(pieces, roof_room(one).0);
        assert!(
            notices.iter().any(|n| n.message
                == "Vulcan joined 'G W1' and 'G W2' into one gable wall at the west end of the room in the roof."),
            "{notices:#?}"
        );
    }

    /// Pieces of one gable that differ in construction or age band are one gable wall: the
    /// largest piece's construction and age band, with the U-value that loses the pieces' heat
    /// when each piece's U-value is known. Only a pitch that differs stops.
    #[test]
    fn gable_pieces_that_differ_are_joined_with_the_largest_pieces_construction() {
        let with = |name: &str, a: P, b: P, field: &str| {
            gable(name, a, b).replace(
                r#"{""geometry_face"""#,
                &format!(r#"{{{field},""geometry_face"""#),
            )
        };
        let west = |first: String, second: String| {
            let mut exposed = heated_roof();
            exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
            exposed.push(first);
            exposed.push(second);
            run(&house(exposed))
        };
        let gable_of = |model: &Value| {
            let room = &model["Zone"]["building_parts"]["Main"]["roof"];
            let side = ["left_gable_wall", "right_gable_wall"]
                .into_iter()
                .find(|k| {
                    model["Zone"]["constructions"][room[k]["construction"].as_str().unwrap()]
                        .get("u_value")
                        .is_some()
                        || room[k].get("age_band").is_some()
                })
                .unwrap();
            (
                room[side].clone(),
                model["Zone"]["constructions"][room[side]["construction"].as_str().unwrap()]
                    .clone(),
            )
        };
        // Both U-values known: 2 m at U 0.2 and 4 m at U 0.3 (the same height), so U 1.6 / 6.
        let (model, errors, notices) = west(
            with("G W1", [0.0, 0.0], [0.0, 2.0], r#"""u_value"":0.2"#),
            with("G W2", [0.0, 2.0], [0.0, 6.0], r#"""u_value"":0.3"#),
        );
        assert!(errors.is_empty(), "{errors:#?}");
        let (_, c) = gable_of(&model);
        let u = c["u_value"].as_f64().unwrap();
        assert!((u - 1.6 / 6.0).abs() < 1e-9, "{u}");
        assert!(
            notices.iter().any(|n| n.message
                == "Vulcan joined 'G W1' and 'G W2' into one gable wall at the west end of the room in the roof. They differ in construction, so the wall takes the construction and age band of 'G W2', the largest piece, with U-value 0.267, which loses the same heat as the pieces."),
            "{notices:#?}"
        );
        // Both pieces' U-values make the wall's: each is stated evidence.
        for piece in ["G W1", "G W2"] {
            assert!(
                notices
                    .iter()
                    .any(|n| n.path.ends_with(&format!("/{piece}/u_value"))),
                "{notices:#?}"
            );
        }
        // The largest piece has a build-up: its U-value counts, but its layers do not go, and
        // no notice says they do.
        let envelope = json!({"schemaVersion": 1, "assemblyId": "calculator:layered", "appliedAt": "2026-11-16T00:00:00Z",
            "assemblySnapshot": {"elementMode": "BuildingElementOpaque", "pitchDegrees": 90, "layers": [
                {"kind": "solid", "materialId": "brick", "thickness_m": 0.2}]},
            "correctedU_W_m2K": 0.5, "uValueWrittenToElement_W_m2K": 0.5,
            "thermalResistanceConstruction_m2K_W": 2.0,
            "arealHeatCapacity_J_m2K": 300_000.0, "arealHeatCapacityWrittenToElement_J_m2K": 300_000.0});
        let built = json!({"u_value": 0.5, "vulcan_assembly_v1": envelope}).to_string();
        let built = built[1..built.len() - 1].replace('"', "\"\"");
        let (model, errors, notices) = west(
            with("G W1", [0.0, 0.0], [0.0, 2.0], r#"""u_value"":0.3"#),
            with("G W2", [0.0, 2.0], [0.0, 6.0], &built),
        );
        assert!(errors.is_empty(), "{errors:#?}");
        let (_, c) = gable_of(&model);
        assert!(
            c.get("layers").is_none() && c.get("u_value").is_some(),
            "{c:#}"
        );
        assert!(
            !notices
                .iter()
                .any(|n| n.message.contains("take their layers")),
            "{notices:#?}"
        );
        // A piece with no known U-value: the largest piece's construction and age band as they are.
        let (model, errors, notices) = west(
            gable("G W1", [0.0, 0.0], [0.0, 2.0]),
            with("G W2", [0.0, 2.0], [0.0, 6.0], r#"""age_band"":""D"""#),
        );
        assert!(errors.is_empty(), "{errors:#?}");
        let (wall, c) = gable_of(&model);
        assert_eq!(wall["age_band"], "D");
        assert!(c.get("u_value").is_none(), "{c:#}");
        assert!(
            notices.iter().any(|n| n.message
                == "Vulcan joined 'G W1' and 'G W2' into one gable wall at the west end of the room in the roof. They differ in age band, so the wall takes the construction and age band of 'G W2', the largest piece."),
            "{notices:#?}"
        );
        // A piece not taken still has its own faults named, once each.
        let (_, errors, _) = west(
            with(
                "G W1",
                [0.0, 0.0],
                [0.0, 2.0],
                r#"""u_value"":0.2,""colour"":""Blue"""#,
            ),
            with(
                "G W2",
                [0.0, 2.0],
                [0.0, 6.0],
                r#"""u_value"":0.3,""colour"":""Green"""#,
            ),
        );
        let mut colours: Vec<&str> = errors
            .iter()
            .map(|e| e.message.as_str())
            .filter(|m| m.contains("has colour"))
            .collect();
        colours.sort_unstable();
        assert_eq!(
            colours,
            [
                "'G W1' has colour \"Blue\". Use Light, Intermediate or Dark.",
                "'G W2' has colour \"Green\". Use Light, Intermediate or Dark."
            ],
            "{errors:#?}"
        );
        // Pieces at different pitches stop.
        let (_, errors, _) = west(
            gable("G W1", [0.0, 0.0], [0.0, 3.0]),
            gable("G W2", [0.0, 3.0], [0.0, 6.0]).replace(",1,90,", ",1,80,"),
        );
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].message, "'G W1' and 'G W2' make the gable wall at the west end of the room in the roof, but they differ in pitch. HEM:EPC takes one wall there. Give these walls the same pitch, or draw these walls as one wall.");
    }

    /// Pieces of one gable of different wall types are one gable wall of the type of most of its
    /// area, with a notice (how to enter such a gable is an open method question).
    #[test]
    fn gable_pieces_of_different_wall_types_take_the_type_of_most_of_the_wall() {
        let mut exposed = heated_roof();
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        exposed.push(gable("G W1", [0.0, 0.0], [0.0, 2.0]));
        exposed.push(
            gable("G W2", [0.0, 2.0], [0.0, 6.0])
                .replace("BuildingElementOpaque", "BuildingElementPartyWall"),
        );
        let (room, errors, notices) = roof_room(exposed);
        assert!(errors.is_empty(), "{errors:#?}");
        let types = ["left_gable_wall", "right_gable_wall"].map(|k| room[k]["wall_type"].clone());
        assert!(types.contains(&json!("party")), "{room:#}");
        assert!(
            notices.iter().any(|n| n.message
                == "Vulcan joined 'G W1' and 'G W2' into one gable wall at the west end of the room in the roof. HEM:EPC takes one wall type there, so Vulcan entered it as a party wall, the type of most of its area."),
            "{notices:#?}"
        );
    }

    /// A knee wall drawn as pieces, in one line or not, is one knee wall of their mean height,
    /// weighted by length.
    #[test]
    fn knee_wall_pieces_are_joined_in_line_or_not() {
        let mut exposed = heated_roof();
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        exposed.push(gable("G W", [0.0, 6.0], [0.0, 0.0]));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let mut one = exposed.clone();
        one.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        let mut stepped = exposed.clone();
        exposed.push(knee("K S1", [0.0, 0.0], [5.0, 0.0], false));
        exposed.push(knee("K S2", [5.0, 0.0], [8.0, 0.0], false));
        let (pieces, errors, notices) = roof_room(exposed);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(pieces, roof_room(one).0);
        assert_eq!(pieces["average_knee_wall_height"], 1.1);
        assert!(
            notices.iter().any(|n| n.message
                == "Vulcan joined 'K S1' and 'K S2' into one knee wall on the south side of the room in the roof."),
            "{notices:#?}"
        );
        // Pieces of different heights: the side's height is length-weighted, (5 × 1.1 + 3 × 1.5)
        // / 8 = 1.25, and the room's the mean of its sides, (1.25 + 1.1) / 2.
        let mut weighted = stepped.clone();
        weighted.push(knee("K S1", [0.0, 0.0], [5.0, 0.0], false));
        weighted.push(knee("K S2", [5.0, 0.0], [8.0, 0.0], false).replacen(",1.1,", ",1.5,", 1));
        let (room, errors, _) = roof_room(weighted);
        assert!(errors.is_empty(), "{errors:#?}");
        let h = room["average_knee_wall_height"].as_f64().unwrap();
        assert!((h - 1.175).abs() < 1e-12, "{h}");
        // One knee wall a side takes its own height exactly.
        let mut single = stepped.clone();
        single.push(knee("K S", [0.0, 0.0], [1.9, 0.0], false).replacen(",1.1,", ",0.55,", 1));
        let (room, errors, _) = roof_room(single);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(room["average_knee_wall_height"], json!((0.55 + 1.1) / 2.0));
        // Pieces not in one line are one knee wall the same way.
        stepped.push(knee("K S1", [0.0, 0.0], [5.0, 0.0], false));
        stepped.push(knee("K S2", [5.0, 0.5], [8.0, 0.5], false).replacen(",1.1,", ",1.5,", 1));
        let (room, errors, notices) = roof_room(stepped);
        assert!(errors.is_empty(), "{errors:#?}");
        let h = room["average_knee_wall_height"].as_f64().unwrap();
        assert!((h - 1.175).abs() < 1e-12, "{h}");
        assert_eq!(room["width"], 6.0);
        assert!(
            notices.iter().any(|n| n.message
                == "Vulcan joined 'K S1' and 'K S2' into one knee wall on the south side of the room in the roof. They are not in one line, so the wall takes their mean height, weighted by length. If one is a dormer's wall, delete the dormer's walls and roof, then add the dormer with the Dormer shape."),
            "{notices:#?}"
        );
    }

    /// The room's walls are measured square to its ridge as drawn, not to the storey's minimum
    /// rectangle, which HEMIE's slope orientation comes from: on a plan whose rectangle is turned
    /// 45° from the ridge (party walls that meet at a corner), the gables stay gables.
    #[test]
    fn a_room_on_a_plan_turned_from_its_ridge_keeps_its_gables() {
        let ring = [[0.0, 0.0], [0.0, 8.0], [3.0, 11.0], [12.0, 2.0]];
        let mut exposed = box_walls(&ring, &[0, 1]);
        exposed.extend([
            plane(
                "Roof W",
                2,
                &[[0.5, 1.0], [2.0, 1.0], [2.0, 7.0], [0.5, 7.0]],
                40.0,
                270.0,
                false,
            ),
            plane(
                "Roof E",
                2,
                &[[2.0, 1.0], [3.5, 1.0], [3.5, 7.0], [2.0, 7.0]],
                40.0,
                90.0,
                false,
            ),
            knee("K W", [0.5, 7.0], [0.5, 1.0], false),
            knee("K E", [3.5, 1.0], [3.5, 7.0], false),
            gable("G S", [0.5, 1.0], [3.5, 1.0]),
            gable("G N", [3.5, 7.0], [0.5, 7.0]),
            plane(
                "Loft",
                2,
                &[
                    [0.0, 0.0],
                    [0.0, 1.0],
                    [3.5, 1.0],
                    [3.5, 7.0],
                    [0.0, 7.0],
                    [0.0, 8.0],
                    [3.0, 11.0],
                    [12.0, 2.0],
                ],
                40.0,
                90.0,
                true,
            ),
        ]);
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&ring)));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(room["roof_type"], "Room In Roof", "{room:#}");
        assert!(room["left_gable_wall"].is_object(), "{room:#}");
        assert!(room["right_gable_wall"].is_object(), "{room:#}");
        assert!(
            (room["width"].as_f64().unwrap() - 3.0).abs() < 1e-6,
            "{room:#}"
        );
        assert!(
            (room["length"].as_f64().unwrap() - 6.0).abs() < 1e-6,
            "{room:#}"
        );
    }

    /// An end of the ridge with no gable drawn takes the storey wall under it: its wall type and
    /// construction, not its windows. With no gable at either end, the room's height is the top
    /// of its heated slopes.
    #[test]
    fn an_end_with_no_gable_takes_the_storey_wall_under_it() {
        let mut exposed = heated_roof();
        exposed.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let mut drawn = exposed.clone();
        drawn.push(gable("G W", [0.0, 6.0], [0.0, 0.0]));
        let (room, errors, notices) = roof_room(exposed);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(room, roof_room(drawn).0);
        assert!(
            notices.iter().any(|n| n.message
                == "The room in the roof has no gable wall at the west end, so Vulcan entered 'W13', the wall under it, as that wall. If the gable is different, draw the gable."),
            "{notices:#?}"
        );
        // The same house on a plan turned to a bearing and rounded to the centimetre, as the
        // address estimate draws it: the end wall, a little off square to the ridge, still
        // stands in.
        let turned = |rows: Vec<String>| -> Vec<String> {
            let (c, s) = (25f64.to_radians().cos(), 25f64.to_radians().sin());
            let r = |v: f64| (v * 100.0).round() / 100.0;
            rows.into_iter()
                .map(|row| {
                    let mut parts: Vec<String> = row.split('"').map(str::to_string).collect();
                    for part in parts.iter_mut().skip(1).step_by(2) {
                        // Only a coordinates cell; the extra_json cell's quotes split it too.
                        if part.is_empty()
                            || !part
                                .chars()
                                .all(|c| c.is_ascii_digit() || ",.|-".contains(c))
                        {
                            continue;
                        }
                        *part = part
                            .split('|')
                            .map(|p| {
                                let v: Vec<f64> = p
                                    .split(',')
                                    .map(|x| crate::builder::parse_finite(x).unwrap())
                                    .collect();
                                format!(
                                    "{},{},{}",
                                    r(v[0] * c - v[1] * s),
                                    r(v[0] * s + v[1] * c),
                                    v[2]
                                )
                            })
                            .collect::<Vec<_>>()
                            .join("|");
                    }
                    parts.join("\"")
                })
                .collect()
        };
        let mut exposed = turned(box_walls(&BOX, &[0, 1]));
        let mut room = heated_roof();
        room.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        room.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        room.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        exposed.extend(turned(room).into_iter().map(|row| {
            // The slopes face 25° further round anticlockwise.
            row.replace(",40,1,1,180,", ",40,1,1,155,")
                .replace(",40,1,1,0,", ",40,1,1,335,")
        }));
        let ground_turned = turned(vec![ground(&BOX)]).remove(0);
        let (_, errors, notices) = run(&csv(SETTINGS, &exposed, &ground_turned).replace(
            "\"3.5,0,0|4.5,0,0\"",
            &turned(vec!["\"3.5,0,0|4.5,0,0\"".into()]).remove(0),
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(
            notices.iter().any(|n| n
                .message
                .starts_with("The room in the roof has no gable wall at the ")
                && n.message
                    .ends_with(", so Vulcan entered 'W13', the wall under it, as that wall. If the gable is different, draw the gable.")),
            "{notices:#?}"
        );
        // No gable at either end (a roof part's knee walls make the room): the slopes rise
        // 3 m × tan 40° from the knee walls' base.
        let mut exposed = heated_roof();
        exposed.push(knee("K S", [0.0, 0.0], [8.0, 0.0], true));
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], true));
        let (room, errors, notices) = roof_room(exposed);
        assert!(errors.is_empty(), "{errors:#?}");
        let h = room["maximum_ceiling_height"].as_f64().unwrap();
        assert!((h - 3.0 * 40f64.to_radians().tan()).abs() < 1e-9, "{h}");
        let ends: Vec<_> = notices
            .iter()
            .filter(|n| n.message.contains("no gable wall"))
            .collect();
        assert_eq!(ends.len(), 2, "{notices:#?}");
        for k in ["left_gable_wall", "right_gable_wall"] {
            assert_eq!(room[k]["wall_type"], "external", "{room:#}");
            assert_eq!(room[k]["windows"], json!([]), "{room:#}");
        }
    }

    /// A storey wall stands in for a missing gable only where it closes the room's end: not a
    /// wall the room stops short of, nor an L storey's wall beside the room.
    #[test]
    fn a_storey_wall_not_under_the_rooms_end_does_not_stand_in() {
        let stop = "The room in the roof has no gable wall at the west end, and no storey wall under that end. Draw the gable there: an outside wall, a wall to an unheated space, or a party wall where the area past the gable is heated.";
        let stops =
            |errors: &[ValidationError], message: &str| errors.iter().any(|e| e.message == message);
        // A room 2 m short of the west storey wall.
        let mut exposed = heated_roof();
        exposed.push(knee("K S", [2.0, 0.0], [8.0, 0.0], false));
        exposed.push(knee("K N", [8.0, 6.0], [2.0, 6.0], false));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let (_, errors, _) = roof_room(exposed);
        assert!(stops(&errors, stop), "{errors:#?}");
        // An L storey: the wing's wall meets the room's east end, but beside the room.
        let l: [P; 6] = [
            [0.0, 0.0],
            [10.0, 0.0],
            [10.0, 6.0],
            [8.0, 6.0],
            [8.0, 9.0],
            [0.0, 9.0],
        ];
        let mut exposed = box_walls(&l, &[0, 1]);
        exposed.extend(heated_roof());
        exposed.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        exposed.push(gable("G W", [0.0, 6.0], [0.0, 0.0]));
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&l)));
        assert!(stops(&errors, &stop.replace("west", "east")), "{errors:#?}");
    }

    /// A step in a knee wall crosses the ridge inside the room: at an end with no gable it is
    /// not taken as the gable.
    #[test]
    fn a_step_in_a_knee_wall_is_not_a_gable() {
        let mut exposed = heated_roof();
        exposed.push(knee("K S1", [0.0, 0.0], [3.0, 0.0], false));
        exposed.push(knee("Step", [3.0, 0.0], [3.0, 0.5], false));
        exposed.push(knee("K S2", [3.0, 0.5], [8.0, 0.5], false));
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let (_, errors, _) = roof_room(exposed.clone());
        assert!(
            errors.iter().any(|e| e.message
                == "'Step' runs across the room in the roof, not at its end, and the room has no gable wall at the west end. Draw the gable at that end."),
            "{errors:#?}"
        );
        // With a gable at that end, the step is not joined into it.
        let mut gabled = exposed;
        gabled.push(gable("G W", [0.0, 6.0], [0.0, 0.0]));
        let (room, errors, notices) = roof_room(gabled.clone());
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(
            notices.iter().any(|n| n.message
                == "'Step' runs across the room in the roof, not at its end. HEM:EPC has no wall there, so Vulcan leaves it out of the room's walls."),
            "{notices:#?}"
        );
        assert!(
            !notices
                .iter()
                .any(|n| n.message.contains("joined 'G W'") || n.message.contains("'Step' and")),
            "{notices:#?}"
        );
        let gabled_again = gabled.clone();
        let plain: Vec<String> = gabled
            .into_iter()
            .filter(|r| !r.starts_with("Step,"))
            .collect();
        let (without, _, _) = roof_room(plain);
        assert_eq!(
            room["left_gable_wall"], without["left_gable_wall"],
            "{room:#}"
        );
        // A window in the step stops, naming the fix.
        let mut lit = gabled_again.clone();
        lit.push(r#"Lit,Z,BuildingElementTransparent,0.2,90,0.3,0.6,180,0,FALSE,FALSE,Step,"3,0.1,2|3,0.4,2","{""window_sections"":[{""window_type"":""closed""}],""frame_material"":""wood or PVC"",""glazing_type"":""single""}""#.into());
        let (_, errors, _) = roof_room(lit);
        let named: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
        assert_eq!(named, ["Window 'Lit' is in 'Step', a step in a knee wall, which HEM:EPC leaves out of the room in the roof. Move the window to a knee wall or a gable."]);
        // A gable piece set back from the end is still part of the gable.
        let mut set_back = heated_roof();
        set_back.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        set_back.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        set_back.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        set_back.push(gable("G W1", [0.0, 0.0], [0.0, 3.0]));
        set_back.push(gable("G W2", [0.3, 3.0], [0.3, 6.0]));
        let (_, errors, notices) = roof_room(set_back);
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(
            notices.iter().any(|n| n.message
                == "Vulcan joined 'G W1' and 'G W2' into one gable wall at the west end of the room in the roof."),
            "{notices:#?}"
        );
        assert!(
            !notices
                .iter()
                .any(|n| n.message.contains("has no wall there")),
            "{notices:#?}"
        );
    }

    #[test]
    fn a_wall_with_no_height_stops_and_is_named_once() {
        // W01 runs along the main part and the extension: two outline edges, one error.
        let l: [P; 6] = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 9.0],
            [5.0, 9.0],
            [5.0, 6.0],
            [0.0, 6.0],
        ];
        let mut exposed = box_walls(&l, &[0]);
        exposed[1] = exposed[1].replace(",90,1,2.8,", ",90,1,,");
        exposed.extend(box_walls(&BOX, &[1]));
        exposed.extend(gable_roof());
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&l)));
        let w01: Vec<_> = errors
            .iter()
            .filter(|e| e.path.ends_with("/W01/height"))
            .collect();
        assert_eq!(w01.len(), 1, "{errors:#?}");
        assert!(w01[0].message.contains("has no height"));
        // The conversion goes on, naming the extension's missing roof in the same pass.
        assert!(errors
            .iter()
            .any(|e| e.message.contains("'Extension 1' has no roof")));
    }

    #[test]
    fn a_party_wall_with_no_cavity_type_takes_hemies_age_band_default() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.retain(|w| !w.starts_with("W01,"));
        exposed.push(
            "PW,Z,BuildingElementPartyWall,1,90,1,2.8,0,0,FALSE,FALSE,,\"8,0,0|8,6,0\",".into(),
        );
        exposed.extend(gable_roof());
        let (model, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            model["Zone"]["constructions"]["party_wall"],
            json!({"construction_type": "party_wall"})
        );
        assert!(notices.iter().any(|n| n
            .message
            .contains("HEM:EPC takes it from the age band: 'PW'")));
    }

    #[test]
    fn an_extension_takes_its_own_ground_floor_or_exposed_floor() {
        // The L-shaped ground floor's drawn ground covers only the box under the upper storey.
        let l: [P; 6] = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 9.0],
            [5.0, 9.0],
            [5.0, 6.0],
            [0.0, 6.0],
        ];
        let mut exposed = box_walls(&l, &[0]);
        exposed.extend(box_walls(&BOX, &[1]));
        exposed.extend(gable_roof());
        let extension: [P; 4] = [[5.0, 6.0], [8.0, 6.0], [8.0, 9.0], [5.0, 9.0]];
        exposed.push(plane("Flat", 1, &extension, 0.0, 0.0, false));
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(errors[0]
            .message
            .contains("'Extension 1' has no ground floor drawn"));
        // A floor over outside air under the extension is its exposed floor.
        exposed.push(plane("Over air", 0, &extension, 180.0, 0.0, false));
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = &model["Zone"]["building_parts"];
        assert_eq!(
            parts["Over air"]["floor"]["floor_type"],
            "not next to ground (external)"
        );
        assert_eq!(
            parts["Main"]["floor"]["floor_type"],
            "slab no edge insulation"
        );
        // The floor zone sits only between storeys: the house's ground storey runs to the floor
        // above, the one-storey extension's to its flat roof.
        let ceiling = |part: &str| {
            parts[part]["storeys"][0]["ceiling_height"]
                .as_f64()
                .unwrap()
        };
        assert_eq!(ceiling("Main"), 2.55);
        assert_eq!(ceiling("Over air"), 2.8);
    }

    /// Messages name floors as the floor picker does (`storeySemantics.ts`), not by canvas index.
    #[test]
    fn floor_labels_follow_the_floor_picker() {
        assert_eq!(floor_label(-1), "F0");
        assert_eq!(floor_label(0), "F1");
        assert_eq!(floor_label(2), "F3");
    }

    /// A flat drawn on its own floor that is shaped as a room in the roof (knee walls, gables,
    /// heated slopes) has no storey under it: it is entered as a storey, and a notice says so.
    #[test]
    fn a_room_in_the_roof_with_no_storey_under_it_is_a_storey_with_a_notice() {
        let mut exposed = heated_roof();
        exposed.push(knee("K S", [0.0, 0.0], [8.0, 0.0], false));
        exposed.push(knee("K N", [8.0, 6.0], [0.0, 6.0], false));
        exposed.push(gable("G W", [0.0, 6.0], [0.0, 0.0]));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let (model, _, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(
            notices.iter().any(|n| n.message
                == "F3 has heated roof slopes like a room in the roof, but no storey is drawn under it. Vulcan enters F3 as a storey, not as a room in the roof."),
            "{notices:#?}"
        );
        assert_ne!(
            model["Zone"]["building_parts"]["Main"]["roof"]["roof_type"],
            "Room In Roof"
        );
    }

    /// Walls under F0: HEM:EPC takes no floor under F0.
    #[test]
    fn walls_under_f0_stop_naming_them() {
        let (_, errors, _) = run(&csv(SETTINGS, &box_walls(&BOX, &[-2]), &ground(&BOX)));
        assert!(
            errors.iter().any(|e| e.message
                == "Walls 'W-20', 'W-21', 'W-22', 'W-23' are on F-1, under F0. HEM:EPC takes no floor under F0. Move the walls up to F0 or above."),
            "{errors:#?}"
        );
    }

    /// A flat drawn on its own floor (F3), with nothing drawn below: its storeys start there. The
    /// dwelling's height comes from the storey of dwelling, not from the canvas floor.
    #[test]
    fn a_flat_drawn_on_its_own_floor_starts_its_storeys_there() {
        let exposed = [
            box_walls(&BOX, &[2]),
            vec![
                "Front,Z,BuildingElementOpaque,2,90,1,2,0,0,FALSE,TRUE,W20,\"3.5,0,2|4.5,0,2\",\"{\"\"is_front_door\"\":true}\"".into(),
            ],
        ]
        .concat();
        let party = |name: &str, pitch: u32| {
            format!("{name},Z,BuildingElementAdjacentConditionedSpace,48,{pitch},,,,,\"0,0,2|8,0,2|8,6,2|0,6,2\",")
        };
        let text = format!(
            "Metadata,,\n{SETTINGS}\nGeneral_storey_of_dwelling,3\n\nZone,,\nName,Type\nZ,Zone\n\nExposed Elements\n{HEADER}\n{}\n\nNon-Exposed Elements\nName,Zone,Type,area,pitch,width,height,base_height,parent_element,coords,extra_json\n{}\n{}\n",
            exposed.join("\n"),
            party("Party floor", 180),
            party("Party ceiling", 0),
        );
        let (_, errors, _) = run(&text);
        assert!(
            !errors.iter().any(|e| e.code == "E_EPC_HEMIE_STOREYS"),
            "{errors:#?}"
        );
        let parts = run_parts(&text);
        assert_eq!(parts.len(), 1, "{parts:#?}");
    }

    #[test]
    fn an_upper_floor_touching_the_floor_below_at_a_corner_only_stops() {
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend(box_walls(&[[0.0, 0.0], [3.0, 1.0], [2.0, 3.0]], &[1]));
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0].message.contains("has no walls on F1"),
            "{}",
            errors[0].message
        );
    }

    #[test]
    fn the_front_door_sets_the_reference_part_and_its_first_wall() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(gable_roof());
        exposed.push(door("Back", "W01", [8.0, 2.5], [8.0, 3.5]));
        let text = csv(SETTINGS, &exposed, &ground(&BOX));
        let (_, errors, _) = run(&text);
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(errors[0]
            .message
            .contains("doors 'Back', 'Front', and none is marked as the front door"));
        let marked = text.replace(
            &door("Back", "W01", [8.0, 2.5], [8.0, 3.5]),
            &(door("Back", "W01", [8.0, 2.5], [8.0, 3.5]) + FRONT_DOOR),
        );
        let (model, errors, _) = run(&marked);
        assert!(errors.is_empty(), "{errors:#?}");
        let zone = &model["Zone"];
        assert_eq!(
            zone["building_parts"]["Main"]["storeys"][0]["floorplan"],
            "LINEARRING (8 0, 8 6, 0 6, 0 0, 8 0)"
        );
        assert_eq!(zone["reference_orientation"], 90.0);
        let both = marked.replace(
            &door("Front", "W00", [3.5, 0.0], [4.5, 0.0]),
            &(door("Front", "W00", [3.5, 0.0], [4.5, 0.0]) + FRONT_DOOR),
        );
        let (_, errors, _) = run(&both);
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(errors[0]
            .message
            .contains("Doors 'Back', 'Front' are each marked as the front door"));
    }

    const NO_DOOR: &str = "E_EPC_HEMIE_NO_FRONT_DOOR";

    /// `csv`'s model with no door.
    fn no_door(settings: &str, exposed: &[String], extra: &str) -> String {
        let front = door("Front", "W00", [3.5, 0.0], [4.5, 0.0]);
        csv(settings, exposed, extra).replace(&format!("{front}\n"), "")
    }

    fn beside(corridor: &str) -> String {
        format!("{SETTINGS}\nHEMIE_heat_loss_corridor,{corridor}")
    }

    fn built_as(
        build_type: &str,
        text: &str,
    ) -> (Value, Vec<ValidationError>, Vec<SchemaOmission>) {
        let mut model = full_input();
        model["General"]["build_type"] = json!(build_type);
        run_on(text, model)
    }

    fn one_storey_flat(settings: &str) -> String {
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.push(plane("Roof", 1, &BOX, 0.0, 0.0, false));
        no_door(settings, &exposed, &ground(&BOX))
    }

    #[test]
    fn a_flat_beside_a_heated_corridor_needs_no_front_door() {
        let text = one_storey_flat(&beside("heated_corridor"));
        for build_type in ["flat", "maisonette"] {
            let (model, errors, notices) = built_as(build_type, &text);
            assert!(errors.is_empty(), "{errors:#?}");
            assert_eq!(
                model["ExternalConditions"]["shading_segments"]["model_type"],
                "hemie"
            );
            // With no front door no side has a name.
            for notice in &notices {
                let words = notice.message.to_lowercase();
                assert!(
                    !words.contains("front") && !words.contains("sides"),
                    "{words}"
                );
            }
        }
        // A band states neither: the row is as blank.
        let kept = beside("heated_corridor") + "\nHEMIE_distant_shading,\"{}\"";
        let (_, errors, _) = built_as("flat", &one_storey_flat(&kept));
        assert!(errors.is_empty(), "{errors:#?}");
    }

    #[test]
    fn every_other_home_with_no_door_still_stops() {
        let stops = |build_type: &str, settings: String| {
            let (_, errors, _) = built_as(build_type, &one_storey_flat(&settings));
            assert!(
                errors.iter().any(|e| e.code == NO_DOOR
                    && e.message == "The model has no door. Draw the front door."),
                "{build_type} {settings}: {errors:#?}"
            );
        };
        stops("detached", beside("heated_corridor"));
        for corridor in ["unheated_corridor", "no_corridor"] {
            stops("flat", beside(corridor));
        }
        stops("detached", SETTINGS.to_string());
        // A band stated for a side: the sides are named from the front door.
        for stated in [
            r#""{""shading_segment_reference_orientation"":{""shading_fraction"":""Light""}}""#,
            r#""{""reference_segment_reference_orientation_plus_180"":{""roof_shading"":true}}""#,
        ] {
            for settings in [beside("heated_corridor"), SETTINGS.to_string()] {
                stops(
                    "flat",
                    format!("{settings}\nHEMIE_distant_shading,{stated}"),
                );
            }
        }
    }

    /// A flat that does not state its corridor is told of both ways out, and each one works.
    #[test]
    fn a_flat_with_no_door_and_no_corridor_stated_is_told_of_the_corridor() {
        for build_type in ["flat", "maisonette"] {
            let errors = |text: &str| built_as(build_type, text).1;
            let found = errors(&one_storey_flat(SETTINGS));
            let found: Vec<_> = (found.iter())
                .map(|e| (e.code.as_str(), e.message.as_str()))
                .collect();
            assert_eq!(found, [(NO_DOOR, "The model has no door. Draw the front door, or set Heat loss corridor to Heated corridor in Global Settings > Property if the door opens to one.")]);
            let mut exposed = box_walls(&BOX, &[0]);
            exposed.push(plane("Roof", 1, &BOX, 0.0, 0.0, false));
            for fixed in [
                csv(SETTINGS, &exposed, &ground(&BOX)),
                one_storey_flat(&beside("heated_corridor")),
            ] {
                let errors = errors(&fixed);
                assert!(errors.is_empty(), "{errors:#?}");
            }
        }
    }

    #[test]
    fn a_flat_with_a_door_is_as_it_was_whatever_the_corridor() {
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.push(plane("Roof", 1, &BOX, 0.0, 0.0, false));
        let convert = |corridor| {
            let (model, errors, _) =
                built_as("flat", &csv(&beside(corridor), &exposed, &ground(&BOX)));
            assert!(errors.is_empty(), "{errors:#?}");
            model
        };
        let (heated, unheated) = (convert("heated_corridor"), convert("unheated_corridor"));
        assert_eq!(heated["Zone"], unheated["Zone"]);
        assert_eq!(heated["Zone"]["reference_orientation"], 180.0);
    }

    /// The four shading sides of a flat with no front door are its plan's own: the sides turn from
    /// a wall that runs the way most of the outside wall does, not from a splayed corner, though
    /// that corner is furthest west, nor from longer party walls.
    #[test]
    fn a_flat_with_no_door_takes_the_sides_of_its_plan() {
        let north = "Context Shading\nName,Type,shading_type,start_angle,end_angle,distance,height\nB,ContextShading,obstacle,330,360,6,14\nB2,ContextShading,obstacle,0,30,6,14";
        let splayed = [[1.0, 0.0], [10.0, 0.0], [10.0, 6.0], [0.0, 6.0], [0.0, 1.0]];
        let splayed = (box_walls(&splayed, &[0]), splayed.to_vec());
        // 4 m outside walls to the south and north, 8.5 m party walls at 45° between them.
        let leant = [[0.0, 0.0], [4.0, 0.0], [10.0, 6.0], [6.0, 6.0]];
        let mut walls = box_walls(&leant, &[0]);
        for i in [1, 3] {
            walls[i] = walls[i].replace("BuildingElementOpaque", "BuildingElementPartyWall");
        }
        for (mut walls, ring) in [splayed, (walls, leant.to_vec())] {
            walls.push(plane("Roof", 1, &ring, 0.0, 0.0, false));
            let extra = format!("{}\n\n{north}", ground(&ring));
            let text = no_door(&beside("heated_corridor"), &walls, &extra);
            let (model, errors, _) = built_as("flat", &text);
            assert!(errors.is_empty(), "{errors:#?}");
            let reference = model["Zone"]["reference_orientation"].as_f64().unwrap();
            assert_eq!(reference % 90.0, 0.0, "{reference}");
            // The building shades the north side only.
            let segments =
                &model["ExternalConditions"]["shading_segments"]["DwellingShadingSegments"];
            let bands: Vec<&str> = (segments.as_object().unwrap().values())
                .map(|side| side["shading_fraction"].as_str().unwrap())
                .collect();
            let to_north = (((360.0 - reference) / 90.0) as usize) % 4;
            for (side, band) in bands.iter().enumerate() {
                assert_eq!(*band != "Very light", side == to_north, "{bands:?}");
            }
        }
    }

    /// The first wall of a flat with no front door is found by place, never by the file's order:
    /// a plan with a slanted side, one with a splayed corner, two parts alike in storeys and area,
    /// and a drawn object, whose sides turn with that wall.
    #[test]
    fn the_order_of_the_walls_does_not_change_a_flat_with_no_door() {
        let slanted = [[0.0, 0.0], [8.0, 0.5], [7.0, 6.0], [0.0, 6.0]];
        let shading = "Context Shading\nName,Type,shading_type,start_angle,end_angle,distance,height\nTree,ContextShading,obstacle,30,80,5,9";
        let one_part = |ring: &[P]| {
            (
                box_walls(ring, &[0]),
                vec![plane("Roof", 1, ring, 0.0, 0.0, false)],
                format!("{}\n\n{shading}", ground(ring)),
            )
        };
        // Turned 20°, to the centimetre, with a splayed corner furthest west.
        let splayed = [
            [0.94, 0.34],
            [9.4, 3.42],
            [7.34, 9.06],
            [-2.05, 5.64],
            [-0.34, 0.94],
        ];
        // A party ceiling over one half and a flat roof over the other: two parts of 24 m².
        let west = [[0.0, 0.0], [4.0, 0.0], [4.0, 6.0], [0.0, 6.0]];
        let east = [[4.0, 0.0], [8.0, 0.0], [8.0, 6.0], [4.0, 6.0]];
        let two_parts = (
            box_walls(&BOX, &[0]),
            vec![plane("Roof", 1, &east, 0.0, 0.0, false)],
            format!(
                "{}\n\nNon-Exposed Elements\nName,Zone,Type,area,pitch,width,height,base_height,parent_element,coords,extra_json\nCeiling,Z,BuildingElementAdjacentConditionedSpace,24,0,,,,,\"{}\",\"{{\"\"_vulcan_ui_party_element\"\":true}}\"",
                ground(&BOX),
                west.map(|p| format!("{},{},1", p[0], p[1])).join("|")
            ),
        );
        for (parts, (walls, roofs, extra)) in [
            (1, one_part(&slanted)),
            (1, one_part(&splayed)),
            (2, two_parts),
        ] {
            let convert = |walls: &[String]| {
                let text = no_door(
                    &beside("heated_corridor"),
                    &[walls, &roofs].concat(),
                    &extra,
                );
                let (model, errors, _) = built_as("flat", &text);
                assert!(errors.is_empty(), "{errors:#?}");
                (model["Zone"].clone(), model["ExternalConditions"].clone())
            };
            let first = convert(&walls);
            assert_eq!(first.0["building_parts"].as_object().unwrap().len(), parts);
            let mut turned = walls.clone();
            for _ in 0..walls.len() {
                turned.rotate_left(1);
                assert_eq!(convert(&turned), first);
                let back: Vec<String> = turned.iter().rev().cloned().collect();
                assert_eq!(convert(&back), first);
            }
        }
    }

    #[test]
    fn a_door_with_a_u_value_says_whether_it_is_insulated() {
        let front = door("Front", "W00", [3.5, 0.0], [4.5, 0.0]);
        let text = house(gable_roof()).replace(
            &front,
            &(front.clone() + r#""{""u_value"":1.2,""is_insulated"":true}""#),
        );
        let (model, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        let door = model["Zone"]["constructions"]
            .as_object()
            .unwrap()
            .values()
            .find(|c| c["construction_type"] == "external_door")
            .unwrap();
        assert_eq!(
            (&door["u_value"], &door["is_insulated"]),
            (&json!(1.2), &json!(true))
        );
        // Without a U-value it is treated as uninsulated: the age band gives its U-value.
        let (model, errors, notices) = run(&text.replace(r#"""u_value"":1.2,"#, ""));
        assert!(errors.is_empty(), "{errors:#?}");
        let door = model["Zone"]["constructions"]
            .as_object()
            .unwrap()
            .values()
            .find(|c| c["construction_type"] == "external_door")
            .unwrap();
        assert!(
            door.get("u_value").is_none() && door.get("is_insulated").is_none(),
            "{door}"
        );
        assert!(notices.iter().any(|n| n.message.contains(
            "'Front' is marked insulated but states no U-value, so it takes the age-band U-value"
        )));
    }

    #[test]
    fn roof_planes_that_differ_in_age_band_or_construction_stop() {
        let mut roof = gable_roof();
        roof[0] += r#""{""age_band"":""K""}""#;
        let (_, errors, _) = run(&house(roof.clone()));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(errors[0]
            .message
            .contains("HEM:EPC gives 'Roof S', 'Roof N' one age band"));
        roof[1] += r#""{""age_band"":""K"",""insulation_location"":""rafters""}""#;
        let (_, errors, _) = run(&house(roof.clone()));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(errors[0].message.contains("one insulation location"));
        roof[0] = roof[0].replace(
            r#""age_band"":""K""}"#,
            r#""age_band"":""K"",""insulation_location"":""rafters""}"#,
        );
        let (model, errors, _) = run(&house(roof));
        assert!(errors.is_empty(), "{errors:#?}");
        let main_roof = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(main_roof["age_band"], "K");
        let key = main_roof["construction"].as_str().unwrap();
        assert_eq!(
            model["Zone"]["constructions"][key]["insulation_location"],
            "rafters"
        );
    }

    #[test]
    fn a_roof_rooms_slopes_and_walls_take_their_own_age_band() {
        let mut exposed: Vec<String> = heated_roof()
            .into_iter()
            .map(|p| p + r#""{""age_band"":""K""}""#)
            .collect();
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]).replace(
            r#""{""geometry_face"#,
            r#""{""age_band"":""J"",""geometry_face"#,
        ));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let (model, errors, _) = run(&house(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(room["age_band"], "K");
        let bands: Vec<&Value> = ["left_gable_wall", "right_gable_wall"]
            .iter()
            .filter_map(|side| room[side].get("age_band"))
            .collect();
        assert_eq!(bands, [&json!("J")]);
    }

    #[test]
    fn with_no_air_test_the_leakage_is_estimated_and_desnz_defaults_are_reported() {
        let mut model = full_input();
        model["InfiltrationVentilation"]
            .as_object_mut()
            .unwrap()
            .remove("ventilation_zone_base_height");
        // The model counts the ground storey as 1; the existing-building input counts it as 0.
        model["General"]["storey_of_dwelling"] = json!(1);
        // With an air test, the base storey stands for the base height.
        let (tested, errors, notices) = run_on(&house(gable_roof()), model.clone());
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(tested["Zone"]["ventilation_zone_base_height"], 0.0);
        assert!(tested["InfiltrationVentilation"]
            .get("shield_class")
            .is_none());
        // Noise nuisance shows "No (default)" on its field; the shield class is reported, as a default its
        // field shows ("from the terrain"), which the editor does not list again.
        assert!(notices.iter().any(|n| n.path.ends_with("shield_class")
            && n.code == crate::target_mappings::TARGET_DEFAULT_SHOWN));
        assert!(!notices.iter().any(|n| n.path.ends_with("noise_nuisance")));
        // No air test: HEMIE estimates the leakage from the assessor's open fireplaces;
        // without them, one error names the row.
        model["InfiltrationVentilation"]["Leaks"] = json!({"env_area": 200});
        let (_, errors, _) = run_on(&house(gable_roof()), model.clone());
        assert!(
            errors.len() == 1 && errors[0].path == format!("/Metadata/{OPEN_FIREPLACES}"),
            "{errors:#?}"
        );
        let with_fireplace = house(gable_roof()).replace(
            "HEMIE_age_band,I",
            &format!("HEMIE_age_band,I\n{OPEN_FIREPLACES},1"),
        );
        let (estimated, errors, notices) = run_on(&with_fireplace, model);
        assert!(errors.is_empty(), "{errors:#?}");
        let leaks = &estimated["InfiltrationVentilation"]["Leaks"];
        assert_eq!(
            leaks["infiltration_properties"],
            json!({"number_of_open_fireplaces": 1})
        );
        assert!(leaks.get("test_result").is_none() && leaks["ventilation_zone_height"].is_number());
        // Air tightness says it is estimated, with the estimate inputs: no notice repeats it.
        assert!(!notices
            .iter()
            .any(|n| n.message.starts_with("Airtightness:")));
    }

    #[test]
    fn with_no_air_test_double_glazing_and_a_flat_ask_for_their_estimate_inputs() {
        let mut model = full_input();
        model["InfiltrationVentilation"]["Leaks"] = json!({"env_area": 200});
        model["General"]["build_type"] = json!("flat");
        let csv = house(gable_roof()).replace(
            "HEMIE_age_band,I",
            &format!("HEMIE_age_band,I\n{OPEN_FIREPLACES},0"),
        );
        let paths = |errors: &[ValidationError]| {
            errors
                .iter()
                .filter(|e| e.code == "E_EPC_HEMIE_AIR_TEST")
                .map(|e| e.path.clone())
                .collect::<Vec<_>>()
        };
        let (_, errors, _) = run_on(&csv, model.clone());
        assert_eq!(paths(&errors), [format!("/Metadata/{HEAT_LOSS_CORRIDOR}")]);
        let flat = csv.replace(
            "HEMIE_age_band,I",
            &format!("HEMIE_age_band,I\n{HEAT_LOSS_CORRIDOR},unheated_corridor"),
        );
        let (converted, errors, _) = run_on(&flat, model);
        assert!(paths(&errors).is_empty(), "{errors:#?}");
        assert_eq!(
            converted["InfiltrationVentilation"]["Leaks"]["infiltration_properties"]
                ["heat_loss_corridor"],
            "unheated_corridor"
        );
        // A double-glazed window needs the installation period.
        let mut ctx_model = full_input();
        ctx_model["General"]["build_type"] = json!("detached");
        let rows: Rows = BTreeMap::new();
        let snapshot = ctx_model.clone();
        let mut ctx = Ctx::new(&snapshot, &rows);
        leakage_estimate_inputs(&mut ctx, true, None);
        assert!(ctx
            .errors
            .iter()
            .any(|e| e.path == format!("/Metadata/{DOUBLE_GLAZING_PERIOD}")));
    }

    #[test]
    fn main_glazing_reads_placed_windows_outside_conservatories() {
        let window = |c: &str| json!({"window_sections": [], "construction": c});
        let parts = json!({
            "Main": {
                "walls": [{"wall_type": "external", "windows": [window("w1")]}],
                "roof": {"roof_type": "Room In Roof", "windows_front": [window("w2")]}
            },
            "Cons": {
                "walls": [{"wall_type": "conservatory", "windows": [window("w3")]}],
                "roof": {"roof_type": "Conservatory Pitched", "windows": [window("w4")]}
            }
        });
        let mut found = Vec::new();
        placed_windows(&parts, &mut found);
        let names: Vec<&str> = found
            .iter()
            .map(|w| w["construction"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["w1", "w2"]);
    }

    #[test]
    fn hidden_dwelling_inputs_take_the_footprints_minimum_rectangle_and_lowest_floor() {
        let text = house(gable_roof());
        let rows = crate::parser::CSVParser::new()
            .parse_csv(&text)
            .expect("csv");
        let (existing, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        let mut notices = Vec::new();
        let expected =
            json!({"building_length": 8.0, "building_width": 6.0, "ground_floor_area": 48.0});
        // Existing: from the building parts' first storeys, and HEMIE's storey count; new build:
        // from the drawn ground floor and the floors with walls.
        let mut with_storeys = expected.clone();
        with_storeys["General"] = json!({"storeys_in_dwelling": 2});
        assert_eq!(
            hidden_dwelling_inputs(&existing, &rows, &mut notices),
            Some(with_storeys.clone())
        );
        assert_eq!(
            hidden_dwelling_inputs(&json!({}), &rows, &mut notices),
            Some(with_storeys)
        );
        assert!(notices.is_empty(), "{notices:#?}");
        // A flat over another dwelling has no ground floor: its lowest storey's floors of any
        // type give the footprint (the party floor here, not the floor above).
        let floor = |name: &str, ty: &str, z: f64, x: f64| -> Row {
            [
                ("Name", json!(name)),
                ("Type", json!(ty)),
                ("pitch", json!(180.0)),
                (
                    "coords",
                    json!(format!("0,0,{z}|{x},0,{z}|{x},5,{z}|0,5,{z}")),
                ),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect()
        };
        let flat: Rows = [(
            "Non-Exposed Elements".to_string(),
            vec![
                floor(
                    "Party floor",
                    "BuildingElementAdjacentConditionedSpace",
                    0.0,
                    9.0,
                ),
                floor("Upper floor", "BuildingElementOpaque", 3.0, 4.0),
            ],
        )]
        .into_iter()
        .collect();
        assert_eq!(
            hidden_dwelling_inputs(&json!({}), &flat, &mut notices),
            Some(json!({"building_length": 9.0, "building_width": 5.0, "ground_floor_area": 45.0}))
        );
        // No footprint: a notice says the run keeps the Orchestrator's own values.
        assert_eq!(
            hidden_dwelling_inputs(&json!({}), &Rows::new(), &mut notices),
            None
        );
        assert!(notices.len() == 1 && notices[0].message.contains("1 m by 1 m"));
        assert_eq!(
            linear_ring("LINEARRING (0 0, 2 0, 2 1, 0 0)"),
            Some(vec![[0.0, 0.0], [2.0, 0.0], [2.0, 1.0]])
        );
    }

    #[test]
    fn existing_storeys_are_hemies_distinct_storey_base_heights() {
        let part = |base: Option<f64>, ceilings: &[f64]| {
            let storeys: Vec<Value> = ceilings
                .iter()
                .map(|c| json!({"ceiling_height": c, "floorplan": "LINEARRING (0 0, 4 0, 4 4, 0 4, 0 0)"}))
                .collect();
            let mut p = json!({"storeys": storeys});
            if let Some(base) = base {
                p["base_height"] = json!(base);
            }
            p
        };
        let storeys = |parts: Value| {
            let model = json!({"Zone": {"model_type": "hemie", "ventilation_zone_base_height": 0.0, "building_parts": parts}});
            hidden_dwelling_inputs(&model, &Rows::new(), &mut Vec::new()).unwrap()["General"]
                ["storeys_in_dwelling"]
                .clone()
        };
        // A two-storey house with a one-storey extension at the same base: two storeys; a room
        // in roof is on the roof, not a storey.
        assert_eq!(
            storeys(json!({"Main": part(None, &[2.4, 2.4]), "Ext": part(None, &[2.4])})),
            2
        );
        // A part a few steps down is a storey of its own, as HEMIE counts it.
        assert_eq!(
            storeys(json!({"Main": part(None, &[2.4, 2.4]), "Ext": part(Some(-0.3), &[2.4])})),
            3
        );
    }

    #[test]
    fn wind_sheltering_follows_the_shield_class_or_the_terrain() {
        for (ventilation, level) in [
            (
                json!({"shield_class": "Shielded", "terrain_class": "OpenField"}),
                Some("Sheltered"),
            ),
            (json!({"terrain_class": "Urban"}), Some("Sheltered")),
            (json!({"terrain_class": "Suburban"}), Some("Average")),
            (json!({"terrain_class": "OpenWater"}), Some("Exposed")),
            (json!({}), None),
        ] {
            assert_eq!(wind_sheltering_level(&ventilation), level, "{ventilation}");
        }
        let (model, errors, _) = run(&house(gable_roof()));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(model["Zone"]["wind_sheltering_level"], "Average");
    }

    #[test]
    fn an_uninsulated_slab_does_not_change_a_construction_it_would_share_in_either_order() {
        let row = |band: &str| -> Row {
            [
                ("floor_type", json!("Slab_no_edge_insulation")),
                ("age_band", json!(band)),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect()
        };
        let (d, k) = (row("D"), row("K"));
        let el = |row: &'static Row, name: &'static str| El {
            row,
            name,
            zone: "z",
            ty: "BuildingElementGround",
            pts: Vec::new(),
            level: 0,
        };
        let (d, k): (&'static Row, &'static Row) = (Box::leak(Box::new(d)), Box::leak(Box::new(k)));
        let model = full_input();
        let rows = Rows::new();
        for order in [[("D", d), ("K", k)], [("K", k), ("D", d)]] {
            let mut ctx = Ctx::new(&model, &rows);
            let keys: Vec<(&str, String)> = order
                .into_iter()
                .map(|(name, row)| {
                    let floor = floor(&mut ctx, &el(row, name), 50.0).unwrap();
                    (name, floor["construction"].as_str().unwrap().to_string())
                })
                .collect();
            let thickness: BTreeMap<&str, Value> = keys
                .into_iter()
                .map(|(name, key)| {
                    (
                        name,
                        ctx.constructions.by_name[&key]["insulation_thickness"].clone(),
                    )
                })
                .collect();
            // Read after both: the K floor keeps no stated thickness, so HEMIE's band default
            // applies; the D floor alone takes the assumption.
            assert_eq!(thickness["D"], json!(UNINSULATED_FLOOR_MM));
            assert!(thickness["K"].is_null(), "{thickness:?}");
            assert_eq!(ctx.constructions.by_name.len(), 2);
            assert!(ctx
                .constructions
                .by_name
                .values()
                .any(|c| c.get("insulation_thickness").is_none()));
        }
    }

    #[test]
    fn a_roof_with_no_insulation_takes_the_no_insulation_u_value() {
        let flat_roof = || {
            vec![plane(
                "Roof",
                2,
                &[[0.0, 0.0], [8.0, 0.0], [8.0, 6.0], [0.0, 6.0]],
                0.0,
                0.0,
                false,
            )]
        };
        // The roof's construction (thickness, U-value), for a roof, its band and its fabric default.
        let thickness = |roof: Vec<String>, band: &str, construction: &str, setting: &str| {
            let text = house(roof).replace(
                "HEMIE_age_band,I",
                &format!("HEMIE_age_band,{band}\nHEMIE_construction_{construction},\"{setting}\""),
            );
            let (model, errors, _) = run(&text);
            assert!(errors.is_empty(), "{errors:#?}");
            let key = model["Zone"]["building_parts"]["Main"]["roof"]["construction"]
                .as_str()
                .unwrap()
                .to_string();
            let c = &model["Zone"]["constructions"][key];
            (c["insulation_thickness"].clone(), c["u_value"].clone())
        };
        let none = (Value::Null, Value::Null);
        let table = (Value::Null, json!(NO_INSULATION_ROOF_U));
        let unknown = r#"{""insulation_location"":""unknown""}"#;
        let rafters = r#"{""insulation_location"":""at_rafters""}"#;
        let joists = r#"{""insulation_location"":""at_joists""}"#;
        let above = r#"{""insulation_location"":""above_joists""}"#;
        // HEMIE's default is 0 in bands A to D for a flat roof (cold or warm) and a warm loft.
        assert_eq!(thickness(flat_roof(), "D", "flat_roof", unknown), table);
        assert_eq!(thickness(flat_roof(), "A", "flat_roof", joists), table);
        assert_eq!(thickness(flat_roof(), "D", "flat_roof", above), table);
        assert_eq!(
            thickness(gable_roof(), "D", "unheated_pitched_roof", rafters),
            table
        );
        // No location is HEMIE's "no insulation", with or without a stated 0 (which is not sent).
        assert_eq!(thickness(flat_roof(), "K", "flat_roof", "{}"), table);
        let bare = r#"{""insulation_thickness"":0}"#;
        assert_eq!(thickness(flat_roof(), "K", "flat_roof", bare), table);
        // A stated 0 mm in any band.
        let flat_zero = r#"{""insulation_location"":""unknown"",""insulation_thickness"":0}"#;
        assert_eq!(thickness(flat_roof(), "K", "flat_roof", flat_zero), table);
        // 0 mm at any location goes in as a roof with no location, whose air leakage HEMIE reads as not insulated. The
        // roof type stays the stated location's: it sets a loft's mass distribution (`roof.py`).
        for (roof, construction, kind, locations) in [
            (
                flat_roof(),
                "flat_roof",
                "Flat",
                [
                    ("unknown", "Unknown"),
                    ("at_joists", "Cold"),
                    ("above_joists", "Warm"),
                ],
            ),
            (
                gable_roof(),
                "unheated_pitched_roof",
                "Pitched (Unheated)",
                [
                    ("unknown", "Unknown"),
                    ("at_joists", "Cold"),
                    ("at_rafters", "Warm"),
                ],
            ),
        ] {
            let zone = |setting: &str| {
                let setting =
                    format!("HEMIE_age_band,K\nHEMIE_construction_{construction},\"{setting}\"");
                run(&house(roof.clone()).replace("HEMIE_age_band,I", &setting)).0["Zone"].take()
            };
            for (location, model) in locations {
                // With no U-value, and with one the assessor states.
                for u in ["", r#",""u_value"":1.9"#] {
                    let at = format!("{construction} {location} {u}");
                    let entered = format!(
                        r#"{{""insulation_location"":""{location}"",""insulation_thickness"":0{u}}}"#
                    );
                    let mut bare = zone(&format!("{{{}}}", u.trim_start_matches(',')));
                    let part = &mut bare["building_parts"]["Main"]["roof"];
                    assert_eq!(part["roof_type"], format!("Unknown {kind}"), "{at}");
                    part["roof_type"] = json!(format!("{model} {kind}"));
                    assert_eq!(zone(&entered), bare, "{at}");
                }
            }
        }
        let zero = r#"{""insulation_location"":""at_joists"",""insulation_thickness"":0}"#;
        assert_eq!(
            thickness(gable_roof(), "K", "unheated_pitched_roof", zero),
            table
        );
        // A loft with no location is HEMIE's "no insulation" too.
        assert_eq!(
            thickness(gable_roof(), "K", "unheated_pitched_roof", "{}"),
            table
        );
        // A cold loft and a later band keep HEMIE's own calculation.
        assert_eq!(
            thickness(gable_roof(), "D", "unheated_pitched_roof", unknown),
            none
        );
        assert_eq!(thickness(flat_roof(), "E", "flat_roof", unknown), none);
        // A stated U-value replaces the calculation, so the 0 mm HEMIE would refuse is left out.
        let documented =
            r#"{""insulation_location"":""at_joists"",""insulation_thickness"":0,""u_value"":1.9}"#;
        assert_eq!(
            thickness(gable_roof(), "K", "unheated_pitched_roof", documented),
            (Value::Null, json!(1.9))
        );
        // A joist depth of 0 divides by zero too: the fabric default is named.
        let shallow = house(gable_roof()).replace(
            "HEMIE_age_band,I",
            "HEMIE_age_band,I\nHEMIE_construction_unheated_pitched_roof,\"{\"\"insulation_location\"\":\"\"at_joists\"\",\"\"joist_depth\"\":0}\"",
        );
        let errors = run(&shallow).1;
        assert!(
            errors.iter().any(|e| e.path == "/Metadata/HEMIE_construction_unheated_pitched_roof"
                && e.message == "The unheated pitched roof fabric default states a joist depth of 0 mm, which HEM:EPC cannot calculate. Give the depth of the joists, or leave the depth blank for the default, in Global Settings > Fabric."),
            "{errors:#?}"
        );
        // A thatched roof's 0 mm of retrofit insulation is none.
        let thatched: Vec<String> = gable_roof()
            .into_iter()
            .map(|p| format!("{p}\"{{\"\"thatched\"\":true}}\""))
            .collect();
        let retrofit = |mm: u32| format!("{{\"\"insulation_thickness\"\":{mm}}}");
        assert_eq!(
            thickness(thatched.clone(), "K", "thatched_roof", &retrofit(0)),
            none
        );
        assert_eq!(
            thickness(thatched, "K", "thatched_roof", &retrofit(50)),
            (json!(50), Value::Null)
        );
    }

    #[test]
    fn a_floors_construction_resistance_goes_to_hemie_as_its_insulation() {
        // The floor's construction, for its band, type and element fields.
        let floor = |band: &str, floor_type: &str, fields: &str| {
            let text: String = house(gable_roof())
                .replace("HEMIE_age_band,I", &format!("HEMIE_age_band,{band}"))
                .replace("floor_type,coords\n", "floor_type,coords,extra_json\n")
                .lines()
                .map(|line| {
                    match line
                        .strip_prefix("Floor,Z,BuildingElementGround,48,Slab_no_edge_insulation,")
                    {
                        Some(coords) => format!(
                            "Floor,Z,BuildingElementGround,48,{floor_type},{coords},\"{fields}\"\n"
                        ),
                        None => format!("{line}\n"),
                    }
                })
                .collect();
            let (model, errors, notices) = run(&text);
            assert!(errors.is_empty(), "{errors:#?}");
            let key = model["Zone"]["building_parts"]["Main"]["floor"]["construction"]
                .as_str()
                .unwrap()
                .to_string();
            let c = model["Zone"]["constructions"][key].clone();
            let said: Vec<String> = notices.into_iter().map(|n| n.message).collect();
            (
                c["insulation_thickness"].clone(),
                c["insulation_thermal_conductivity"].clone(),
                said,
            )
        };
        let r = |value: f64| format!("{{\"\"thermal_resistance_floor_construction\"\":{value}}}");
        // HEMIE's resistance is the floor's: a slab has no material resistance of its own.
        let (mm, lambda, _) = floor("K", "Slab_no_edge_insulation", &r(1.0));
        assert_eq!((mm, lambda), (json!(35.0), json!(0.035)));
        // A suspended floor's deck is 0.2 m²K/W in HEMIE; less than that is said.
        let (mm, _, _) = floor("K", "Suspended_floor", &r(1.0));
        assert_eq!(mm, json!(28.0));
        let (mm, _, said) = floor("K", "Suspended_floor", &r(0.1));
        assert_eq!(mm, json!(0.0));
        assert!(
            said.iter().any(|m| m.contains("less than the 0.2 m²K/W")),
            "{said:#?}"
        );
        // No resistance beyond the material is the uninsulated floor of band A to H.
        let (mm, _, _) = floor("K", "Slab_no_edge_insulation", &r(0.0));
        assert_eq!(mm, json!(UNINSULATED_FLOOR_MM));
        // The element's own thickness wins, and the notice says so.
        let both =
            "{\"\"thermal_resistance_floor_construction\"\":1.0,\"\"insulation_thickness\"\":50}";
        let (mm, _, said) = floor("K", "Slab_no_edge_insulation", both);
        assert_eq!(mm, json!(50));
        assert!(
            said.iter()
                .any(|m| m.contains("uses the insulation thickness")),
            "{said:#?}"
        );
    }

    #[test]
    fn a_floor_u_value_its_construction_resistance_cannot_give_fails_naming_the_floor() {
        let errors = |band: &str, fields: &str| {
            let text: String = house(gable_roof())
                .replace("HEMIE_age_band,I", &format!("HEMIE_age_band,{band}"))
                .replace("floor_type,coords\n", "floor_type,coords,extra_json\n")
                .lines()
                .map(
                    |line| match line.starts_with("Floor,Z,BuildingElementGround") {
                        true => format!("{line},\"{fields}\"\n"),
                        false => format!("{line}\n"),
                    },
                )
                .collect();
            run(&text).1
        };
        // Band K: HEMIE's 100 mm at 0.035 W/m·K is 2.86 m²K/W, which allows a U-value below 0.30.
        let high = errors("K", "{\"\"u_value\"\":0.5}");
        assert_eq!(high.len(), 1, "{high:#?}");
        assert_eq!(high[0].path, "/Zone/Z/BuildingElement/Floor/u_value");
        assert_eq!(high[0].message, "Ground floor 'Floor' has U-value 0.5, but HEM:EPC takes its construction resistance as 2.86 m²K/W, which allows a U-value below 0.30 only. Give the floor's construction resistance or insulation thickness, or check the U-value.");
        assert!(errors("K", "{\"\"u_value\"\":0.25}").is_empty());
        // The floor's own resistance is sent with it, and gives the pair HEM takes.
        assert!(errors(
            "K",
            "{\"\"u_value\"\":0.5,\"\"thermal_resistance_floor_construction\"\":1.0}"
        )
        .is_empty());
        // A stated resistance the U-value cannot have: both are the floor's, so either may change.
        let both = errors(
            "D",
            "{\"\"u_value\"\":0.25,\"\"thermal_resistance_floor_construction\"\":6.12}",
        );
        assert_eq!(both.len(), 1, "{both:#?}");
        assert_eq!(
            both[0].path,
            "/Zone/Z/BuildingElement/Floor/thermal_resistance_floor_construction"
        );
        assert!(
            both[0].message.ends_with("Change one of the two values."),
            "{both:#?}"
        );
        // A fabric default U-value is named in Global Settings.
        let text = house(gable_roof()).replace(
            "HEMIE_age_band,I",
            "HEMIE_age_band,K\nHEMIE_construction_not_edge_insulated_ground_attached_floor,\"{\"\"u_value\"\":0.5}\"",
        );
        let default = run(&text).1;
        assert_eq!(default.len(), 1, "{default:#?}");
        assert_eq!(
            default[0].path,
            "/Metadata/HEMIE_construction_not_edge_insulated_ground_attached_floor"
        );
        assert!(default[0]
            .message
            .contains("Change the U-value in Global Settings > Fabric, or give"));
        // Band D has no insulation by default.
        assert!(errors("D", "{\"\"u_value\"\":1.2}").is_empty());
    }

    #[test]
    fn an_uninsulated_slab_takes_the_smallest_resistance_only_in_the_output() {
        let floor_thickness = |model: &Value| {
            let floor = &model["Zone"]["building_parts"]
                .as_object()
                .unwrap()
                .values()
                .next()
                .unwrap()["floor"];
            model["Zone"]["constructions"][floor["construction"].as_str().unwrap()]
                ["insulation_thickness"]
                .clone()
        };
        // Band D: HEMIE's default is no insulation, so the output alone takes the assumption.
        let band_d = house(gable_roof()).replace("HEMIE_age_band,I", "HEMIE_age_band,D");
        let rows = crate::parser::CSVParser::new()
            .parse_csv(&band_d)
            .expect("csv");
        let before = rows.clone();
        let mut model = full_input();
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        map_existing_building(
            &mut model,
            &rows,
            &json!({}),
            &mut errors,
            &mut notices,
            &mut Vec::new(),
            &mut Vec::new(),
        );
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(floor_thickness(&model), json!(UNINSULATED_FLOOR_MM));
        // The model's rows are untouched, so the CSV saves as it was.
        assert_eq!(rows, before);
        // A stated 0 mm is the same floor; a stated thickness, or band I's default, is kept.
        let stated = |mm: u32| {
            band_d.replace(
                "HEMIE_age_band,D",
                &format!("HEMIE_age_band,D\nHEMIE_construction_not_edge_insulated_ground_attached_floor,\"{{\"\"insulation_thickness\"\":{mm}}}\""),
            )
        };
        assert_eq!(
            floor_thickness(&run(&stated(0)).0),
            json!(UNINSULATED_FLOOR_MM)
        );
        assert_eq!(floor_thickness(&run(&stated(50)).0), json!(50));
        assert!(floor_thickness(&run(&house(gable_roof())).0).is_null());
    }

    #[test]
    fn passive_ducts_stay_in_the_ventilation() {
        let mut model = full_input();
        let duct = json!({"Chimney": {"length": 6.0, "duct_speed_ref": 1.0}});
        model["InfiltrationVentilation"]["PassiveDucts"] = duct.clone();
        let (model, errors, _) = run_on(&house(gable_roof()), model);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(model["InfiltrationVentilation"]["PassiveDucts"], duct);
    }

    fn vault() -> Vec<String> {
        vec![
            plane(
                "Vault S",
                2,
                &[[0.0, 0.0], [8.0, 0.0], [8.0, 3.0], [0.0, 3.0]],
                40.0,
                180.0,
                false,
            ),
            plane(
                "Vault N",
                2,
                &[[0.0, 3.0], [8.0, 3.0], [8.0, 6.0], [0.0, 6.0]],
                40.0,
                0.0,
                false,
            ),
        ]
    }

    /// A dormer's window on a loft, or a window on a room's slope over its flat ceiling, is
    /// refused before HEMIE (E_LOFT_ROOF_OPENING): it is not also told to link it to a wall.
    #[test]
    fn openings_the_loft_rule_refuses_get_no_opening_advice() {
        let window = |name: &str, host: &str| {
            format!(
                r#"{name},Z,BuildingElementTransparent,1,90,1,1,180,6,FALSE,FALSE,{host},"3,1,2|4,1,2","{{""window_sections"":[{{""window_type"":""full opening""}}],""frame_material"":""wood or PVC"",""glazing_type"":""single""}}""#
            )
        };
        let opening_errors = |errors: &[ValidationError]| {
            errors
                .iter()
                .filter(|e| e.code == "E_EPC_HEMIE_OPENING")
                .map(|e| e.message.clone())
                .collect::<Vec<_>>()
        };
        // A dormer on the loft slope 'Roof S', with its window.
        let mut roof = gable_roof();
        roof.push(r#"Dormer front,Z,BuildingElementOpaque,1.2,90,1,1.2,180,6,FALSE,FALSE,Roof S,"3,1,2|4,1,2","{""dormer_bundle"":{""kind"":""dormer"",""bundle_id"":""d1"",""role"":""front-wall-anchor"",""host_element_name"":""Roof S""}}""#.to_string());
        roof.push(window("Dormer window", "Dormer front"));
        let (_, errors, _) = run(&house(roof));
        assert_eq!(opening_errors(&errors), Vec::<String>::new(), "{errors:#?}");
        // A window in the dormer's cheek: the loft rule names the dormer by its front-wall
        // anchor, which covers the cheek's window too.
        let cheek = r#"Dormer cheek,Z,BuildingElementOpaque,0.5,90,0.5,1.2,90,6,FALSE,FALSE,Dormer front,"4,1,2|4,1.5,2","{""dormer_bundle"":{""kind"":""dormer"",""bundle_id"":""d1"",""role"":""right-cheek"",""host_element_name"":""Roof S""}}""#;
        let mut roof = gable_roof();
        roof.push(r#"Dormer front,Z,BuildingElementOpaque,1.2,90,1,1.2,180,6,FALSE,FALSE,Roof S,"3,1,2|4,1,2","{""dormer_bundle"":{""kind"":""dormer"",""bundle_id"":""d1"",""role"":""front-wall-anchor"",""host_element_name"":""Roof S""}}""#.to_string());
        roof.push(cheek.to_string());
        roof.push(window("Cheek window", "Dormer cheek"));
        let (_, errors, _) = run(&house(roof));
        assert_eq!(opening_errors(&errors), Vec::<String>::new(), "{errors:#?}");
        // With no front-wall anchor the loft rule names no dormer, so the cheek's window is not
        // dropped unsaid: it gets the advice. (HEMIE's own copy of the rule skipped it, #1270.)
        let mut roof = gable_roof();
        roof.push(cheek.replace("Dormer front", "Roof S"));
        roof.push(window("Cheek window", "Dormer cheek"));
        let (_, errors, _) = run(&house(roof));
        assert_eq!(opening_errors(&errors).len(), 1, "{errors:#?}");
        // A window on a set-in room's slope over its flat ceiling, or on its void slope.
        for host in ["Over S", "Void S"] {
            let mut rows = set_in_room_rows(45.0);
            rows.push(window("Rooflight", host));
            let (_, errors, _) = run(&set_in_room_csv(rows));
            assert_eq!(errors, Vec::<ValidationError>::new(), "{host}");
        }
        // The loft roof rule refuses windows only: a door there still gets the advice.
        let mut rows = set_in_room_rows(45.0);
        rows.push(r#"Roof door,Z,BuildingElementOpaque,1.8,45,0.9,2,180,6,FALSE,TRUE,Over S,"3,2.6,2|3.9,2.6,2","{}""#.to_string());
        let front = door("Front", "W00", [3.5, 0.0], [4.5, 0.0]);
        let csv = set_in_room_csv(rows).replacen(&front, &(front.clone() + FRONT_DOOR), 1);
        let (_, errors, _) = run(&csv);
        assert_eq!(opening_errors(&errors).len(), 1, "{errors:#?}");
        // An opening hosted on nothing the converter places still gets the advice.
        let mut roof = gable_roof();
        roof.push(window("Stray", "Nowhere"));
        let (_, errors, _) = run(&house(roof));
        assert_eq!(opening_errors(&errors).len(), 1, "{errors:#?}");
    }

    /// A roof window in a loft slope lights the loft, outside the heated rooms: it is left out
    /// with a notice naming it, and the dwelling converts.
    #[test]
    fn a_loft_roof_window_is_left_out_with_a_notice() {
        let mut roof = gable_roof();
        roof.push(r#"Rooflight,Z,BuildingElementTransparent,1,40,1,1,0,6,FALSE,FALSE,Roof N,"3,4,2|4,4,2","{""window_sections"":[{""window_type"":""full opening""}],""frame_material"":""wood or PVC"",""glazing_type"":""single""}""#.to_string());
        let (model, errors, notices) = run(&house(roof));
        assert_eq!(errors, Vec::<ValidationError>::new());
        let roof = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert!(roof.get("windows").is_none(), "{roof:#}");
        let left_out: Vec<_> = notices
            .iter()
            .filter(|n| n.path == "/Zone/Z/BuildingElement/Rooflight")
            .map(|n| n.message.as_str())
            .collect();
        assert_eq!(left_out, ["Vulcan leaves 'Rooflight' out of HEM:EPC: it is in the loft roof 'Roof N', outside the heated rooms. If the loft is a heated room, draw the loft as a room in the roof."]);
        // A window in a vaulted ceiling's slope is in the heated envelope: it is not left out.
        let mut roof = vault();
        roof[0].push_str(r#""{""u_value"":0.3}""#);
        roof[1].push_str(r#""{""u_value"":0.3}""#);
        roof.push(r#"Rooflight,Z,BuildingElementTransparent,1,40,1,1,0,6,FALSE,FALSE,Vault N,"3,4,2|4,4,2","{""window_sections"":[{""window_type"":""full opening""}],""frame_material"":""wood or PVC"",""glazing_type"":""single""}""#.to_string());
        let (_, errors, _) = run(&house(roof));
        let messages: Vec<_> = errors.iter().map(|e| e.message.as_str()).collect();
        assert_eq!(messages, ["Roof 'Vault N' is a vaulted ceiling with a roof window. HEM:EPC takes a vaulted ceiling as a loft roof, which has no windows. Delete the roof window, or draw the roof as a room in the roof."]);
    }

    /// A dormer saved on another dormer's roof (an old editor allowed it) stops the run naming it:
    /// the roof loop finds no slope for it and would leave it out unsaid.
    #[test]
    fn a_dormer_on_another_dormers_roof_stops_the_run_naming_it() {
        let mut rows = set_in_room_rows(45.0);
        rows.push(r#"Dormer A front,Z,BuildingElementOpaque,1.2,90,1,1.2,180,6,FALSE,FALSE,Slope S,"3,1.5,2|4,1.5,2","{""dormer_bundle"":{""kind"":""dormer"",""bundle_id"":""d1"",""role"":""front-wall-anchor"",""host_element_name"":""Slope S""}}""#.to_string());
        rows.push(r#"Dormer A roof,Z,BuildingElementOpaque,1,5,1,1,180,6,FALSE,FALSE,Dormer A front,"3,1.5,2|4,1.5,2|4,2.5,2|3,2.5,2","{""dormer_bundle"":{""kind"":""dormer"",""bundle_id"":""d1"",""role"":""roof"",""host_element_name"":""Slope S""}}""#.to_string());
        rows.push(r#"Dormer B front,Z,BuildingElementOpaque,0.6,90,0.5,0.6,180,6,FALSE,FALSE,Dormer A roof,"3.2,2,2|3.7,2,2","{""dormer_bundle"":{""kind"":""dormer"",""bundle_id"":""d2"",""role"":""front-wall-anchor"",""host_element_name"":""Dormer A roof""}}""#.to_string());
        let (_, errors, _) = run(&set_in_room_csv(rows));
        let on_dormer: Vec<_> = errors
            .iter()
            .filter(|e| e.message.contains("a part of another dormer"))
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(on_dormer, ["Dormer 'Dormer B front' is on 'Dormer A roof', a part of another dormer. HEM:EPC takes a dormer on a roof slope only. Open the dormer and choose a roof slope in On."], "{errors:#?}");
    }

    /// A dormer on a vaulted ceiling's slope names both fixes.
    #[test]
    fn a_dormer_on_a_vaulted_ceiling_names_both_fixes() {
        let messages = |roof: Vec<String>| {
            run(&house(roof))
                .1
                .into_iter()
                .map(|e| e.message)
                .collect::<Vec<_>>()
        };
        // Drawn as a vaulted ceiling, a dormer on it names the other fix.
        let mut roof = vault();
        roof[0].push_str(r#""{""u_value"":0.3}""#);
        roof[1].push_str(r#""{""u_value"":0.3}""#);
        roof.push(r#"Dormer front,Z,BuildingElementOpaque,1.2,90,1,1.2,180,6,FALSE,FALSE,Vault S,"3,1,2|4,1,2","{""dormer_bundle"":{""kind"":""dormer"",""bundle_id"":""d1"",""role"":""front-wall-anchor"",""host_element_name"":""Vault S""}}""#.to_string());
        assert!(messages(roof).contains(&"Dormer 'Dormer front' is on 'Vault S', a slope of a vaulted ceiling. HEM:EPC takes a vaulted ceiling as a loft roof, which holds no dormer. Delete the dormer, or draw the roof as a room in the roof.".to_string()));
    }

    #[test]
    fn a_vaulted_ceiling_with_no_slope_u_value_fails_naming_the_roof() {
        let (_, errors, _) = run(&house(vault()));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].message, "Give roof 'Vault S' and the slopes with it a U-value: HEM:EPC has no default for a vaulted ceiling (heated slopes over a storey).");
        assert!(errors[0].path.ends_with("/Vault S"));
        // Slopes that state different U-values fail the same way.
        let mut roof = vault();
        roof[0].push_str(r#""{""u_value"":0.3}""#);
        roof[1].push_str(r#""{""u_value"":0.2}""#);
        let (_, errors, _) = run(&house(roof));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].message, "Give roof 'Vault S' and the slopes with it one U-value: HEM:EPC takes a vaulted ceiling (heated slopes over a storey) as one loft roof.");
        // A slope whose build-up the run refuses (E074) is not asked for a U-value too.
        for others in [
            r#""{""u_value"":0.3}""#,
            r#""{""_vulcan_build_up_refused"":true}""#,
        ] {
            let mut roof = vault();
            roof[0].push_str(r#""{""_vulcan_build_up_refused"":true}""#);
            roof[1].push_str(others);
            let (_, errors, _) = run(&house(roof));
            assert!(errors.is_empty(), "{errors:#?}");
        }
        // A roof part is named by its own name, which only its anchor slope carries.
        let mut roof = vault();
        roof[0].push_str(r#""{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-1"",""role"":""slope:S"",""bundle_name"":""Roof 1""}}""#);
        roof[1].push_str(r#""{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-1"",""role"":""slope:N""}}""#);
        let (_, errors, _) = run(&house(roof.clone()));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].message, "Give Roof 1's slopes a U-value: HEM:EPC has no default for a vaulted ceiling (heated slopes over a storey).");
        // One slope with a U-value: the fix names the slope that has none, not the whole roof
        // (an assessor who gave the slopes they could see a U-value kept the error).
        let mut one = roof.clone();
        one[0] = one[0].replacen(
            r#"""bundle_name"":""Roof 1""}"#,
            r#"""bundle_name"":""Roof 1""},""u_value"":0.3"#,
            1,
        );
        let (_, errors, _) = run(&house(one.clone()));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].message, "Give 'Vault N' a U-value: HEM:EPC has no default for a vaulted ceiling (heated slopes over a storey).");
        // A hand-drawn slope beside the part's: named by the slope, not the part.
        roof[1] = vault()[1].clone();
        let (_, errors, _) = run(&house(roof));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0].message.starts_with("Give roof '"),
            "{}",
            errors[0].message
        );
    }

    /// The geometry editor draws a vaulted ceiling's gables as members of its roof part.
    #[test]
    fn a_vaulted_ceilings_gables_are_left_out_with_a_notice_not_taken_as_a_room_in_the_roof() {
        let tag = |role: &str, anchor: bool| {
            let parameters = if anchor {
                r#","parameters":{"level":1,"use":"vaulted"}"#
            } else {
                ""
            };
            let tag = format!(
                r#"{{"hemie_bundle":{{"kind":"roof","bundle_id":"roof-1","role":"{role}"{parameters}}},"u_value":0.3}}"#
            );
            format!("\"{}\"", tag.replace('"', "\"\""))
        };
        let mut roof = vault();
        roof[0].push_str(&tag("slope:S", true));
        roof[1].push_str(&tag("slope:N", false));
        // Each gable 6 m wide, 2.52 m high at the ridge (3 tan 40°): 7.55 m².
        for (name, a, b) in [
            ("Roof 1 E gable", [8.0, 0.0], [8.0, 6.0]),
            ("Roof 1 W gable", [0.0, 6.0], [0.0, 0.0]),
        ] {
            let row = wall(name, 2, a, b, 2.52).replace(",1,90,1,2.52,", ",7.55,90,6,2.52,");
            roof.push(row + tag(&format!("gable:{name}"), false).as_str());
        }
        // A window in the east gable, 2.8 m up (above the storey's walls).
        roof.push(r#"Gable window,Z,BuildingElementTransparent,1,90,1,1,90,2.8,FALSE,FALSE,Roof 1 E gable,"8,2,2|8,3,2","{""window_sections"":[{""window_type"":""full opening""}],""frame_material"":""wood or PVC"",""glazing_type"":""single""}""#.to_string());
        let (model, errors, notices) = run(&house(roof));
        assert!(errors.is_empty(), "{errors:#?}");
        let main = &model["Zone"]["building_parts"]["Main"];
        assert_eq!(main["roof"]["roof_type"], "Unknown Pitched (Unheated)");
        assert_eq!(main["storeys"].as_array().unwrap().len(), 2);
        for name in ["Roof 1 E gable", "Roof 1 W gable"] {
            assert!(
                notices.iter().any(|n| n.message == format!("'{name}' is a gable under a vaulted ceiling (7.6 m²). HEM:EPC takes the vaulted ceiling as a loft roof over the storey, so its heat loss is not counted.")),
                "{notices:#?}"
            );
        }
        // The gable's window goes on the east storey wall below it.
        let walls = main["walls"].as_array().unwrap();
        let carrying: Vec<f64> = walls
            .iter()
            .filter(|w| w["windows"].as_array().is_some_and(|ws| !ws.is_empty()))
            .map(|w| w["orientation"].as_f64().unwrap_or(f64::NAN))
            .collect();
        assert_eq!(carrying.len(), 1, "{walls:#?}");
        assert!(
            notices.iter().any(|n| n.message == "The windows in the vaulted ceiling's gable 'Roof 1 E gable' ('Gable window') go on the storey wall 'W11' below it, which faces the same way."),
            "{notices:#?}"
        );
    }

    /// The slopes of `roof` with `extra` in each one's own JSON (`rows`: each slope's).
    fn stating(roof: Vec<String>, rows: &[&str]) -> Vec<String> {
        let rows = rows.iter().cycle();
        (roof.into_iter().zip(rows))
            .map(|(r, extra)| format!("{r}\"{{{}}}\"", extra.replace('"', "\"\"")))
            .collect()
    }

    #[test]
    fn at_rafters_on_a_heated_slope_is_taken_and_another_location_is_refused() {
        // A room's slope: HEM:EPC takes no location there, and its insulation is in the slope.
        let room = |extra: &str| {
            let mut exposed = stating(heated_roof(), &[extra]);
            exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
            exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
            run(&house(exposed))
        };
        let (blank, errors, _) = room(r#""insulation_thickness":150"#);
        assert!(errors.is_empty(), "{errors:#?}");
        let (stated, errors, _) =
            room(r#""insulation_location":"at_rafters","insulation_thickness":150"#);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(stated["Zone"], blank["Zone"]);
        for location in ["at_joists", "unknown"] {
            let (_, errors, _) = room(&format!(r#""insulation_location":"{location}""#));
            assert!(
                errors.iter().any(|e| e.message.contains("states the insulation location, which HEM:EPC does not take for a heated pitched roof. Remove the insulation location.")),
                "{location}: {errors:#?}"
            );
        }
        // A vaulted ceiling goes in as a loft roof, so it sends the location; a thatched one takes none.
        let vaulted = |extra: &str| {
            let (model, errors, _) = run(&house(stating(vault(), &[extra])));
            assert!(errors.is_empty(), "{errors:#?}");
            model
        };
        let roof = |m: &Value| m["Zone"]["building_parts"]["Main"]["roof"]["roof_type"].clone();
        let warm = vaulted(r#""u_value":0.3,"insulation_location":"at_rafters""#);
        // One slope states a location and one none: no roof type is made up for them.
        let mixed = [
            r#""u_value":0.3,"insulation_location":"at_joists""#,
            r#""u_value":0.3"#,
        ];
        let (_, errors, _) = run(&house(stating(vault(), &mixed)));
        assert!(
            errors
                .iter()
                .any(|e| e.message.contains("one insulation location")),
            "{errors:#?}"
        );
        assert_eq!(roof(&warm), "Warm Pitched (Unheated)");
        // As the editor corrects it on open, so a run of the saved file gives the same input.
        for location in ["at_joists", "unknown", "above_joists"] {
            let stated = format!(r#""u_value":0.3,"insulation_location":"{location}""#);
            assert_eq!(vaulted(&stated)["Zone"], warm["Zone"], "{location}");
        }
        assert_eq!(
            roof(&vaulted(r#""u_value":0.3"#)),
            "Unknown Pitched (Unheated)"
        );
        // A location HEM:EPC does not know stays as stated, for the schema check to refuse.
        let wrong = vaulted(r#""u_value":0.3,"insulation_location":"in_the_wall""#);
        assert!(wrong["Zone"].to_string().contains("in_the_wall"));
        let thatch = |extra: &str| vaulted(&format!(r#""u_value":0.3,"thatched":true{extra}"#));
        assert_eq!(
            thatch(r#","insulation_location":"at_rafters""#)["Zone"],
            thatch("")["Zone"]
        );
        // A thatched loft has no heated slope, so it still refuses it.
        let thatched_loft = r#""thatched":true,"insulation_location":"at_rafters""#;
        let (_, errors, _) = run(&house(stating(gable_roof(), &[thatched_loft])));
        assert!(
            errors
                .iter()
                .any(|e| e.message.contains("does not take for a thatched roof")),
            "{errors:#?}"
        );
    }

    /// One slope set to heated and one left as a loft's: HEM:EPC takes them as one vaulted ceiling.
    #[test]
    fn a_vaulted_ceilings_insulation_is_that_of_its_heated_slopes() {
        let mut roof = vault();
        roof[1] = gable_roof()[1].clone();
        let (model, errors, notices) = run(&house(stating(
            roof,
            &[
                r#""u_value":0.3,"insulation_location":"at_rafters""#,
                r#""u_value":0.3,"insulation_location":"at_joists","insulation_thickness":150"#,
            ],
        )));
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(roof["roof_type"], "Warm Pitched (Unheated)");
        assert!(
            notices.iter().any(|n| n.message.ends_with("is not counted. The insulation details of 'Roof N' are not used: HEM:EPC takes one insulation for the roof, that of its heated slopes.")),
            "{notices:#?}"
        );
    }

    #[test]
    fn a_vaulted_ceiling_with_one_slope_u_value_is_a_loft_roof_with_the_slopes_heat_loss() {
        let roof: Vec<String> = vault()
            .into_iter()
            .map(|p| p + roof_tag("gable", "\"Steep\"").as_str())
            .map(|p| p.replace("}}\"", "},\"\"u_value\"\":0.3}\""))
            .collect();
        let (model, errors, notices) = run(&house(roof));
        assert!(errors.is_empty(), "{errors:#?}");
        let main = &model["Zone"]["building_parts"]["Main"];
        let roof = &main["roof"];
        assert_eq!(roof["roof_type"], "Unknown Pitched (Unheated)");
        assert_eq!(roof["pitch_type"], "dual");
        assert_eq!(roof["pitch"], "Steep");
        assert!(roof.get("custom_pitch").is_none(), "{roof:#?}");
        let key = roof["construction"].as_str().unwrap();
        let c = &model["Zone"]["constructions"][key];
        assert_eq!(c["construction_type"], "unheated_pitched_roof");
        // 0.3 over 20 m² of slope at 40°, entered over 20 cos 40° m² of plan.
        let u = c["u_value"].as_f64().unwrap();
        assert!((u - 0.3 / 40f64.to_radians().cos()).abs() < 1e-9, "{u}");
        assert!(
            notices.iter().any(|n| n.message
                == "Building part 'Main': vaulted ceiling 'Vault S' entered as a loft roof with the slopes' heat loss (U 0.30 × slope area ÷ plan area = 0.392; interim). The heated volume under the slopes is not counted."),
            "{notices:#?}"
        );
        // A construction resistance takes the U-value a roof would have.
        let roof: Vec<String> = vault()
            .into_iter()
            .map(|p| p + r#""{""thermal_resistance_construction"":3}""#)
            .collect();
        let (model, errors, _) = run(&house(roof));
        assert!(errors.is_empty(), "{errors:#?}");
        let key = model["Zone"]["building_parts"]["Main"]["roof"]["construction"]
            .as_str()
            .unwrap();
        let u = model["Zone"]["constructions"][key]["u_value"]
            .as_f64()
            .unwrap();
        let slope = 1.0 / (3.0 + 1.0 / 10.13 + 1.0 / 24.14);
        assert!((u - slope / 40f64.to_radians().cos()).abs() < 1e-9, "{u}");
    }

    /// A roof-part member's tag, CSV-escaped extra_json; `choice` is a JSON value or empty.
    fn roof_tag(shape: &str, choice: &str) -> String {
        let choice = if choice.is_empty() {
            String::new()
        } else {
            format!(r#","pitch_choice":{choice}"#)
        };
        let tag = format!(
            r#"{{"hemie_bundle":{{"kind":"roof","bundle_id":"roof-1","role":"slope:W00","shape":"{shape}"{choice}}}}}"#
        );
        format!("\"{}\"", tag.replace('"', "\"\""))
    }

    fn tagged(planes: Vec<String>, shape: &str, choice: &str) -> Vec<String> {
        planes
            .into_iter()
            .map(|p| p + roof_tag(shape, choice).as_str())
            .collect()
    }

    #[test]
    fn a_roof_part_sends_its_pitch_as_picked() {
        let roof_of = |planes: Vec<String>| {
            let (model, errors, notices) = run(&house(planes));
            assert!(errors.is_empty(), "{errors:#?}");
            let weighted = notices
                .iter()
                .any(|n| n.message.contains("weighted by area"));
            (
                model["Zone"]["building_parts"]["Main"]["roof"].clone(),
                weighted,
            )
        };
        // A category goes as picked: the planes are drawn at its one angle.
        let (roof, weighted) = roof_of(tagged(gable_roof(), "gable", "\"Steep\""));
        assert_eq!(roof["pitch"], "Steep");
        assert!(roof.get("custom_pitch").is_none() && !weighted, "{roof:#?}");
        // Not picked: neither goes, and HEMIE applies its own.
        let (roof, weighted) = roof_of(tagged(gable_roof(), "gable", ""));
        assert!(roof.get("pitch").is_none() && roof.get("custom_pitch").is_none() && !weighted);
        // A typed angle is a custom pitch.
        let (roof, _) = roof_of(tagged(gable_roof(), "gable", "40"));
        assert_eq!(roof["pitch"], "Custom");
        assert_eq!(roof["custom_pitch"], 40.0);
        // Planes that do not all share one roof part's choice: the area-weighted mean. The notice says
        // that 40° goes in, not Steep or Moderate.
        let mut mixed = tagged(gable_roof(), "gable", "\"Steep\"");
        mixed[1] = mixed[1].replace("Steep", "Moderate");
        let (_, _, notices) = run(&house(mixed.clone()));
        assert!(notices.iter().any(
            |n| n.message.contains("(Steep picked)") && n.message.contains("(Moderate picked)")
        ));
        let (roof, weighted) = roof_of(mixed);
        assert_eq!(roof["pitch"], "Custom");
        assert!(weighted);
        // Slopes at 40° and 35° are averaged, and the notice says so.
        let mut unequal = gable_roof();
        unequal[1] = plane(
            "Roof N",
            2,
            &[[0.0, 3.0], [8.0, 3.0], [8.0, 6.0], [0.0, 6.0]],
            35.0,
            0.0,
            true,
        );
        let (roof, weighted) = roof_of(unequal);
        assert_eq!(roof["custom_pitch"], 37.5);
        assert!(weighted);
        let mut part_untagged = tagged(gable_roof(), "gable", "\"Steep\"");
        part_untagged[1] = gable_roof()[1].clone();
        let (roof, _) = roof_of(part_untagged);
        assert_eq!(roof["pitch"], "Custom");
    }

    #[test]
    fn a_mansard_or_gambrel_roof_is_dual_at_the_mean_pitch_with_a_notice() {
        let hips = vec![
            plane(
                "M S",
                2,
                &[[0.0, 0.0], [8.0, 0.0], [5.0, 3.0], [3.0, 3.0]],
                60.0,
                180.0,
                true,
            ),
            plane(
                "M E",
                2,
                &[[8.0, 0.0], [8.0, 6.0], [5.0, 3.0]],
                30.0,
                90.0,
                true,
            ),
            plane(
                "M N",
                2,
                &[[8.0, 6.0], [0.0, 6.0], [3.0, 3.0], [5.0, 3.0]],
                60.0,
                0.0,
                true,
            ),
            plane(
                "M W",
                2,
                &[[0.0, 6.0], [0.0, 0.0], [3.0, 3.0]],
                30.0,
                270.0,
                true,
            ),
        ];
        let (model, errors, notices) = run(&house(tagged(hips, "mansard", "\"Steep\"")));
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(roof["pitch_type"], "dual");
        assert_eq!(roof["pitch"], "Custom");
        assert_eq!(roof["custom_pitch"], 45.0);
        let messages: Vec<&str> = notices.iter().map(|n| n.message.as_str()).collect();
        assert!(messages.contains(&"Building part 'Main': HEM:EPC takes the mansard roof as a dual pitch roof, at the average pitch of its slopes, weighted by area."), "{messages:#?}");
        assert!(
            !messages.iter().any(|m| m.contains("hipped")),
            "{messages:#?}"
        );
        assert!(messages
            .iter()
            .any(|m| m
                .starts_with("Building part 'Main': HEM:EPC takes one pitch for the roof: 45.0°")));
        let (model, errors, notices) = run(&house(tagged(gable_roof(), "gambrel", "")));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            model["Zone"]["building_parts"]["Main"]["roof"]["pitch"],
            "Custom"
        );
        assert!(notices.iter().any(|n| n.message == "Building part 'Main': HEM:EPC takes the gambrel roof as a dual pitch roof, at the average pitch of its slopes, weighted by area."));
    }

    #[test]
    fn a_pitched_roof_over_a_non_rectangular_part_gets_a_notice() {
        let l: [P; 6] = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 9.0],
            [5.0, 9.0],
            [5.0, 6.0],
            [0.0, 6.0],
        ];
        let mut exposed = box_walls(&l, &[0]);
        exposed.push(plane("Roof", 1, &l, 30.0, 180.0, true));
        let (_, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&l)));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(
            notices
                .iter()
                .any(|n| n.message.contains("is not rectangular")),
            "{notices:#?}"
        );
    }

    #[test]
    fn the_region_comes_from_the_postcode() {
        for (postcode, region) in [
            ("MK40 1AA", "England"),
            ("cf10 1aa", "Wales"),
            ("EH1 1AA", "Scotland"),
            ("BT1 1AA", "Northern Ireland"),
            ("IM1 1AA", "Isle of Man"),
        ] {
            let text = house(gable_roof()).replace("MK40 1AA", postcode);
            let (model, errors, notices) = run(&text);
            assert!(errors.is_empty(), "{postcode}: {errors:#?}");
            assert_eq!(model["Zone"]["region"], region, "{postcode}");
            // The Postcode field shows the region: no notice repeats it.
            assert!(
                !notices.iter().any(|n| n.message.contains("Region ")),
                "{postcode}: {notices:#?}"
            );
        }
        // A border area takes the nation the model states, and fails without one.
        let border = house(gable_roof()).replace("MK40", "CH5");
        let (_, errors, _) = run(&border);
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].path, "/Metadata/HEMIE_nation");
        assert!(errors[0].message.contains("CH spans two nations"));
        let stated = border.replace("Postcode,", "HEMIE_nation,Wales\nPostcode,");
        let (model, errors, _) = run(&stated);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(model["Zone"]["region"], "Wales");
        // A retired row fails loudly, naming the row and the fix.
        for (field, fix) in [
            ("HEMIE_region", "postcode"),
            ("HEMIE_front_door", "front door"),
            ("HEMIE_infiltration_properties", "air test"),
        ] {
            let (_, errors, _) =
                run(&house(gable_roof()).replace("Postcode,", &format!("{field},x\nPostcode,")));
            assert_eq!(errors.len(), 1, "{field}: {errors:#?}");
            assert_eq!(errors[0].path, format!("/Metadata/{field}"));
            assert!(errors[0].message.contains(fix), "{errors:#?}");
        }
        // Elsewhere the nation comes from the postcode, whatever a stale stated nation says.
        let stale = house(gable_roof()).replace("Postcode,", "HEMIE_nation,Wales\nPostcode,");
        assert_eq!(run(&stale).0["Zone"]["region"], "England");
        for area in ["GY", "JE"] {
            let (_, errors, _) = run(&house(gable_roof()).replace("MK40", &format!("{area}1")));
            assert_eq!(errors.len(), 1, "{area}: {errors:#?}");
            assert_eq!(errors[0].path, "/Metadata/Postcode");
            assert_eq!(errors[0].message, format!("Postcode {area} is outside England, Wales, Scotland, Northern Ireland and the Isle of Man, which HEM:EPC covers. Correct the postcode in Global Settings > Property."));
        }
        for postcode in ["", "MK40", "XX1 1AA", "M1X 1AA1"] {
            let (_, errors, _) = run(&house(gable_roof()).replace("MK40 1AA", postcode));
            assert_eq!(errors.len(), 1, "{postcode}: {errors:#?}");
            assert_eq!(errors[0].path, "/Metadata/Postcode");
        }
    }

    #[test]
    fn every_uk_postcode_area_is_known() {
        // The 121 UK postcode areas (BT included) and the three Crown dependency areas.
        let uk = "AB AL B BA BB BD BH BL BN BR BS BT CA CB CF CH CM CO CR CT CV CW DA DD DE DG DH \
            DL DN DT DY E EC EH EN EX FK FY G GL GU HA HD HG HP HR HS HU HX IG IP IV KA KT KW KY L \
            LA LD LE LL LN LS LU M ME MK ML N NE NG NN NP NR NW OL OX PA PE PH PL PO PR RG RH RM S \
            SA SE SG SK SL SM SN SO SP SR SS ST SW SY TA TD TF TN TQ TR TS TW UB W WA WC WD WF WN WR \
            WS WV YO ZE";
        let areas: Vec<&str> = uk.split_whitespace().chain(["GY", "IM", "JE"]).collect();
        assert_eq!(areas.len(), 124);
        for area in areas {
            assert!(postcode_region(&format!("{area}1 1AA")).is_some(), "{area}");
        }
    }

    /// The editor's `postcodeRegion` runs the same cases, so a change to one fails until the
    /// other matches.
    #[test]
    fn postcode_areas_match_the_shared_cases() {
        let fixture: Value =
            serde_json::from_str(include_str!("../tests/fixtures/postcode_regions.json")).unwrap();
        for (class, areas) in fixture.as_object().unwrap() {
            let Some(areas) = areas.as_array() else {
                continue;
            };
            for area in areas.iter().filter_map(Value::as_str) {
                let got = match postcode_region(&format!("{area}1 1AA")) {
                    Some((_, PostcodeNation::Derived(region))) => region,
                    Some((_, PostcodeNation::Border)) => "border",
                    Some((_, PostcodeNation::Outside)) => "outside",
                    None => "unknown",
                };
                assert_eq!(got, class, "{area}");
            }
        }
    }

    #[test]
    fn a_fabric_default_missing_several_fields_lists_them_and_asks_for_them() {
        let fields: BTreeSet<String> = ["frame_material", "glazing_gap", "glazing_type"]
            .map(String::from)
            .into();
        assert_eq!(
            missing_setting_message("HEMIE_construction_window", &fields, &[]),
            "The window fabric default states no frame material, glazing gap or glazing type. Choose the frame material, glazing gap and glazing type in Global Settings > Fabric, or on each window, under Glazing description."
        );
        let one: BTreeSet<String> = ["glazing_gap".to_string()].into();
        assert_eq!(
            missing_setting_message("HEMIE_construction_window", &one, &[]),
            "The window fabric default states no glazing gap. Choose the glazing gap in Global Settings > Fabric, or on each window, under Glazing description."
        );
    }

    #[test]
    fn each_missing_setting_is_one_error_in_plain_words() {
        let text = house(gable_roof())
            .replace("HEMIE_age_band,I\n", "")
            .replace(
                r#"HEMIE_construction_external_wall,"{""wall_construction_type"":""cavity""}""#,
                "",
            );
        let (_, errors, _) = run(&text);
        assert_eq!(errors.len(), 2, "{errors:#?}");
        assert_eq!(errors[0].path, "/Metadata/HEMIE_age_band");
        assert!(errors[0].message.contains("state no age band"));
        assert_eq!(errors[1].path, "/Metadata/HEMIE_construction_external_wall");
        assert!(
            errors[1]
                .message
                .contains("external wall fabric default states no wall construction type"),
            "{errors:#?}"
        );
        assert!(
            !errors.iter().any(|e| e.message.contains("HEMIE_")),
            "{errors:#?}"
        );
    }

    /// The window row's age reaches a window that states none, and not its construction; a window's own wins.
    #[test]
    fn the_window_rows_age_band_reaches_the_windows_without_their_own() {
        let build = |row: &str, own: &str, period: &str| {
            let settings = format!(
                "{SETTINGS}\nHEMIE_construction_window,\"{{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"double\"\",\"\"glazing_gap\"\":16{row}}}\"\n{OPEN_FIREPLACES},0{period}"
            );
            let window = |name: &str, x: f64, extra: &str| {
                format!("{name},Z,BuildingElementTransparent,1,90,1,1,90,1,FALSE,FALSE,W01,\"8,{x},0|8,{},0\",\"{{\"\"window_sections\"\":[{{\"\"window_type\"\":\"\"full opening\"\"}}]{extra}}}\"", x + 1.0)
            };
            let mut exposed = box_walls(&BOX, &[0, 1]);
            exposed.extend(gable_roof());
            exposed.push(window("G1", 1.0, ""));
            exposed.push(window("G2", 3.0, own));
            let text = csv(&settings, &exposed, &ground(&BOX));
            let rows = crate::parser::CSVParser::new()
                .parse_csv(&text)
                .expect("csv");
            // No air test: HEM:EPC estimates the leakage.
            let mut model = full_input();
            model["InfiltrationVentilation"]["Leaks"] = json!({"env_area": 200});
            let (mut errors, mut derived) = (Vec::new(), Vec::new());
            map_existing_building(
                &mut model,
                &rows,
                &json!({}),
                &mut errors,
                &mut Vec::new(),
                &mut Vec::new(),
                &mut derived,
            );
            (model, errors, derived)
        };
        let bands = |model: &Value| -> Vec<Value> {
            let mut windows = Vec::new();
            placed_windows(&model["Zone"]["building_parts"], &mut windows);
            let mut bands: Vec<Value> = windows.iter().map(|w| w["age_band"].clone()).collect();
            bands.sort_by_key(Value::to_string);
            bands
        };
        let period = |model: &Value| {
            model["InfiltrationVentilation"]["Leaks"]["infiltration_properties"]
                ["double_glazing_installation_period"]
                .clone()
        };
        let shown = |derived: &[crate::DerivedDefault]| {
            derived
                .iter()
                .find(|d| d.field == "double_glazing_installation_period")
                .map(|d| (d.value.clone(), d.stated))
        };
        let (row_j, own_g, own_k, own_i) = (
            r#",""age_band"":""J"""#,
            r#",""age_band"":""G"""#,
            r#",""age_band"":""K"""#,
            r#",""age_band"":""I"""#,
        );
        let post = json!("double_glazing_post_2002");
        // Both windows give one period, so the Air test takes it.
        let (model, errors, derived) = build(row_j, own_k, "");
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(bands(&model), ["J", "K"]);
        for c in model["Zone"]["constructions"].as_object().unwrap().values() {
            assert!(c.get("age_band").is_none(), "{c}");
        }
        assert_eq!(period(&model), post);
        assert_eq!(shown(&derived), Some((post.clone(), false)));
        // A stated period wins.
        let stated = format!("\n{DOUBLE_GLAZING_PERIOD},double_glazing_unknown_install_date");
        let (model, errors, derived) = build(row_j, own_k, &stated);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(period(&model), "double_glazing_unknown_install_date");
        assert_eq!(shown(&derived), Some((post, true)));
        // Two periods, a band across 2002, or a window with no stated age: the Air test asks.
        for (row, own) in [(row_j, own_g), (row_j, own_i), ("", own_k)] {
            let (_, errors, derived) = build(row, own, "");
            assert!(
                errors
                    .iter()
                    .any(|e| e.path == format!("/Metadata/{DOUBLE_GLAZING_PERIOD}")),
                "{errors:#?}"
            );
            assert_eq!(shown(&derived), None);
        }
        // With no age on the row, a window without its own states none: HEMIE takes its wall's.
        let (model, errors, _) = build("", own_k, &stated);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(bands(&model), [json!("K"), Value::Null]);
    }

    #[test]
    fn a_missing_fabric_default_names_the_windows_that_need_it() {
        let window = |name: &str, y: f64, own: &str| {
            format!("{name},Z,BuildingElementTransparent,2,90,1,2,90,1,FALSE,FALSE,W01,\"8,{y},0|8,{},0\",\"{{\"\"window_sections\"\":[{{\"\"window_type\"\":\"\"full opening\"\"}}]{own}}}\"", y + 1.0)
        };
        const OWN: &str = ",\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"double\"\",\"\"glazing_gap\"\":\"\"16 mm\"\"";
        let asked = |windows: &[String]| {
            let mut exposed = box_walls(&BOX, &[0, 1]);
            exposed.extend(gable_roof());
            exposed.extend(windows.iter().cloned());
            let settings = format!(
                "{SETTINGS}\nHEMIE_construction_window,\"{{\"\"glazing_type\"\":\"\"double\"\"}}\""
            );
            let (_, errors, _) = run(&csv(&settings, &exposed, &ground(&BOX)));
            let of_default: Vec<_> = errors
                .iter()
                .filter(|e| e.message.contains("window fabric default"))
                .map(|e| (e.path.clone(), e.message.clone()))
                .collect();
            assert_eq!(of_default.len(), 1, "{errors:#?}");
            of_default[0].clone()
        };
        // One window needs it: the message names it, and the row leads to it.
        let (path, message) = asked(&[window("W1", 1.0, OWN), window("R1", 3.0, "")]);
        assert!(path.ends_with("/R1"), "{path}");
        assert_eq!(
            message,
            "The window fabric default states no frame material or glazing gap, which 'R1' needs. Choose the frame material and glazing gap in Global Settings > Fabric, or on each window, under Glazing description."
        );
        // Several: the row leads to the default.
        let (path, message) = asked(&[window("W1", 1.0, ""), window("R1", 3.0, "")]);
        assert_eq!(path, "/Metadata/HEMIE_construction_window");
        assert!(message.contains("which 'R1' and 'W1' need."), "{message}");
    }

    #[test]
    fn doors_and_windows_with_no_heat_capacity_take_the_defaults() {
        let settings = format!(
            "{SETTINGS}\nHEMIE_construction_window,\"{{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"single\"\"}}\""
        );
        let window = "G,Z,BuildingElementTransparent,2,90,2,1,90,1,FALSE,FALSE,W01,\"8,2,0|8,4,0\",\"{\"\"window_sections\"\":[{\"\"window_type\"\":\"\"full opening\"\"}]}\"";
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(gable_roof());
        exposed.push(window.into());
        let (model, errors, _) = run(&csv(&settings, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let capacity = |construction_type: &str| -> Vec<Value> {
            model["Zone"]["constructions"]
                .as_object()
                .unwrap()
                .values()
                .filter(|c| c["construction_type"] == construction_type)
                .map(|c| c["areal_heat_capacity"].clone())
                .collect()
        };
        assert_eq!(capacity("external_door"), [json!(50_000.0)]);
        assert_eq!(capacity("window"), [json!(20_000.0)]);
    }

    #[test]
    fn a_room_in_the_roofs_slopes_with_no_insulation_take_the_no_insulation_u_value() {
        // The slope construction (U-value, thickness) for a band and the fabric default.
        let slope = |band: &str, setting: &str| {
            let mut exposed = heated_roof();
            exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
            exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
            let text = house(exposed).replace(
                "HEMIE_age_band,I",
                &format!(
                    "HEMIE_age_band,{band}\nHEMIE_construction_heated_pitched_roof,\"{setting}\""
                ),
            );
            let (model, errors, _) = run(&text);
            assert!(errors.is_empty(), "{errors:#?}");
            let c = model["Zone"]["constructions"]
                .as_object()
                .unwrap()
                .values()
                .find(|c| c["construction_type"] == "heated_pitched_roof")
                .unwrap()
                .clone();
            (c["u_value"].clone(), c["insulation_thickness"].clone())
        };
        let table = (json!(NO_INSULATION_ROOF_U), Value::Null);
        // HEMIE's default is 0 mm in bands A to D, and a stated 0 is none in any band.
        assert_eq!(slope("C", "{}"), table);
        // A stated 0 is kept: HEMIE reads it for the air permeability (a slope with no stated
        // thickness in band K is insulated there).
        assert_eq!(
            slope("K", r#"{""insulation_thickness"":0}"#),
            (json!(NO_INSULATION_ROOF_U), json!(0))
        );
        // A later band, a stated thickness or a stated U-value keep HEMIE's own calculation.
        assert_eq!(slope("E", "{}"), (Value::Null, Value::Null));
        assert_eq!(
            slope("C", r#"{""insulation_thickness"":50}"#),
            (Value::Null, json!(50))
        );
        assert_eq!(
            slope("C", r#"{""u_value"":1.1}"#),
            (json!(1.1), Value::Null)
        );
        // A stated U-value with a stated 0 keeps the 0 (HEMIE accepts it on a slope).
        assert_eq!(
            slope("K", r#"{""u_value"":1.1,""insulation_thickness"":0}"#),
            (json!(1.1), json!(0))
        );
    }

    #[test]
    fn a_room_in_the_roofs_slopes_with_no_heat_capacity_take_hemies_fallback() {
        let mut exposed = heated_roof();
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let (model, errors, _) = run(&house(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        let slopes: Vec<&Value> = model["Zone"]["constructions"]
            .as_object()
            .unwrap()
            .values()
            .filter(|c| c["construction_type"] == "heated_pitched_roof")
            .map(|c| &c["areal_heat_capacity"])
            .collect();
        assert_eq!(slopes, [&json!(50_000.0)]);
    }

    #[test]
    fn a_heat_capacity_band_takes_its_construction_types_value() {
        let band = |b: &str| format!("\"{{\"\"areal_heat_capacity\"\":\"\"{b}\"\"}}\"");
        let capacity = |model: &Value, construction_type: &str| -> Vec<Value> {
            model["Zone"]["constructions"]
                .as_object()
                .unwrap()
                .values()
                .filter(|c| c["construction_type"] == construction_type)
                .map(|c| c["areal_heat_capacity"].clone())
                .collect()
        };
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed[0] = exposed[0].replace("\",", &format!("\",{}", band("Heavy")));
        exposed.push(
            "PW,Z,BuildingElementPartyWall,1,90,1,2.8,0,0,FALSE,FALSE,,\"8,0,0|8,6,0\",\"{\"\"party_wall_cavity_type\"\":\"\"solid\"\",\"\"areal_heat_capacity\"\":\"\"Light\"\"}\""
        .into());
        exposed.retain(|w| !w.starts_with("W01,"));
        let roof = |b: &str| -> Vec<String> {
            gable_roof()
                .into_iter()
                .map(|r| format!("{r}{}", band(b)))
                .collect()
        };
        let floor = ground(&BOX)
            .replace("floor_type,coords", "floor_type,coords,extra_json")
            .replace("|0,6,0\"", &format!("|0,6,0\",{}", band("Medium")));
        let (model, errors, _) = run(&csv(
            SETTINGS,
            &[exposed.clone(), gable_roof()].concat(),
            &floor,
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(capacity(&model, "external_wall").contains(&json!(850_000.0)));
        assert_eq!(capacity(&model, "party_wall"), [json!(225_000.0)]);
        assert_eq!(capacity(&model, "unheated_pitched_roof"), [Value::Null]);
        assert_eq!(
            capacity(&model, "not_edge_insulated_ground_attached_floor"),
            [json!(275_000.0)]
        );
        // A roof's stated heat capacity is set aside and need not agree; a number typed as text
        // is read. The editor does not offer the roof's field, so only a value from a build-up
        // (the assembly calculator writes one) is said to be set aside, on that roof.
        let typed = floor.replace("Medium", "300000");
        let mut roofs = roof("Light");
        roofs[1] = roofs[1].replace(
            "\"\"Light\"\"",
            "\"\"Heavy\"\",\"\"vulcan_assembly_v1\"\":{}",
        );
        let (model, errors, notices) = run(&csv(SETTINGS, &[exposed, roofs].concat(), &typed));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(capacity(&model, "unheated_pitched_roof"), [Value::Null]);
        let set_aside: Vec<(&str, &str)> = notices
            .iter()
            .filter(|n| n.code != TARGET_EVIDENCE && n.message.contains("not from its build-up"))
            .map(|n| (n.path.as_str(), n.message.as_str()))
            .collect();
        assert_eq!(
            set_aside,
            [(
                "/Zone/Z/BuildingElement/Roof N",
                "HEM:EPC takes this element's heat capacity from its construction type, not from its build-up."
            )],
            "{notices:#?}"
        );
        assert!(notices
            .iter()
            .any(|n| n.message.contains("as text, \"300000\"")));
        assert_eq!(
            capacity(&model, "not_edge_insulated_ground_attached_floor"),
            [json!(300_000.0)]
        );
        let door = house(gable_roof()).replace(
            "\"3.5,0,0|4.5,0,0\",",
            &format!("\"3.5,0,0|4.5,0,0\",{}", band("Heavy")),
        );
        let (_, errors, _) = run(&door);
        assert!(
            errors.iter().any(|e| e.message
                == "'Front' has areal heat capacity \"Heavy\". Enter a number in J/m²·K."),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_colour_other_than_light_intermediate_or_dark_stops() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed[0] = exposed[0].replace("\",", "\",\"{\"\"colour\"\":\"\"Blue\"\"}\"");
        exposed.extend(gable_roof());
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(
            errors
                .iter()
                .any(|e| e.message == "'W00' has colour \"Blue\". Use Light, Intermediate or Dark."),
            "{errors:#?}"
        );
    }

    #[test]
    fn an_applied_build_up_on_a_wall_goes_as_its_layers() {
        let envelope = json!({"schemaVersion": 1, "assemblyId": "calculator:layered", "appliedAt": "2026-11-16T00:00:00Z",
            "assemblySnapshot": {"elementMode": "BuildingElementOpaque", "pitchDegrees": 90, "layers": [
                {"kind": "solid", "materialId": "brick", "thickness_m": 0.2},
                {"kind": "solid", "materialId": "mat.iso.cellular_polyisocyanurate", "thickness_m": 0.1}]},
            "correctedU_W_m2K": 0.2, "uValueWrittenToElement_W_m2K": 0.2,
            "thermalResistanceConstruction_m2K_W": 4.83,
            "arealHeatCapacity_J_m2K": 300_000.0, "arealHeatCapacityWrittenToElement_J_m2K": 300_000.0});
        let extra = json!({"u_value": 0.2, "thermal_resistance_construction": 4.83,
            "areal_heat_capacity": 300_000.0, "vulcan_assembly_v1": envelope});
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed[0] = exposed[0].replace(
            "\",",
            &format!("\",\"{}\"", extra.to_string().replace('"', "\"\"")),
        );
        exposed.extend(gable_roof());
        let (model, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let constructions = &model["Zone"]["constructions"];
        let layered = constructions
            .as_object()
            .unwrap()
            .values()
            .find(|c| c.get("layers").is_some())
            .expect("a construction with layers");
        assert_eq!(
            layered["layers"],
            json!([{"thickness_mm": 300.0, "thermal_resistance_construction": 4.83, "areal_heat_capacity": 300_000.0, "material": "PIR"}])
        );
        assert!(layered.get("u_value").is_none());
        // The wall type stays: HEMIE reads it beyond the layers.
        assert_eq!(layered["wall_construction_type"], "cavity");
        assert!(notices.iter().any(|n| n
            .message
            .contains("'W00' (300 mm, R 4.83 m²K/W, insulated: PIR)")));
        assert!(evidence(&notices).contains(&(
            "/Zone/Z/BuildingElement/W00/vulcan_assembly_v1".into(),
            "'W00' takes its U-value from its build-up. Enter this value only if documented: keep the document.".into()
        )));
        // A build-up with a layer of no thickness stops, naming the wall.
        let broken = exposed[0].replace("thickness_m\"\":0.1}", "kind\"\":\"\"solid\"\"}");
        assert_ne!(broken, exposed[0]);
        exposed[0] = broken;
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(
            errors.iter().any(|e| e
                .message
                .starts_with("'W00' has a build-up with no thickness for every layer")),
            "{errors:#?}"
        );
    }

    #[test]
    fn an_unknown_party_wall_lining_is_left_to_the_method_default_with_a_notice() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.push(
            "PW,Z,BuildingElementPartyWall,1,90,1,2.8,0,0,FALSE,FALSE,,\"8,0,0|8,6,0\",\"{\"\"party_wall_cavity_type\"\":\"\"unfilled_unsealed\"\",\"\"party_wall_lining_type\"\":\"\"unknown\"\"}\"".into(),
        );
        exposed.retain(|w| !w.starts_with("W01,"));
        exposed.extend(gable_roof());
        let (model, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(model["Zone"]["constructions"]["party_wall"]
            .get("party_wall_lining_type")
            .is_none());
        assert!(
            notices.iter().any(|n| n.message
                == "Party wall 'PW' has an unknown lining. The calculation uses wet plaster."),
            "{notices:#?}"
        );
        // A solid wall takes no lining: it runs as it is, with nothing to say.
        let solid: Vec<String> = exposed
            .iter()
            .map(|w| w.replace("unfilled_unsealed", "solid"))
            .collect();
        let (_, errors, notices) = run(&csv(SETTINGS, &solid, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(!notices.iter().any(|n| n.message.contains("unknown lining")));
    }

    #[test]
    fn element_values_overlay_the_construction_setting() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed[0] = exposed[0].replace("\",", "\",\"{\"\"u_value\"\":0.45,\"\"mass_distribution_class\"\":\"\"IE\"\",\"\"solar_absorption_coeff\"\":0.4,\"\"colour\"\":\"\"Dark\"\"}\"");
        exposed.push(
            "PW,Z,BuildingElementPartyWall,1,90,1,2.8,0,0,FALSE,FALSE,,\"8,0,0|8,6,0\",\"{\"\"party_wall_cavity_type\"\":\"\"unfilled_unsealed\"\",\"\"party_wall_lining_type\"\":\"\"wet_plaster\"\",\"\"mass_distribution_class\"\":\"\"D\"\",\"\"colour\"\":\"\"Dark\"\"}\"".into(),
        );
        exposed.retain(|w| !w.starts_with("W01,"));
        exposed.extend(gable_roof());
        let (model, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let constructions = &model["Zone"]["constructions"];
        assert_eq!(
            constructions["external_wall"]["wall_construction_type"],
            "cavity"
        );
        assert_eq!(constructions["external_wall"]["u_value"], 0.45);
        assert_eq!(
            constructions["external_wall"]["mass_distribution_class"],
            "IE: Mass divided over internal and external side"
        );
        assert_eq!(
            constructions["external_wall"]["solar_absorption_coefficient"],
            0.4
        );
        assert_eq!(constructions["external_wall"]["colour"], "Dark");
        assert!(constructions["external_wall 2"].get("u_value").is_none());
        assert_eq!(
            constructions["party_wall"],
            json!({"construction_type": "party_wall", "party_wall_type": "unfilled_cavity", "cavity_seal_type": "unsealed", "party_wall_lining_type": "wet_plaster", "mass_distribution_class": "D: Mass equally distributed"})
        );
        // Each value an element states is entered only if documented: a notice on its field.
        let w00 = |field: &str, message: &str| {
            (
                format!("/Zone/Z/BuildingElement/W00/{field}"),
                format!(
                    "'W00' states its {message}. Enter this value only if documented: keep the document."
                ),
            )
        };
        let found = evidence(&notices);
        for expected in [
            w00("u_value", "U-value: 0.45"),
            w00("mass_distribution_class", "mass distribution class: IE"),
            w00("solar_absorption_coeff", "solar absorption: 0.4"),
            (
                "/Zone/Z/BuildingElement/PW/mass_distribution_class".into(),
                "'PW' states its mass distribution class: D. Enter this value only if documented: keep the document."
                    .into(),
            ),
        ] {
            assert!(found.contains(&expected), "{expected:?} in {found:#?}");
        }
    }

    #[test]
    fn edited_wall_layers_replace_the_age_band_layers_and_need_evidence() {
        let layers = json!([{"material": "Lath and plaster", "thickness_mm": 25},
            {"material": "PIR", "thickness_mm": 100},
            {"thickness_mm": 50, "thermal_resistance_construction": 0.18, "areal_heat_capacity": 0},
            {"material": "Brick", "thickness_mm": 102.5}]);
        let mut exposed = box_walls(&BOX, &[0, 1]);
        let extra = json!({"wall_layers": layers})
            .to_string()
            .replace('"', "\"\"");
        exposed[0] = exposed[0].replace("\",", &format!("\",\"{extra}\""));
        exposed.extend(gable_roof());
        let (model, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let constructions = model["Zone"]["constructions"].as_object().unwrap();
        let edited: Vec<_> = constructions
            .values()
            .filter(|c| c.get("layers").is_some())
            .collect();
        assert_eq!(edited.len(), 1, "{constructions:#?}");
        // Every row goes, in order: they replace the age band's layers. The wall type stays.
        assert_eq!(edited[0]["layers"], layers);
        assert_eq!(edited[0]["wall_construction_type"], "cavity");
        assert!(edited[0].get("u_value").is_none());
        assert!(edited[0].get("retrofit_insulation").is_none());
        assert!(!evidence(&notices)
            .iter()
            .any(|(path, _)| path.ends_with("retrofit_insulation")));
        assert!(evidence(&notices).contains(&(
            "/Zone/Z/BuildingElement/W00/wall_layers".into(),
            "'W00' states its layers: Lath and plaster 25 mm, PIR 100 mm, 50 mm at R 0.18 m²K/W, Brick 102.5 mm. Enter these values only if documented: keep the document.".into()
        )), "{:#?}", evidence(&notices));
    }

    /// A wall to an unheated space takes its edited layers as an external wall does: HEMIE's
    /// sheltered wall builds the same default layers and has the same `layers` input.
    #[test]
    fn a_sheltered_wall_sends_its_edited_layers_and_needs_evidence() {
        let layers = json!([{"material": "Plasterboard", "thickness_mm": 12.5},
            {"material": "Brick", "thickness_mm": 225}]);
        let converted = |extra: Value| {
            let extra = extra.to_string().replace('"', "\"\"");
            let mut exposed = box_walls(&BOX, &[0, 1]);
            exposed[0] = exposed[0]
                .replace(
                    "BuildingElementOpaque",
                    "BuildingElementAdjacentUnconditionedSpace_Simple",
                )
                .replace("\",", &format!("\",\"{extra}\""));
            exposed.extend(gable_roof());
            let settings = format!(
                "{SETTINGS}\nHEMIE_construction_sheltered_wall,\"{{\"\"wall_construction_type\"\":\"\"solid brick\"\"}}\""
            );
            let (model, errors, notices) = run(&csv(&settings, &exposed, &ground(&BOX)));
            assert!(errors.is_empty(), "{errors:#?}");
            let sheltered: Vec<Value> = model["Zone"]["constructions"]
                .as_object()
                .unwrap()
                .values()
                .filter(|c| c["construction_type"] == "sheltered_wall")
                .cloned()
                .collect();
            assert_eq!(sheltered.len(), 1, "{sheltered:#?}");
            (sheltered[0].clone(), notices)
        };
        let (wall, notices) =
            converted(json!({"adjacent_space_type": "corridor", "wall_layers": layers}));
        assert_eq!(wall["layers"], layers);
        assert_eq!(wall["wall_construction_type"], "solid brick");
        assert!(evidence(&notices).contains(&(
            "/Zone/Z/BuildingElement/W00/wall_layers".into(),
            "'W00' states its layers: Plasterboard 12.5 mm, Brick 225 mm. Enter these values only if documented: keep the document.".into()
        )), "{:#?}", evidence(&notices));
        // Under a stated U-value they are not used, and the notice says so.
        let (wall, notices) = converted(
            json!({"adjacent_space_type": "corridor", "u_value": 0.3, "wall_layers": layers}),
        );
        assert!(wall.get("layers").is_none(), "{wall:#?}");
        assert!(
            notices.iter().any(
                |n| n.message == "'W00' states its U-value, so its edited layers are not used."
            ),
            "{notices:#?}"
        );
    }

    /// A custom material: the nearest listed material with its own conductivity and specific heat
    /// capacity. Both go with the layer, and the evidence names them.
    #[test]
    fn a_custom_layer_material_sends_its_own_values_and_needs_evidence() {
        let layers = json!([{"material": "Plasterboard", "thickness_mm": 12.5},
            {"material": "Mineral wool", "thickness_mm": 100, "thermal_conductivity": 0.032, "specific_heat_capacity": 1030},
            {"material": "Brick", "thickness_mm": 102.5}]);
        let mut exposed = box_walls(&BOX, &[0, 1]);
        let extra = json!({"wall_layers": layers})
            .to_string()
            .replace('"', "\"\"");
        exposed[0] = exposed[0].replace("\",", &format!("\",\"{extra}\""));
        exposed.extend(gable_roof());
        let (model, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let constructions = model["Zone"]["constructions"].as_object().unwrap();
        let edited: Vec<_> = constructions
            .values()
            .filter_map(|c| c.get("layers"))
            .collect();
        assert_eq!(edited, [&layers]);
        assert!(evidence(&notices).contains(&(
            "/Zone/Z/BuildingElement/W00/wall_layers".into(),
            "'W00' states its layers: Plasterboard 12.5 mm, Mineral wool 100 mm (conductivity 0.032 W/m·K, specific heat capacity 1030 J/kg·K), Brick 102.5 mm. Enter these values only if documented: keep the document.".into()
        )), "{:#?}", evidence(&notices));
    }

    #[test]
    fn edited_wall_layers_under_a_stated_u_value_are_not_used_and_say_so() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        let extra =
            json!({"u_value": 0.3, "wall_layers": [{"material": "PIR", "thickness_mm": 100}]})
                .to_string()
                .replace('"', "\"\"");
        exposed[0] = exposed[0].replace("\",", &format!("\",\"{extra}\""));
        exposed.extend(gable_roof());
        let (model, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let constructions = model["Zone"]["constructions"].as_object().unwrap();
        assert!(constructions.values().all(|c| c.get("layers").is_none()));
        assert!(
            notices
                .iter()
                .any(|n| n.path == "/Zone/Z/BuildingElement/W00"
                    && n.message == "'W00' states its U-value, so its edited layers are not used."),
            "{notices:#?}"
        );
        assert!(!evidence(&notices)
            .iter()
            .any(|(path, _)| path.ends_with("wall_layers")));
    }

    #[test]
    fn evidence_is_listed_while_the_model_still_has_errors() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed[0] = exposed[0].replace(
            "\",",
            "\",\"{\"\"u_value\"\":0.45,\"\"colour\"\":\"\"Purple\"\"}\"",
        );
        exposed.extend(gable_roof());
        let (_, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(
            errors
                .iter()
                .any(|e| e.message.contains("colour \"Purple\"")),
            "{errors:#?}"
        );
        assert!(
            evidence(&notices)
                .iter()
                .any(|(path, _)| path == "/Zone/Z/BuildingElement/W00/u_value"),
            "{notices:#?}"
        );
    }

    #[test]
    fn one_roof_plane_stating_a_u_value_and_one_not_is_an_error_not_a_claim() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(gable_roof());
        let i = exposed
            .iter()
            .position(|w| w.starts_with("Roof S"))
            .expect("Roof S");
        exposed[i] = exposed[i].replace("\",", "\",\"{\"\"u_value\"\":0.3}\"");
        let (_, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(
            errors.iter().any(|e| e
                .message
                .contains("U-values or resistances differ (U 0.3, the model's)")),
            "{errors:#?}"
        );
        assert!(
            !evidence(&notices)
                .iter()
                .any(|(path, _)| path.contains("Roof N")),
            "{notices:#?}"
        );
    }

    #[test]
    fn one_roof_plane_stating_a_resistance_and_one_not_is_an_error() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(gable_roof());
        let i = exposed
            .iter()
            .position(|w| w.starts_with("Roof S"))
            .expect("Roof S");
        exposed[i] =
            exposed[i].replace("\",", "\",\"{\"\"thermal_resistance_construction\"\":3}\"");
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(
            errors.iter().any(|e| e
                .message
                .contains("U-values or resistances differ (R 3, the model's)")),
            "{errors:#?}"
        );
    }

    /// The lodgement-evidence notices, as (path, message). Each carries its stated value as its
    /// label, which the message ends with the instruction after.
    fn evidence(notices: &[SchemaOmission]) -> Vec<(String, String)> {
        notices
            .iter()
            .filter(|n| n.code == TARGET_EVIDENCE)
            .map(|n| {
                let label = n.label.as_deref().expect("an evidence notice has a label");
                assert_eq!(
                    n.message,
                    format!("{label}. {}", evidence_instruction(label))
                );
                (n.path.clone(), n.message.clone())
            })
            .collect()
    }

    #[test]
    fn each_element_of_a_shared_construction_needs_its_own_evidence() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(gable_roof());
        for w in exposed
            .iter_mut()
            .filter(|w| w.starts_with("Roof") || w.starts_with("W00,"))
        {
            *w = w.replace("\",", "\",\"{\"\"u_value\"\":0.3}\"");
        }
        let (_, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let paths: Vec<String> = evidence_under(&notices, "/Zone/")
            .into_iter()
            .map(|(p, _)| p)
            .collect();
        assert_eq!(
            paths,
            [
                "/Zone/Z/BuildingElement/Roof N/u_value",
                "/Zone/Z/BuildingElement/Roof S/u_value",
                "/Zone/Z/BuildingElement/W00/u_value"
            ]
        );
    }

    /// The lodgement-evidence notices whose path starts with `prefix`.
    fn evidence_under(notices: &[SchemaOmission], prefix: &str) -> Vec<(String, String)> {
        evidence(notices)
            .into_iter()
            .filter(|(path, _)| path.starts_with(prefix))
            .collect()
    }

    #[test]
    fn a_stated_air_test_needs_evidence_once_for_its_result_and_pressure() {
        let (_, _, notices) = run(&house(gable_roof()));
        assert_eq!(
            evidence_under(&notices, "/InfiltrationVentilation"),
            [(
                "/InfiltrationVentilation/Leaks/test_result".into(),
                "The air test states its result: 5 m³/(h·m²) at Standard pressure. Enter this value only if documented: keep the document.".into()
            )]
        );
        // No air test: HEMIE estimates the leakage, and a lone pressure is not read.
        let mut model = full_input();
        model["InfiltrationVentilation"]["Leaks"] =
            json!({"test_pressure": "Pulse", "env_area": 200, "ventilation_zone_height": 5.6});
        let (_, _, notices) = run_on(&house(gable_roof()), model);
        assert!(
            evidence_under(&notices, "/InfiltrationVentilation").is_empty(),
            "{notices:#?}"
        );
    }

    #[test]
    fn stated_slab_edge_insulation_needs_evidence_and_the_standard_one_does_not() {
        let edge = |extra: &str| {
            ground(&BOX)
                .replace("floor_type,coords", "floor_type,coords,extra_json")
                .replace("Slab_no_edge_insulation", "Slab_edge_insulation")
                .replace("|0,6,0\"", &format!("|0,6,0\",{extra}"))
        };
        let exposed = [box_walls(&BOX, &[0, 1]), gable_roof()].concat();
        let stated = r#""{""edge_insulation"":[{""type"":""vertical"",""depth"":0.5,""edge_thermal_resistance"":1.2},{""type"":""horizontal"",""width"":1,""edge_thermal_resistance"":1}]}""#;
        let (_, _, notices) = run(&csv(SETTINGS, &exposed, &edge(stated)));
        assert_eq!(
            evidence_under(&notices, "/Zone/Z/BuildingElement/Floor"),
            [(
                "/Zone/Z/BuildingElement/Floor/edge_insulation".into(),
                "'Floor' states its edge insulation: vertical, horizontal. Enter these values only if documented: keep the document.".into()
            )]
        );
        // Present with no details: the standard configuration, a default.
        let (_, _, notices) = run(&csv(SETTINGS, &exposed, &edge("")));
        assert!(
            evidence_under(&notices, "/Zone/Z/BuildingElement/Floor").is_empty(),
            "{notices:#?}"
        );
    }

    #[test]
    fn a_pvs_stated_peak_power_and_inverter_need_evidence() {
        let mut model = full_input();
        model["OnSiteGeneration"] = json!({
            "PV 1": {"type": "PhotovoltaicSystem", "EnergySupply": "mains elec", "inverter_type": "optimised_inverter", "inverter_is_inside": false,
                "inverter_peak_power_dc": 2.0, "inverter_peak_power_ac": 1.4, "panels": [{"mounting_type": "integrated", "peak_power": 2.5, "orientation360": 180, "base_height": 5}]},
            "PV 2": {"type": "PhotovoltaicSystem", "EnergySupply": "mains elec",
                "panels": [{"mounting_type": "integrated", "panel_count": 10, "orientation360": 90, "base_height": 5}]},
            "PV 3": {"type": "PhotovoltaicSystem", "EnergySupply": "mains elec", "inverter_is_inside": false,
                "panels": [{"mounting_type": "integrated", "orientation360": 90, "base_height": 5}]}
        });
        let (_, _, notices) = run_on(&house(gable_roof()), model);
        // The inverter's location is an observation, and PV 3's string inverter the default.
        assert_eq!(
            evidence_under(&notices, "/OnSiteGeneration"),
            [
                (
                    "/OnSiteGeneration/PV 1/inverter_peak_power_ac".into(),
                    "'PV 1' states its inverter AC peak power: 1.4 kW. Enter this value only if documented: keep the document.".into()
                ),
                (
                    "/OnSiteGeneration/PV 1/inverter_peak_power_dc".into(),
                    "'PV 1' states its inverter DC peak power: 2 kW. Enter this value only if documented: keep the document.".into()
                ),
                (
                    "/OnSiteGeneration/PV 1/inverter_type".into(),
                    "'PV 1' states its inverter: optimised inverter. Enter this value only if documented: keep the document.".into()
                ),
                (
                    "/OnSiteGeneration/PV 1/panels/0/peak_power".into(),
                    "'PV 1' states its peak power: 2.5 kWp. Enter this value only if documented: keep the document.".into()
                ),
            ]
        );
    }

    #[test]
    fn a_batterys_stated_details_need_evidence_and_blank_or_default_ones_do_not() {
        // Battery 3 states the defaults: age 5, grid charging yes, no export.
        let systems = r#"Systems
Name,Zone,Type,system_type,coords,extra_json
Battery 1,Z,ElectricBattery,ElectricBattery,"0,0,0","{""EnergySupply"":""mains elec"",""battery_age"":3,""battery_location"":""inside"",""grid_charging_possible"":false,""grid_exporting_possible"":"""",""power_limit_battery_import"":7.2}"
Battery 2,Z,ElectricBattery,ElectricBattery,"0,0,0","{""EnergySupply"":""second elec"",""grid_exporting_possible"":true}"
Battery 3,Z,ElectricBattery,ElectricBattery,"0,0,0","{""EnergySupply"":""third elec"",""battery_age"":5,""grid_charging_possible"":true,""grid_exporting_possible"":false}""#;
        let exposed = [box_walls(&BOX, &[0, 1]), gable_roof()].concat();
        let (_, _, notices) = run(&csv(
            SETTINGS,
            &exposed,
            &format!("{}\n\n{systems}", ground(&BOX)),
        ));
        // The location and import limit are observations: no document.
        assert_eq!(
            evidence_under(&notices, "/EnergySupply"),
            [
                (
                    "/EnergySupply/mains elec/ElectricBattery/battery_age".into(),
                    "'Battery 1' states its battery age: 3 years. Enter this value only if documented: keep the document.".into()
                ),
                (
                    "/EnergySupply/mains elec/ElectricBattery/grid_charging_possible".into(),
                    "'Battery 1' states its grid charging: no. Enter this value only if documented: keep the document.".into()
                ),
                (
                    "/EnergySupply/second elec/ElectricBattery/grid_exporting_possible".into(),
                    "'Battery 2' states its grid export: yes. Enter this value only if documented: keep the document.".into()
                ),
            ]
        );
    }

    #[test]
    fn stated_retrofit_insulation_a_filled_party_cavity_and_thatch_insulation_are_evidence() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.retain(|w| !w.starts_with("W01,"));
        for w in exposed.iter_mut() {
            // The default (no retrofit) is not evidence.
            let retrofit = match w.split(',').next() {
                Some("W00") => "true",
                Some("W02") => "false",
                _ => continue,
            };
            *w = w.replace(
                "\",",
                &format!("\",\"{{\"\"retrofit_insulation\"\":{retrofit}}}\""),
            );
        }
        exposed.push(
            "PW,Z,BuildingElementPartyWall,1,90,1,2.8,0,0,FALSE,FALSE,,\"8,0,0|8,6,0\",\"{\"\"party_wall_cavity_type\"\":\"\"filled_sealed\"\"}\"".into(),
        );
        exposed.extend(
            gable_roof().into_iter().map(|r| {
                format!("{r}\"{{\"\"thatched\"\":true,\"\"insulation_thickness\"\":150}}\"")
            }),
        );
        let floor = ground(&BOX).replace(
            "Name,Zone,Type,area,floor_type,coords\nFloor,Z,BuildingElementGround,48,Slab_no_edge_insulation,\"0,0,0|8,0,0|8,6,0|0,6,0\"",
            "Name,Zone,Type,area,floor_type,coords,extra_json\nFloor,Z,BuildingElementGround,48,Slab_no_edge_insulation,\"0,0,0|8,0,0|8,6,0|0,6,0\",\"{\"\"insulation_type\"\":\"\"retrofitted\"\",\"\"insulation_thickness\"\":100,\"\"insulation_thermal_conductivity\"\":0.022}\"",
        );
        let (_, errors, notices) = run(&csv(SETTINGS, &exposed, &floor));
        assert!(errors.is_empty(), "{errors:#?}");
        let found = evidence(&notices);
        let at = |element: &str, field: &str, message: &str| {
            (
                format!("/Zone/Z/BuildingElement/{element}/{field}"),
                format!(
                    "'{element}' states its {message}. {}",
                    crate::target_mappings::evidence_instruction(&format!(
                        "'{element}' states its {message}"
                    ))
                ),
            )
        };
        for expected in [
            at("W00", "retrofit_insulation", "retrofit insulation: yes"),
            at("PW", "party_wall_cavity_type", "party wall cavity: filled"),
            at(
                "Roof S",
                "insulation_thickness",
                "insulation thickness: 150 mm",
            ),
            at(
                "Floor",
                "insulation_thickness",
                "insulation thickness: 100 mm",
            ),
            at("Floor", "insulation_type", "insulation type: retrofitted"),
            at(
                "Floor",
                "insulation_thermal_conductivity",
                "insulation conductivity: 0.022 W/m.K",
            ),
        ] {
            assert!(found.contains(&expected), "{expected:?} in {found:#?}");
        }
        assert!(
            !found.iter().any(|(path, _)| path.contains("/W02/")),
            "{found:#?}"
        );
        // A floor insulated as built states the default type: no notice for it.
        let as_built = floor.replace("retrofitted", "as built");
        let (_, errors, notices) = run(&csv(SETTINGS, &exposed, &as_built));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(
            !evidence(&notices)
                .iter()
                .any(|(path, _)| path.ends_with("/Floor/insulation_type")),
            "{notices:#?}"
        );
    }

    #[test]
    fn a_u_value_in_the_construction_setting_is_not_evidence() {
        let settings = SETTINGS.replace(
            r#""{""wall_construction_type"":""cavity""}""#,
            r#""{""wall_construction_type"":""cavity"",""u_value"":0.4}""#,
        );
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(gable_roof());
        let (_, errors, notices) = run(&csv(&settings, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(
            evidence_under(&notices, "/Zone/").is_empty(),
            "{notices:#?}"
        );
    }

    /// The house with window W1 in the south wall W00; `extra` is the window's extra_json.
    fn window_house(extra: &str, sections: &str) -> String {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(gable_roof());
        exposed.push(format!(
            "W1,Z,BuildingElementTransparent,2,90,1,1.2,180,1,FALSE,FALSE,W00,\"1,0,0|2,0,0\",\"{{\"\"window_sections\"\":[{{\"\"window_type\"\":\"\"full opening\"\"}}]{}}}\"",
            extra.replace('"', "\"\"")
        ));
        let settings = format!("{SETTINGS}\nHEMIE_construction_window,\"{{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"single\"\",\"\"areal_heat_capacity\"\":0}}\"");
        csv(
            &settings,
            &exposed,
            &format!("{}\n\n{sections}", ground(&BOX)),
        )
    }

    fn window_construction(model: &Value) -> Value {
        let window = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|w| w["windows"].get(0).cloned())
            .expect("window");
        model["Zone"]["constructions"][window["construction"].as_str().unwrap()].clone()
    }

    /// A window's glazing sections share its whole width, and each has an opening type: every fault
    /// is one message on the field of the section that fixes it, and no schema text stands beside it.
    #[test]
    fn the_sections_of_a_window_share_its_width_and_each_has_an_opening_type() {
        let own = r#"{""window_sections"":[{""window_type"":""full opening""}]}"#;
        let check = |sections: Value| -> Vec<(String, String)> {
            let extra = json!({ "window_sections": sections })
                .to_string()
                .replace('"', "\"\"");
            let house = window_house("", "");
            assert!(house.contains(own));
            let (_, errors, _) = run(&house.replace(own, &extra));
            errors
                .into_iter()
                .map(|e| {
                    let field = e
                        .path
                        .split_once("/W1/")
                        .map_or(e.path.clone(), |p| p.1.into());
                    (field, e.message)
                })
                .collect()
        };
        let widths = |widths: &[Value]| -> Value {
            widths
                .iter()
                .map(|w| match w {
                    Value::Null => json!({"window_type": "closed"}),
                    w => json!({"window_type": "closed", "width_fraction": w}),
                })
                .collect()
        };
        let one = |field: &str, message: &str| vec![(field.to_string(), message.to_string())];
        let width =
            |n: usize, message: &str| one(&format!("window_sections/{n}/width_fraction"), message);
        let blank = Value::Null;
        for good in [
            json!([1]),
            json!([null]),
            json!([0.7, 0.3]),
            json!([0.4, null]),
            json!([null, null]),
            json!([0.6, 0.3, null]),
            // HEMIE takes a total within 0.02 of 1.
            json!([0.33, 0.33, 0.33]),
            json!([0.505, 0.505]),
        ] {
            assert_eq!(check(widths(good.as_array().unwrap())), [], "{good}");
        }
        for (stated, n, message) in [
            (json!([0.7, 0.7]), 1, "The section widths add up to 140%. Change the widths to add up to 100%."),
            (json!([0.3, 0.3]), 1, "The section widths add up to 60%. Change the widths to add up to 100%."),
            (json!([0.51, 0.51]), 1, "The section widths add up to 102%. Change the widths to add up to 100%."),
            (json!([0.49, 0.49]), 1, "The section widths add up to 98%. Change the widths to add up to 100%."),
            (json!([1, null]), 0, "The section widths add up to 100%, so section 2 has no width. Change the widths to add up to less than 100%."),
            (json!([null, 0.7, null, 0.5]), 3, "The section widths add up to 120%, so sections 1 and 3 have no width. Change the widths to add up to less than 100%."),
            (json!([0.6, 0.3, 0.1, null]), 2, "The section widths add up to 100%, so section 4 has no width. Change the widths to add up to less than 100%."),
            (json!([0.5, 0]), 1, "The width of section 2 is 0%. Enter a width above 0% and no more than 100%."),
            (json!([-0.2, 0.5]), 0, "The width of section 1 is -20%. Enter a width above 0% and no more than 100%."),
            (json!([null, 1.5]), 1, "The width of section 2 is 150%. Enter a width above 0% and no more than 100%."),
            (json!([null, "wide"]), 1, "The width of section 2 is not a number. Enter a width above 0% and no more than 100%."),
        ] {
            assert_eq!(check(widths(stated.as_array().unwrap())), width(n, message), "{stated}");
        }
        // One section is the whole window, so its width is cleared; the editor shows none.
        for (stated, message) in [
            (
                json!(0.5),
                "The one glazing section is 50% of the window's width. Add a glazing section, then remove that section.",
            ),
            (
                json!(1.5),
                "The one glazing section is 150% of the window's width. Add a glazing section, then remove that section.",
            ),
            (
                json!("wide"),
                "The one glazing section's width is not a number. Add a glazing section, then remove that section.",
            ),
        ] {
            assert_eq!(check(widths(&[stated])), one("window_sections", message));
        }
        // Each wrong width is named; the total is checked when each width can be read.
        assert_eq!(check(widths(&[json!(0), json!(1.5)])).len(), 2);
        // An opening type blank in any section; a window with one keeps its own words.
        let unset =
            "Window 'W1' does not state its opening type. Choose its opening type on the window.";
        for none in [
            json!([]),
            json!([{}]),
            json!([{"window_type": ""}]),
            json!(null),
        ] {
            assert_eq!(check(none.clone()), one("window_sections", unset), "{none}");
        }
        assert_eq!(
            check(
                json!([{"window_type": "closed", "width_fraction": blank}, {"window_type": ""}, {}])
            ),
            [
                (
                    "window_sections/1/window_type".to_string(),
                    "Choose the opening type of section 2.".to_string()
                ),
                (
                    "window_sections/2/window_type".to_string(),
                    "Choose the opening type of section 3.".to_string()
                ),
            ]
        );
    }

    /// The blank field shows what HEMIE takes from the frame material (`FrameMaterial.frame_area_fraction`:
    /// 0.3 for wood or PVC, 0.2 for metal); a stated fraction is the window's own.
    #[test]
    fn a_windows_blank_frame_fraction_and_g_value_show_what_its_frame_and_glazing_give() {
        let given = |extra: &str, stated: bool| {
            run_derived(&window_house(extra, ""))
                .0
                .into_iter()
                .filter(|d| {
                    d.path == "/Window Elements/W1"
                        && d.field != "security_risk"
                        && d.stated == stated
                })
                .map(|d| (d.field, d.value, d.from.unwrap_or_default()))
                .collect::<Vec<_>>()
        };
        let shown = |extra: &str| given(extra, false);
        let frame = |value: f64| {
            (
                "frame_area_fraction".to_string(),
                json!(value),
                "the frame material".to_string(),
            )
        };
        let glass = |value: f64| {
            (
                "g_value".to_string(),
                json!(value),
                "the glazing type".to_string(),
            )
        };
        assert_eq!(
            shown(r#","glazing_type":"triple""#),
            [frame(0.3), glass(0.68)]
        );
        assert_eq!(
            shown(r#","frame_material":"metal","glazing_type":"single","u_value":1.4"#),
            [frame(0.2), glass(0.85)]
        );
        // A stated one takes none; the editor's chip gets the value it goes back to.
        let own = r#","glazing_type":"triple","frame_area_fraction":0.25,"g_value":0.5"#;
        assert_eq!(shown(own), []);
        assert_eq!(given(own, true), [frame(0.3), glass(0.68)]);
    }

    #[test]
    fn a_documented_window_still_needs_its_frame_material_or_frame_fraction() {
        let no_frame = |extra: &str| {
            window_house(extra, "").replace("\"\"frame_material\"\":\"\"wood or PVC\"\",", "")
        };
        let (_, errors, _) = run(&no_frame(r#","u_value":1.4,"g_value":0.6"#));
        assert!(
            errors
                .iter()
                .any(|e| e.message.contains("frame_material")
                    || e.message.contains("frame material")),
            "{errors:#?}"
        );
        let (_, errors, _) = run(&no_frame(
            r#","u_value":1.4,"g_value":0.6,"frame_area_fraction":0.25"#,
        ));
        assert!(
            !errors
                .iter()
                .any(|e| e.message.contains("frame_material")
                    || e.message.contains("frame material")),
            "{errors:#?}"
        );
        // A window in a party wall uses no frame area fraction (`window.py` `_party_window_building_element`).
        let party = no_frame(r#","u_value":1.4,"g_value":0.6"#)
            .lines()
            .map(|line| {
                if line.starts_with("W00,") {
                    "W00,Z,BuildingElementPartyWall,1,90,8,2.8,180,0,FALSE,FALSE,,\"0,0,0|8,0,0\","
                        .to_string()
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        assert!(party.contains("W00,Z,BuildingElementPartyWall"));
        let (_, errors, _) = run(&party);
        // No frame error; any error left is about the box's door, now a party door.
        assert!(
            errors
                .iter()
                .all(|e| e.message.contains("party or sheltered door")),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_window_takes_hemies_glazing_and_frame_values_unless_it_states_them() {
        let (model, errors, notices) = run(&window_house("", ""));
        assert!(errors.is_empty(), "{errors:#?}");
        let c = window_construction(&model);
        assert!(c.get("g_value").is_none() && c.get("frame_area_fraction").is_none());
        assert!(!notices.iter().any(|n| n.message.contains("g-value")));
        let (model, errors, notices) = run(&window_house(
            r#","g_value":0.63,"frame_area_fraction":0.2"#,
            "",
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let c = window_construction(&model);
        assert_eq!(
            (&c["g_value"], &c["frame_area_fraction"]),
            (&json!(0.63), &json!(0.2))
        );
        let found = evidence(&notices);
        for (field, message) in [
            ("g_value", "g-value: 0.63"),
            ("frame_area_fraction", "frame area fraction: 0.2"),
        ] {
            let expected = (
                format!("/Zone/Z/BuildingElement/W1/{field}"),
                format!(
                    "'W1' states its {message}. Enter this value only if documented: keep the document."
                ),
            );
            assert!(found.contains(&expected), "{expected:?} in {found:#?}");
        }
    }

    #[test]
    fn a_roof_with_no_insulation_location_is_uninsulated_and_says_so() {
        let (_, errors, notices) = run(&house(gable_roof()));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(
            notices.iter().any(|n| n.message.contains("'Roof S', 'Roof N' state no insulation location, so HEM:EPC models no roof insulation")),
            "{notices:#?}"
        );
        // A thickness with no location would be ignored, so it fails.
        let text = house(gable_roof()).replace(
            "IsExistingBuilding,TRUE",
            "IsExistingBuilding,TRUE\nHEMIE_construction_unheated_pitched_roof,\"{\"\"insulation_thickness\"\":270}\"",
        );
        let (_, errors, _) = run(&text);
        assert!(
            errors
                .iter()
                .any(|e| e.path.ends_with("/Roof S/insulation_location")
                    && e.message
                        .contains("state an insulation thickness but no insulation location")),
            "{errors:#?}"
        );
    }

    pub(super) fn orchestrator_schema() -> Value {
        serde_json::from_str(include_str!(
            "../../../data/schemas/hem_epc_orchestrator_input.schema.json"
        ))
        .unwrap()
    }

    /// The fields of a HEMIE construction type, from the schema's construction definitions.
    pub(super) fn construction_fields(schema: &Value, construction_type: &str) -> BTreeSet<String> {
        let mapping = &schema["$defs"]["Geometry"]["properties"]["constructions"]
            ["additionalProperties"]["discriminator"]["mapping"];
        let name = mapping[construction_type]
            .as_str()
            .unwrap()
            .rsplit('/')
            .next()
            .unwrap();
        schema["$defs"][name]["properties"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect()
    }

    #[test]
    fn an_element_states_every_detail_its_construction_type_takes_and_no_other() {
        let schema = orchestrator_schema();
        let mapping = schema["$defs"]["Geometry"]["properties"]["constructions"]
            ["additionalProperties"]["discriminator"]["mapping"]
            .as_object()
            .unwrap()
            .clone();
        let details: BTreeSet<&str> = roof_details()
            .chain(loft_details())
            .chain(heated_roof_details())
            .chain(floor_details())
            .chain(SURFACE)
            .collect();
        for construction_type in mapping.keys() {
            let fields = construction_fields(&schema, construction_type);
            let keys = element_override_keys(construction_type);
            // HEMIE rejects a field its construction type does not take.
            for key in &keys {
                assert!(
                    fields.contains(*key),
                    "{construction_type} does not take {key}"
                );
            }
            // Every roof, floor and outside surface detail HEMIE takes can be stated.
            for key in fields.iter().filter(|f| details.contains(f.as_str())) {
                assert!(
                    keys.contains(&key.as_str()),
                    "{construction_type} takes {key}"
                );
            }
        }
    }

    #[test]
    fn roof_floor_and_outside_surface_details_reach_their_constructions() {
        let roof = gable_roof()
            .into_iter()
            .map(|r| format!("{r}\"{{\"\"insulation_location\"\":\"\"at_joists\"\",\"\"joist_depth\"\":100,\"\"percentage_area_of_timber_joists\"\":12,\"\"ceiling_thickness\"\":15,\"\"roof_characteristics\"\":\"\"Lined with boards and felt\"\",\"\"insulation_thermal_conductivity\"\":0.035,\"\"surface_material\"\":\"\"Slate\"\",\"\"finish\"\":\"\"Dense, dark slate\"\"}}\""))
            .collect();
        let mut text = house(roof).replace(
            "IsExistingBuilding,TRUE",
            // The setting's colour gives way where an element describes its own surface.
            "IsExistingBuilding,TRUE\nHEMIE_construction_unheated_pitched_roof,\"{\"\"colour\"\":\"\"Dark\"\"}\"",
        );
        text = text.replace(
            "Name,Zone,Type,area,floor_type,coords\nFloor,Z,BuildingElementGround,48,Slab_no_edge_insulation,\"0,0,0|8,0,0|8,6,0|0,6,0\"",
            "Name,Zone,Type,area,floor_type,coords,extra_json\nFloor,Z,BuildingElementGround,48,Slab_no_edge_insulation,\"0,0,0|8,0,0|8,6,0|0,6,0\",\"{\"\"insulation_type\"\":\"\"retrofitted\"\",\"\"insulation_thermal_conductivity\"\":0.022}\"",
        );
        text = text.replacen(
            "W00,Z,BuildingElementOpaque,1,90,1,2.8,0,0,FALSE,FALSE,,\"0,0,0|8,0,0\",",
            "W00,Z,BuildingElementOpaque,1,90,1,2.8,0,0,FALSE,FALSE,,\"0,0,0|8,0,0\",\"{\"\"surface_material\"\":\"\"Brick\"\",\"\"finish\"\":\"\"Light buff\"\"}\"",
            1,
        );
        let (model, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        let schema = orchestrator_schema();
        let geometry = json!({"$ref": "#/$defs/Geometry", "$defs": schema["$defs"]});
        let validator = jsonschema::validator_for(&geometry).unwrap();
        let invalid: Vec<String> = validator
            .iter_errors(&model["Zone"])
            .map(|e| format!("{}: {e}", e.instance_path()))
            .collect();
        assert!(invalid.is_empty(), "{invalid:#?}");
        let constructions = model["Zone"]["constructions"].as_object().unwrap();
        let of = |kind: &str| {
            constructions
                .values()
                .filter(|c| c["construction_type"] == kind)
                .cloned()
                .collect::<Vec<_>>()
        };
        let roof = &of("unheated_pitched_roof")[0];
        assert_eq!(roof["joist_depth"], 100.0);
        assert_eq!(roof["percentage_area_of_timber_joists"], 12.0);
        assert_eq!(roof["ceiling_thickness"], 15.0);
        assert_eq!(roof["roof_characteristics"], "Lined with boards and felt");
        assert_eq!(roof["insulation_thermal_conductivity"], 0.035);
        assert_eq!(
            (&roof["surface_material"], &roof["finish"]),
            (&json!("Slate"), &json!("Dense, dark slate"))
        );
        assert!(roof.get("colour").is_none(), "{roof:#?}");
        let floor = &of("not_edge_insulated_ground_attached_floor")[0];
        assert_eq!(floor["insulation_type"], "retrofitted");
        assert_eq!(floor["insulation_thermal_conductivity"], 0.022);
        let walls = of("external_wall");
        assert!(
            walls
                .iter()
                .any(|w| w["surface_material"] == "Brick" && w["finish"] == "Light buff"),
            "{walls:#?}"
        );
    }

    #[test]
    fn a_surface_material_without_its_finish_stops_naming_the_element() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed[0] = exposed[0].replace("\",", "\",\"{\"\"surface_material\"\":\"\"Brick\"\"}\"");
        exposed.extend(gable_roof());
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(
            errors.iter().any(|e| e.path.ends_with("/W00")
                && e.message
                    .contains("only part of the outside surface. Give its finish too")),
            "{errors:#?}"
        );
        // On the fabric default, the error names the row.
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(gable_roof());
        let settings = SETTINGS.replace(
            r#"{""wall_construction_type"":""cavity""}"#,
            r#"{""wall_construction_type"":""cavity"",""finish"":""Light buff""}"#,
        );
        let (_, errors, _) = run(&csv(&settings, &exposed, &ground(&BOX)));
        assert!(
            errors.iter().any(|e| e.path == "/Metadata/HEMIE_construction_external_wall"
                && e.message.starts_with(
                    "The external wall fabric default states only part of the outside surface. Give its surface material too"
                )),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_detail_the_construction_type_does_not_take_names_the_element() {
        let roof = gable_roof()
            .into_iter()
            .map(|r| format!("{r}\"{{\"\"thatched\"\":true,\"\"joist_depth\"\":100}}\""))
            .collect();
        let (_, errors, _) = run(&house(roof));
        assert!(
            errors.iter().any(|e| e.path.ends_with("/Roof S")
                && e.message.contains(
                    "states the joist depth, which HEM:EPC does not take for a thatched roof"
                )),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_thatched_roofs_material_and_finish_stop_naming_the_plane_and_keep_the_colour() {
        // A thatched roof takes no surface material: its planes' material and finish used to
        // be dropped, with the setting's colour cleared.
        let roof = gable_roof()
            .into_iter()
            .map(|r| format!("{r}\"{{\"\"thatched\"\":true,\"\"surface_material\"\":\"\"Slate\"\",\"\"finish\"\":\"\"Dense, dark slate\"\"}}\""))
            .collect();
        let text = house(roof).replace(
            "IsExistingBuilding,TRUE",
            "IsExistingBuilding,TRUE\nHEMIE_construction_thatched_roof,\"{\"\"colour\"\":\"\"Dark\"\"}\"",
        );
        let (_, errors, _) = run(&text);
        for plane in ["Roof S", "Roof N"] {
            assert!(
                errors.iter().any(|e| e.path.ends_with(&format!("/{plane}"))
                    && e.message.contains("states a surface material or finish, which HEM:EPC does not take for a thatched roof")),
                "{errors:#?}"
            );
        }
        // A colour of its own is taken over the setting's.
        let roof = gable_roof()
            .into_iter()
            .map(|r| format!("{r}\"{{\"\"thatched\"\":true,\"\"colour\"\":\"\"Light\"\"}}\""))
            .collect();
        let (model, errors, _) = run(&house(roof).replace(
            "IsExistingBuilding,TRUE",
            "IsExistingBuilding,TRUE\nHEMIE_construction_thatched_roof,\"{\"\"solar_absorption_coefficient\"\":0.5}\"",
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &model["Zone"]["building_parts"]["Main"]["roof"];
        let construction = &model["Zone"]["constructions"][roof["construction"].as_str().unwrap()];
        assert_eq!(construction["colour"], "Light");
        assert!(
            construction.get("solar_absorption_coefficient").is_none(),
            "{construction:#?}"
        );
    }

    #[test]
    fn a_lofts_insulation_location_sets_cold_or_warm_and_thatch_its_own_roof() {
        let roof = |extra: &str| {
            let model = house(gable_roof().iter().map(|r| format!("{r}{extra}")).collect());
            let (model, errors, notices) = run(&model);
            assert!(errors.is_empty(), "{errors:#?}");
            // The geometry is valid HEMIE input.
            let schema: Value = serde_json::from_str(include_str!(
                "../../../data/schemas/hem_epc_orchestrator_input.schema.json"
            ))
            .unwrap();
            let geometry = json!({"$ref": "#/$defs/Geometry", "$defs": schema["$defs"]});
            let validator = jsonschema::validator_for(&geometry).unwrap();
            let invalid: Vec<String> = validator
                .iter_errors(&model["Zone"])
                .map(|e| format!("{}: {e}", e.instance_path()))
                .collect();
            assert!(invalid.is_empty(), "{invalid:#?}");
            let roof = model["Zone"]["building_parts"]["Main"]["roof"].clone();
            let kind = model["Zone"]["constructions"][roof["construction"].as_str().unwrap()]
                ["construction_type"]
                .clone();
            (roof["roof_type"].clone(), kind, notices)
        };
        let at =
            |location: &str| roof(&format!(r#""{{""insulation_location"":""{location}""}}""#)).0;
        assert_eq!(at("at_rafters"), "Warm Pitched (Unheated)");
        assert_eq!(at("at_joists"), "Cold Pitched (Unheated)");
        assert_eq!(at("unknown"), "Unknown Pitched (Unheated)");
        // A thatched roof, with a stated mass distribution class that is reported.
        let (roof_type, kind, notices) =
            roof(r#""{""thatched"":true,""mass_distribution_class"":""I""}""#);
        assert_eq!(
            (roof_type, kind),
            (json!("Thatched Pitched (Unheated)"), json!("thatched_roof"))
        );
        assert!(
            notices.iter().any(|n| n.code == TARGET_EVIDENCE
                && n.message
                    == "'Roof S' states its mass distribution class: I. Enter this value only if documented: keep the document."),
            "{notices:#?}"
        );
    }

    #[test]
    fn a_roof_location_that_does_not_describe_the_roof_is_refused_with_its_equivalent() {
        // A loft's own "above joists": the element's field is named.
        let loft = house(
            gable_roof()
                .iter()
                .map(|r| format!(r#"{r}"{{""insulation_location"":""above_joists""}}""#))
                .collect(),
        );
        let errors = run(&loft).1;
        assert!(
            errors.iter().any(|e| e.path.ends_with("/insulation_location")
                && e.message.contains("'Above joists', which is not a location for a pitched roof. HEM:EPC models both as a warm roof. Choose 'At rafters'.")),
            "{errors:#?}"
        );
        // A flat roof's fabric default at the rafters: the default is named.
        let flat_roof = vec![plane(
            "Roof",
            2,
            &[[0.0, 0.0], [8.0, 0.0], [8.0, 6.0], [0.0, 6.0]],
            0.0,
            0.0,
            false,
        )];
        for location in ["at_rafters", "at_joists_and_rafters"] {
            let flat = house(flat_roof.clone()).replace(
                "HEMIE_age_band,I",
                &format!("HEMIE_age_band,I\nHEMIE_construction_flat_roof,\"{{\"\"insulation_location\"\":\"\"{location}\"\"}}\""),
            );
            let errors = run(&flat).1;
            assert!(
                errors
                    .iter()
                    .any(|e| e.path == "/Metadata/HEMIE_construction_flat_roof"
                        && e.message.contains(
                            "which is not a location for a flat roof. HEM:EPC models both as a warm roof. Choose 'Above joists (warm roof)' in Global Settings > Fabric."
                        )),
                "{location}: {errors:#?}"
            );
        }
        // Every location offered agrees with HEMIE's roof model.
        for (flat, location, kind) in [
            (true, "at_joists", "Cold"),
            (true, "above_joists", "Warm"),
            (true, "unknown", "Unknown"),
            (false, "at_joists", "Cold"),
            (false, "at_joists_and_rafters", "Cold"),
            (false, "at_rafters", "Warm"),
            (false, "unknown", "Unknown"),
        ] {
            assert_eq!(roof_kind(Some(location), flat), kind, "{location}");
        }
    }

    #[test]
    fn a_typed_orientation_offset_is_read_and_text_fails() {
        let with = |offset: &str| {
            let csv = window_house("", "").replacen(
                "IsExistingBuilding,TRUE",
                &format!("IsExistingBuilding,TRUE\nGlobalOrientationOffset,{offset}"),
                1,
            );
            run(&csv)
        };
        let (zero, errors, _) = with("0");
        assert!(errors.is_empty(), "{errors:#?}");
        let (padded, errors, _) = with("045");
        assert!(errors.is_empty(), "{errors:#?}");
        let (turned, _, _) = with("45");
        assert_eq!(padded["Zone"], turned["Zone"]);
        assert_ne!(padded["Zone"], zero["Zone"]);
        let (_, errors, _) = with("north");
        assert!(
            errors
                .iter()
                .any(|e| e.path == "/Metadata/GlobalOrientationOffset"),
            "{errors:#?}"
        );
    }

    #[test]
    fn names_that_read_as_numbers_stay_names() {
        let csv = window_house("", "")
            .replace("\nZ,Zone\n", "\n007,Zone\n")
            .replace(",Z,", ",007,")
            .replace("\nW00,", "\n1,")
            .replace(",W00,", ",1,")
            .replace("\nW1,", "\n2,");
        assert!(csv.contains("\n1,007,BuildingElementOpaque") && csv.contains("\n2,007,"));
        let (model, errors, _) = run(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let windows: usize = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| w["windows"].as_array().map_or(0, Vec::len))
            .sum();
        assert_eq!(windows, 1);
    }

    #[test]
    fn a_window_with_a_vent_drawn_in_it_has_a_trickle_vent() {
        let window_notices = |extra: &str, rows: &str| {
            let (model, errors, notices) = run(&window_house(extra, rows));
            assert!(errors.is_empty(), "{errors:#?}");
            let window = model["Zone"]["building_parts"]["Main"]["walls"]
                .as_array()
                .unwrap()
                .iter()
                .find_map(|w| w["windows"].get(0).cloned())
                .expect("window");
            let trickle: Vec<String> = notices
                .into_iter()
                .map(|n| n.message)
                .filter(|m| m.contains("trickle"))
                .collect();
            (window, trickle)
        };
        let window = |extra: &str, rows: &str| window_notices(extra, rows).0;
        let vent = "Ventilation Systems\nName,Type,parent_element,host_element,area_cm2,vent_type,coords,extra_json\nTrickle,Vents,W1,,40,,,";
        assert_eq!(window("", vent)["has_trickle_vent"], true);
        // Derived from the drawn vents, not a stated flag: a flag an older file holds with no vent gives none.
        assert!(window(r#","has_trickle_vent":true"#, "")
            .get("has_trickle_vent")
            .is_none());
        assert!(window("", "").get("has_trickle_vent").is_none());
        // The flag is not dropped silently: the notice names the window and the fix.
        assert_eq!(
            window_notices(r#","has_trickle_vent":true"#, "").1,
            ["Window 'W1' is marked as having a trickle vent, but no air vent is drawn in it. The calculation uses none. To include one, add a trickle vent to 'W1', with its area."]
        );
        assert!(window_notices(r#","has_trickle_vent":true"#, vent)
            .1
            .is_empty());
    }

    /// One pass names every independent error: a window with no opening type still has its
    /// drawn shading checked, and the failed conversion still checks the vent that needs no
    /// geometry.
    #[test]
    fn a_failed_window_still_reports_its_shading_and_an_unhosted_vent() {
        let text = window_house("", "Ventilation Systems\nName,Type,parent_element,host_element,area_cm2,vent_type,coords,extra_json\nFan,MechanicalVentilation,,,,Intermittent MEV,,\n\nWindow Shading\nName,Zone,Type,linked_window,depth,height,distance,transparency\nO,Z,overhang,W1,0.5,,0.1,")
            .replace(r#""{""window_sections"":[{""window_type"":""full opening""}]}""#, "");
        let mut model = full_input();
        model["InfiltrationVentilation"]["MechanicalVentilation"] =
            json!({"Fan": {"vent_type": "Intermittent MEV"}});
        let (_, errors, notices) = run_on(&text, model);
        for expected in [
            "Window 'W1' does not state its opening type",
            "Window 'W1' has a drawn overhang 0.5 m deep",
            "Choose the wall or roof that holds 'Fan'.",
        ] {
            assert!(
                errors.iter().any(|e| e.message.starts_with(expected)),
                "{expected}: {errors:#?}"
            );
        }
        // One fault, one message: no notice gives the unhosted fan a position in an element.
        assert!(
            !notices
                .iter()
                .any(|n| n.path.starts_with("/Ventilation Systems/Fan")),
            "{notices:#?}"
        );
    }

    #[test]
    fn each_passive_vent_traces_to_its_vent_row() {
        let rows = "Ventilation Systems\nName,Type,parent_element,host_element,area_cm2,vent_type,coords,extra_json\nIn window,Vents,W1,,40,,,\nIn wall,Vents,,,30,,\"0.5,0,0\",";
        let (model, errors, vents) = run_traced(&window_house("", rows));
        assert!(errors.is_empty(), "{errors:#?}");
        let node = |row: &str| model.pointer(&vents[row]).cloned();
        assert_eq!(
            node("/InfiltrationVentilation/Vents/In window"),
            Some(json!({"area": 40.0}))
        );
        assert_eq!(
            node("/InfiltrationVentilation/Vents/In wall"),
            Some(json!({"area": 30.0}))
        );
        assert!(vents["/InfiltrationVentilation/Vents/In window"]
            .ends_with("/windows/0/passive_vents/0"));
    }

    /// A vent at the corner of a party wall and an outside wall goes in the outside wall, at every bearing, and a
    /// vent linked to a wall goes in that wall. (The builder refuses one in a party wall: `hosted_orientation`.)
    #[test]
    fn a_vent_at_a_party_walls_corner_goes_in_the_outside_wall() {
        let turn = |text: &str, degrees: f64| -> String {
            let (sin, cos) = degrees.to_radians().sin_cos();
            let point = |p: &str| -> Option<String> {
                let v: Vec<f64> = p
                    .split(',')
                    .map(crate::builder::parse_finite)
                    .collect::<Option<_>>()?;
                let [x, y, z] = v[..] else { return None };
                Some(format!(
                    "{:.3},{:.3},{z}",
                    x * cos - y * sin,
                    x * sin + y * cos
                ))
            };
            let cell = |cell: &str| {
                cell.split('|')
                    .map(point)
                    .collect::<Option<Vec<_>>>()
                    .map(|p| p.join("|"))
            };
            text.split('"')
                .map(|c| cell(c).unwrap_or_else(|| c.to_string()))
                .collect::<Vec<_>>()
                .join("\"")
        };
        for step in 0..24 {
            for (host, at, wall_type) in [
                ("", "8,6,0", "external"),
                ("", "8,5.995,0", "external"),
                ("", "7.995,0,0", "external"),
                ("W00", "8,0,0", "external"),
            ] {
                let rows = format!("Ventilation Systems\nName,Type,parent_element,host_element,area_cm2,vent_type,coords,extra_json\nTrickle,Vents,{host},,77,,\"{at}\",");
                let house = window_house("", &rows);
                let wall = house
                    .lines()
                    .find(|l| l.starts_with("W01,"))
                    .expect("the east wall");
                let party = wall.replace("BuildingElementOpaque", "BuildingElementPartyWall");
                let (model, errors, _) =
                    run_traced(&turn(&house.replace(wall, &party), f64::from(step) * 15.0));
                let label = format!("{step} {at} '{host}': {errors:?}");
                assert!(
                    errors.iter().all(|e| !e.message.contains("Trickle")),
                    "{label}"
                );
                let walls = model["Zone"]["building_parts"]["Main"]["walls"]
                    .as_array()
                    .expect(&label);
                let holding: Vec<_> = walls
                    .iter()
                    .filter(|w| w["passive_vents"][0]["area"] == 77.0)
                    .map(|w| w["wall_type"].as_str().unwrap())
                    .collect();
                assert_eq!(holding, [wall_type], "{label}");
            }
        }
    }

    /// The labels refusals quote are the editor's: each is a quoted string in its source.
    #[test]
    fn refusals_use_the_editors_labels() {
        let editor = "../../packages/geometry-editor/src/";
        for (file, labels) in [
            (
                "components/DormerBundleEditor.tsx",
                &DORMER_SHAPE_LABELS[..],
            ),
            ("lib/elementTypeMetadata.ts", &VENTILATION_LABELS[..]),
        ] {
            let path = format!("{}/{editor}{file}", env!("CARGO_MANIFEST_DIR"));
            let source = std::fs::read_to_string(&path).expect(&path);
            for label in labels {
                assert!(
                    source.contains(&format!("'{label}'")),
                    "{file} has no '{label}'"
                );
            }
        }
        // And the field names the messages give.
        assert!(include_str!("field_labels.json").contains(r#""floor_type": "Floor type""#));
        let dormer = format!(
            "{}/{editor}components/DormerBundleEditor.tsx",
            env!("CARGO_MANIFEST_DIR")
        );
        assert!(std::fs::read_to_string(&dormer)
            .unwrap()
            .contains("ariaLabel=\"Dormer shape\""));
    }

    /// The message of the one error whose path ends in `path_end`.
    fn refusal(text: &str, path_end: &str) -> String {
        let (_, errors, _) = run(text);
        let named: Vec<&ValidationError> = errors
            .iter()
            .filter(|e| e.path.ends_with(path_end))
            .collect();
        assert_eq!(named.len(), 1, "{errors:#?}");
        named[0].message.clone()
    }

    #[test]
    fn a_roof_far_from_every_storey_outline_stops_and_is_named() {
        let mut exposed = gable_roof();
        exposed.push(plane(
            "Far",
            2,
            &[[20.0, 20.0], [24.0, 20.0], [24.0, 23.0], [20.0, 23.0]],
            40.0,
            180.0,
            true,
        ));
        assert_eq!(
            refusal(&house(exposed), "/Far"),
            "Roof 'Far' covers no storey and is more than 0.6 m from every storey outline. Move the roof over its storeys."
        );
    }

    #[test]
    fn an_l_shaped_roof_slope_over_an_l_shaped_storey_converts() {
        // The middle of the L's corners (5, 5) lies outside the L and 2 m from its outline: the
        // roof is placed by a point inside it.
        let l: [P; 6] = [
            [0.0, 0.0],
            [12.0, 0.0],
            [12.0, 3.0],
            [3.0, 3.0],
            [3.0, 12.0],
            [0.0, 12.0],
        ];
        let mut exposed = box_walls(&l, &[0, 1]);
        exposed.push(plane("Roof", 2, &l, 30.0, 180.0, true));
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&l)));
        let roof: Vec<_> = errors
            .iter()
            .filter(|e| e.path.ends_with("/Roof"))
            .collect();
        assert!(roof.is_empty(), "{roof:#?}");
    }

    #[test]
    fn a_wall_inside_another_element_stops_and_is_named() {
        // A line in a wall is the builder's, for every target (`walls_in_walls`); HEMIE names it
        // once more only in another element.
        let mut exposed = gable_roof();
        exposed.push(wall("Inner", 0, [2.0, 0.0], [3.0, 0.0], 1.0).replace(",,\"", ",W00,\""));
        assert!(run(&house(exposed.clone()))
            .1
            .iter()
            .all(|e| !e.path.ends_with("/Inner")));
        exposed.pop();
        exposed.push(wall("Inner", 0, [2.0, 0.0], [3.0, 0.0], 1.0).replace(",,\"", ",Roof S,\""));
        assert_eq!(
            refusal(&house(exposed), "/Inner"),
            "'Inner' is a wall inside another element, which Vulcan does not convert for HEM:EPC. Draw 'Inner' as a wall of the storey outline."
        );
    }

    #[test]
    fn a_ground_floor_type_vulcan_does_not_know_stops_and_names_the_types() {
        let text = house(gable_roof()).replace("Slab_no_edge_insulation", "Raised");
        assert_eq!(
            refusal(&text, "/Floor/floor_type"),
            "Ground floor 'Floor' has floor type 'Raised', which Vulcan does not know. Choose its Floor type: Ground floor, no edge insulation; Ground floor, edge insulated; Suspended floor; Heated basement or Unheated basement."
        );
    }

    #[test]
    fn a_ventilation_row_of_a_type_vulcan_does_not_convert_stops_and_is_named() {
        let rows = |kind: &str| {
            format!("Ventilation Systems\nName,Type,parent_element,host_element,area_cm2,vent_type,coords,extra_json\nFlue,{kind},,,,,,")
        };
        assert_eq!(
            refusal(&window_house("", &rows("Chimney")), "/Flue"),
            "Ventilation 'Flue' has type 'Chimney', which Vulcan does not convert for HEM:EPC. Delete the ventilation, or add the ventilation again as an Air vent or a Ventilation system."
        );
        assert_eq!(
            refusal(&window_house("", &rows("")), "/Flue"),
            "Ventilation 'Flue' has no type, which Vulcan does not convert for HEM:EPC. Delete the ventilation, or add the ventilation again as an Air vent or a Ventilation system."
        );
    }

    #[test]
    fn a_fan_whose_parent_element_is_a_window_is_a_mechanical_vent_in_it() {
        let rows = "Ventilation Systems\nName,Type,parent_element,host_element,area_cm2,vent_type,coords,extra_json\nFan,MechanicalVentilation,W1,,,Intermittent MEV,,\nTrickle,Vents,W1,,40,,,";
        let (model, errors, _) = run(&window_house("", rows));
        assert!(errors.is_empty(), "{errors:#?}");
        let window = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|w| w["windows"].get(0).cloned())
            .expect("window");
        assert_eq!(window["passive_vents"], json!([{"area": 40.0}]));
        assert_eq!(
            window["mechanical_vents"]["Fan"]["vent_system"],
            "Intermittent MEV"
        );
    }

    /// HEM:EPC takes a vent's height from its host and refuses one below 1 m above the
    /// ventilation zone base, so the check stops it before the run, with its height and the fix.
    #[test]
    fn a_vent_hem_epc_would_place_below_1_m_stops_before_the_run() {
        let fan = |host: &str, position: &str| {
            let rows = format!("Ventilation Systems\nName,Type,parent_element,host_element,area_cm2,vent_type,coords,extra_json\nFan,MechanicalVentilation,{host},,,Intermittent MEV,,\"{{\"\"vent_position\"\":\"\"{position}\"\"}}\"");
            let (_, errors, _) = run(&window_house("", &rows));
            errors
                .into_iter()
                .filter(|e| e.path == "/Ventilation Systems/Fan")
                .map(|e| e.message)
                .collect::<Vec<_>>()
        };
        // The ground storey's wall: its ceiling is 2.55 m, so the bottom is 0 m and the middle
        // 1.275 m. The upper storey's bottom is 2.8 m; the window's bottom is 1.1 m.
        assert_eq!(fan("W00", "bottom"), ["HEM:EPC puts ventilation system 'Fan' at the bottom of 'W00', 0.00 m above the ventilation zone base. HEM:EPC takes it only from 1 m to 60 m above that base. Set Position in host to middle or top, or move 'Fan' to a higher wall, window or door."]);
        assert!(fan("W00", "middle").is_empty());
        assert!(fan("W10", "bottom").is_empty());
        assert!(fan("W1", "bottom").is_empty());
    }

    /// A fan on a roof goes in the nearest outside wall of the labelled room under its point,
    /// else in the nearest outside wall of its storey, with a notice saying which.
    #[test]
    fn a_roof_fan_goes_in_an_outside_wall_of_its_room() {
        let fan = |point: &str, labels: &str| {
            let rows = format!("Ventilation Systems\nName,Type,parent_element,host_element,area_cm2,vent_type,coords,extra_json\nFan,MechanicalVentilation,Roof N,,,Intermittent MEV,\"{point},2\",{labels}");
            let mut model = full_input();
            model["InfiltrationVentilation"]["MechanicalVentilation"] =
                json!({"Fan": {"vent_type": "Intermittent MEV"}});
            let (model, errors, notices) = run_on(&window_house("", &rows), model);
            // The test has no schema for the system itself: only the vent's place is checked.
            assert!(
                !errors
                    .iter()
                    .any(|e| e.path.starts_with("/Ventilation Systems")),
                "{errors:#?}"
            );
            let hosts = model["Zone"]["building_parts"]["Main"]["walls"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|w| w["mechanical_vents"].get("Fan").is_some())
                .count();
            assert_eq!(hosts, 1);
            notices
                .into_iter()
                .find(|n| n.path == "/Ventilation Systems/Fan" && n.message.contains("roof"))
                .expect("a notice on the fan")
                .message
        };
        let labels = |room: &str| {
            format!(
                "\n\nSpace Labels\nName,Zone,storey,room_type,coords\nRoom,Z,1,bedroom,\"{room}\""
            )
        };
        // A bedroom on floor 1 in the north-west corner: the north wall is nearest the fan.
        assert_eq!(
            fan("1,5.5", &labels("0,3,1|4,3,1|4,6,1|0,6,1")),
            "Ventilation system 'Fan' is in the roof ('Roof N'). HEM:EPC takes it in a wall, window or door only, so the run takes it at 'W12', an outside wall of its room. Its wind facade and height come from that wall."
        );
        // A top-floor room with no outside wall: the nearest outside wall of floor 1, the south.
        let notice = fan("3,2.5", &labels("2,1.5,1|4,1.5,1|4,3.5,1|2,3.5,1"));
        assert!(
            notice
                .contains("at 'W10', the nearest outside wall of its storey, as its room has none"),
            "{notice}"
        );
        // No room under it: the same, on the top storey under the roof.
        let notice = fan("1,5.5", "");
        assert!(
            notice.contains("at 'W12', the nearest outside wall of its storey"),
            "{notice}"
        );
    }

    #[test]
    fn an_element_states_its_own_age_band_and_construction() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed[2] = exposed[2].replace(
            "\",",
            "\",\"{\"\"age_band\"\":\"\"K\"\",\"\"wall_construction_type\"\":\"\"timber frame\"\"}\"",
        );
        exposed.extend(gable_roof());
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let walls = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap();
        let own: Vec<&Value> = walls.iter().filter(|w| w["age_band"] == "K").collect();
        assert_eq!(own.len(), 1, "{walls:#?}");
        let key = own[0]["construction"].as_str().unwrap();
        assert_eq!(
            model["Zone"]["constructions"][key]["wall_construction_type"],
            "timber frame"
        );
        // The other walls keep the model's band and construction.
        let other = walls.iter().find(|w| w.get("age_band").is_none()).unwrap();
        let key = other["construction"].as_str().unwrap();
        assert_eq!(
            model["Zone"]["constructions"][key]["wall_construction_type"],
            "cavity"
        );
    }

    /// An extension of another band on a filled house, or one whose EPC gives the wall's U-value: as built in a
    /// file of version 7, the row's in an older one. A flat roof of another band is as built, not uninsulated.
    #[test]
    fn an_element_of_another_band_does_not_take_the_rows_insulation_from_file_version_7() {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed[2] = exposed[2].replace("\",", "\",\"{\"\"age_band\"\":\"\"K\"\"}\"");
        exposed.extend(
            gable_roof()
                .into_iter()
                .map(|roof| roof + r#""{""age_band"":""K""}""#),
        );
        for (fact, value) in [
            ("retrofit_insulation", json!(true)),
            ("u_value", json!(0.31)),
        ] {
            for (version, takes) in [(6, true), (7, false)] {
                let settings = SETTINGS.replace(
                    r#"""wall_construction_type"":""cavity"""#,
                    &format!(r#"""wall_construction_type"":""cavity"",""{fact}"":{value}"#),
                );
                assert_ne!(settings, SETTINGS);
                let settings = format!(
                    "{settings}\nVulcanCsvVersion,{version}\nHEMIE_construction_unheated_pitched_roof,\"{{\"\"insulation_location\"\":\"\"joists\"\",\"\"insulation_thickness\"\":270}}\""
                );
                let (model, errors, _) = run(&csv(&settings, &exposed, &ground(&BOX)));
                assert!(errors.is_empty(), "{errors:#?}");
                let part = &model["Zone"]["building_parts"]["Main"];
                let construction = |of: &Value| {
                    model["Zone"]["constructions"][of["construction"].as_str().unwrap()].clone()
                };
                let walls = part["walls"].as_array().unwrap();
                let own = construction(walls.iter().find(|w| w["age_band"] == "K").unwrap());
                let other =
                    construction(walls.iter().find(|w| w.get("age_band").is_none()).unwrap());
                assert_eq!(
                    own.get(fact) == Some(&value),
                    takes,
                    "{fact} {version}: {own}"
                );
                assert_eq!(own["wall_construction_type"], "cavity");
                assert_eq!(other[fact], value);
                let roof = construction(&part["roof"]);
                assert_eq!(
                    roof["insulation_location"],
                    if takes { "joists" } else { "unknown" }
                );
                assert_eq!(roof.get("insulation_thickness").is_some(), takes, "{roof}");
            }
        }
    }

    #[test]
    fn min_rectangle_and_edge_orientation_follow_hemie() {
        // A box turned 30 degrees: the rectangle's edges keep the ring's bearings.
        let (s, c) = 30f64.to_radians().sin_cos();
        let ring: Vec<P> = BOX
            .iter()
            .map(|p| [p[0] * c - p[1] * s, p[0] * s + p[1] * c])
            .collect();
        let rect = min_rectangle(&ring);
        assert!((signed_area(&rect) - 48.0).abs() < 1e-9);
        let reference = sub(ring[1], ring[0]);
        let reference_orientation = outward_bearing(ring[0], ring[1]);
        for i in 0..4 {
            let edge = sub(ring[(i + 1) % 4], ring[i]);
            let expected = outward_bearing(ring[i], ring[(i + 1) % 4]);
            assert!(
                bearing_gap(
                    edge_orientation(reference_orientation, reference, edge),
                    expected
                ) < 1e-9
            );
        }
    }

    /// One term: the crate's source (messages and comments alike) names HEM:EPC, never the
    /// older phrases below. A plain text search, so it cannot miss a wrapped string.
    #[test]
    fn source_says_hem_epc() {
        let mut dirs = vec![std::path::PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src"
        ))];
        while let Some(dir) = dirs.pop() {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    dirs.push(path);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    let text = std::fs::read_to_string(&path).unwrap();
                    for old in [
                        concat!("existing-building", " EPC"),
                        concat!("existing-building", " converter"),
                    ] {
                        assert!(
                            !text.contains(old),
                            "{}: say HEM:EPC, not '{old}'",
                            path.display()
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn a_room_takes_its_slope_rectangle_turned_under_hip_turn_and_its_eaves_from_hip_turn() {
        // A slope with 10 m eaves facing south and 12 m sides leaning 67.5° from them: its
        // minimum rectangle lies along the sides, turned off the eaves.
        let (c, s) = (
            12.0 * 67.5f64.to_radians().cos(),
            12.0 * 67.5f64.to_radians().sin(),
        );
        let pts: Vec<P> = vec![[0.0, 0.0], [10.0, 0.0], [10.0 + c, s], [c, s]];
        let orient = |e: P| outward_bearing([0.0, 0.0], e);
        let (way, square) = slope(&pts, 180.0, &orient);
        let eaves = eaves_way(&pts, 180.0, &orient).1;
        assert!(dist(square, eaves) > 0.1, "the two axes differ");
        let near = |a: P, b: P| dist(a, b) < 1e-9;
        // The slope's direction turned from its rectangle's just under HIP_TURN: the rectangle.
        assert!(near(
            room_axis(&pts, way - (HIP_TURN - 0.1), &orient),
            square
        ));
        // Turned HIP_TURN or more: the eaves. The boundary is inclusive, and the angle here is
        // exact: `way` (about 202.5) and `way - HIP_TURN` (about 180) lie between 128 and 256, so
        // the subtraction and `bearing_gap` give exactly 22.5.
        assert_eq!(bearing_gap(way, way - HIP_TURN), HIP_TURN);
        assert!(near(room_axis(&pts, way - HIP_TURN, &orient), eaves));
        assert!(near(
            room_axis(&pts, way - (HIP_TURN + 0.1), &orient),
            eaves
        ));
    }

    #[test]
    fn min_rectangle_picks_the_rectangle_hemie_picks() {
        // Turned boxes measured to the millimetre are near-ties between rectangles. HEMIE takes a
        // roof's slope only along its own rectangle's edges (to 1e-6 degrees), so ours must be the
        // same one. Expected bearings are HEMIE's own rectangles (shapely 2.1.2, GEOS 3.13).
        for (ring, expected) in [
            (
                vec![[0.0, 0.0], [9.361, 1.615], [8.334, 7.567], [-1.027, 5.953]],
                9.788555879140063,
            ),
            // A wall corner exactly in line with its neighbours.
            (
                vec![
                    [4.638, -3.058],
                    [6.343, -0.494],
                    [4.469, 0.752],
                    [2.595, 1.998],
                    [0.89, -0.567],
                ],
                56.38732429482294,
            ),
            (
                vec![
                    [-8.862, 6.255],
                    [-0.969, 14.961],
                    [-4.053, 17.757],
                    [-7.137, 20.553],
                    [-15.03, 11.846],
                ],
                47.80408299512228,
            ),
        ] {
            let rect = min_rectangle(&ring);
            let d = sub(rect[1], rect[0]);
            let bearing = d[1].atan2(d[0]).to_degrees().rem_euclid(90.0);
            let gap = (bearing - expected + 45.0).rem_euclid(90.0) - 45.0;
            assert!(gap.abs() < 1e-9, "{ring:?}: {bearing} against {expected}");
        }
    }

    /// `row`, a wall's, with its base at `base` (m).
    pub(super) fn based(row: String, base: f64) -> String {
        row.replacen(",0,0,FALSE,FALSE,", &format!(",0,{base},FALSE,FALSE,"), 1)
    }

    const TAN_40: f64 = 0.839_099_631_177_28;

    /// The rise of a 20 degree slope over 1 m.
    const TAN_20: f64 = 0.363_970_234_266_2;

    /// `row`, a wall's or a plane's, with its base at `base` (m), and the extra_json `extra`.
    fn drawn(row: String, base: f64, extra: &str) -> String {
        let row = row
            .replacen(",5.6,FALSE,", &format!(",{base},FALSE,"), 1)
            .replacen(",5.6,TRUE,", &format!(",{base},TRUE,"), 1);
        based(row, base) + format!("\"{{{}}}\"", extra.replace('"', "\"\"")).as_str()
    }

    /// The heated or loft slopes of a gable roof over x `x`, its ridge along x at y 3, its eaves
    /// `over` m outside y 0 and 6 and at `base` m: 40 degrees, with a stated U-value.
    fn slopes_over_box(name: &str, x: [f64; 2], over: f64, base: f64, loft: bool) -> Vec<String> {
        let [a, b] = x;
        [
            ("S", 180.0, [[a, -over], [b, -over], [b, 3.0], [a, 3.0]]),
            (
                "N",
                0.0,
                [[b, 6.0 + over], [a, 6.0 + over], [a, 3.0], [b, 3.0]],
            ),
        ]
        .into_iter()
        .map(|(side, way, pts)| {
            let row = plane(&format!("{name} {side}"), 2, &pts, 40.0, way, loft);
            drawn(row, base, r#""u_value": 0.25"#)
        })
        .collect()
    }

    /// A wall on F1 (based at 2.8 m) whose top runs through `top`, (share of its length, height).
    fn shaped(name: &str, a: P, b: P, top: &[(f64, f64)]) -> String {
        let points: Vec<String> = top
            .iter()
            .map(|(t, h)| format!(r#"{{"t": {t}, "h": {h}}}"#))
            .collect();
        let mean = top.iter().map(|(_, h)| h).sum::<f64>() / top.len() as f64;
        let face = format!(
            r#""geometry_face": {{"top_profile": [{}]}}"#,
            points.join(", ")
        );
        drawn(wall(name, 1, a, b, mean), 2.8, &face)
    }

    /// Four walls over `BOX` on F1: 'K S' and 'K N' `knee` m high, and gables to a 40 degree ridge.
    fn gabled_walls(knee: f64) -> Vec<String> {
        let top = [(0.0, knee), (0.5, knee + 3.0 * TAN_40), (1.0, knee)];
        vec![
            based(wall("K S", 1, [0.0, 0.0], [8.0, 0.0], knee), 2.8),
            shaped("G E", [8.0, 0.0], [8.0, 6.0], &top),
            based(wall("K N", 1, [8.0, 6.0], [0.0, 6.0], knee), 2.8),
            shaped("G W", [0.0, 6.0], [0.0, 0.0], &top),
        ]
    }

    /// Each building part of a conversion: its name, its count of storeys, and its room in the
    /// roof's knee wall height, maximum ceiling height, width and length (m, to 10 mm).
    type Shape<Name> = Vec<(Name, usize, Option<[f64; 4]>)>;

    fn convert(exposed: &[String], floors: &[(&str, &[P])]) -> Result<Shape<String>, Vec<String>> {
        let mut ground = "Ground Elements\nName,Zone,Type,area,floor_type,coords".to_string();
        for (name, pts) in floors {
            let at: Vec<String> = pts.iter().map(|[x, y]| format!("{x},{y},0")).collect();
            ground += &format!(
                "\n{name},Z,BuildingElementGround,48,Slab_no_edge_insulation,\"{}\"",
                at.join("|")
            );
        }
        let (model, errors, _) = run(&csv(SETTINGS, exposed, &ground));
        if !errors.is_empty() {
            return Err(errors.into_iter().map(|e| e.message).collect());
        }
        let parts = model["Zone"]["building_parts"].as_object().expect("parts");
        Ok(parts
            .iter()
            .map(|(name, part)| {
                let roof = &part["roof"];
                let size = |key: &str| (roof[key].as_f64().expect(key) * 100.0).round() / 100.0;
                let room = (roof["roof_type"] == "Room In Roof").then(|| {
                    [
                        "average_knee_wall_height",
                        "maximum_ceiling_height",
                        "width",
                        "length",
                    ]
                    .map(size)
                });
                (
                    name.clone(),
                    part["storeys"].as_array().expect("storeys").len(),
                    room,
                )
            })
            .collect())
    }

    fn shape(parts: Shape<&str>) -> Result<Shape<String>, Vec<String>> {
        Ok(parts
            .into_iter()
            .map(|(name, n, room)| (name.to_string(), n, room))
            .collect())
    }

    /// A two-storey house 8 x 10 m less the corner x 4 to 8, y 6 to 10.
    const L_HOUSE: [P; 6] = [
        [0.0, 0.0],
        [8.0, 0.0],
        [8.0, 6.0],
        [4.0, 6.0],
        [4.0, 10.0],
        [0.0, 10.0],
    ];

    /// The outline `outer` on F0 and the house `inner` on F1, under a loft roof over `BOX`.
    fn house_with_extension(outer: &[P], inner: &[P]) -> Vec<String> {
        let mut exposed = box_walls(outer, &[0]);
        exposed.extend(box_walls(inner, &[1]).into_iter().map(|w| based(w, 2.8)));
        exposed.extend(slopes_over_box("Loft", [0.0, 8.0], 0.0, 5.6, true));
        exposed
    }

    /// A room drawn by hand on an extension beside the house's upper storey: its knee wall `knee` m
    /// high at y 9, its slope 20 degrees up to the house wall at y 6, and its end walls (x 2 and 6)
    /// with sloped tops, or plain as high as the knee wall.
    fn extension_room(knee: f64, gables: bool) -> Vec<String> {
        let high = knee + 3.0 * TAN_20;
        let end = |name: &str, x: f64| {
            let (a, b) = ([x, 6.0], [x, 9.0]);
            if gables {
                shaped(name, a, b, &[(0.0, high), (1.0, knee)])
            } else {
                based(wall(name, 1, a, b, knee), 2.8)
            }
        };
        let pts = [[6.0, 9.0], [2.0, 9.0], [2.0, 6.0], [6.0, 6.0]];
        vec![
            based(wall("X N", 1, [6.0, 9.0], [2.0, 9.0], knee), 2.8),
            end("X E", 6.0),
            end("X W", 2.0),
            drawn(
                plane("X slope", 1, &pts, 20.0, 0.0, false),
                2.8 + knee,
                r#""u_value": 0.25"#,
            ),
        ]
    }

    /// A floor drawn by hand, its walls 2.4 m high under heated slopes, on 5 m of an 8 m storey
    /// with one ground floor: a room in the roof that stands on its own plan (`RoofRoom::outline`),
    /// and a flat roof beside it, over the other 3 m, which splits the building part. The room is
    /// 6 m across its ridge and 5 m long, its ceiling 2.4 + 3 x tan 40 = 4.917 m. The storey's walls
    /// beside it stand 2.55 m, a 0.25 m floor zone lower than those under it, so both parts have one
    /// ceiling height and no note about walls of two heights. The table in
    /// `each_wall_has_the_floor_zone_the_editor_gives_it` holds each wall's answer to the editor's.
    #[test]
    fn a_full_height_room_on_part_of_a_storey_leaves_the_flat_roof_beside_it_to_another_part() {
        let (model, errors, notices) = run(include_str!(
            "../tests/fixtures/floor_over/full_height_room_on_part_of_a_storey.csv"
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        let storeys: Vec<(&str, f64, f64)> = parts
            .iter()
            .flat_map(|(name, p)| {
                let storeys = p["storeys"].as_array().unwrap().iter();
                storeys.map(move |s| {
                    let plan = linear_ring(s["floorplan"].as_str().unwrap()).unwrap();
                    let ceiling = s["ceiling_height"].as_f64().unwrap();
                    (name.as_str(), ceiling, signed_area(&plan).abs())
                })
            })
            .collect();
        assert_eq!(
            storeys,
            [("Main", 2.55, 30.0), ("Extension 1", 2.55, 18.0)],
            "{model:#}"
        );
        let roof = &parts["Main"]["roof"];
        assert_eq!(roof["roof_type"], "Room In Roof", "{roof:#}");
        assert!(
            roof.get("ceiling_width").is_none_or(Value::is_null),
            "{roof:#}"
        );
        for (key, value) in [
            ("average_knee_wall_height", 2.4),
            ("maximum_ceiling_height", 4.917),
            ("width", 6.0),
            ("length", 5.0),
            ("full_width", 6.0),
        ] {
            assert!(
                (roof[key].as_f64().unwrap() - value).abs() < 1e-9,
                "{key}: {roof:#}"
            );
        }
        let beside = &parts["Extension 1"]["roof"];
        assert_eq!(beside["roof_type"], "Unknown Flat", "{beside:#}");
        assert!(
            !notices
                .iter()
                .any(|n| n.message.contains("one ceiling height per storey")),
            "{notices:#?}"
        );
    }

    /// An attic drawn by hand is a room however its roof is drawn: 1 m knee walls and gables, with
    /// the eaves at the wall heads (3.8 m), above or below them, over a 0.3 m overhang, or at the
    /// floor. The gables give its height: 1 + 3 x tan 40 = 3.52 m.
    #[test]
    fn an_attic_drawn_by_hand_is_a_room_wherever_its_eaves_are() {
        for (over, base) in [(0.0, 3.8), (0.0, 3.95), (0.0, 3.68), (0.3, 3.8), (0.0, 2.8)] {
            let mut exposed = box_walls(&BOX, &[0]);
            exposed.extend(gabled_walls(1.0));
            exposed.extend(slopes_over_box("Roof", [0.0, 8.0], over, base, false));
            assert_eq!(
                convert(&exposed, &[("Floor", &BOX)]),
                shape(vec![("Main", 1, Some([1.0, 3.52, 6.0, 8.0]))]),
                "eaves at {base} m, {over} m out"
            );
        }
    }

    /// Heated slopes over part of a floor drawn by hand do not make the floor a room: half vaulted
    /// and half flat roofed, half vaulted and half cold loft, and a rear wing vaulted under a main
    /// loft keep both storeys.
    #[test]
    fn heated_slopes_over_part_of_a_floor_leave_it_a_storey() {
        let flat = |x: f64| {
            let pts = [[x, 0.0], [8.0, 0.0], [8.0, 6.0], [x, 6.0]];
            drawn(
                plane("Flat", 2, &pts, 0.0, 0.0, false),
                5.6,
                r#""u_value": 0.25"#,
            )
        };
        let half = |beside: Vec<String>| {
            let mut exposed = box_walls(&BOX, &[0]);
            exposed.extend(box_walls(&BOX, &[1]).into_iter().map(|w| based(w, 2.8)));
            exposed.extend(slopes_over_box("Roof", [0.0, 5.0], 0.0, 5.6, false));
            exposed.extend(beside);
            convert(&exposed, &[("Floor", &BOX)])
        };
        assert_eq!(
            half(vec![flat(5.0)]),
            shape(vec![("Main", 2, None), ("Extension 1", 2, None)])
        );
        let loft = slopes_over_box("Loft", [5.0, 8.0], 0.0, 5.6, true);
        assert_eq!(half(loft), shape(vec![("Main", 2, None)]));
        let mut exposed = box_walls(&L_HOUSE, &[0]);
        exposed.extend(box_walls(&L_HOUSE, &[1]).into_iter().map(|w| based(w, 2.8)));
        exposed.extend(slopes_over_box("Loft", [0.0, 8.0], 0.0, 5.6, true));
        for (name, way, pts) in [
            (
                "Wing W",
                270.0,
                [[0.0, 10.0], [0.0, 6.0], [2.0, 6.0], [2.0, 10.0]],
            ),
            (
                "Wing E",
                90.0,
                [[4.0, 6.0], [4.0, 10.0], [2.0, 10.0], [2.0, 6.0]],
            ),
        ] {
            exposed.push(drawn(
                plane(name, 2, &pts, 40.0, way, false),
                5.6,
                r#""u_value": 0.25"#,
            ));
        }
        assert_eq!(
            convert(&exposed, &[("Floor", &L_HOUSE)]),
            shape(vec![("Main", 2, None)])
        );
    }

    /// A room drawn by hand beside a storey on its floor is a room at any knee wall height, with
    /// sloped end walls or plain ones: 3 m deep and 4 m long, its ceiling 3 x tan 20 = 1.09 m over
    /// its knee wall. The house keeps both storeys.
    /// A room higher than the storey behind it is refused, and takes higher walls on that storey.
    #[test]
    fn a_room_drawn_by_hand_beside_a_storey_is_a_room_at_any_knee_height() {
        let outer = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 6.0],
            [6.0, 6.0],
            [6.0, 9.0],
            [2.0, 9.0],
            [2.0, 6.0],
            [0.0, 6.0],
        ];
        let ext = [[2.0, 6.0], [6.0, 6.0], [6.0, 9.0], [2.0, 9.0]];
        for knee in [0.6, 1.0, 1.7, 1.9, 2.4] {
            for gables in [true, false] {
                let mut exposed = house_with_extension(&outer, &BOX);
                exposed.extend(extension_room(knee, gables));
                let max = ((knee + 3.0 * TAN_20) * 100.0).round() / 100.0;
                let floors: [(&str, &[P]); 2] = [("Main floor", &BOX), ("Ext floor", &ext)];
                if max > 2.8 {
                    let refused = convert(&exposed, &floors).unwrap_err();
                    assert_eq!(refused.len(), 1, "{refused:?}");
                    let start = format!("The room in the roof is {max:.2} m high at its high side, and the storey behind it goes up only 2.80 m");
                    assert!(refused[0].starts_with(&start), "{refused:?}");
                    for row in exposed.iter_mut().filter(|r| r.starts_with("W1")) {
                        *row = row.replacen(",2.8,", ",3.6,", 1);
                    }
                }
                assert_eq!(
                    convert(&exposed, &floors),
                    shape(vec![
                        ("Main", 2, None),
                        ("Ext floor", 1, Some([knee, max, 3.0, 4.0]))
                    ]),
                    "knee {knee} m, gables {gables}"
                );
            }
        }
    }

    /// A room exactly the tolerance higher than the storey behind it is a room at every storey height:
    /// the measured heights differ from the drawn ones in their last decimal place.
    #[test]
    fn a_room_the_tolerance_higher_than_the_storey_behind_it_is_a_room() {
        let ext = [[2.0, 6.0], [6.0, 6.0], [6.0, 9.0], [2.0, 9.0]];
        let outer = [
            &BOX[..3],
            &[[6.0, 6.0], [6.0, 9.0], [2.0, 9.0], [2.0, 6.0]],
            &BOX[3..],
        ]
        .concat();
        for storey in 230..290 {
            let storey = f64::from(storey) / 100.0;
            let knee = storey + GEOMETRY.room_above_storey_behind_m - 3.0 * TAN_20;
            let mut exposed = house_with_extension(&outer, &BOX);
            exposed.extend(extension_room(knee, true));
            for row in exposed.iter_mut().filter(|r| r.starts_with("W1")) {
                *row = row.replacen(",2.8,", &format!(",{storey},"), 1);
            }
            let sent = convert(&exposed, &[("Main floor", &BOX), ("Ext floor", &ext)]);
            assert!(sent.is_ok(), "{storey} m: {sent:?}");
        }
    }

    /// A room over 4 m of an 8 m extension with no roof over the other 4 m is refused, not sent as a
    /// room over all of the extension, until the assessor draws that roof.
    #[test]
    fn a_room_drawn_by_hand_beside_a_storey_with_no_roof_asks_for_the_roof() {
        let outer = [[0.0, 0.0], [8.0, 0.0], [8.0, 9.0], [0.0, 9.0]];
        let ext = [[0.0, 6.0], [8.0, 6.0], [8.0, 9.0], [0.0, 9.0]];
        let mut exposed = house_with_extension(&outer, &BOX);
        exposed.extend(extension_room(1.0, true));
        let floors: [(&str, &[P]); 2] = [("Main floor", &BOX), ("Ext floor", &ext)];
        assert_eq!(
            convert(&exposed, &floors),
            Err(vec!["Part of F1 has no roof over it, beside the room in the roof with walls 'X N', 'X E', 'X W'. Draw the roof over that part of F1.".to_string()])
        );
        for (name, x) in [("Flat W", [0.0, 2.0]), ("Flat E", [6.0, 8.0])] {
            let pts = [[x[0], 6.0], [x[1], 6.0], [x[1], 9.0], [x[0], 9.0]];
            let row = plane(name, 1, &pts, 0.0, 0.0, false);
            exposed.push(drawn(row, 2.8, r#""u_value": 0.25"#));
        }
        let parts = convert(&exposed, &floors).unwrap();
        let sent: Vec<_> = parts
            .iter()
            .map(|(_, storeys, room)| (*storeys, *room))
            .collect();
        assert_eq!(
            sent,
            [
                (2, None),
                (1, Some([1.0, 2.09, 3.0, 4.0])),
                (1, None),
                (1, None)
            ]
        );
    }

    /// A top storey drawn by hand under heated slopes, beside an extension's room on its floor: each
    /// part's storey under its room is the drawn 2.8 m less the floor zone (0.25 m).
    #[test]
    fn a_top_storey_drawn_by_hand_beside_an_extensions_room_has_a_floor_zone_under_it() {
        let outer = [[0.0, 0.0], [8.0, 0.0], [8.0, 10.0], [0.0, 10.0]];
        let ext = [[0.0, 6.0], [8.0, 6.0], [8.0, 10.0], [0.0, 10.0]];
        let high = 1.0 + 4.0 * TAN_20;
        let part = |role: &str| {
            format!(r#""hemie_bundle": {{"kind": "roof", "bundle_id": "r2", "role": "{role}"}}"#)
        };
        let end = |role: &str, a: P, b: P, top: [f64; 2]| {
            let face = format!(
                r#"{}, "geometry_face": {{"top_profile": [{{"t": 0, "h": {}}}, {{"t": 1, "h": {}}}]}}"#,
                part(role),
                top[0],
                top[1]
            );
            drawn(wall(role, 1, a, b, (top[0] + top[1]) / 2.0), 2.8, &face)
        };
        let mut exposed = box_walls(&outer, &[0]);
        exposed.extend(gabled_walls(2.4));
        exposed.extend(slopes_over_box("Roof", [0.0, 8.0], 0.0, 5.2, false));
        exposed.extend([
            drawn(
                wall("X N", 1, outer[2], outer[3], 1.0),
                2.8,
                &part("knee:N"),
            ),
            end("gable:E", [8.0, 6.0], outer[2], [high, 1.0]),
            end("gable:W", outer[3], [0.0, 6.0], [1.0, high]),
            drawn(
                plane(
                    "X slope",
                    1,
                    &[outer[2], outer[3], ext[0], ext[1]],
                    20.0,
                    0.0,
                    false,
                ),
                3.8,
                &format!(r#"{}, "u_value": 0.25"#, part("slope:N")),
            ),
        ]);
        let floors = [("Main floor", BOX), ("Ext floor", ext)].map(|(name, pts)| {
            ground(&pts)
                .lines()
                .last()
                .unwrap()
                .replacen("Floor", name, 1)
        });
        let ground = format!(
            "Ground Elements\nName,Zone,Type,area,floor_type,coords\n{}",
            floors.join("\n")
        );
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &ground));
        assert!(errors.is_empty(), "{errors:#?}");
        for part in ["Main", "Ext floor"] {
            let part = &model["Zone"]["building_parts"][part];
            assert_eq!(part["storeys"].as_array().unwrap().len(), 1);
            assert_eq!(part["storeys"][0]["ceiling_height"], 2.55);
            assert_eq!(part["roof"]["roof_type"], "Room In Roof");
        }
    }

    /// A flat roof at the level of the knee walls makes a room no higher than they are. Raised above
    /// the knee walls, as the message asks, it is the room's flat ceiling.
    #[test]
    fn a_room_no_higher_than_its_knee_walls_is_refused_naming_both_heights() {
        let room = |ceiling: f64| {
            let d = (ceiling - 1.0) / TAN_40;
            let mut exposed = box_walls(&BOX, &[0]);
            exposed.extend(gabled_walls(1.0));
            for (name, way, pts) in [
                (
                    "Roof S",
                    180.0,
                    [[0.0, 0.0], [8.0, 0.0], [8.0, d.max(1.0)], [0.0, d.max(1.0)]],
                ),
                (
                    "Roof N",
                    0.0,
                    [
                        [8.0, 6.0],
                        [0.0, 6.0],
                        [0.0, 6.0 - d.max(1.0)],
                        [8.0, 6.0 - d.max(1.0)],
                    ],
                ),
            ] {
                let row = plane(name, 2, &pts, 40.0, way, false);
                exposed.push(drawn(row, 3.8, r#""u_value": 0.25"#));
            }
            let d = d.max(1.0);
            let pts = [[0.0, d], [8.0, d], [8.0, 6.0 - d], [0.0, 6.0 - d]];
            let row = plane("Flat", 2, &pts, 0.0, 0.0, false);
            exposed.push(drawn(row, 2.8 + ceiling, r#""u_value": 0.25"#));
            convert(&exposed, &[("Floor", &BOX)])
        };
        assert_eq!(
            room(1.0),
            Err(vec!["The room in the roof is 1.00 m high at 'Flat', and its knee walls are 1.00 m high. The room must be higher than its knee walls. Raise 'Flat', or lower the knee walls.".to_string()])
        );
        assert_eq!(
            room(2.5),
            shape(vec![("Main", 1, Some([1.0, 2.5, 6.0, 8.0]))])
        );
    }

    /// The message is on the highest knee wall by its vertical height, as the check measures it: a
    /// leaning knee wall drawn longer up its slope is lower than an upright one.
    #[test]
    fn a_room_no_higher_than_its_knee_walls_names_the_knee_wall_highest_upright() {
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend(gabled_walls(1.0));
        // 'K S' leans at 70 degrees: 1.06 m up its face is 0.996 m upright, under 'K N' at 1 m.
        let south = exposed
            .iter_mut()
            .find(|row| row.starts_with("K S,"))
            .unwrap();
        *south = south.replacen(",1,90,1,1,", ",1,70,1,1.06,", 1);
        for (name, way, pts) in [
            (
                "Roof S",
                180.0,
                [[0.0, 0.0], [8.0, 0.0], [8.0, 1.0], [0.0, 1.0]],
            ),
            (
                "Roof N",
                0.0,
                [[8.0, 6.0], [0.0, 6.0], [0.0, 5.0], [8.0, 5.0]],
            ),
        ] {
            let row = plane(name, 2, &pts, 40.0, way, false);
            exposed.push(drawn(row, 3.8, r#""u_value": 0.25"#));
        }
        let row = plane(
            "Flat",
            2,
            &[[0.0, 1.0], [8.0, 1.0], [8.0, 5.0], [0.0, 5.0]],
            0.0,
            0.0,
            false,
        );
        exposed.push(drawn(row, 3.79, r#""u_value": 0.25"#));
        let ground = format!(
            "Ground Elements\nName,Zone,Type,area,floor_type,coords\n{}",
            ground(&BOX).lines().last().unwrap()
        );
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground));
        let refused: Vec<_> = errors
            .iter()
            .filter(|e| e.code == "E_EPC_HEMIE_ROOM_IN_ROOF")
            .collect();
        assert_eq!(refused.len(), 1, "{errors:#?}");
        assert!(refused[0].path.ends_with("/K N"), "{refused:#?}");
    }

    /// The same on both sides of the house: two rooms drawn by hand on one floor.
    #[test]
    fn two_rooms_drawn_by_hand_on_one_floor_are_two_rooms() {
        // The extension turned half round the house's centre (4, 3).
        let turn = |p: P| [8.0 - p[0], 6.0 - p[1]];
        let outer: Vec<P> = [
            [0.0, 0.0],
            [2.0, 0.0],
            [2.0, -3.0],
            [6.0, -3.0],
            [6.0, 0.0],
            [8.0, 0.0],
            [8.0, 6.0],
            [6.0, 6.0],
            [6.0, 9.0],
            [2.0, 9.0],
            [2.0, 6.0],
            [0.0, 6.0],
        ]
        .to_vec();
        let north = [[2.0, 6.0], [6.0, 6.0], [6.0, 9.0], [2.0, 9.0]];
        let south = north.map(turn);
        let mut exposed = house_with_extension(&outer, &BOX);
        exposed.extend(extension_room(0.6, true));
        let high = 0.6 + 3.0 * TAN_20;
        let (a, b, c, d) = ([2.0, -3.0], [6.0, -3.0], [6.0, 0.0], [2.0, 0.0]);
        exposed.extend([
            based(wall("Y S", 1, a, b, 0.6), 2.8),
            shaped("Y E", b, c, &[(0.0, 0.6), (1.0, high)]),
            shaped("Y W", d, a, &[(0.0, high), (1.0, 0.6)]),
            drawn(
                plane("Y slope", 1, &[a, b, c, d], 20.0, 180.0, false),
                3.4,
                r#""u_value": 0.25"#,
            ),
        ]);
        let room = Some([0.6, 1.69, 3.0, 4.0]);
        assert_eq!(
            convert(
                &exposed,
                &[
                    ("Main floor", &BOX),
                    ("N floor", &north),
                    ("S floor", &south)
                ]
            ),
            shape(vec![
                ("Main", 2, None),
                ("S floor", 1, room),
                ("N floor", 1, room)
            ])
        );
    }

    /// A room drawn by hand in the inside corner of an L, beside two walls of the upper storey. With
    /// no end wall at x 4 the message asks for a roof part; with it drawn, the room is 4 x 4 m, its
    /// ceiling 1 + 4 x tan 20 = 2.46 m.
    #[test]
    fn a_room_drawn_by_hand_in_a_nook_is_a_room() {
        let outer = [[0.0, 0.0], [8.0, 0.0], [8.0, 10.0], [0.0, 10.0]];
        let ext = [[4.0, 6.0], [8.0, 6.0], [8.0, 10.0], [4.0, 10.0]];
        let mut exposed = house_with_extension(&outer, &L_HOUSE);
        let high = 1.0 + 4.0 * TAN_20;
        let pts = [[8.0, 10.0], [4.0, 10.0], [4.0, 6.0], [8.0, 6.0]];
        exposed.extend([
            based(wall("X N", 1, [8.0, 10.0], [4.0, 10.0], 1.0), 2.8),
            shaped("X E", [8.0, 6.0], [8.0, 10.0], &[(0.0, high), (1.0, 1.0)]),
            drawn(
                plane("X slope", 1, &pts, 20.0, 0.0, false),
                3.8,
                r#""u_value": 0.25"#,
            ),
            drawn(
                plane(
                    "Wing W",
                    2,
                    &[[0.0, 10.0], [0.0, 6.0], [2.0, 6.0], [2.0, 10.0]],
                    40.0,
                    270.0,
                    true,
                ),
                5.6,
                r#""u_value": 0.25"#,
            ),
            drawn(
                plane(
                    "Wing E",
                    2,
                    &[[4.0, 6.0], [4.0, 10.0], [2.0, 10.0], [2.0, 6.0]],
                    40.0,
                    90.0,
                    true,
                ),
                5.6,
                r#""u_value": 0.25"#,
            ),
        ]);
        let floors: [(&str, &[P]); 2] = [("Main floor", &L_HOUSE), ("Ext floor", &ext)];
        assert_eq!(
            convert(&exposed, &floors),
            Err(vec!["'X E' on F2 have sloped tops under heated roof slopes, beside the storey walls of F2: they are a room in the roof drawn by hand over part of F1. Draw that room in the roof on F1 as a roof part, and set Use to Room in roof.".to_string()])
        );
        exposed.push(shaped(
            "X W",
            [4.0, 10.0],
            [4.0, 6.0],
            &[(0.0, 1.0), (1.0, high)],
        ));
        assert_eq!(
            convert(&exposed, &floors),
            shape(vec![
                ("Main", 2, None),
                ("Ext floor", 1, Some([1.0, 2.46, 4.0, 4.0]))
            ])
        );
    }

    /// A heated lean-to on a lower extension that runs a little past the house line (0.08 m over an
    /// 8 m wall) is not over the house: F2 stays a storey. A gap in F2's walls keeps its message.
    #[test]
    fn a_lean_to_just_past_the_house_line_is_not_over_the_house() {
        let outer = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 6.0],
            [8.0, 9.0],
            [0.0, 9.0],
            [0.0, 6.0],
        ];
        let ext = [[0.0, 6.0], [8.0, 6.0], [8.0, 9.0], [0.0, 9.0]];
        let house = |past: f64| {
            let mut exposed = house_with_extension(&outer, &BOX);
            // From 2.8 m at y 9 to the house's wall heads (5.6 m) at its top edge.
            let (y, pitch) = (6.0 - past, (2.8 / (3.0 + past)).atan().to_degrees());
            let pts = [[8.0, 9.0], [0.0, 9.0], [0.0, y], [8.0, y]];
            exposed.push(drawn(
                plane("Lean", 1, &pts, pitch, 0.0, false),
                2.8,
                r#""u_value": 0.25"#,
            ));
            exposed
        };
        let floors: [(&str, &[P]); 2] = [("Main floor", &BOX), ("Ext floor", &ext)];
        for past in [0.0, 0.05, 0.08, 0.3] {
            assert_eq!(
                convert(&house(past), &floors),
                shape(vec![("Main", 2, None), ("Ext floor", 1, None)]),
                "{past} m past the line"
            );
        }
        let gap: Vec<String> = house(0.0)
            .into_iter()
            .map(|row| row.replacen("\"8,6,1|0,6,1\"", "\"8,6,1|0.3,6,1\"", 1))
            .collect();
        let errors = convert(&gap, &floors).unwrap_err();
        assert!(
            errors[0].starts_with(
                "F2: The walls 'W12', 'W13' do not join end to end into one closed outline."
            ),
            "{errors:?}"
        );
    }

    /// A top floor with plain walls and heated slopes on their heads: no wall is shaped to the roof,
    /// so the slopes give the room's height, 2.8 + 3 x tan 40 = 5.32 m.
    #[test]
    fn a_room_with_no_shaped_end_wall_takes_its_height_from_its_slopes() {
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend(box_walls(&BOX, &[1]).into_iter().map(|w| based(w, 2.8)));
        exposed.extend(slopes_over_box("Roof", [0.0, 8.0], 0.0, 5.6, false));
        assert_eq!(
            convert(&exposed, &[("Floor", &BOX)]),
            shape(vec![("Main", 1, Some([2.8, 5.32, 6.0, 8.0]))])
        );
    }

    /// A plain party wall at the end of an attic with 1 m knee walls goes up past the ridge, to
    /// 4 m: the room's height is the tallest end wall's, as drawn.
    #[test]
    fn an_attic_with_a_plain_end_wall_takes_its_height_from_the_tallest_end_wall() {
        let mut exposed = box_walls(&BOX, &[0]);
        let mut walls = gabled_walls(1.0);
        walls[1] = based(wall("G E", 1, BOX[1], BOX[2], 4.0), 2.8);
        exposed.extend(walls);
        exposed.extend(slopes_over_box("Roof", [0.0, 8.0], 0.0, 3.8, false));
        assert_eq!(
            convert(&exposed, &[("Floor", &BOX)]),
            shape(vec![("Main", 1, Some([1.0, 4.0, 6.0, 8.0]))])
        );
    }

    /// A drawing turned `bearing` degrees, its corners stored to `digits` decimals of a metre.
    fn turned(csv: &str, bearing: f64, digits: usize) -> String {
        let (sin, cos) = bearing.to_radians().sin_cos();
        let corner = |text: &str| {
            let at: Vec<f64> = text
                .split(',')
                .map(|v| crate::builder::parse_finite(v).expect("corner"))
                .collect();
            let (x, y) = (at[0] * cos - at[1] * sin, at[0] * sin + at[1] * cos);
            format!("{x:.digits$},{y:.digits$},{}", at[2])
        };
        let row = |line: &str| {
            let Some((before, rest)) = line.split_once('"').filter(|(_, r)| r.contains('|')) else {
                return line.to_string();
            };
            let (coords, after) = rest.split_once('"').expect("coords");
            let mut fields: Vec<String> = before.split(',').map(str::to_string).collect();
            if fields.len() > 8 {
                let way = crate::builder::parse_finite(&fields[7]).expect("orientation");
                fields[7] = format!("{:.3}", (way - bearing).rem_euclid(360.0));
            }
            let coords: Vec<String> = coords.split('|').map(corner).collect();
            format!("{}\"{}\"{after}", fields.join(","), coords.join("|"))
        };
        csv.lines().map(row).collect::<Vec<_>>().join("\n")
    }

    /// The bearing (degrees) of a sweep's step `k`: the steps are spread over the whole circle.
    fn bearing_of(k: usize) -> f64 {
        (k as f64 * 137.507_764).rem_euclid(360.0)
    }

    /// A room drawn by hand with 2.2 m walls, 7.3 x 6 m, with a one-storey extension 4.2 m long at one
    /// end, or one at each end, at any bearing, corners to 10 mm, 1 mm or 0.1 mm, the long walls
    /// whole or split at the room: an extension with a flat roof is a part with its own plan and roof,
    /// and no wall is counted twice. An extension under two unheated slopes is loft with the
    /// insulation of the largest loft there, so it stays in the room's part (`parts::split`), and
    /// HEMIE takes it within the room's full width.
    #[test]
    fn extensions_beside_a_room_are_their_own_parts_at_every_bearing() {
        let mut wrong = Vec::new();
        for k in 0..288 {
            let (digits, both, split, dual) =
                (2 + k % 3, k / 3 % 2 == 1, k / 6 % 2 == 1, k / 12 % 2 == 1);
            let (a, b) = (4.2, 11.5);
            let end = if both { 15.7 } else { b };
            let mut line = vec![0.0, a, b, end];
            line.dedup();
            let outer: Vec<P> = if split {
                let south = line.iter().map(|x| [*x, 0.0]);
                south.chain(line.iter().rev().map(|x| [*x, 6.0])).collect()
            } else {
                vec![[0.0, 0.0], [end, 0.0], [end, 6.0], [0.0, 6.0]]
            };
            let mut exposed = box_walls(&outer, &[0]);
            let top = [(0.0, 2.2), (0.5, 2.2 + 3.0 * TAN_40), (1.0, 2.2)];
            exposed.extend([
                based(wall("K S", 1, [a, 0.0], [b, 0.0], 2.2), 2.8),
                shaped("G E", [b, 0.0], [b, 6.0], &top),
                based(wall("K N", 1, [b, 6.0], [a, 6.0], 2.2), 2.8),
                shaped("G W", [a, 6.0], [a, 0.0], &top),
            ]);
            exposed.extend(slopes_over_box("Roof", [a, b], 0.0, 5.0, false));
            for (name, x0, x1) in [("West", 0.0, a), ("East", b, end)] {
                if x1 - x0 < 1.0 {
                    continue;
                }
                let slopes: Vec<(&str, f64, f64, Vec<P>)> = if dual {
                    vec![
                        (
                            "S",
                            20.0,
                            180.0,
                            vec![[x0, 0.0], [x1, 0.0], [x1, 3.0], [x0, 3.0]],
                        ),
                        (
                            "N",
                            20.0,
                            0.0,
                            vec![[x1, 6.0], [x0, 6.0], [x0, 3.0], [x1, 3.0]],
                        ),
                    ]
                } else {
                    vec![(
                        "flat",
                        0.0,
                        0.0,
                        vec![[x0, 0.0], [x1, 0.0], [x1, 6.0], [x0, 6.0]],
                    )]
                };
                for (side, pitch, way, pts) in slopes {
                    let row = plane(&format!("{name} {side}"), 1, &pts, pitch, way, dual);
                    exposed.push(drawn(row, 2.8, r#""u_value": 0.25"#));
                }
            }
            let floor = format!("Ground Elements\nName,Zone,Type,area,floor_type,coords\nFloor,Z,BuildingElementGround,48,Slab_no_edge_insulation,\"0,0,0|{end},0,0|{end},6,0|0,6,0\"");
            let text = turned(&csv(SETTINGS, &exposed, &floor), bearing_of(k), digits);
            let (model, errors, _) = run(&text);
            let case = format!("{k}: {:.3} degrees, {digits} decimals, two extensions {both}, split {split}, two slopes {dual}", bearing_of(k));
            if !errors.is_empty() {
                wrong.push(format!("{case}: {}", errors[0].message));
                continue;
            }
            // Each part's plan (m2), its outline (m) and whether it has the room.
            let mut parts: Vec<(f64, f64, bool)> = model["Zone"]["building_parts"]
                .as_object()
                .expect("parts")
                .values()
                .map(|part| {
                    let ring = part["storeys"][0]["floorplan"]
                        .as_str()
                        .and_then(linear_ring);
                    let ring = ring.expect("ring");
                    let around = edges(&ring).map(|(p, q)| dist(p, q)).sum();
                    let room = part["roof"]["roof_type"] == "Room In Roof";
                    (signed_area(&ring).abs(), around, room)
                })
                .collect();
            parts.sort_by(|x, y| x.0.total_cmp(&y.0));
            let mut wanted = vec![(25.2, 20.4, false), (43.8, 26.6, true)];
            if both {
                wanted.insert(0, wanted[0]);
            }
            if dual {
                wanted = vec![(6.0 * end, 2.0 * (end + 6.0), true)];
            }
            let near = |(x, y): (&(f64, f64, bool), &(f64, f64, bool))| {
                (x.0 - y.0).abs() < 0.15 && (x.1 - y.1).abs() < 0.06 && x.2 == y.2
            };
            if parts.len() != wanted.len() || !parts.iter().zip(&wanted).all(near) {
                wrong.push(format!("{case}: {parts:?}"));
            }
        }
        assert!(
            wrong.is_empty(),
            "{} wrong:\n{}",
            wrong.len(),
            wrong.join("\n")
        );
    }

    /// Roofs that are not one ridge: each keeps the result it had, a storey with a vaulted ceiling.
    /// The walls are 2.4 m, and plain (the slopes meet the side walls).
    #[test]
    fn roofs_with_a_valley_or_a_step_make_no_room() {
        let slope = |name: &str, base: f64, pitch: f64, way: f64, pts: [P; 4]| {
            let row = plane(name, 2, &pts, pitch, way, false);
            drawn(row, 2.8 + base, r#""u_value": 0.25"#)
        };
        let south = |y: [f64; 2]| [[0.0, y[0]], [8.0, y[0]], [8.0, y[1]], [0.0, y[1]]];
        let north = |y: [f64; 2]| [[8.0, y[1]], [0.0, y[1]], [0.0, y[0]], [8.0, y[0]]];
        let ring = |heights: [f64; 4]| -> Vec<String> {
            (0..4)
                .map(|k| {
                    based(
                        wall(&format!("U{k}"), 1, BOX[k], BOX[(k + 1) % 4], heights[k]),
                        2.8,
                    )
                })
                .collect()
        };
        let high = 2.4 + 3.0 * TAN_20;
        let roofs: [(&str, [f64; 4], Vec<String>); 5] = [
            (
                "one ridge",
                [2.4; 4],
                vec![
                    slope("S", 2.4, 20.0, 180.0, south([0.0, 3.0])),
                    slope("N", 2.4, 20.0, 0.0, north([3.0, 6.0])),
                ],
            ),
            (
                "two ridges",
                [2.4; 4],
                vec![
                    slope("A S", 2.4, 20.0, 180.0, south([0.0, 1.5])),
                    slope("A N", 2.4, 20.0, 0.0, north([1.5, 3.0])),
                    slope("B S", 2.4, 20.0, 180.0, south([3.0, 4.5])),
                    slope("B N", 2.4, 20.0, 0.0, north([4.5, 6.0])),
                ],
            ),
            (
                "a valley",
                [high, 2.4, high, 2.4],
                vec![
                    slope("S", 2.4, 20.0, 0.0, north([0.0, 3.0])),
                    slope("N", 2.4, 20.0, 180.0, south([3.0, 6.0])),
                ],
            ),
            (
                "a sawtooth",
                [2.4; 4],
                vec![
                    slope("A", 2.4, 20.0, 180.0, south([0.0, 3.0])),
                    slope("B", 2.4, 20.0, 180.0, south([3.0, 6.0])),
                ],
            ),
            (
                "a clerestory",
                [2.4; 4],
                vec![
                    slope("S", 2.4, 30.0, 180.0, south([0.0, 3.0])),
                    slope("N", 2.4, 15.0, 0.0, north([3.0, 6.0])),
                ],
            ),
        ];
        for (name, heights, slopes) in roofs {
            let mut exposed = box_walls(&BOX, &[0]);
            exposed.extend(ring(heights));
            exposed.extend(slopes);
            let one = name == "one ridge";
            let room = one.then_some([2.4, 3.49, 6.0, 8.0]);
            let storeys = if one { 1 } else { 2 };
            let got = convert(&exposed, &[("Floor", &BOX)]);
            assert_eq!(got, shape(vec![("Main", storeys, room)]), "{name}");
        }
    }

    /// The end walls of a room with a flat ceiling drawn plain, shaped to the ceiling, or gabled up past
    /// it to the ridge of the loft are one room: walls of 2.4 m, its ceiling 1.2 m over them.
    #[test]
    fn a_room_with_a_flat_ceiling_takes_its_end_walls_plain_or_up_to_the_ridge() {
        let run_in = 1.2 / TAN_40;
        let t = run_in / 6.0;
        let tops: [(&str, Vec<(f64, f64)>); 3] = [
            ("plain", vec![(0.0, 2.4), (1.0, 2.4)]),
            (
                "to the ceiling",
                vec![(0.0, 2.4), (t, 3.6), (1.0 - t, 3.6), (1.0, 2.4)],
            ),
            (
                "to the ridge",
                vec![(0.0, 2.4), (0.5, 2.4 + 3.0 * TAN_40), (1.0, 2.4)],
            ),
        ];
        for (name, top) in tops {
            let end = |wall_name: &str, a: P, b: P| {
                if name == "plain" {
                    based(wall(wall_name, 1, a, b, 2.4), 2.8)
                } else {
                    shaped(wall_name, a, b, &top)
                }
            };
            let mut exposed = box_walls(&BOX, &[0]);
            exposed.extend([
                based(wall("K S", 1, BOX[0], BOX[1], 2.4), 2.8),
                end("G E", BOX[1], BOX[2]),
                based(wall("K N", 1, BOX[2], BOX[3], 2.4), 2.8),
                end("G W", BOX[3], BOX[0]),
            ]);
            let (lo, hi) = (run_in, 6.0 - run_in);
            for (part, base, pitch, way, pts) in [
                (
                    "S",
                    5.2,
                    40.0,
                    180.0,
                    [[0.0, 0.0], [8.0, 0.0], [8.0, lo], [0.0, lo]],
                ),
                (
                    "N",
                    5.2,
                    40.0,
                    0.0,
                    [[8.0, 6.0], [0.0, 6.0], [0.0, hi], [8.0, hi]],
                ),
                (
                    "Flat",
                    6.4,
                    0.0,
                    0.0,
                    [[0.0, lo], [8.0, lo], [8.0, hi], [0.0, hi]],
                ),
            ] {
                let row = plane(part, 2, &pts, pitch, way, false);
                exposed.push(drawn(row, base, r#""u_value": 0.25"#));
            }
            assert_eq!(
                convert(&exposed, &[("Floor", &BOX)]),
                shape(vec![("Main", 1, Some([2.4, 3.6, 6.0, 8.0]))]),
                "{name}"
            );
        }
    }

    /// The walls of a part beside a room have no floor zone over them: a notice of its wall heights
    /// gives them as drawn, 2.8 m, not less the zone.
    #[test]
    fn a_notice_of_wall_heights_beside_a_room_gives_them_as_drawn() {
        let outer = [[0.0, 0.0], [12.0, 0.0], [12.0, 6.0], [0.0, 6.0]];
        let mut exposed = box_walls(&outer, &[0]);
        exposed[1] = wall("W01", 0, outer[1], outer[2], 2.4);
        exposed.extend(gabled_walls(2.4));
        exposed.extend(slopes_over_box("Roof", [0.0, 8.0], 0.0, 5.2, false));
        let pts = [[8.0, 0.0], [12.0, 0.0], [12.0, 6.0], [8.0, 6.0]];
        let flat = plane("Flat", 1, &pts, 0.0, 0.0, false);
        exposed.push(drawn(flat, 2.8, r#""u_value": 0.25"#));
        let floor = "Ground Elements\nName,Zone,Type,area,floor_type,coords\nFloor,Z,BuildingElementGround,72,Slab_no_edge_insulation,\"0,0,0|12,0,0|12,6,0|0,6,0\"";
        let (_, errors, notices) = run(&csv(SETTINGS, &exposed, floor));
        assert!(errors.is_empty(), "{errors:#?}");
        let heights: Vec<&str> = notices
            .iter()
            .filter(|n| n.message.contains("one ceiling height per storey"))
            .map(|n| n.message.split(". ").next().unwrap_or_default())
            .collect();
        assert_eq!(
            heights,
            ["Building part 'Extension 1', F1: wall 'W01' are 2.4 m high and walls 'W00', 'W02' 2.8 m"]
        );
    }
}

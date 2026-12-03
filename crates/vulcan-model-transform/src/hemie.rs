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

use crate::finalization::SchemaOmission;
use crate::target_mappings::{EVIDENCE_INSTRUCTION, TARGET_EVIDENCE, TARGET_INPUT_WARNING};
use crate::{json_pointer, IssueFix, ValidationError};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};

#[path = "hemie_parts.rs"]
mod parts;
#[path = "hemie_shading.rs"]
mod shading;
pub use shading::{HemieQuadrant, HemieShading};
#[path = "hemie_bundles.rs"]
mod bundles;
pub(crate) use bundles::part_entered;
#[path = "hemie_layers.rs"]
mod layers;

type Row = BTreeMap<String, Value>;
type Rows = BTreeMap<String, Vec<Row>>;
type P = [f64; 2];

/// ours: plan tolerance (m) for joining wall ends, matching walls to outline edges and stacking
/// one floor's outline on the floor below.
const TOL: f64 = 0.1;

/// ours: the reference building part's name. The editor reserves it (`HemieBundleEditor` rename).
pub(crate) const MAIN_PART: &str = "Main";
/// DESNZ-defined: the height between storeys, and between a storey and a roof room, that is in
/// no storey's ceiling height (m). The editor's floor zone: it shows a storey's ceiling height as
/// its wall height less this, and draws new storeys' walls at the ceiling height plus this
/// (`hemie_band_defaults` `floor_zone_m`).
/// method-note: epc-floor-zone
const STOREY_GAP: f64 = 0.25;
/// DESNZ-defined (HEMIE code): the floor-to-floor height HEMIE gives each storey below the
/// dwelling when it estimates the base height from the base storey (2.2 m plus the storey gap).
const STOREY_BELOW: f64 = 2.2 + STOREY_GAP;
/// DESNZ-defined: a room in the roof's common walls are under this height (m) for at least half
/// their length; otherwise the floor is a storey.
const COMMON_WALL_HEIGHT: f64 = 1.8;
/// DESNZ-defined (HEMIE code): the thermal resistance (m².K/W) HEMIE adds behind a wall next to
/// a roof void (`AdjacentSpaceType.ROOF_VOID`).
const ROOF_VOID_RESISTANCE: f64 = 0.5;
/// ours: how far a roof plane may overhang the building part it covers (m).
const EAVES: f64 = 0.6;
/// DESNZ-defined: the areal heat capacity (J/m².K) of a heated pitched roof that states none, the
/// fallback of the pinned HEMIE's `HeatedPitchedRoof.areal_heat_capacity` (`roof.py`). Its
/// construction schema requires the field, so the converter fills it.
const HEATED_PITCHED_ROOF_HEAT_CAPACITY: f64 = 50_000.0;
/// DESNZ-defined: the areal heat capacity (J/m².K) of a door and a window that state none, as the
/// field defaults of HEMIE's `AbstractDoorConstruction` and `WindowConstruction` from HEMIE 0.18.2.
/// The pinned HEMIE requires the field, so the converter fills it. HEMIE reads a window's only in
/// a party or sheltered wall.
const DOOR_HEAT_CAPACITY: f64 = 50_000.0;
const WINDOW_HEAT_CAPACITY: f64 = 20_000.0;
/// method-note: epc-xps-conductivity. XPS edge insulation with
/// no stated conductivity takes the DESNZ-defined conductivity of HEMIE's `Material.XPS` (W/m.K).
const XPS_CONDUCTIVITY: f64 = 0.036;
/// method-note: epc-uninsulated-floor. A solid or basement
/// floor of age band A to H with no stated insulation has construction resistance 0 in HEMIE (no
/// insulation by age band, no material resistance), which the EPC wrapper and HEM reject. The
/// converter output alone gives such a floor this insulation thickness (mm): the smallest the
/// wrapper accepts for any insulation conductivity up to 1 W/m.K, under 0.02% of the floor's
/// equivalent thickness. It is never an assessor value. If DESNZ gives these floors a material
/// resistance instead, results change and this is deleted.
const UNINSULATED_FLOOR_MM: f64 = 0.001;
/// The conductivity (W/m.K) of the insulation a floor's construction resistance goes to HEMIE as:
/// HEMIE's own default (`floor_construction.py` `insulation_thermal_conductivity`). Any value gives the same
/// resistance; this one keeps the thickness HEMIE shows plausible.
const FLOOR_INSULATION_CONDUCTIVITY: f64 = 0.035;
/// method-note: epc-uninsulated-roof. A flat or loft roof that HEMIE models by its joists or
/// rafters stops the run with a division by zero when its insulation thickness is 0:
/// HEMIE's insulation between the joists then has no resistance, and it divides by that
/// (`roof.py` `lower_limit_thermal_resistance`). HEMIE's age-band default (`ROOF_INSULATION_MM`) is 0
/// in the early bands on a cold flat roof and a warm pitched one, and the schema refuses a stated 0. The converter
/// output alone gives such a roof this thickness (mm): HEMIE's formula then counts the joists with
/// nothing between them (a smaller thickness changes R by under 0.0001 m²K/W): up to about 2.5%
/// less heat loss than HEMIE's no-insulation formula for the same cold or warm roof (band D: cold
/// flat U 4.89 against 5.01, warm pitched 2.44 against 2.50). Sending no location instead would
/// make a flat roof warm (U 2.78). It is never an assessor value.
const UNINSULATED_ROOF_MM: f64 = 0.001;
/// DESNZ-defined (HEMIE): the values HEMIE takes by age band A to M for a roof or floor that
/// states none. The roof insulation thickness (mm, `roof_insulation_thickness.csv`): a cold
/// pitched roof, a warm pitched roof, and a flat roof, whose column a heated pitched roof takes
/// too. The floor insulation thickness (mm, `floor.py` `insulation_thickness`). The joist or
/// rafter depth (mm, `beam_thickness.csv`) and the timber share of the joist or rafter layer (%,
/// `roof_defaults.csv`). The editor shows them as placeholders (`hemie_band_defaults`); a host
/// test holds them to the pinned HEMIE.
const ROOF_INSULATION_MM: [(&str, [u16; 13]); 3] = [
    (
        "cold_pitched",
        [
            100, 100, 100, 100, 100, 100, 100, 150, 170, 270, 270, 270, 300,
        ],
    ),
    (
        "warm_pitched",
        [0, 0, 0, 0, 19, 74, 146, 164, 164, 285, 285, 317, 375],
    ),
    (
        "flat",
        [0, 0, 0, 0, 12, 50, 100, 125, 125, 175, 175, 238, 285],
    ),
];
const FLOOR_INSULATION_MM: [u16; 13] = [0, 0, 0, 0, 0, 0, 0, 0, 25, 75, 100, 100, 140];
const BEAM_DEPTH_MM: [u16; 13] = [
    100, 100, 100, 100, 100, 100, 100, 150, 150, 150, 150, 150, 150,
];
const TIMBER_AREA_PERCENT: u16 = 13;
/// DESNZ-defined (HEMIE `roof.py` `roof_model`): the insulation locations a flat roof (a bay's
/// too) or an unheated pitched roof takes, those that make it cold, then the one that makes it
/// warm. HEMIE takes any location on either and makes all but the cold ones warm, so these are
/// the locations that describe the roof: a loft is warm at the rafters (not "above joists"), and
/// a flat roof, which has no rafters, is warm above the joists. The converter refuses any other.
const ROOF_LOCATIONS: [(&str, &[&str], &str); 2] = [
    ("flat", &["at_joists", "unknown"], "above_joists"),
    (
        "pitched",
        &["at_joists", "at_joists_and_rafters", "unknown"],
        "at_rafters",
    ),
];
/// The column of `ROOF_INSULATION_MM` HEMIE reads by roof model (`_default_insulation_thickness_mm`):
/// a flat roof, cold or warm, and a heated pitched roof take the flat column.
const ROOF_INSULATION_COLUMN: [(&str, &str); 5] = [
    ("cold_flat", "flat"),
    ("warm_flat", "flat"),
    ("cold_pitched", "cold_pitched"),
    ("warm_pitched", "warm_pitched"),
    ("heated_pitched", "flat"),
];
/// DESNZ-defined (HEMIE `models/constructions`): the mass distribution class HEMIE gives a
/// construction that states none, by construction type. A loft's, a bay's pitched roof's and a
/// heated pitched roof's follow the roof, so they are not listed; nor are party floors and
/// ceilings, which take none.
const DEFAULT_MASS_DISTRIBUTION_CLASS: [(&str, &str); 20] = {
    const D: &str = "D: Mass equally distributed";
    const IE: &str = "IE: Mass divided over internal and external side";
    [
        ("external_wall", D),
        ("sheltered_wall", D),
        ("party_wall", D),
        ("park_home_wall", D),
        ("external_door", D),
        ("party_or_sheltered_door", D),
        ("window", D),
        ("heated_basement_floor", IE),
        ("unheated_basement_floor", IE),
        ("not_edge_insulated_ground_attached_floor", D),
        ("edge_insulated_ground_attached_floor", D),
        ("suspended_floor", D),
        ("above_internal_unconditioned_area_floor", D),
        ("above_external_area_floor", D),
        ("park_home_floor", D),
        ("flat_roof", D),
        ("mini_flat_roof", D),
        ("park_home_flat_roof", D),
        ("park_home_pitched_roof", IE),
        ("thatched_roof", "E: Mass concentrated at external side"),
    ]
};
const AGE_BANDS: &str = "ABCDEFGHIJKLM";

/// The index of age band `band` (A is 0) in the tables above; None for any other text.
fn band_index(band: &str) -> Option<usize> {
    (band.len() == 1).then(|| AGE_BANDS.find(band)).flatten()
}

/// HEMIE's default roof insulation thickness (mm) in column `column` for age band `band`.
fn roof_default_mm(column: &str, band: &str) -> Option<u16> {
    let (_, mm) = ROOF_INSULATION_MM
        .iter()
        .find(|(name, _)| *name == column)?;
    band_index(band).map(|i| mm[i])
}

/// HEMIE's roof model for a flat or unheated pitched roof insulated at `location`: "cold_flat",
/// "warm_flat", "cold_pitched" or "warm_pitched" (`ROOF_LOCATIONS`).
fn roof_model(flat: bool, location: &str) -> &'static str {
    let cold = roof_locations(flat).0.contains(&location);
    match (cold, flat) {
        (true, true) => "cold_flat",
        (false, true) => "warm_flat",
        (true, false) => "cold_pitched",
        (false, false) => "warm_pitched",
    }
}

/// The cold and warm insulation locations of a flat or an unheated pitched roof (`ROOF_LOCATIONS`).
fn roof_locations(flat: bool) -> (&'static [&'static str], &'static str) {
    let kind = if flat { "flat" } else { "pitched" };
    ROOF_LOCATIONS
        .iter()
        .find(|(k, ..)| *k == kind)
        .map(|(_, cold, warm)| (*cold, *warm))
        .expect("flat and pitched roofs have locations")
}

/// The `ROOF_INSULATION_MM` column HEMIE reads for roof model `model`.
fn roof_column(model: &str) -> &'static str {
    ROOF_INSULATION_COLUMN
        .iter()
        .find(|(m, _)| *m == model)
        .map(|(_, column)| *column)
        .expect("every roof model has a column")
}

/// HEMIE's age-band defaults and the rules that pick them, for the editor's placeholders and
/// detail fields (in `fabric_presets`).
pub(crate) fn hemie_band_defaults() -> Value {
    let pairs = |rows: &[(&str, &str)]| -> Map<String, Value> {
        rows.iter()
            .map(|(k, v)| ((*k).to_string(), json!(v)))
            .collect()
    };
    let roof: Map<String, Value> = ROOF_INSULATION_MM
        .iter()
        .map(|(kind, mm)| ((*kind).to_string(), json!(mm)))
        .collect();
    let cold: Map<String, Value> = ROOF_LOCATIONS
        .iter()
        .map(|(kind, locations, _)| ((*kind).to_string(), json!(locations)))
        .collect();
    let warm: Map<String, Value> = ROOF_LOCATIONS
        .iter()
        .map(|(kind, _, location)| ((*kind).to_string(), json!(location)))
        .collect();
    json!({
        "roof_insulation_mm": roof,
        "floor_insulation_mm": FLOOR_INSULATION_MM,
        "beam_depth_mm": BEAM_DEPTH_MM,
        "timber_area_percent": TIMBER_AREA_PERCENT,
        "cold_roof_locations": cold,
        "warm_roof_location": warm,
        "roof_insulation_column": pairs(&ROOF_INSULATION_COLUMN),
        "default_mass_distribution_class": pairs(&DEFAULT_MASS_DISTRIBUTION_CLASS),
        "floor_zone_m": STOREY_GAP,
        "wall_pitch_deg": {"exclusive_minimum": WALL_PITCH_EXCLUSIVE_MIN, "maximum": WALL_PITCH_MAX},
    })
}
const SETTING: &str = "HEMIE_";
/// Metadata rows older saved files carry that the converter no longer reads, with the fix.
const RETIRED_SETTINGS: [(&str, &str); 3] = [
    ("HEMIE_region", "The region comes from the postcode. Remove the row. For a postcode area that spans two nations, choose the Nation under the Postcode in Global Settings."),
    ("HEMIE_front_door", "Remove the row and mark the front door on the door itself."),
    ("HEMIE_infiltration_properties", "Remove the row. With no air test, enter the open fireplaces and glazing date in Global Settings > Air test."),
];
/// HEMIE's roof detail inputs (DESNZ-defined; `roof_construction.py`): the ceiling, the joists
/// and the insulation's conductivity.
const ROOF_DETAILS: [&str; 5] = [
    "ceiling_thickness",
    "ceiling_thermal_conductivity",
    "joist_depth",
    "percentage_area_of_timber_joists",
    "insulation_thermal_conductivity",
];
/// An unheated pitched roof's further details (DESNZ-defined; `roof_construction.py`).
const LOFT_DETAILS: [&str; 4] = [
    "roof_characteristics",
    "rafter_depth",
    "percentage_area_of_timber_rafters",
    "air_gap_thermal_resistance",
];
/// A heated pitched roof's details (DESNZ-defined; `HeatedPitchedRoofConstruction`).
const HEATED_ROOF_DETAILS: [&str; 5] = [
    "internal_finish_thickness",
    "internal_finish_thermal_conductivity",
    "rafter_depth",
    "percentage_area_of_timber_rafters",
    "insulation_thermal_conductivity",
];
/// A floor's insulation details (DESNZ-defined; `AbstractFloorConstruction`).
const FLOOR_DETAILS: [&str; 3] = [
    "insulation_thickness",
    "insulation_type",
    "insulation_thermal_conductivity",
];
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
        keys.extend(ROOF_DETAILS);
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
        "unheated_pitched_roof" | "mini_pitched_roof" => roof(&LOFT_DETAILS),
        "heated_pitched_roof" => {
            let mut keys = vec!["insulation_thickness"];
            keys.extend(HEATED_ROOF_DETAILS);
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
        | "above_internal_unconditioned_area_floor" => FLOOR_DETAILS.to_vec(),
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
fn signed_area(ring: &[P]) -> f64 {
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
    inside(p, ring) || boundary_dist(p, ring) <= TOL
}
fn centroid(points: &[P]) -> P {
    scale(
        points.iter().fold([0.0, 0.0], |c, p| add(c, *p)),
        1.0 / points.len() as f64,
    )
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
/// roofs from this rectangle of the top storey (DESNZ-defined).
fn min_rectangle(ring: &[P]) -> [P; 4] {
    let hull = convex_hull(ring);
    let mut best: Option<(f64, [P; 4])> = None;
    for (a, b) in edges(&hull) {
        if dist(a, b) < 1e-9 {
            continue;
        }
        let u = unit(sub(b, a));
        let v = [-u[1], u[0]];
        let (mut u0, mut u1, mut v0, mut v1) = (f64::MAX, f64::MIN, f64::MAX, f64::MIN);
        for p in &hull {
            let (pu, pv) = (dot(*p, u), dot(*p, v));
            (u0, u1, v0, v1) = (u0.min(pu), u1.max(pu), v0.min(pv), v1.max(pv));
        }
        let area = (u1 - u0) * (v1 - v0);
        if best
            .as_ref()
            .is_none_or(|(best_area, _)| area < *best_area - 1e-9)
        {
            let at = |s: f64, t: f64| add(scale(u, s), scale(v, t));
            best = Some((area, [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)]));
        }
    }
    best.map(|(_, rect)| rect).unwrap_or([ring[0]; 4])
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

/// One closed, counter-clockwise outline from a floor's wall lines (derived from the model). Each
/// wall stays one edge, so an edge never spans two constructions.
fn ring_of_walls(walls: &[&El]) -> Result<Vec<P>, String> {
    let mut nodes = Vec::new();
    let mut links = Vec::new();
    for wall in walls {
        let (a, b) = (
            node_at(&mut nodes, wall.pts[0], TOL),
            node_at(&mut nodes, wall.pts[1], TOL),
        );
        if a == b {
            return Err(format!(
                "'{}' is shorter than the {TOL} m drawing tolerance.",
                wall.name
            ));
        }
        links.push((a, b));
    }
    let degree = |n: usize| links.iter().filter(|(a, b)| *a == n || *b == n).count();
    let open: Vec<&str> = walls
        .iter()
        .zip(&links)
        .filter(|(_, (a, b))| degree(*a) != 2 || degree(*b) != 2)
        .map(|(wall, _)| wall.name)
        .collect();
    if !open.is_empty() {
        return Err(format!(
            "The walls {} do not join end to end into one closed outline (ends more than {TOL} m apart). Join the wall ends so each corner has exactly two walls.",
            quoted(&open)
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
        return Err(format!(
            "The walls form more than one closed outline ({} of {} walls in the first). Each storey must be one outline.",
            order.len(),
            links.len()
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
    let mut links = BTreeSet::new();
    for ring in rings {
        for (a, b) in edges(ring) {
            let mut on: Vec<usize> = (0..nodes.len())
                .filter(|&k| seg_dist(nodes[k], a, b) < EPS)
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
    fn length(&self) -> f64 {
        dist(self.pts[0], self.pts[1])
    }
    fn plan_mid(&self) -> P {
        centroid(&self.pts)
    }
    /// Highest point of a gable drawn with a profiled top, else the wall height.
    fn top_height(&self) -> Option<f64> {
        let profile = self
            .get("geometry_face")
            .and_then(|face| face.get("top_profile"))
            .and_then(Value::as_array);
        profile
            .and_then(|points| {
                points
                    .iter()
                    .filter_map(|p| p.get("h")?.as_f64())
                    .reduce(f64::max)
            })
            .or_else(|| self.num("height"))
    }
    pub(crate) fn has_profile(&self) -> bool {
        self.get("geometry_face")
            .and_then(|face| face.get("top_profile"))
            .is_some()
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
/// ([`crate::epc_mappings::at_default_coords`]). `section`/`entry` find the row holding that system.
pub(crate) fn system_position<'a>(
    csv: &'a Rows,
    section: &str,
    entry: &str,
) -> (Option<&'a str>, Option<(P, i64)>) {
    let Some(row) = csv.get("Systems").into_iter().flatten().find(|row| {
        row.get("extra_json")
            .and_then(|extra| extra.get(section)?.get(entry))
            .is_some()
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
            .filter(|h| *h > STOREY_GAP)
        {
            lengths += w.length();
            height_sum += h * w.length();
        }
    }
    (lengths > 0.0).then(|| height_sum / lengths)
}

const ELEMENT_SECTIONS: [&str; 4] = [
    "Exposed Elements",
    "Non-Exposed Elements",
    "Window Elements",
    "Ground Elements",
];

pub(crate) fn elements(csv: &Rows) -> Vec<El<'_>> {
    ELEMENT_SECTIONS
        .iter()
        .flat_map(|section| csv.get(*section).into_iter().flatten())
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

/// Internal walls (a conservatory's kept wall among them) are not HEMIE inputs: HEMIE sets the
/// internal wall mass from the floor area (DESNZ-defined). One notice counts them, for the
/// existing-building EPC only: the overheating model takes each as a room partition.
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
    ctx.notices.push(notice("/Zone", format!("The existing-building EPC does not use {walls}. It sets the internal wall mass from the floor area.")));
}

/// A wall drawn off vertical: it states a pitch that is not vertical (`is_vertical_pitch`).
fn leaning(e: &El) -> bool {
    e.num("pitch")
        .is_some_and(|p| !crate::builder::is_vertical_pitch(p))
}

/// The wall pitch the EPC wrapper and HEM take, in degrees from horizontal: over 60° (60° itself
/// meets the wrapper's roof rule too) and up to 120°. The editor's Pitch field reads it from
/// `hemie_band_defaults` (`wall_pitch_deg`).
const WALL_PITCH_EXCLUSIVE_MIN: f64 = 60.0;
const WALL_PITCH_MAX: f64 = 120.0;

/// A wall pitch the EPC wrapper and HEM take.
pub(crate) fn wall_pitch(p: f64) -> bool {
    p > WALL_PITCH_EXCLUSIVE_MIN && p <= WALL_PITCH_MAX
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
        Some(p) if leaning(e) && wall_pitch(p) => height * p.to_radians().sin(),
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
    let Some(tag) = e.get("hemie_bundle").filter(|t| t["kind"] == "roof") else {
        return false;
    };
    e.pts.len() == 2
        && els.iter().any(|o| {
            o.get("hemie_bundle").is_some_and(|t| {
                t["bundle_id"] == tag["bundle_id"] && t["parameters"]["use"] == "vaulted"
            })
        })
}

/// The top floor with walls when it is a room in the roof, not a storey (`None` when a common
/// wall states no height).
///
/// Rule: a floor under heated slopes with gables is a room in the roof, not a storey; a gable
/// has a sloped top, a knee wall does not (derived from the model). With gables only, the
/// slopes run down to the floor: a room in the roof with knee height 0 (DESNZ-defined).
/// DESNZ-defined: where external walls continue up from the storey below (common walls),
/// the floor is a room in the roof only when under 1.8 m for at least half their length;
/// otherwise it is a storey, and heated slopes over it are a vaulted ceiling.
pub(crate) fn roof_room_level(walls: &[(&El, Kind)], planes: &[&El]) -> Option<i64> {
    let top_level = walls.iter().map(|(w, _)| w.level).max()?;
    let heated =
        |p: &&El| p.num("pitch").is_some_and(|x| x > 0.0) && !p.flag("is_unheated_pitched_roof");
    let heated_above = top_level > 0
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
    // part, so they make a room in the roof with no gable too (a hipped roof).
    let part_walls = !top_walls.is_empty()
        && top_walls
            .iter()
            .all(|w| w.get("hemie_bundle").is_some_and(|t| t["kind"] == "roof"));
    (heated_above && (has_gables || part_walls) && low >= common / 2.0).then_some(top_level)
}

// ---------------------------------------------------------------------------------------------
// Settings and constructions

struct Settings<'a> {
    csv: &'a Rows,
    /// Model settings the conversion needs that the model does not state: each row, with the
    /// fields it lacks (none: the row itself is absent or unreadable).
    missing: BTreeMap<String, BTreeSet<String>>,
}

impl<'a> Settings<'a> {
    fn raw(&self, field: &str) -> Option<&'a Value> {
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
    /// The model's default construction for a HEMIE construction type, as a JSON object.
    fn construction(&mut self, construction_type: &str) -> Map<String, Value> {
        let field = format!("{SETTING}construction_{construction_type}");
        let parsed = match self.raw(&field) {
            Some(Value::String(s)) => serde_json::from_str::<Map<String, Value>>(s).ok(),
            Some(Value::Object(map)) => Some(map.clone()),
            Some(_) => None,
            None => Some(Map::new()),
        };
        parsed.unwrap_or_else(|| {
            self.missing.entry(field).or_default();
            Map::new()
        })
    }
}

/// A roof whose insulation thickness HEMIE would take as 0 (`Ctx::roof_zero_insulation`).
enum ZeroInsulation {
    /// HEMIE does not use the thickness: it is left out, which gives the same result.
    Unused,
    /// Insulation between joists or rafters: it takes `UNINSULATED_ROOF_MM`.
    Between,
}

#[derive(Default)]
struct Constructions {
    by_name: Map<String, Value>,
    /// Walls whose applied build-up goes as their layers (`hemie_layers.rs`).
    layered: BTreeSet<String>,
    /// Lodgement evidence: each stated value (an element's, the air test's, a PV's or a battery's)
    /// as its label ("'W00' states its U-value: 0.45"), by its field's path.
    evidence: BTreeMap<String, String>,
    /// Party walls that state no cavity type: HEMIE takes it from the age band (DESNZ-defined).
    party_walls_by_age_band: BTreeSet<String>,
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
}

/// A building part the converter finds, and the elements it gives it (element paths), for the
/// editor's "Select this part".
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BuildingPartElements {
    pub name: String,
    pub elements: Vec<String>,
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
            format!("'{}' has no {key}. Enter it on the element.", e.name),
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
        let mut c = self.settings.construction(construction_type);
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
                    "Remove them"
                } else {
                    "Describe its outside surface by its colour or solar absorption coefficient"
                };
                self.errors.push(error("CONSTRUCTION", e.path(), format!("'{}' states a surface material or finish, which the existing-building EPC does not take for a {}. {fix}.", e.name, construction_type.replace('_', " "))));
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
        for e in elements {
            for key in ["insulation_location", "insulation_thickness"]
                .iter()
                .chain(&ROOF_DETAILS)
                .chain(&LOFT_DETAILS)
                .chain(&HEATED_ROOF_DETAILS)
                .chain(&FLOOR_DETAILS)
            {
                if e.get(key).is_some() && !taken.contains(key) {
                    self.errors.push(error("CONSTRUCTION", e.path(), format!("'{}' states {key}, which the existing-building EPC does not take for a {}. Remove it.", e.name, construction_type.replace('_', " "))));
                }
            }
        }
        for key in taken {
            if let Some(value) = self.agreed(elements, key) {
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
                Some(Value::String(s)) if s != "as built" => s.replace('_', " "),
                Some(Value::Number(n)) => format!("{}{unit}", n.as_f64().unwrap_or_default()),
                _ => continue,
            };
            stated.push((key, label, shown));
        }
        if let Some(class) = self.agreed(elements, "mass_distribution_class") {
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
                    first.path(),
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
            self.errors.push(error("CONSTRUCTION", first.path(), format!("The existing-building EPC gives {} one construction, but their U-values or resistances differ ({}). Give them one, or draw them as separate elements.", quoted(&elements.iter().map(|e| e.name).collect::<Vec<_>>()), u_values.into_iter().collect::<Vec<_>>().join(", "))));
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
            self.notices.push(notice(&first.path(), format!("'{}' is marked insulated but states no U-value, so it takes the age-band U-value of an uninsulated door. Enter its U-value if it is documented.", first.name)));
        }
        if construction_type == "window" {
            // DESNZ-defined: HEMIE takes the g-value and frame area fraction from the glazing
            // type and frame material unless the window states its own.
            for (key, label) in [
                ("g_value", "g-value"),
                ("frame_area_fraction", "frame area fraction"),
            ] {
                if let Some(v) = first.num(key) {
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
                            self.errors.push(error("PARTY_WALL", first.path(), format!("Party wall '{}' has cavity type '{other}', which the existing-building EPC does not take. Use solid, or a filled or unfilled cavity that is sealed or unsealed.", first.name)));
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
                        self.notices.push(notice(&first.path(), format!("Party wall '{}' has an unknown lining. The calculation uses wet plaster.", first.name)));
                    }
                }
                Some(lining) => {
                    c.insert("party_wall_lining_type".into(), json!(lining));
                }
                None => {}
            }
        }
        if let Some(capacity) = self.heat_capacity(construction_type, elements) {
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
                        "'{}' has a build-up with no {what}, so the existing-building EPC cannot take its layers. Open the build-up and apply it again, or state the missing value.",
                        first.name
                    ),
                )),
            }
        }
        // An external wall's edited layers (`wall_layers`): every row, inside to outside. They
        // replace the layers HEMIE builds from the wall type and age band.
        // A build-up or a stated U-value gives the U-value instead: the edited layers are not
        // sent, and the notice says so on the field.
        let replaced_by = if build_up.is_some() {
            Some("takes its U-value from its build-up")
        } else if c.get("u_value").is_some_and(|v| !v.is_null()) {
            Some("states its U-value")
        } else {
            None
        };
        if construction_type == "external_wall" {
            if let Some(Value::Array(rows)) = self.agreed(elements, "wall_layers") {
                if let (false, Some(from)) = (rows.is_empty(), replaced_by) {
                    self.notices.push(notice(
                        &format!("{}{}", first.path(), json_pointer(&["wall_layers"])),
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
        let mut setting = self.settings.construction(construction_type);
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
        if mini && !stated("u_value") && !stated("insulation_thickness") {
            // DESNZ-defined (HEMIE): a bay roof with no insulation thickness has no insulation,
            // whatever its location.
            self.notices.push(notice(&first.path(), format!("Bay roof {names} {verb} no insulation thickness, so the existing-building EPC models no insulation. If it is insulated, give the thickness and the location.")));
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
                self.errors.push(error("CONSTRUCTION", first.path(), format!("{names} {verb} an insulation thickness but no insulation location, so the thickness would not be used. Give the insulation location, or 'unknown' if it is not known.")));
            } else {
                self.notices.push(notice(&first.path(), format!("{names} {verb} no insulation location, so the existing-building EPC models no roof insulation. If the roof is insulated, give the location, or 'unknown' to take the age-band thickness.")));
            }
        }
        // A location that does not describe the roof (`ROOF_LOCATIONS`): HEMIE makes it warm, as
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
                    let text = value.replace('_', " ");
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
                let fix = format!("Choose '{choose}'. HEM:EPC models both as a warm roof.");
                let key = "insulation_location";
                let (path, message) = match elements.iter().find(|e| e.get(key).is_some()) {
                    Some(e) => (
                        format!("{}{}", e.path(), json_pointer(&[key])),
                        format!("{names} {verb} {what}. {fix}"),
                    ),
                    None => (
                        format!("/Metadata/{SETTING}construction_{construction_type}"),
                        format!(
                            "The {} fabric default states {what}. In Global Settings > Fabric, {}",
                            construction_type.replace('_', " "),
                            fix.replacen("Choose", "choose", 1)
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
            let fix = format!("give its {missing} too, or describe the surface by its colour");
            if elements
                .iter()
                .any(|e| SURFACE.iter().any(|key| e.get(key).is_some()))
            {
                self.errors.push(error(
                    "CONSTRUCTION",
                    first.path(),
                    format!("{names} {verb} only part of the outside surface: {fix}."),
                ));
            } else {
                // The half-stated pair is the fabric default's.
                self.errors.push(error("CONSTRUCTION", format!("/Metadata/{SETTING}construction_{construction_type}"), format!("The {} fabric default states only part of the outside surface: {fix}, in Global Settings > Fabric.", construction_type.replace('_', " "))));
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
                self.errors.push(error("CONSTRUCTION", format!("/Metadata/{SETTING}construction_{construction_type}"), format!("The {} fabric default states a surface material that cannot run. {} Change it in Global Settings > Fabric.", construction_type.replace('_', " "), refusal.reason)));
            }
        }
        // HEMIE takes the insulation between the joists or rafters up to their depth, so a depth of
        // 0 divides by zero as 0 mm of insulation does (`roof.py` `beam_insulation_thickness`).
        for (key, what) in [("joist_depth", "joist"), ("rafter_depth", "rafter")] {
            if c.get(key).and_then(Value::as_f64) == Some(0.0) && !c.contains_key("u_value") {
                let fix = format!("a {what} depth of 0 mm, which HEM:EPC cannot calculate. Give the depth of the {what}s, or leave it blank for the default");
                let (path, message) = match elements.iter().find(|e| e.get(key).is_some()) {
                    Some(e) => (
                        format!("{}{}", e.path(), json_pointer(&[key])),
                        format!("{names} {verb} {fix}."),
                    ),
                    None => (
                        format!("/Metadata/{SETTING}construction_{construction_type}"),
                        format!(
                            "The {} fabric default states {fix}, in Global Settings > Fabric.",
                            construction_type.replace('_', " ")
                        ),
                    ),
                };
                self.errors.push(error("CONSTRUCTION", path, message));
            }
        }
        match self.roof_zero_insulation(construction_type, elements, &c) {
            Some(ZeroInsulation::Unused) => {
                c.remove("insulation_thickness");
            }
            Some(ZeroInsulation::Between) => {
                c.insert("insulation_thickness".into(), json!(UNINSULATED_ROOF_MM));
            }
            None => {}
        }
        self.require(construction_type, &mut c);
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

    /// What to send for roof construction `c` when HEMIE would take its insulation thickness as
    /// 0, which the schema refuses as a stated value and HEMIE divides by. HEMIE's own rules
    /// (0.18.1 `roof.py`): a stated U-value replaces the calculation; a thatched roof adds its
    /// retrofit insulation (`ThatchedRoof.u_value`) and a bay roof with no thickness has none
    /// (`has_insulation`), so for those 0 mm and no thickness give the same result. Any other roof
    /// with an insulation location is insulated between its joists or rafters, unless it is a
    /// warm flat roof (`roof_model`), and the default thickness (`ROOF_INSULATION_MM`) is 0 in the
    /// early bands for a cold flat roof and a warm pitched one.
    fn roof_zero_insulation(
        &self,
        construction_type: &str,
        elements: &[&El],
        c: &Map<String, Value>,
    ) -> Option<ZeroInsulation> {
        let stated = |key: &str| c.get(key).filter(|v| !v.is_null());
        let zero = stated("insulation_thickness").map(|t| t.as_f64() == Some(0.0));
        let (flat, mini) = match construction_type {
            "flat_roof" => (true, false),
            "mini_flat_roof" => (true, true),
            "unheated_pitched_roof" => (false, false),
            "mini_pitched_roof" => (false, true),
            "thatched_roof" => return (zero == Some(true)).then_some(ZeroInsulation::Unused),
            _ => return None,
        };
        // With a U-value, on a bay roof or with no location (no insulation), 0 mm is unused.
        if zero == Some(true)
            && (mini || stated("u_value").is_some() || stated("insulation_location").is_none())
        {
            return Some(ZeroInsulation::Unused);
        }
        let location = stated("insulation_location").and_then(Value::as_str)?;
        if stated("u_value").is_some() {
            return None;
        }
        if let Some(zero) = zero {
            return zero.then_some(ZeroInsulation::Between);
        }
        let model = roof_model(flat, location);
        // A warm flat roof has no joists to put insulation between.
        if model == "warm_flat" {
            return None;
        }
        let band = elements[0]
            .text("age_band")
            .map(str::to_string)
            .or_else(|| {
                self.settings
                    .raw(&format!("{SETTING}age_band"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
            });
        (!mini
            && band
                .as_deref()
                .and_then(|b| roof_default_mm(roof_column(model), b))
                == Some(0))
        .then_some(ZeroInsulation::Between)
    }

    /// The insulation location of a registered construction.
    fn insulation_location(&self, key: &str) -> Option<&str> {
        self.constructions.by_name[key]["insulation_location"].as_str()
    }

    /// The value the elements state for a field, alike on each; HEMIE gives the group one
    /// value, so elements that differ (or that state it and leave it to the model) fail.
    fn agreed<'e>(&mut self, elements: &[&El<'e>], key: &str) -> Option<&'e Value> {
        let values: BTreeSet<String> = elements
            .iter()
            .map(|e| e.get(key).map_or("the model's".into(), Value::to_string))
            .collect();
        if values.len() > 1 {
            let field = key.replace('_', " ");
            self.errors.push(error("CONSTRUCTION", elements[0].path(), format!("The existing-building EPC gives {} one {field}, but they state different values ({}). Give them one {field}, or draw them as separate elements.", quoted(&elements.iter().map(|e| e.name).collect::<Vec<_>>()), values.into_iter().collect::<Vec<_>>().join(", "))));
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
                self.notices.push(notice(
                    &format!("{}{}", e.path(), json_pointer(&["areal_heat_capacity"])),
                    "The existing-building EPC takes this element's heat capacity from its construction type, not from its build-up.".into(),
                ));
            }
            return None;
        }
        let value = self.agreed(elements, "areal_heat_capacity")?;
        let e = elements[0];
        let typed = value.as_str().and_then(crate::builder::parse_finite);
        if let Some(n) = typed {
            self.notices.push(notice(&e.path(), format!("'{}' states its areal heat capacity as text, \"{}\". It is read as {n} J/m²·K.", e.name, value.as_str().unwrap_or_default())));
        }
        let capacity = value.as_f64().or(typed).or_else(|| {
            let HeatCapacity::Bands(table) = rule else {
                return None;
            };
            let band = HEAT_CAPACITY_BANDS
                .iter()
                .position(|x| Some(*x) == value.as_str())?;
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
                e.path(),
                format!("'{}' has areal heat capacity {value}. {fix}", e.name),
            ));
        }
        if capacity.is_some() && construction_type == "heated_basement_floor" {
            self.notices.push(notice(&e.path(), format!("'{}' states its areal heat capacity, so the existing-building EPC uses it in place of the value it derives for the basement's floor, walls and ceiling.", e.name)));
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
    fn require(&mut self, construction_type: &str, c: &mut Map<String, Value>) {
        let has = |c: &Map<String, Value>, key: &str| c.get(key).is_some_and(|v| !v.is_null());
        let setting = format!("{SETTING}construction_{construction_type}");
        let mut need = |what: &str| {
            self.settings
                .missing
                .entry(setting.clone())
                .or_default()
                .insert(what.into());
        };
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
        let default = match construction_type {
            "window" => WINDOW_HEAT_CAPACITY,
            "external_door" | "party_or_sheltered_door" => DOOR_HEAT_CAPACITY,
            "heated_pitched_roof" => HEATED_PITCHED_ROOF_HEAT_CAPACITY,
            _ => return,
        };
        if !has(c, "areal_heat_capacity") {
            c.insert("areal_heat_capacity".into(), json!(default));
        }
    }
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

const HEAT_CAPACITY_BANDS: [&str; 5] = ["Very light", "Light", "Medium", "Heavy", "Very heavy"];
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
    /// The plan cell of storey outlines this part comes from; parts split by their floors share it.
    column: usize,
    /// Split from the room in the roof's part over a floor beside the room (`split_by_floors`):
    /// the room is not over it.
    beside_room: bool,
}

/// Snap an upper outline onto the one below: vertices within the tolerance move onto the lower
/// outline's vertex, else onto its edge (ours: drawings differ by a few centimetres per floor).
fn snap_onto(ring: &mut [P], lower: &[P]) {
    for v in ring.iter_mut() {
        if let Some(near) = lower.iter().find(|l| dist(**l, *v) <= TOL) {
            *v = *near;
        } else if let Some((a, b)) = edges(lower).find(|(a, b)| seg_dist(*v, *a, *b) <= TOL) {
            *v = project(*v, a, b);
        }
    }
}

/// Insert the ends of a storey's walls that lie on the outline, so each wall maps to whole edges.
fn with_wall_ends(poly: &[P], walls: &[&El]) -> Vec<P> {
    let mut ring = poly.to_vec();
    for p in walls.iter().flat_map(|w| w.pts.iter()) {
        if ring.iter().any(|v| dist(*v, *p) <= TOL) {
            continue;
        }
        if let Some(i) =
            (0..ring.len()).find(|&i| seg_dist(*p, ring[i], ring[(i + 1) % ring.len()]) <= TOL)
        {
            let q = project(*p, ring[i], ring[(i + 1) % ring.len()]);
            ring.insert(i + 1, q);
        }
    }
    ring
}

/// The wall drawn along an outline edge: parallel and within the tolerance (derived from the model).
fn wall_on_edge<'e>(a: P, b: P, walls: &[&'e El<'e>]) -> Option<&'e El<'e>> {
    let d = unit(sub(b, a));
    let m = mid(a, b);
    walls
        .iter()
        .filter(|w| {
            cross(d, unit(sub(w.pts[1], w.pts[0]))).abs() < 0.05
                && seg_dist(m, w.pts[0], w.pts[1]) <= TOL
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
) -> Option<(shading::HemieShading, Provenance)> {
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

fn take_sources(value: &mut Value, path: &str, out: &mut Provenance) {
    match value {
        Value::Object(map) => {
            if let Some(Value::String(source)) = map.remove(SOURCE) {
                out.insert(path.to_string(), source);
            }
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
        return Err(side_windows_differ(part, right_name, left_name));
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
fn side_windows_differ(part: &str, a: &str, b: &str) -> String {
    let mut word = part.to_string();
    word[..1].make_ascii_uppercase();
    format!("{word} side windows {a} and {b} differ in more than their size. Both sides of a {part} share one window: give them the same fabric, opening type and vents.")
}

/// The windows of a bow's side facets as one window of their total area at their mean height,
/// with every window's vents; `Err` names two (by index) that differ in more than their size.
fn merged_window(windows: Vec<Value>) -> Result<Value, (usize, usize)> {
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
        return Err((0, j));
    }
    let n = windows.len() as f64;
    let height = windows
        .iter()
        .map(|w| w["height"].as_f64().unwrap_or(0.0))
        .sum::<f64>()
        / n;
    let area: f64 = windows
        .iter()
        .map(|w| w["width"].as_f64().unwrap_or(0.0) * w["height"].as_f64().unwrap_or(0.0))
        .sum();
    let vents: Vec<Value> = windows
        .iter()
        .flat_map(|w| w["passive_vents"].as_array().cloned().unwrap_or_default())
        .collect();
    let mut out = windows.into_iter().next().expect("one window or more");
    if n > 1.0 {
        out["height"] = json!(height);
        out["width"] = json!(if height > 0.0 { area / height } else { 0.0 });
        if !vents.is_empty() {
            out["passive_vents"] = json!(vents);
        }
    }
    Ok(out)
}

/// A stop (paths such as no building part found) that recorded no error in `errors`.
fn report_silent_stop(stopped: bool, errors: &mut Vec<ValidationError>) {
    if stopped && errors.is_empty() {
        errors.push(error("STOREYS", "/Zone".into(), STOPPED_UNSAID.into()));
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
) -> Option<(shading::HemieShading, Provenance)> {
    let snapshot = model.clone();
    let mut ctx = Ctx {
        settings: Settings {
            csv,
            missing: BTreeMap::new(),
        },
        constructions: Constructions::default(),
        errors: Vec::new(),
        notices: Vec::new(),
        model: &snapshot,
        building_parts: Vec::new(),
        derived: Vec::new(),
    };
    systems::check_vents(&mut ctx);
    let converted = convert(&mut ctx, csv);
    *building_parts = std::mem::take(&mut ctx.building_parts);
    derived.append(&mut ctx.derived);
    for (row, fields) in &ctx.settings.missing {
        ctx.errors.push(error(
            "SETTINGS",
            format!("/Metadata/{row}"),
            missing_setting_message(row, fields),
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
            condition: None,
            code: TARGET_EVIDENCE.into(),
            path,
            message: format!("{label}. {EVIDENCE_INSTRUCTION}"),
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
        systems::map_systems(model, schema, errors, notices);
        if let Err(e) = shading::stated(&ctx.settings) {
            errors.push(*e);
        }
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
    let Some((segments, shading)) = shading::distant(&ctx.settings, &geometry, errors, notices)
    else {
        // The systems are still mapped, as when the geometry fails.
        systems::map_systems(model, schema, errors, notices);
        return None;
    };
    model["ExternalConditions"]["shading_segments"] = segments;
    let layered: Vec<String> = std::mem::take(&mut ctx.constructions.layered)
        .into_iter()
        .collect();
    if !layered.is_empty() {
        notices.push(notice("/Zone/constructions", format!("These walls take their layers from their build-up, so the existing-building EPC works out their U-value from the layers: {}.", layered.join("; "))));
    }
    let by_age_band = std::mem::take(&mut ctx.constructions.party_walls_by_age_band);
    if !by_age_band.is_empty() {
        notices.push(notice(
            "/Zone/constructions",
            format!(
                "These party walls state no cavity type, so the existing-building EPC takes it from the age band: {}.",
                quoted(&by_age_band.iter().map(String::as_str).collect::<Vec<_>>())
            ),
        ));
    }
    model["Zone"] = geometry;
    model["InfiltrationVentilation"] = ventilation;
    // DESNZ-defined: with HEMIE Geometry, systems take their HEMIE form, which has no zone.
    systems::map_systems(model, schema, errors, notices);
    Some((shading, provenance))
}

fn convert(ctx: &mut Ctx, csv: &Rows) -> Option<(Value, Value)> {
    let els = bundles::rejoin_bay_spans(elements(csv));
    let left_out = bundles::left_out(ctx, &els);
    let (hosts, pieces, conservatory_floors, internal) = bundles::conservatory_hosts(ctx, &els);
    let els: Vec<El> = els
        .into_iter()
        .filter(|e| !left_out.contains(e.name) && !internal.contains(e.name))
        .collect();
    internal_walls_notice(ctx, &els);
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
                format!("{field} is no longer read. {fix}"),
            ));
        }
    }
    // A roof window in a plain loft slope, in the first pass with the other independent errors:
    // the loft openings the builder leaves to HEMIE (`builder::loft_roof_openings`).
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
    for window in els.iter().filter(|e| left_to_hemie.contains(&e.path())) {
        let Some(slope) = window.host().and_then(|h| els.iter().find(|e| e.name == h)) else {
            continue;
        };
        loft_window_error(ctx, slope);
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
    for e in &els {
        if bundles::is_bay_wall(e) || hosts.contains(e.name) {
            continue;
        }
        if bundles::is_part_roof_wall(e) {
            bay_roof_walls.push(e);
            continue;
        }
        if vault_gable(e, &els) {
            let area = (e.num("area").unwrap_or_default() * 10.0).round() / 10.0;
            ctx.notices.push(notice(&e.path(), format!("'{}' is a gable under a vaulted ceiling ({area} m²). HEM:EPC takes the vaulted ceiling as a loft roof over the storey, so its heat loss is not counted.", e.name)));
            vault_gables.push(e);
            continue;
        }
        if let Some(kind) = wall_kind(e) {
            // The editor refuses the same pitches on the same walls (`existingWallPitch.ts`); the
            // table `tests/fixtures/wall_pitch_rule.json` holds both to which walls reach here.
            // HEMIE walls take any pitch from 0° to 180°, but the EPC wrapper and HEM take a wall
            // only over 60° and up to 120° (below is a roof, above a floor). The wall still closes
            // its storey outline.
            #[cfg(test)]
            tests::PITCH_CHECKED.with(|seen| seen.borrow_mut().push(e.name.to_string()));
            if e.num("pitch").is_some_and(|p| !wall_pitch(p)) {
                ctx.errors.push(error("WALLS", e.path(), format!("'{}' has pitch {}°. The existing-building EPC takes a wall pitch over {WALL_PITCH_EXCLUSIVE_MIN}° and up to {WALL_PITCH_MAX}°. Correct its pitch, or draw a roof or a floor for a flatter surface.", e.name, e.num("pitch").unwrap_or_default())));
            }
            if e.text("parent_element").is_some() && bundles::tag(e).is_none() {
                ctx.errors.push(error("WALLS", e.path(), format!("'{}' is a wall inside another element, which the existing-building converter does not take. Draw it as a wall of the storey outline.", e.name)));
            } else {
                walls.push((e, kind));
            }
        }
    }
    if walls.is_empty() {
        ctx.errors.push(error("WALLS", 
            "/Zone".into(),
            "The model has no wall lines, so it has no storey outline for the existing-building EPC.".into(),
        ));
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
    let levels: BTreeSet<i64> = walls.iter().map(|(w, _)| w.level).collect();
    // The lowest storey: the floor over the basement, else the lowest floor with walls. A flat may be
    // drawn on its own floor with nothing below; HEMIE takes the dwelling's height from the storey
    // of dwelling or zone base height, never from the canvas floor (ours).
    let first = basement
        .as_ref()
        .map_or_else(|| *levels.iter().next().expect("walls"), |b| b.level + 1);
    // A basement is F0, or F1 with its walls below the ground (`parts::basement_storey`): the
    // existing-building EPC takes no floor under it.
    if first < 0 {
        let names: Vec<&str> = walls
            .iter()
            .filter(|(w, _)| w.level == first)
            .map(|(w, _)| w.name)
            .collect();
        ctx.errors.push(error("STOREYS", walls.iter().find(|(w, _)| w.level == first).expect("walls").0.path(), format!("Walls {} are on {}, under F0. The existing-building EPC takes a basement only on F0. Move the walls up to F0 or above.", quoted(&names), floor_label(first))));
        return None;
    }
    let top_level = *levels.iter().next_back().expect("walls");
    for (w, kind) in &walls {
        if w.level == top_level && *kind == Kind::External && !w.has_profile() {
            ctx.need(w, "height")?;
        }
    }
    // A room in the roof sits on a storey: on the lowest floor (a flat drawn on its own floor) it
    // is entered as a storey, with a notice (ours).
    let roof_room = roof_room_level(&walls, &planes);
    if roof_room == Some(first) {
        ctx.notices.push(notice("/Zone", format!("{f} has heated roof slopes like a room in the roof, but no storey is drawn under it. Vulcan enters {f} as a storey, not as a room in the roof.", f = floor_label(first))));
    }
    let roof_room = roof_room.filter(|l| *l > first);
    let storey_levels: Vec<i64> = levels
        .iter()
        .copied()
        .filter(|l| Some(*l) != roof_room)
        .collect();
    // A floor with no walls between floors with walls (ours): a storey over nothing is no dwelling.
    if let Some((i, above)) = storey_levels
        .iter()
        .enumerate()
        .find(|(i, l)| **l != *i as i64 + first)
    {
        let (missing, above) = (floor_label(i as i64 + first), floor_label(*above));
        ctx.errors.push(error("STOREYS", "/Zone".into(), format!("{above} has walls, but {missing} has none. Draw the walls of {missing}, or move {above} down to {missing}.")));
        return None;
    }
    let on_level = |level: i64| -> Vec<&El> {
        walls
            .iter()
            .filter(|(w, _)| w.level == level)
            .map(|(w, _)| *w)
            .collect()
    };

    // One outline per storey. Ours, following DESNZ's model: where a floor is not over the floor
    // below (overhanging or drawn beside it), that area is its own building part, with its own
    // base height and an exposed floor.
    let mut rings: Vec<Vec<P>> = Vec::new();
    for &level in &storey_levels {
        let mut ring = match ring_of_walls(&on_level(level)) {
            Ok(ring) => ring,
            Err(message) => {
                ctx.errors.push(error(
                    "STOREYS",
                    "/Zone".into(),
                    format!("{}: {message}", floor_label(level)),
                ));
                return None;
            }
        };
        if let Some(lower) = rings.last() {
            snap_onto(&mut ring, lower);
        }
        rings.push(ring);
    }
    let room_walls: Vec<&El> = roof_room.map(on_level).unwrap_or_default();
    // HEMIE derives a room in the roof's knee walls and gables from the roof: they take no pitch.
    if let Some(w) = room_walls.iter().find(|w| leaning(w)) {
        ctx.errors.push(error("WALLS", w.path(), format!("'{}' is a leaning wall in the room in the roof (pitch {}°). The existing-building EPC takes vertical knee walls and gables there: make it vertical.", w.name, w.num("pitch").unwrap_or_default())));
        return None;
    }
    if let (Some(level), Some(top)) = (roof_room, rings.last()) {
        if let Some(w) = room_walls
            .iter()
            .find(|w| !w.pts.iter().all(|p| inside_or_on(*p, top)))
        {
            ctx.errors.push(error("STOREYS", w.path(), format!("{room} (the room in the roof) is not over {}: '{}' lies more than {TOL} m outside it. Move {room} over the floor below.", floor_label(level - 1), w.name, room = floor_label(level))));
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

    // Building parts: one per column of storeys, so each has one roof (ours; HEMIE also allows
    // parts stacked on one another, 0.25 m apart). Derived from the model: a conservatory is its
    // own building part, even on a bungalow.
    let arrangement: Vec<Vec<P>> = rings.iter().chain(&conservatory_floors).cloned().collect();
    let cells = match faces(&arrangement) {
        Ok(cells) => cells,
        Err(message) => {
            ctx.errors.push(error("STOREYS", "/Zone".into(), message));
            return None;
        }
    };
    let mut parts: Vec<Part> = Vec::new();
    for (column, poly) in cells.into_iter().enumerate() {
        let p = interior_point(&poly);
        match parts::column(p, &rings) {
            None => {} // a courtyard: inside no floor
            Some(Ok((bottom, top))) => parts.push(Part {
                poly,
                bottom,
                top,
                storeys: Vec::new(),
                heights: Vec::new(),
                ceilings: Vec::new(),
                floor_over: Vec::new(),
                column,
                beside_room: false,
            }),
            Some(Err(gaps)) => {
                let above = *gaps.last().expect("a gap") as i64 + 1 + first;
                let missing: Vec<String> = gaps
                    .iter()
                    .map(|g| floor_label(*g as i64 + first))
                    .collect();
                ctx.errors.push(error("STOREYS", on_level(above)[0].path(), format!("{} is over a lower floor with no {} between them, around ({:.2}, {:.2}). A building part's storeys stack one on another; draw the missing floors there, or move the floor above.", floor_label(above), missing.join(" or "), p[0], p[1])));
            }
        }
    }
    if parts.is_empty() {
        return None;
    }
    // The room in the roof: a point in it, its footprint and its floor.
    let room_at = (!room_walls.is_empty()).then(|| {
        let ends: Vec<P> = room_walls.iter().flat_map(|w| w.pts.clone()).collect();
        (
            centroid(&ends),
            parts::room_footprint(&els, &room_walls),
            rings.len() - 1,
        )
    });
    let mut parts = parts::split_by_floors(
        &els,
        &walls,
        parts,
        first,
        basement.as_ref(),
        room_at.clone(),
    );
    // ours: parts in order of storeys, then footprint. DESNZ-defined: the part with the front
    // door is the reference part, and its ground storey's footprint starts with the front-door
    // wall.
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
            ctx.errors.push(error("FRONT_DOOR", front.path(), format!("Front door '{}' is not in a wall of {}. The reference building part's lowest storey starts with the front-door wall; link the door to its wall.", front.name, floor_label(first))));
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
    }

    // ours: part names; the reference part is "Main", a conservatory its name in the editor, and
    // another part the next "Extension N" no conservatory is named.
    let conservatory_names = bundles::conservatories(ctx, &els, &parts);
    let mut extensions = 0;
    let names: Vec<String> = conservatory_names
        .iter()
        .enumerate()
        .map(|(i, conservatory)| match (i, conservatory) {
            (0, _) => MAIN_PART.to_string(),
            (_, Some(name)) => name.clone(),
            _ => loop {
                extensions += 1;
                let name = format!("Extension {extensions}");
                if !conservatory_names.contains(&Some(name.clone())) {
                    break name;
                }
            },
        })
        .collect();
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
            let (mut ring, mut carried) =
                merge_edges(with_wall_ends(&parts[pi].poly, &level_walls), &level_walls);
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
                    ctx.errors.push(error("FRONT_DOOR", front.path(), format!("Front door '{}' is not on the outline of its building part's lowest storey. Link it to an outside wall of {}.", front.name, floor_label(first))));
                    return None;
                };
                ring.rotate_left(first);
                carried.rotate_left(first);
            }
            let mut lengths = 0.0;
            let mut height_sum = 0.0;
            let mut heights: BTreeMap<String, BTreeSet<&str>> = BTreeMap::new();
            for (i, ((a, b), wall)) in edges(&ring).zip(&carried).enumerate() {
                match wall {
                    Some(w) => {
                        used.insert(w.name);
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
                        if h <= STOREY_GAP && !low.iter().any(|x: &&El| x.name == w.name) {
                            low.push(w);
                        }
                        lengths += dist(a, b);
                        height_sum += h * dist(a, b);
                        heights.entry(format!("{h}")).or_default().insert(w.name);
                        let kind = wall_kind(w).expect("wall");
                        let mut value = Map::new();
                        value.insert("wall_type".into(), json!(kind.wall_type()));
                        value.insert("storey_index".into(), json!(s - bottom));
                        value.insert("floorplan_index".into(), json!(i));
                        // A leaning wall states its pitch; HEMIE takes 90° otherwise.
                        if leaning(w) {
                            value.insert("pitch".into(), json!(w.num("pitch")));
                        }
                        hemie_walls.push(HemieWall {
                            part: pi,
                            level,
                            storey_index: s - bottom,
                            a,
                            b,
                            source: w,
                            value,
                        });
                    }
                    None => {
                        // An edge with no wall is shared with a part that has a storey there.
                        let shared = parts.iter().enumerate().any(|(pj, other)| {
                            pj != pi
                                && (other.bottom..=other.top).contains(&s)
                                && boundary_dist(mid(a, b), &other.poly) <= TOL
                        });
                        if !shared {
                            ctx.errors.push(error("STOREYS", "/Zone".into(), format!("{} has no wall within {TOL} m of its outline between ({:.2}, {:.2}) and ({:.2}, {:.2}). Draw the wall there.", floor_label(level), a[0], a[1], b[0], b[1])));
                        }
                    }
                }
            }
            if carried.iter().all(Option::is_none) {
                ctx.errors.push(error("STOREYS", "/Zone".into(), format!("Building part '{}' has no walls on {}: {} does not sit on the floor below. The existing-building EPC needs each storey stacked on the one below.", names[pi], floor_label(level), floor_label(level + 1))));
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
                let holds_room = room_at.as_ref().is_some_and(|(at, _, top)| {
                    parts[pi].top == *top && inside(*at, &parts[pi].poly)
                });
                let room = if holds_room {
                    " The floor of a part beside the room in the roof must not reach under the room."
                } else {
                    ""
                };
                ctx.notices.push(notice("/Zone", format!("{}, {}: {}. The existing-building EPC takes one ceiling height per storey of a building part, so it uses their length-weighted mean, {storey_height:.3} m. If these walls belong to parts of different heights, draw each part's own floor (as the Room tool does) so that each is a building part, and split a wall that runs along both.{room}", names[pi], floor_label(level), groups.join(" and "))));
            }
            parts[pi].heights.push(storey_height);
            parts[pi].storeys.push(ring);
        }
    }
    for w in low {
        ctx.errors.push(error("WALLS", w.path(), format!("'{}' has height {} m. The existing-building EPC takes a storey's ceiling height from its walls, which run from the floor to the floor or roof above. Make the wall higher than {STOREY_GAP} m.", w.name, w.num("height").unwrap_or_default())));
    }
    for (w, _) in &walls {
        if Some(w.level) != roof_room && !used.contains(w.name) {
            ctx.errors.push(error("WALLS", w.path(), format!("'{}' is more than {TOL} m from the outline of {}. Existing-building walls are edges of the storey outline; delete it or join it to the outline.", w.name, floor_label(w.level))));
        }
    }
    // Stop only where a part lacks a storey; other errors so far leave the parts whole, so the
    // floors and roofs are still checked and one pass names everything the model lacks.
    if parts
        .iter()
        .any(|p| p.storeys.len() != p.top - p.bottom + 1)
    {
        return None;
    }

    // Roofs per part.
    let room_walls_refs: Vec<&El> = room_walls.clone();
    let dormers: Vec<&El> = els.iter().filter(|e| e.bundle().is_some()).collect();
    let mut roofs: Vec<Vec<&El>> = vec![Vec::new(); parts.len()];
    let party_ceilings: Vec<&El> = els.iter().filter(|e| parts::is_party_ceiling(e)).collect();
    let conservatory_ids = bundles::conservatory_ids(&els, &parts);
    let mut missing: Vec<(&str, bool, &El)> = Vec::new();
    for plane in planes.iter().chain(&party_ceilings) {
        let c = centroid(&plane.pts);
        let part = match bundles::roof_owner(&ctx.errors, &els, &bays, &conservatory_ids, plane) {
            Some(bundles::RoofOwner::Part(i)) => Some(i),
            Some(bundles::RoofOwner::Bay | bundles::RoofOwner::Gone) => continue,
            Some(bundles::RoofOwner::Missing { part, drawn }) => {
                missing.push((part, drawn, plane));
                continue;
            }
            None => (0..parts.len()).find(|&i| inside(c, &parts[i].poly)),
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
                    "Roof '{}' covers no storey and is more than {EAVES} m from every storey outline. Move it over the storeys it covers.",
                    plane.name
                ),
            )),
        }
    }
    bundles::missing_part_roofs(ctx, &els, &missing);
    let room_part = roof_room.and_then(|_| {
        let c = centroid(
            &room_walls_refs
                .iter()
                .flat_map(|w| w.pts.clone())
                .collect::<Vec<_>>(),
        );
        (0..parts.len()).find(|&i| parts[i].top == rings.len() - 1 && inside(c, &parts[i].poly))
    });
    // The parts under the room in the roof: every part up to the top storey (the room's floor is
    // over the whole storey below it, so a room over a storey that spans two parts is over both),
    // but a part over a floor beside the room, such as a lower extension's own floor, which
    // `split_by_floors` splits off (`floor_over/bungalow_rir_extension.csv`).
    let under_room: Vec<bool> = parts
        .iter()
        .map(|p| !room_walls_refs.is_empty() && p.top == rings.len() - 1 && !p.beside_room)
        .collect();
    // Each storey's ceiling height: a floor lies over every storey of a part but its top one,
    // and over the top one under the room in the roof (`floor_over`; the editor's
    // `wallUnderFloorAbove` is the same rule: `each_wall_has_the_floor_zone_the_editor_gives_it`). DESNZ-defined: a
    // conservatory has no separating ceiling, so its walls run to the eaves (HEMIE conservatory
    // roofs take no gap).
    for (pi, part) in parts.iter_mut().enumerate() {
        let (bottom, top) = (part.bottom, part.top);
        part.floor_over = (bottom..=top).map(|s| s < top || under_room[pi]).collect();
        part.ceilings = part
            .heights
            .iter()
            .zip(&part.floor_over)
            .map(|(h, over)| parts::ceiling_under(*h, *over && !conservatory[pi]))
            .collect();
    }
    #[cfg(test)]
    tests::FLOOR_OVER.with(|seen| {
        seen.borrow_mut().extend(
            hemie_walls
                .iter()
                .filter(|w| !conservatory[w.part])
                .map(|w| {
                    (
                        w.source.name.to_string(),
                        parts[w.part].floor_over[w.storey_index],
                        dist(w.a, w.b),
                    )
                }),
        )
    });
    parts::share_column_roofs(&parts, &mut roofs, room_part);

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
    if let Some(pi) = room_part {
        for e in room_walls_refs.iter().chain(&dormers) {
            ctx.part_member(pi, e.path());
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
                    ctx.errors.push(error("ORIENTATION", "/Metadata/GlobalOrientationOffset".into(), format!("GlobalOrientationOffset is '{text}', which is not a number of degrees. Correct it.")));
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
    let mut placed: BTreeSet<String> = BTreeSet::new();
    // Ours: a window in a vaulted ceiling's gable goes on the storey wall below it, which faces
    // the same way (the gable is left out: see `vault_gable`).
    let rehost: BTreeMap<&str, &str> = vault_gables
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
    for wi in 0..hemie_walls.len() {
        if conservatory[hemie_walls[wi].part] {
            continue;
        }
        let source = hemie_walls[wi].source;
        let kind = wall_kind(source).expect("wall");
        let park_home = is_park_home(ctx.model);
        if park_home && kind != Kind::External {
            ctx.errors.push(error("WALLS", source.path(), format!("'{}' is a party or sheltered wall, but the build type is park home, whose walls are all external. Draw it as an external wall, or correct the build type.", source.name)));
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
                None => ctx.errors.push(error("SHELTERED", source.path(), format!("Sheltered wall '{}' does not state the unheated space it borders. Choose its unheated space type: corridor, garage, roof void or stairwell.", source.name))),
            }
        }
        let (mut win, mut door) = (Vec::new(), Vec::new());
        let mut on_edge: Vec<&El> = Vec::new();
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
            on_edge.push(opening);
            if opening.ty == "BuildingElementTransparent" {
                if let Some(mut w) = window(ctx, opening, kind == Kind::External) {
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
        // DESNZ-defined: the wall is its edge length by the storey's ceiling height, less its
        // openings, and may not be negative. Openings drawn to the floor above (full-height
        // glazing) exceed it; stop here, naming them, instead of failing in the run (a
        // question for DESNZ). ponytail: a bay's opening, also netted from the wall, is not counted.
        let w = &hemie_walls[wi];
        let ceiling = parts[w.part].ceilings[w.storey_index];
        let gross = dist(w.a, w.b) * ceiling;
        let openings: f64 = on_edge
            .iter()
            .map(|o| o.num("width").unwrap_or(0.0) * o.num("height").unwrap_or(0.0))
            .sum();
        // A wall with no height is already an error.
        if ceiling > 0.0 && openings > gross + 1e-6 {
            ctx.errors.push(error("OPENING", source.path(), format!("The openings {} in '{}' are {openings:.2} m², more than the {gross:.2} m² of wall the existing-building EPC takes there ({:.2} m long by the {ceiling} m ceiling height). Make the openings smaller, or measure them to the ceiling.", quoted(&on_edge.iter().map(|o| o.name).collect::<Vec<_>>()), source.name, dist(w.a, w.b))));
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
    systems::wall_vents(ctx, &mut hemie_walls);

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
    let grounds: Vec<&El> = els
        .iter()
        .filter(|e| e.ty == "BuildingElementGround")
        .collect();
    // Derived from the model: HEMIE's floor total_area is the ground floor area of the whole dwelling.
    let ground_total: f64 = grounds.iter().filter_map(|g| g.num("area")).sum();
    let mut floors_used = BTreeSet::new();
    let mut building_parts = Map::new();
    for (pi, part) in parts.iter().enumerate() {
        let storeys: Vec<Value> = part
            .storeys
            .iter()
            .zip(&part.ceilings)
            .map(|(ring, ceiling)| {
                let points: Vec<String> = ring.iter().chain(std::iter::once(&ring[0])).map(|p| format!("{} {}", p[0], p[1])).collect();
                json!({"ceiling_height": ceiling, "floorplan": format!("LINEARRING ({})", points.join(", "))})
            })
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
        bp.insert("walls".into(), Value::Array(part_walls));
        let floor_of = parts::PartFloor {
            index: pi,
            name: &names[pi],
            bottom: part.bottom,
            level: part.bottom as i64 + first,
            ring: &part.storeys[0],
            basement: basement.as_ref(),
        };
        if let Some(floor) = parts::part_floor(ctx, &els, &floor_of, ground_total, &mut floors_used)
        {
            bp.insert("floor".into(), floor);
        }
        let top_ring = part.storeys.last().expect("storey").clone();
        let (ceilings, planes): (Vec<&El>, Vec<&El>) =
            roofs[pi].iter().partition(|e| parts::is_party_ceiling(e));
        let roof = if !ceilings.is_empty() {
            parts::party_ceiling_roof(ctx, &ceilings, &planes)
        } else if Some(pi) == room_part {
            room_in_roof(
                ctx,
                &planes,
                &room_walls_refs,
                &dormers,
                &windows,
                &top_ring,
                &orient,
                &mut placed,
            )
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
            roof(
                ctx,
                &planes,
                &windows,
                &names[pi],
                &top_ring,
                &orient,
                &mut placed,
            )
        };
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
            ctx.errors.push(error("OPENING", opening.path(), format!("'{}' is not in a storey wall, roof room or roof the converter places. Link it to the wall or roof it sits in.", opening.name)));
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
            room_part.is_some(),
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
    // DESNZ-defined: the base height, or else HEMIE's estimate from the base storey. The
    // estimate is given as the height because the pinned Orchestrator drops a Geometry's
    // base_storey_of_dwelling before HEMIE reads it (method-note: epc-flat-vent-base-height; if the
    // Orchestrator keeps it, send the base storey instead).
    match (
        full_ventilation
            .get("ventilation_zone_base_height")
            .filter(|v| !v.is_null()),
        base_storey(model),
    ) {
        (Some(height), _) => {
            geometry.insert("ventilation_zone_base_height".into(), height.clone());
        }
        (None, Some(storey)) => {
            geometry.insert(
                "ventilation_zone_base_height".into(),
                json!(storey as f64 * STOREY_BELOW),
            );
        }
        (None, None) => ctx.errors.push(error("STOREYS", "/InfiltrationVentilation/ventilation_zone_base_height".into(), "The model states no ventilation zone base height or storey of dwelling, which the existing-building EPC needs. Give the ventilation zone base height in Global Settings > Site, or the storey of dwelling in Global Settings > Property.".into())),
    }
    // DESNZ-defined: a part's base height defaults to the dwelling's; a part that starts higher
    // states its own. With no dwelling base the error is already reported, so 0 stands in.
    let dwelling = geometry
        .get("ventilation_zone_base_height")
        .and_then(Value::as_f64);
    let bases = match parts::base_heights(&parts, dwelling.unwrap_or(0.0)) {
        Ok(bases) => bases,
        Err(i) => {
            ctx.errors.push(error("STOREYS", "/Zone".into(), format!("Building part '{}' starts on {}, but no building part has a storey on {} to carry it. Draw the floor below it.", names[i], floor_label(parts[i].bottom as i64 + first), floor_label(parts[i].bottom as i64 + first - 1))));
            return None;
        }
    };
    for (pi, part) in parts.iter().enumerate() {
        if part.bottom > 0 {
            building_parts[&names[pi]]["base_height"] = json!(bases[pi]);
        }
    }
    geometry.insert("building_parts".into(), Value::Object(building_parts));
    geometry.insert(
        "constructions".into(),
        Value::Object(std::mem::take(&mut ctx.constructions.by_name)),
    );

    let mut windows = Vec::new();
    placed_windows(&geometry["building_parts"], &mut windows);
    let double_glazed = windows.iter().any(|w| {
        w["construction"]
            .as_str()
            .is_some_and(|key| geometry["constructions"][key]["glazing_type"] == "double")
    });
    let ventilation = infiltration(
        ctx,
        full_ventilation,
        dwelling_height(&geometry, dwelling),
        double_glazed,
    );
    if !ctx.errors.is_empty() {
        return None;
    }
    Some((Value::Object(geometry), ventilation?))
}

// ours: the nation by postcode area (no published table gives it): area level, because district
// boundaries cross national borders and no district table is pinned here. Border areas ask the
// model's stated nation.
const SCOTLAND_AREAS: [&str; 15] = [
    "AB", "DD", "DG", "EH", "FK", "G", "HS", "IV", "KA", "KW", "KY", "ML", "PA", "PH", "ZE",
];
const WALES_AREAS: [&str; 2] = ["CF", "SA"];
// method-note: epc-weather
const BORDER_AREAS: [&str; 8] = ["CA", "CH", "HR", "LD", "LL", "NP", "SY", "TD"];
const ENGLAND_AREAS: [&str; 95] = [
    "AL", "B", "BA", "BB", "BD", "BH", "BL", "BN", "BR", "BS", "CB", "CM", "CO", "CR", "CT", "CV",
    "CW", "DA", "DE", "DH", "DL", "DN", "DT", "DY", "E", "EC", "EN", "EX", "FY", "GL", "GU", "HA",
    "HD", "HG", "HP", "HU", "HX", "IG", "IP", "KT", "L", "LA", "LE", "LN", "LS", "LU", "M", "ME",
    "MK", "N", "NE", "NG", "NN", "NR", "NW", "OL", "OX", "PE", "PL", "PO", "PR", "RG", "RH", "RM",
    "S", "SE", "SG", "SK", "SL", "SM", "SN", "SO", "SP", "SR", "SS", "ST", "SW", "TA", "TF", "TN",
    "TQ", "TR", "TS", "TW", "UB", "W", "WA", "WC", "WD", "WF", "WN", "WR", "WS", "WV", "YO",
];
/// The Channel Islands: HEMIE's regions are the four nations and the Isle of Man (IM).
const OUTSIDE_AREAS: [&str; 2] = ["GY", "JE"];
const NATIONS: [&str; 4] = ["England", "Wales", "Scotland", "Northern Ireland"];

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
    let region = match area.as_str() {
        "BT" => PostcodeNation::Derived("Northern Ireland"),
        "IM" => PostcodeNation::Derived("Isle of Man"),
        a if SCOTLAND_AREAS.contains(&a) => PostcodeNation::Derived("Scotland"),
        a if WALES_AREAS.contains(&a) => PostcodeNation::Derived("Wales"),
        a if ENGLAND_AREAS.contains(&a) => PostcodeNation::Derived("England"),
        a if BORDER_AREAS.contains(&a) => PostcodeNation::Border,
        a if OUTSIDE_AREAS.contains(&a) => PostcodeNation::Outside,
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
            ctx.errors.push(error("POSTCODE", path, format!("Postcode {area} is outside England, Wales, Scotland, Northern Ireland and the Isle of Man; HEM:EPC does not cover it.")));
            return None;
        }
        PostcodeNation::Border => {}
    }
    let field = format!("{SETTING}nation");
    match ctx.settings.raw(&field).and_then(Value::as_str) {
        Some(nation) if NATIONS.contains(&nation) => Some(nation.into()),
        stated => {
            ctx.errors.push(error("POSTCODE", format!("/Metadata/{field}"), format!("Postcode area {area} spans two nations{}. State the nation under the Postcode in Global Settings.", stated.map_or(String::new(), |s| format!(", and '{s}' is not England, Wales, Scotland or Northern Ireland")))));
            None
        }
    }
}

/// One missing model setting in the words of the editor's fabric defaults (Global Settings,
/// Defaults, Fabric); a row with no editor field yet is named.
fn missing_setting_message(row: &str, fields: &BTreeSet<String>) -> String {
    const WHERE: &str = "Global Settings > Fabric";
    let words = |s: &str| s.replace('_', " ");
    if let Some(t) = row.strip_prefix(&format!("{SETTING}construction_")) {
        let t = words(t);
        return if fields.is_empty() {
            format!("The {t} fabric default cannot be read. Set it again in {WHERE}.")
        } else {
            let list: Vec<String> = fields.iter().map(|f| words(f)).collect();
            format!("The {t} fabric default states no {}. Choose it in {WHERE}, or on each {t} element.", list.join(" or "))
        };
    }
    // The other rows (the age band) are fabric defaults too.
    let t = words(row.strip_prefix(SETTING).unwrap_or(row));
    format!("The fabric defaults state no {t}. Choose it in {WHERE}.")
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
            ctx.errors.push(error(
                "FRONT_DOOR",
                "/Zone".into(),
                "The model has no door. Draw the front door with Draw → Door.".into(),
            ));
            None
        }
        ([], many) => {
            ctx.errors.push(error("FRONT_DOOR", many[0].path(), format!("The model has doors {}, and none is marked as the front door. Mark the front door.", names(many))));
            None
        }
        (many, _) => {
            ctx.errors.push(error(
                "FRONT_DOOR",
                many[0].path(),
                format!(
                    "Doors {} are each marked as the front door. Mark one door only.",
                    names(many)
                ),
            ));
            None
        }
    }
}

/// A window, and whether it is in an external element (a wall, roof or bay) rather than a party or
/// sheltered wall.
fn window(ctx: &mut Ctx, e: &El, in_external_element: bool) -> Option<Value> {
    // DESNZ-defined: the opening type has no default, so the window must state it. The rest of
    // the window is still checked, so that one pass names everything it lacks.
    let sections = e.get("window_sections");
    if sections.is_none() {
        ctx.errors.push(error("OPENING", format!("{}/window_sections", e.path()), format!("Window '{}' does not state its opening type. Choose its opening type on the window.", e.name)));
    }
    let key = ctx.construction("window", &[e], &[]);
    // HEMIE takes an external window's frame area fraction from its frame material unless it is
    // stated, documented U- and g-values or not (`window.py` `frame_area_fraction`); a window in a
    // party or sheltered wall uses none.
    if in_external_element {
        let c = &ctx.constructions.by_name[&key];
        let has = |k: &str| c.get(k).is_some_and(|v| !v.is_null());
        if !has("frame_material") && !has("frame_area_fraction") {
            ctx.settings
                .missing
                .entry(format!("{SETTING}construction_window"))
                .or_default()
                .insert("frame_material".into());
        }
    }
    let mut w = ctx.with_age_band(
        &[e],
        json!({"width": e.num("width"), "height": e.num("height"), "window_sections": sections, "construction": key}),
    );
    // Derived from the model: background vents drawn in this window.
    let mut vents = Vec::new();
    for row in window_vents(ctx.settings.csv, e.name) {
        let name = row.get("Name").and_then(Value::as_str).unwrap_or_default();
        match row.get("area_cm2").and_then(Value::as_f64) {
            Some(area) => vents.push(json!({"area": area, SOURCE: vent_path(name)})),
            None => {
                ctx.errors.push(error("VENT", json_pointer(&["InfiltrationVentilation", name]), format!("Vent '{name}' in window '{}' has no area. The existing-building EPC gives each passive vent an area.", e.name)));
            }
        }
    }
    if !vents.is_empty() {
        w["passive_vents"] = Value::Array(vents);
    }
    if let Some(vents) = systems::host_vents(ctx, e.name) {
        w["mechanical_vents"] = vents;
    }
    // Stated by the user (optional; HEMIE takes none as no trickle vent).
    if e.flag("has_trickle_vent") {
        w["has_trickle_vent"] = json!(true);
    }
    // Derived from the model: Vulcan's security_risk flag.
    if let Some(risk) = e.get("security_risk").and_then(Value::as_bool) {
        w["is_security_risk"] = json!(risk);
    }
    shading::close(ctx, e, &mut w);
    sections.is_some().then_some(w)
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
                format!("'{}' has no floor type. Choose it on the floor.", g.name),
            ));
            return None;
        }
        other => {
            ctx.errors.push(error("FLOOR", g.path(), format!("Ground floor '{}' has floor type {other:?}, which the existing-building converter does not map yet.", g.name)));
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
                .settings
                .construction(construction_type)
                .contains_key("edge_insulation") => {}
            // DESNZ-defined: edge insulation known to be present with no details takes the
            // standard configuration (vertical, 0.26 m deep, 25 mm mineral wool; HEMIE's
            // EdgeInsulationVertical defaults). The editor
            // shows these as the fields' placeholders.
            None => extra.push(("edge_insulation", json!({"vertical": {}}))),
        }
    }
    let band = g.text("age_band").map(str::to_string).or_else(|| {
        ctx.settings
            .raw(&format!("{SETTING}age_band"))
            .and_then(Value::as_str)
            .map(str::to_string)
    });
    // Decided before the construction is registered, from the element's own thickness or else
    // the setting's, so the assumption gives this floor its own construction rather than
    // changing one it shares with an insulated floor.
    let stated = g.get("insulation_thickness").cloned().or_else(|| {
        ctx.settings
            .construction(construction_type)
            .remove("insulation_thickness")
    });
    // method-note: epc-floor-construction-resistance. The floor's construction resistance (its
    // build-up's) goes to HEMIE as insulation of a stated conductivity on HEMIE's own material
    // resistance for the floor type, so HEMIE's resistance is the floor's. HEMIE has no field for
    // the resistance itself, and it pairs a U-value with the resistance it builds: from the age
    // band, HEM then stops when the two disagree (`r_vi should be greater than zero`).
    let resistance = g.num("thermal_resistance_floor_construction");
    // An element's own thickness wins; the fabric default's gives way to the element's resistance.
    let mut derive_u = false;
    let from_resistance = match (resistance, g.get("insulation_thickness")) {
        (Some(r), None) => {
            let material = if floor_type == "suspended" { 0.2 } else { 0.0 };
            derive_u = r >= material;
            if r < material {
                ctx.notices.push(notice(&g.path(), format!("'{}' states a construction resistance of {r} m²K/W, less than the {material} m²K/W the existing-building EPC gives a suspended floor's deck. The run uses {material} m²K/W.", g.name)));
            }
            let mm = ((r - material).max(0.0) * FLOOR_INSULATION_CONDUCTIVITY * 1000.0 * 1e6)
                .round()
                / 1e6;
            extra.push((
                "insulation_thermal_conductivity",
                json!(FLOOR_INSULATION_CONDUCTIVITY),
            ));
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
            ctx.notices.push(notice(&g.path(), format!("'{}' states an insulation thickness and a construction resistance. The existing-building EPC uses the insulation thickness.", g.name)));
            None
        }
        _ => None,
    };
    let uninsulated = match from_resistance.or_else(|| stated.as_ref().and_then(Value::as_f64)) {
        Some(thickness) => thickness == 0.0,
        // HEMIE's default by age band (`FLOOR_INSULATION_MM`).
        None => band
            .as_deref()
            .and_then(band_index)
            .is_some_and(|i| FLOOR_INSULATION_MM[i] == 0),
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
    // `insulation_thickness`, when not stated), and HEM stops unless 1/U − 0.17 − R − 0.333 > 0
    // (`units.py` `calculate_thermal_resistance_of_virtual_layer`). Said on the floor, or on the
    // value that gives the U-value, rather than when the run stops.
    let c = &ctx.constructions.by_name[&key];
    if let Some(u) = c.get("u_value").and_then(Value::as_f64) {
        let mm = c
            .get("insulation_thickness")
            .and_then(Value::as_f64)
            .or_else(|| {
                band.as_deref()
                    .and_then(band_index)
                    .map(|i| f64::from(FLOOR_INSULATION_MM[i]))
            });
        let lambda = c
            .get("insulation_thermal_conductivity")
            .and_then(Value::as_f64)
            .unwrap_or(FLOOR_INSULATION_CONDUCTIVITY);
        let material = if floor_type == "suspended" { 0.2 } else { 0.0 };
        if let Some(r) = mm.map(|mm| material + mm / 1000.0 / lambda) {
            if 1.0 / u - 0.17 - r - 0.5 / 1.5 <= 0.0 {
                let most = 1.0 / (0.17 + r + 0.5 / 1.5);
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
                    (true, Some((field, what))) => (on(field), format!("Ground floor '{}' has U-value {u} and {what} that gives {r:.2} m²K/W, which HEM:EPC cannot take together: that resistance allows a U-value below {most:.2} only. Change one of them.", g.name)),
                    (true, None) => (on("u_value"), format!("Ground floor '{}' has U-value {u}, but HEM:EPC takes its construction resistance as {r:.2} m²K/W, which allows a U-value below {most:.2} only. Give the floor's construction resistance or insulation thickness, or check the U-value.", g.name)),
                    (false, stated_r) => {
                        let fix = if stated_r.is_some() { "" } else { ", or give the floor's construction resistance or insulation thickness" };
                        (format!("/Metadata/{SETTING}construction_{construction_type}"), format!("The {} fabric default has U-value {u}, but HEM:EPC takes the construction resistance of ground floor '{}' as {r:.2} m²K/W, which allows a U-value below {most:.2} only. Change the U-value in Global Settings > Fabric{fix}.", construction_type.replace('_', " "), g.name))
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
            // (`insulation_conductivity`), which has none for XPS: `XPS_CONDUCTIVITY` stands in.
            // A stated resistance needs none.
            if material == "XPS"
                && !value.contains_key("thermal_conductivity")
                && !value.contains_key("thermal_resistance")
            {
                value.insert("thermal_conductivity".into(), json!(XPS_CONDUCTIVITY));
                ctx.notices.push(notice(&g.path(), format!("Ground floor '{}': its XPS {kind} edge insulation states no thermal conductivity, so it takes the default {XPS_CONDUCTIVITY} W/m·K. State it to change it.", g.name)));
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
            .settings
            .construction(construction_type)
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

fn roof_windows(
    ctx: &mut Ctx,
    windows: &[&El],
    hosts: &[&El],
    placed: &mut BTreeSet<String>,
) -> Vec<Value> {
    // A roof plane two parts share places its windows in the first.
    let unplaced: Vec<&&El> = windows
        .iter()
        .filter(|w| hosts.iter().any(|h| w.host() == Some(h.name)) && !placed.contains(w.name))
        .collect();
    unplaced
        .into_iter()
        .filter_map(|w| {
            placed.insert(w.name.to_string());
            window(ctx, w, true)
        })
        .collect()
}

/// A loft slope with a roof window, once per slope: the first pass reports it, and the roof
/// conversion stops on it.
fn loft_window_error(ctx: &mut Ctx, slope: &El) {
    let err = error("ROOF", slope.path(), format!("Roof '{}' is unheated (a loft) and has a roof window. The existing-building EPC takes roof windows only in flat roofs, heated slopes and rooms in the roof.", slope.name));
    if !ctx.errors.contains(&err) {
        ctx.errors.push(err);
    }
}

fn roof(
    ctx: &mut Ctx,
    planes: &[&El],
    windows: &[&El],
    part: &str,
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
    let vault_u = match heated.first() {
        None => None,
        Some(p) => {
            let us: Vec<Option<f64>> = pitched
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
                Some(u) if us.iter().all(|x| *x == Some(u)) => Some((u, p.name)),
                _ => {
                    let message = if us.contains(&None) {
                        format!("Give {who} a U-value: HEM:EPC has no default for a vaulted ceiling (heated slopes over a storey).")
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
        ctx.errors.push(error("ROOF", flat[0].path(), format!("Building part '{part}' has flat roof '{}' and pitched roof '{}'. The existing-building EPC gives each building part one roof.", flat[0].name, pitched[0].name)));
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
            format!("{} Flat", roof_kind(ctx.insulation_location(&key), true))
        };
        let lights = roof_windows(ctx, windows, &flat, placed);
        Some(ctx.with_age_band(
            &flat,
            json!({"roof_type": roof_type, "construction": key, "windows": lights}),
        ))
    } else if !pitched.is_empty() {
        if let Some(slope) = pitched
            .iter()
            .find(|p| windows.iter().any(|w| w.host() == Some(p.name)))
        {
            loft_window_error(ctx, slope);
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
        // Sides from the planes' own orientations: one is mono, two opposite are dual.
        let mut sides: Vec<f64> = Vec::new();
        for m in &measured {
            if !sides.iter().any(|s| bearing_gap(*s, m.orientation) < 45.0) {
                sides.push(m.orientation);
            }
        }
        let pitch_type = match sides.as_slice() {
            [_] => "mono",
            [a, b] if bearing_gap(*a, *b) > 135.0 => "dual",
            [_, _] => {
                ctx.errors.push(error("ROOF", pitched[0].path(), format!("The pitched roof of building part '{part}' slopes two ways that are not opposite. The existing-building EPC takes mono or dual pitched roofs.")));
                return None;
            }
            _ => {
                // ours: HEMIE has no hipped roof, so a hipped roof
                // is dual pitch, reported.
                if two_pitch.is_none() {
                    ctx.notices.push(notice(
                        "/Zone",
                        format!(
                            "{part}: hipped roof converted to dual pitch (approximation; {} slopes).",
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
                "/Zone",
                format!("{part}: {shape} roof converted to dual pitch at the area-weighted mean pitch (approximation)."),
            ));
        }
        let main = &measured[largest(&measured)];
        let (slope_orientation, _) = slope(top_ring, main.orientation, orient);
        // ours: one pitch per roof, the area-weighted mean of its
        // planes, reported.
        let (area, weighted) = measured
            .iter()
            .fold((0.0, 0.0), |(a, w), m| (a + m.area, w + m.area * m.pitch));
        if measured.len() > 1 && category.is_none() {
            let planes: Vec<String> = pitched
                .iter()
                .zip(&measured)
                .map(|(p, m)| format!("'{}' {}° over {} m²", p.name, m.pitch, m.area))
                .collect();
            ctx.notices.push(notice(
                "/Zone",
                format!(
                    "{part}: roof pitch {:.1}°, the area-weighted mean of {}.",
                    weighted / area,
                    planes.join(", ")
                ),
            ));
        }
        rectangularity_notice(ctx, part, top_ring);
        let park_home = is_park_home(ctx.model);
        let thatched = ctx.agreed(&pitched, "thatched") == Some(&json!(true));
        let construction_type = match (park_home, thatched) {
            (true, _) => "park_home_pitched_roof",
            (false, true) => "thatched_roof",
            (false, false) => "unheated_pitched_roof",
        };
        let mut extra = Vec::new();
        // method-note: epc-vaulted-ceiling
        if let Some((u_slope, name)) = vault_u {
            let plan: f64 = measured
                .iter()
                .map(|m| m.area * m.pitch.to_radians().cos())
                .sum();
            let u = u_slope * area / plan;
            extra.push(("u_value", json!(u)));
            ctx.notices.push(notice("/Zone", format!("{part}: vaulted ceiling '{name}' entered as a loft roof with the slopes' heat loss (U {u_slope:.2} × slope area ÷ plan area = {u:.3}; interim). The heated volume under the slopes is not counted.")));
        }
        let key = ctx.construction(construction_type, &pitched, &extra);
        let roof_type = match (park_home, thatched) {
            (true, _) => "Park Home Pitched".to_string(),
            (false, true) => "Thatched Pitched (Unheated)".to_string(),
            (false, false) => format!(
                "{} Pitched (Unheated)",
                roof_kind(ctx.insulation_location(&key), false)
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
        ctx.errors.push(error("ROOF", 
            "/Zone".into(),
            format!("Building part '{part}' has no roof or party ceiling drawn over it. Draw its roof, or the party ceiling of a flat with a dwelling above."),
        ));
        None
    };
    result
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

/// Rule: HEMIE sizes a pitched roof from the top storey's minimum rectangle (DESNZ-defined), so
/// a non-rectangular part gets a notice.
fn rectangularity_notice(ctx: &mut Ctx, part: &str, ring: &[P]) {
    let rect = min_rectangle(ring);
    let fill = signed_area(ring) / signed_area(&rect);
    if fill < 0.99 {
        ctx.notices.push(notice("/Zone", format!("Building part '{part}' is not rectangular ({:.0}% of its minimum rectangle). The existing-building EPC sizes its pitched roof from that rectangle.", fill * 100.0)));
    }
}

#[allow(clippy::too_many_arguments)]
fn room_in_roof(
    ctx: &mut Ctx,
    planes: &[&El],
    walls: &[&El],
    dormers: &[&El],
    windows: &[&El],
    top_ring: &[P],
    orient: &dyn Fn(P) -> f64,
    placed: &mut BTreeSet<String>,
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
    if heated.is_empty() {
        ctx.errors.push(error("ROOM_IN_ROOF", "/Zone".into(), "The room in the roof has no heated slope over it. Draw its heated roof slopes over the room.".into()));
        return None;
    }
    let measured = sloped_measurements(ctx, &heated)?;
    let i = largest(&measured);
    let main = heated[i];
    let (slope_orientation, u) = slope(top_ring, measured[i].orientation, orient);
    let v = [-u[1], u[0]];
    let room_centre = centroid(&walls.iter().flat_map(|w| w.pts.clone()).collect::<Vec<_>>());
    let side = |p: P| dot(sub(p, room_centre), u);
    // Rule: gables and knee walls on the roof-level floor are room-in-roof elements. A wall
    // across the ridge is a gable; a wall along it is a knee wall (derived from the model).
    let (gables, knees): (Vec<&El>, Vec<&El>) = walls
        .iter()
        .partition(|w| cross(unit(sub(w.pts[1], w.pts[0])), u).abs() < 0.5);
    let along = |points: &mut dyn Iterator<Item = P>, axis: P| {
        let values: Vec<f64> = points.map(|p| dot(p, axis)).collect();
        values.iter().copied().fold(f64::MIN, f64::max)
            - values.iter().copied().fold(f64::MAX, f64::min)
    };
    // Derived from the model: floor-space width across the ridge and length along it.
    let width = along(&mut walls.iter().flat_map(|w| w.pts.clone()), u);
    let length = along(&mut walls.iter().flat_map(|w| w.pts.clone()), v);
    let full_width = along(&mut top_ring.iter().copied(), u);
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
    let between = |e: &El| {
        let (lo, hi) = across(e);
        let slope_below = heated.iter().any(|h| across(h).1 <= lo + TOL);
        let slope_above = heated.iter().any(|h| across(h).0 >= hi - TOL);
        // Mono (HEMIE's single-slope form): the ceiling runs from the slope to the high wall.
        let wall_at = |x: f64| knees.iter().any(|k| (across(k).0 - x).abs() <= TOL);
        (slope_below && (slope_above || wall_at(hi))) || (slope_above && wall_at(lo))
    };
    for c in &ceilings {
        if !between(c) {
            ctx.errors.push(error("ROOM_IN_ROOF", c.path(), format!("Flat roof '{}' is over the building part with the room in the roof, but it is not a flat ceiling between the room's two slopes, or between its one slope and its high wall. If it is the roof of an extension, draw the extension's own floor so that it does not reach under the room in the roof. Otherwise, draw it as slopes.", c.name)));
            return None;
        }
    }
    // Derived from the model: unheated slopes between the heated ones are the small loft over
    // a flat ceiling, as a roof part draws it; their width across the ridge is the ceiling's.
    let over: Vec<&El> = unheated.iter().copied().filter(|p| between(p)).collect();
    let ceiling_width = if !ceilings.is_empty() {
        along(&mut ceilings.iter().flat_map(|c| c.pts.clone()), u)
    } else if !over.is_empty() {
        along(&mut over.iter().flat_map(|c| c.pts.clone()), u)
    } else {
        0.0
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
                gap > 45.0 && gap < 135.0 && dot(sub(centroid(&p.pts), room_centre), toward) > 0.0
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
    // Derived from the model: with no gable, the room's top is the top of its heated slopes, the
    // measured max ceiling height, as a gable's top is.
    let slope_top = |p: &El| -> Option<f64> {
        let (a, b) = (p.pts[0], p.pts[1]);
        let run = p
            .pts
            .iter()
            .map(|q| cross(unit(sub(b, a)), sub(*q, a)).abs())
            .fold(0.0, f64::max);
        Some(p.num("base_height")? + run * p.num("pitch")?.to_radians().tan())
    };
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
    let Some(gable_top) = gables
        .iter()
        .filter(|g| !at_hip(g))
        .filter_map(|g| g.top_height())
        .reduce(f64::max)
        .or_else(|| ends.iter().any(Option::is_some).then(ridge).flatten())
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
    let both_sides = heated.iter().any(|p| side(centroid(&p.pts)) < 0.0)
        && heated.iter().any(|p| side(centroid(&p.pts)) >= 0.0);
    // DESNZ-defined, as HEMIE's mono form: a mono room's back wall is its full-height wall
    // (HEMIE gives it the maximum ceiling height), so only the walls under the slope count.
    let under_slope: Vec<&El> = knees
        .iter()
        .copied()
        .filter(|k| both_sides || side(k.plan_mid()) >= 0.0)
        .collect();
    let knee_heights: Vec<Option<f64>> =
        under_slope.iter().map(|k| ctx.need(k, "height")).collect();
    let knee_height = if under_slope.is_empty() {
        0.0
    } else {
        knee_heights.into_iter().sum::<Option<f64>>()? / under_slope.len() as f64
    };
    let room_wall = |ctx: &mut Ctx, w: &El, placed: &mut BTreeSet<String>| -> Value {
        let kind = wall_kind(w).expect("roof-room walls are wall lines");
        let construction_type = match kind {
            Kind::External => "external_wall",
            Kind::Party => "party_wall",
            Kind::Sheltered => "sheltered_wall",
        };
        let key = ctx.construction(construction_type, &[w], &[]);
        let mut value = ctx.with_age_band(
            &[w],
            json!({"wall_type": kind.wall_type(), "construction": key}),
        );
        if kind == Kind::Sheltered {
            // Derived from the model: behind a roof room's sheltered wall is the roof void.
            value["adjacent_space_type"] = json!("roof void");
        }
        let lights: Vec<Value> = windows
            .iter()
            .filter(|x| x.host() == Some(w.name))
            .filter_map(|x| {
                placed.insert(x.name.to_string());
                window(ctx, x, kind == Kind::External)
            })
            .collect();
        if kind == Kind::External || !lights.is_empty() {
            value["windows"] = Value::Array(lights);
            value["doors"] = json!([]);
        }
        value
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
            let mut c = ctx.settings.construction("party_wall");
            c.insert("construction_type".into(), json!("party_wall"));
            c.insert("party_wall_type".into(), json!("solid"));
            let key = ctx.constructions.add(c);
            ctx.notices.push(notice(&main.path(), "Room in the roof: hip end with no knee wall under it, entered as a solid party wall, which loses no heat; the heated slope covers the hip (approximation; hipped room in the roof).".into()));
            return Some(json!({"wall_type": Kind::Party.wall_type(), "construction": key}));
        };
        let resistance = |kind: Kind| {
            if kind == Kind::Sheltered {
                ROOF_VOID_RESISTANCE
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
                Kind::Party => {
                    ctx.errors.push(error("ROOM_IN_ROOF", k.path(), format!("'{}' is a party wall under a hip end of the room in the roof. The existing-building EPC takes that end as a gable wall: draw a gable there, or make '{}' an external or sheltered wall.", k.name, k.name)));
                    return None;
                }
            };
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
        let end = compass(facing);
        let key = if exact {
            // The gable's net area (HEMIE takes the windows off it) loses the knee walls' net heat.
            let u = 1.0 / ((gable_area - glazed) / loss - resistance(kind));
            if !(u.is_finite() && u > 0.0) {
                ctx.errors.push(error("ROOM_IN_ROOF", first.path(), format!("The knee walls under a hip end of the room in the roof ('{}') lose more heat than its gable wall can carry. Check their heights and U-values.", first.name)));
                return None;
            }
            ctx.notices.push(notice(&main.path(), format!("Room in the roof: hip end entered as a gable wall with U-value {u:.3}, which loses the heat of the knee walls under the hip; the heated slope covers the hip (approximation; hipped room in the roof).")));
            ctx.construction(construction_type, &[first], &[("u_value", json!(u))])
        } else {
            // A knee wall with no known U-value: HEMIE gives the gable the U-value of the knee
            // wall's construction and age band, over the gable's area.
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
                lights.extend(window(ctx, x, kind == Kind::External));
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
    // the left gable 270 degrees round from the slope orientation, the right one 90.
    let (left_facing, right_facing) = (slope_orientation + 270.0, slope_orientation + 90.0);
    let ends_value = match (
        &ends,
        gable(left).as_slice(),
        gable(scale(left, -1.0)).as_slice(),
    ) {
        ([Some(_), Some(_)], _, _) => (
            hip_gable(ctx, left, left_facing, placed)?,
            hip_gable(ctx, scale(left, -1.0), right_facing, placed)?,
        ),
        ([Some(_), None], _, [r]) => (
            hip_gable(ctx, left, left_facing, placed)?,
            room_wall(ctx, r, placed),
        ),
        ([None, Some(_)], [l], _) => (
            room_wall(ctx, l, placed),
            hip_gable(ctx, scale(left, -1.0), right_facing, placed)?,
        ),
        ([None, None], [l], [r]) => (room_wall(ctx, l, placed), room_wall(ctx, r, placed)),
        (_, [], _) | (_, _, []) => {
            ctx.errors.push(error("ROOM_IN_ROOF", main.path(), "The room in the roof needs a gable wall at each end of the ridge. Draw both gables.".into()));
            return None;
        }
        (_, l, r) => {
            let end = if l.len() > 1 { l } else { r };
            ctx.errors.push(error("ROOM_IN_ROOF", end[0].path(), format!("The room in the roof has gables {} at one end of the ridge. The existing-building EPC takes one gable wall per end; draw it as one wall.", quoted(&end.iter().map(|g| g.name).collect::<Vec<_>>()))));
            return None;
        }
    };
    let mut roof = Map::new();
    roof.insert("roof_type".into(), json!("Room In Roof"));
    if let Some(band) = ctx.agreed(&heated, "age_band") {
        roof.insert("age_band".into(), band.clone());
    }
    if knees.is_empty() && !both_sides {
        // HEMIE requires a mono-pitched room's back wall, which would be a knee wall here.
        ctx.errors.push(error("ROOM_IN_ROOF", main.path(), "The room in the roof slopes one way and has no wall under its high side. Draw that wall.".into()));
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
    roof.insert("full_width".into(), json!(full_width.max(width)));
    roof.insert("maximum_ceiling_height".into(), json!(max_height));
    if ceiling_width > 0.0 {
        roof.insert("ceiling_width".into(), json!(ceiling_width));
    }
    roof.insert("average_knee_wall_height".into(), json!(knee_height));
    let (left_gable, right_gable) = ends_value;
    roof.insert("left_gable_wall".into(), left_gable);
    roof.insert("right_gable_wall".into(), right_gable);
    for knee in &knees {
        let key = if side(knee.plan_mid()) >= 0.0 {
            "front_knee_wall"
        } else {
            "back_wall"
        };
        if roof.contains_key(key) {
            ctx.errors.push(error("ROOM_IN_ROOF", knee.path(), format!("The room in the roof has more than one knee wall on one side ('{}'). The existing-building EPC takes one per side; draw it as one wall.", knee.name)));
            return None;
        }
        roof.insert(key.into(), room_wall(ctx, knee, placed));
    }
    let key = ctx.construction("heated_pitched_roof", &heated, &[]);
    roof.insert("heated_pitched_roof_construction".into(), json!(key));
    // DESNZ-defined: the surfaces above a flat ceiling or behind a void take the unheated
    // pitched roof construction.
    let unheated: Vec<&El> = unheated.into_iter().chain(ceilings).collect();
    if !unheated.is_empty() {
        let key = ctx.construction("unheated_pitched_roof", &unheated, &[]);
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
            let Some(host) = hosts
                .iter()
                .find(|h| bundle.get("host_element_name").and_then(Value::as_str) == Some(h.name))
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
                    "{}: hip dormer converted to dual pitch (approximation).",
                    anchor.name
                ),
            ));
            ("dual", "gableRoofPitch")
        }
        other => {
            ctx.errors.push(error(
                "DORMER",
                anchor.path(),
                format!(
                    "Dormer '{}' has type {other:?}, which the converter does not map.",
                    anchor.name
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
            anchor.path(),
            format!(
                "Dormer '{}' does not state its front wall height. Open the dormer and set it.",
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
    let (width, base) = (width?, anchor_base? - host_base?);
    if base < 0.0 {
        ctx.errors.push(error("DORMER", anchor.path(), format!("Dormer '{}' starts {:.2} m below the base of roof '{}'. The existing-building EPC measures a dormer up from the base of its roof slope; move the dormer up the roof.", anchor.name, -base, host.name)));
        return None;
    }
    let front_name = bundle["window_name"].as_str();
    let Some(front) = windows.iter().find(|w| Some(w.name) == front_name) else {
        ctx.errors.push(error(
            "DORMER",
            anchor.path(),
            format!(
                "Dormer '{}' has no front window. The existing-building EPC requires one. Open the dormer and set Front window to Yes.",
                anchor.name
            ),
        ));
        return None;
    };
    placed.insert(front.name.to_string());
    let front_window = window(ctx, front, true)?;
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
            let (wx, wy) = (window(ctx, x, true)?, window(ctx, y, true)?);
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
            ctx.errors.push(error("DORMER", anchor.path(), format!("The side walls of dormer '{}' do not each have one window. Give both sides the same window, or neither a window.", anchor.name)));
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
                        .filter(|w| w.level == level && seg_dist(*p, w.a, w.b) <= TOL)
                        .min_by(|x, y| seg_dist(*p, x.a, x.b).total_cmp(&seg_dist(*p, y.a, y.b)))
                });
                match (host, area) {
                    (Some(w), Some(area)) => {
                        let list = w.value.entry("passive_vents").or_insert_with(|| json!([]));
                        list.as_array_mut()
                            .expect("array")
                            .push(json!({"area": area, SOURCE: vent_path(name)}));
                    }
                    _ => ctx.errors.push(error("VENT", path, format!("Vent '{name}' is more than {TOL} m from every storey wall or has no area. The existing-building EPC places each passive vent in a wall."))),
                }
            }
            // Mechanical ventilation and its vents: `systems`.
            Some("MechanicalVentilation" | "MechanicalVentilationTerminal" | "MechanicalVentilationDuctwork") => {}
            other => ctx.errors.push(error("VENT", path, format!("Ventilation '{name}' ({}) is not converted for an existing-building EPC yet. Remove it to run this model.", other.unwrap_or("no type")))),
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
            base + ceilings.iter().sum::<f64>() + STOREY_GAP * (ceilings.len() as f64 - 1.0)
        })
        .fold(0.0, f64::max)
}

fn infiltration(
    ctx: &mut Ctx,
    full: &Value,
    drawn_height: f64,
    double_glazed: bool,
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
            // The noise nuisance field shows "No (default)".
            None if required || key == "noise_nuisance" => {}
            None => ctx.notices.push(default_shown(
                &format!("/InfiltrationVentilation/{key}"),
                "No shield class is given, so it uses the default: from the terrain class.".into(),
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
    if stated("test_result").is_some() {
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
                        "The air test states no {}. Enter it in Global Settings > Air test.",
                        key.replace('_', " ")
                    ),
                )),
            }
        }
    } else {
        let properties = leakage_estimate_inputs(ctx, double_glazed);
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
    // Derived from the model: the envelope area of the drawn elements. The schema requires it
    // although HEMIE Geometry can give it.
    match stated("env_area") {
        Some(v) => {
            out.insert("env_area".into(), v.clone());
        }
        None => ctx.errors.push(error(
            "AIR_TEST",
            "/InfiltrationVentilation/Leaks/env_area".into(),
            "The model has no envelope area, which the existing-building input requires.".into(),
        )),
    }
    iv.insert("Leaks".into(), Value::Object(out));
    Some(Value::Object(iv))
}

/// method-note: epc-suspended-floor-shelter. A suspended floor's wind
/// sheltering level follows the shield class, Shielded to Sheltered, Normal to Average, Open to
/// Exposed, and the shield class follows the terrain class when not stated. DESNZ's method states
/// both maps; HEMIE codes only the second and otherwise sends Average. If DESNZ keeps Average,
/// delete this and the Geometry takes HEMIE's default again.
fn wind_sheltering_level(ventilation: &Value) -> Option<&'static str> {
    let shield = match ventilation["shield_class"].as_str() {
        Some(stated) => stated,
        None => match ventilation["terrain_class"].as_str()? {
            "OpenField" | "OpenWater" => "Open",
            "Suburban" => "Normal",
            "Urban" => "Shielded",
            _ => return None,
        },
    };
    match shield {
        "Shielded" => Some("Sheltered"),
        "Normal" => Some("Average"),
        "Open" => Some("Exposed"),
        _ => None,
    }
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
                below += storey["ceiling_height"].as_f64().unwrap_or(0.0) + STOREY_GAP;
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
            crate::epc_mappings::storeys(csv),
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

/// method-note: epc-no-air-test. With no air test the
/// assessor gives only the open fireplaces, the double-glazing installation period (when the
/// windows are double glazed) and, for a flat or maisonette, the heat loss corridor; HEMIE
/// derives every other infiltration property from the Geometry and estimates a Pulse test. The
/// pinned Orchestrator cannot pass this form to the wrapper, so the HEM:EPC host resolves it with
/// HEMIE's own functions before the run. If DESNZ answers differently, only that host step
/// changes: these inputs are HEMIE's.
fn leakage_estimate_inputs(ctx: &mut Ctx, double_glazed: bool) -> Value {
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
        match ctx.settings.raw(DOUBLE_GLAZING_PERIOD).and_then(Value::as_str) {
            Some(period) => {
                properties.insert("double_glazing_installation_period".into(), json!(period));
            }
            None => ctx.errors.push(error("AIR_TEST", path(DOUBLE_GLAZING_PERIOD), "No air test is stated and the windows are double glazed. Enter when the double glazing was installed in Global Settings > Air test (unknown is an option).".into())),
        }
    }
    if matches!(
        ctx.model["General"]["build_type"].as_str(),
        Some("flat" | "maisonette")
    ) {
        match ctx.settings.raw(HEAT_LOSS_CORRIDOR).and_then(Value::as_str) {
            Some(corridor) => {
                properties.insert("heat_loss_corridor".into(), json!(corridor));
            }
            None => ctx.errors.push(error("AIR_TEST", path(HEAT_LOSS_CORRIDOR), "No air test is stated. For a flat or maisonette, enter the heat loss corridor in Global Settings > Air test.".into())),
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
    }

    /// Which storey walls have a floor zone over them (a storey or a room in the roof above), by
    /// the most of their length over their building parts, across the existing-building fixtures
    /// in `community/`. The table `tests/fixtures/floor_over_walls.json` holds the answers, and the
    /// editor's `floorOverParity.test.ts` gives each wall the same (`wallUnderFloorAbove`).
    /// FLOOR_OVER_WRITE=1 writes the table.
    #[test]
    fn each_wall_has_the_floor_zone_the_editor_gives_it() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
        let table_path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/floor_over_walls.json"
        );
        let mut table = Map::new();
        for dir in [
            "apps/cli/src/__tests__/fixtures",
            "crates/vulcan-model-transform/tests/fixtures",
            "crates/vulcan-model-transform/tests/fixtures/bay_roofs",
            "crates/vulcan-model-transform/tests/fixtures/building_parts",
            "crates/vulcan-model-transform/tests/fixtures/conservatory_roofs",
            "crates/vulcan-model-transform/tests/fixtures/epc_full_input/existing",
            "crates/vulcan-model-transform/tests/fixtures/floor_over",
            "crates/vulcan-model-transform/tests/fixtures/saved_bays",
            "packages/geometry-editor/src/geometry/__fixtures__/conservatory_footprints",
            "packages/geometry-editor/src/geometry/__fixtures__/roofs",
        ] {
            let mut names: Vec<String> = std::fs::read_dir(format!("{root}/{dir}"))
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .filter(|n| n.ends_with(".csv"))
                .collect();
            names.sort();
            for name in names {
                let path = format!("{dir}/{name}");
                let text = std::fs::read_to_string(format!("{root}/{path}")).unwrap();
                if !text.contains("IsExistingBuilding,TRUE") {
                    continue;
                }
                FLOOR_OVER.with(|seen| seen.borrow_mut().clear());
                run(&text);
                let mut lengths: BTreeMap<String, (f64, f64)> = BTreeMap::new();
                for (wall, over, length) in FLOOR_OVER.with(|seen| seen.take()) {
                    let entry = lengths.entry(wall).or_default();
                    if over {
                        entry.0 += length;
                    } else {
                        entry.1 += length;
                    }
                }
                if !lengths.is_empty() {
                    let walls: Map<String, Value> = lengths
                        .into_iter()
                        .map(|(wall, (over, open))| (wall, json!(over > open)))
                        .collect();
                    table.insert(path, Value::Object(walls));
                }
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
        assert_eq!(added, ["The existing-building EPC does not use the internal wall. It sets the internal wall mass from the floor area."]);
        let second = partition.replace("Partition,", "Partition 2,");
        let (_, _, two) = run(&house(
            [gable_roof(), vec![partition.into(), second]].concat(),
        ));
        assert!(two.iter().any(|n| n.message == "The existing-building EPC does not use the 2 internal walls. It sets the internal wall mass from the floor area."), "{two:#?}");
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
                && e.message
                    .starts_with("The openings 'G' in 'W01' are 15.60 m², more than the 15.30 m²")),
            "{errors:#?}"
        );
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
        // The EPC wrapper and HEM take a wall over 60° and up to 120° only: others fail, naming it.
        for pitch in ["60", "200"] {
            let (_, errors, _) = run(&text.replace(",1,80,", &format!(",1,{pitch},")));
            assert_eq!(errors.len(), 1, "{errors:#?}");
            assert!(
                errors[0]
                    .message
                    .starts_with(&format!("'W00' has pitch {pitch}°")),
                "{errors:#?}"
            );
        }
        // A room in the roof's gables take no pitch in HEMIE: a leaning one fails, naming it.
        let mut exposed = heated_roof();
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]).replace(",1,90,", ",1,80,"));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let (_, errors, _) = run(&house(exposed));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0]
                .message
                .starts_with("'G W' is a leaning wall in the room in the roof"),
            "{errors:#?}"
        );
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
            == "Ground floor 'Floor': its XPS vertical edge insulation states no thermal conductivity, so it takes the default 0.036 W/m·K. State it to change it."));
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
        let open = ring_of_walls(&refs[..3]).unwrap_err();
        assert!(open.contains("'W00'") && open.contains("'W02'"), "{open}");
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
        assert!(notices
            .iter()
            .any(|n| n.message
                == "Main: hipped roof converted to dual pitch (approximation; 4 slopes)."));
        assert!(notices.iter().any(|n| n.message.starts_with(
            "Main: roof pitch 40.0°, the area-weighted mean of 'Hip S' 40° over 10 m²"
        )));
    }

    /// A gable wall on the roof room's floor: a wall with a sloped top profile.
    pub(super) fn gable(name: &str, a: P, b: P) -> String {
        wall(name, 2, a, b, 0.0)
            + r#""{""geometry_face"":{""top_profile"":[{""h"":0},{""h"":2.5},{""h"":0}]}}""#
    }

    pub(super) fn heated_roof() -> Vec<String> {
        gable_roof()
            .into_iter()
            .map(|p| p.replace(",TRUE,FALSE,,", ",FALSE,FALSE,,"))
            .collect()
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

    #[test]
    fn several_gables_at_one_end_of_a_roof_room_stop_and_are_named() {
        let mut exposed = heated_roof();
        exposed.push(gable("G W1", [0.0, 0.0], [0.0, 3.0]));
        exposed.push(gable("G W2", [0.0, 3.0], [0.0, 6.0]));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let (_, errors, _) = run(&house(exposed));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0]
                .message
                .contains("gables 'G W1', 'G W2' at one end"),
            "{}",
            errors[0].message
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
            .contains("the existing-building EPC takes it from the age band: 'PW'")));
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
            parts["Extension 1"]["floor"]["floor_type"],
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
        assert_eq!(ceiling("Extension 1"), 2.8);
    }

    /// Messages name floors as the floor picker does (`storeySemantics.ts`), not by canvas index.
    #[test]
    fn floor_labels_follow_the_floor_picker() {
        assert_eq!(floor_label(-1), "F0");
        assert_eq!(floor_label(0), "F1");
        assert_eq!(floor_label(2), "F3");
    }

    /// A floor with no walls between floors with walls names both floors as the picker does.
    #[test]
    fn an_empty_floor_between_storeys_stops_naming_the_picker_floors() {
        let exposed = box_walls(&BOX, &[0, 2]);
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(
            errors.iter().any(|e| e.message
                == "F3 has walls, but F2 has none. Draw the walls of F2, or move F3 down to F2."),
            "{errors:#?}"
        );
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

    /// Walls under F0 with no basement: the existing-building EPC takes a basement only on F0.
    #[test]
    fn walls_under_f0_stop_naming_them() {
        let (_, errors, _) = run(&csv(SETTINGS, &box_walls(&BOX, &[-2]), &ground(&BOX)));
        assert!(
            errors.iter().any(|e| e.message
                == "Walls 'W-20', 'W-21', 'W-22', 'W-23' are on F-1, under F0. The existing-building EPC takes a basement only on F0. Move the walls up to F0 or above."),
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
            .contains("The existing-building EPC gives 'Roof S', 'Roof N' one age band"));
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
        let mut ctx = Ctx {
            settings: Settings {
                csv: &rows,
                missing: BTreeMap::new(),
            },
            constructions: Constructions::default(),
            errors: Vec::new(),
            notices: Vec::new(),
            model: &snapshot,
            building_parts: Vec::new(),
            derived: Vec::new(),
        };
        leakage_estimate_inputs(&mut ctx, true);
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
            let mut ctx = Ctx {
                settings: Settings {
                    csv: &rows,
                    missing: BTreeMap::new(),
                },
                constructions: Constructions::default(),
                errors: Vec::new(),
                notices: Vec::new(),
                model: &model,
                building_parts: Vec::new(),
                derived: Vec::new(),
            };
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
    fn a_roof_with_no_insulation_between_its_joists_takes_the_smallest_thickness() {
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
        // The roof's construction thickness, for a roof, its band and its fabric default.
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
            model["Zone"]["constructions"][key]["insulation_thickness"].clone()
        };
        let none = Value::Null;
        let tiny = json!(UNINSULATED_ROOF_MM);
        let unknown = r#"{""insulation_location"":""unknown""}"#;
        let rafters = r#"{""insulation_location"":""at_rafters""}"#;
        let joists = r#"{""insulation_location"":""at_joists""}"#;
        // HEMIE's default is 0 in bands A to D for a cold flat roof and a warm pitched one.
        assert_eq!(thickness(flat_roof(), "D", "flat_roof", unknown), tiny);
        assert_eq!(thickness(flat_roof(), "A", "flat_roof", joists), tiny);
        assert_eq!(
            thickness(gable_roof(), "D", "unheated_pitched_roof", rafters),
            tiny
        );
        // A warm flat roof, a cold loft, a later band and no location keep HEMIE's own value.
        let above = r#"{""insulation_location"":""above_joists""}"#;
        assert_eq!(thickness(flat_roof(), "D", "flat_roof", above), none);
        assert_eq!(
            thickness(gable_roof(), "D", "unheated_pitched_roof", unknown),
            none
        );
        assert_eq!(thickness(flat_roof(), "E", "flat_roof", unknown), none);
        assert_eq!(thickness(flat_roof(), "D", "flat_roof", "{}"), none);
        // A stated 0 mm in any band, unless a U-value replaces the calculation.
        let zero = r#"{""insulation_location"":""at_joists"",""insulation_thickness"":0}"#;
        assert_eq!(
            thickness(gable_roof(), "K", "unheated_pitched_roof", zero),
            tiny
        );
        // A U-value replaces the calculation, so the 0 mm HEMIE would refuse is left out.
        let documented =
            r#"{""insulation_location"":""at_joists"",""insulation_thickness"":0,""u_value"":2.3}"#;
        assert_eq!(
            thickness(gable_roof(), "K", "unheated_pitched_roof", documented),
            none
        );
        // A joist depth of 0 divides by zero too: the fabric default is named.
        let shallow = house(gable_roof()).replace(
            "HEMIE_age_band,I",
            "HEMIE_age_band,I\nHEMIE_construction_unheated_pitched_roof,\"{\"\"insulation_location\"\":\"\"at_joists\"\",\"\"joist_depth\"\":0}\"",
        );
        let errors = run(&shallow).1;
        assert!(
            errors.iter().any(|e| e.path == "/Metadata/HEMIE_construction_unheated_pitched_roof"
                && e.message == "The unheated pitched roof fabric default states a joist depth of 0 mm, which HEM:EPC cannot calculate. Give the depth of the joists, or leave it blank for the default, in Global Settings > Fabric."),
            "{errors:#?}"
        );
        // 0 mm and no location agree (no insulation): no error, and the 0 is not sent.
        let bare = r#"{""insulation_thickness"":0}"#;
        assert_eq!(thickness(flat_roof(), "K", "flat_roof", bare), none);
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
            json!(50)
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
        assert_eq!(
            (mm, lambda),
            (json!(35.0), json!(FLOOR_INSULATION_CONDUCTIVITY))
        );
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
            both[0].message.ends_with("Change one of them."),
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

    /// A roof window in a loft's north slope is refused naming the north slope, not the first.
    #[test]
    fn a_loft_roof_window_error_names_the_slope_it_is_in() {
        let mut roof = gable_roof();
        roof.push(r#"Rooflight,Z,BuildingElementTransparent,1,40,1,1,0,6,FALSE,FALSE,Roof N,"3,4,2|4,4,2","{""window_sections"":[{""window_type"":""full opening""}],""frame_material"":""wood or PVC"",""glazing_type"":""single""}""#.to_string());
        let (_, errors, _) = run(&house(roof));
        let roof_errors: Vec<_> = errors
            .iter()
            .filter(|e| e.code == "E_EPC_HEMIE_ROOF")
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(roof_errors, ["Roof 'Roof N' is unheated (a loft) and has a roof window. The existing-building EPC takes roof windows only in flat roofs, heated slopes and rooms in the roof."], "{errors:#?}");
    }

    /// The loft roof window is an independent error: a failure that stops the conversion before
    /// the roof (a storey gap here) still reports it, in the same pass.
    #[test]
    fn a_loft_roof_window_is_reported_beside_an_earlier_failure() {
        let mut roof = gable_roof();
        roof.push(r#"Rooflight,Z,BuildingElementTransparent,1,40,1,1,0,6,FALSE,FALSE,Roof N,"3,4,2|4,4,2","{""window_sections"":[{""window_type"":""full opening""}],""frame_material"":""wood or PVC"",""glazing_type"":""single""}""#.to_string());
        roof.push(wall("Stray", 4, [0.0, 0.0], [1.0, 0.0], 2.5));
        let (_, errors, _) = run(&house(roof));
        let codes: Vec<_> = errors.iter().map(|e| e.code.as_str()).collect();
        assert!(codes.contains(&"E_EPC_HEMIE_STOREYS"), "{errors:#?}");
        let roof_errors: Vec<_> = errors
            .iter()
            .filter(|e| e.code == "E_EPC_HEMIE_ROOF")
            .map(|e| e.path.as_str())
            .collect();
        assert_eq!(
            roof_errors,
            ["/Zone/Z/BuildingElement/Roof N"],
            "{errors:#?}"
        );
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
        // A roof part is named by its own name, which only its anchor slope carries.
        let mut roof = vault();
        roof[0].push_str(r#""{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-1"",""role"":""slope:S"",""bundle_name"":""Roof 1""}}""#);
        roof[1].push_str(r#""{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-1"",""role"":""slope:N""}}""#);
        let (_, errors, _) = run(&house(roof.clone()));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].message, "Give Roof 1's slopes a U-value: HEM:EPC has no default for a vaulted ceiling (heated slopes over a storey).");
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
                == "Main: vaulted ceiling 'Vault S' entered as a loft roof with the slopes' heat loss (U 0.30 × slope area ÷ plan area = 0.392; interim). The heated volume under the slopes is not counted."),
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
                .any(|n| n.message.contains("the area-weighted mean"));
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
        // Planes that do not all share one roof part's choice: the area-weighted mean.
        let mut mixed = tagged(gable_roof(), "gable", "\"Steep\"");
        mixed[1] = mixed[1].replace("Steep", "Moderate");
        let (roof, weighted) = roof_of(mixed);
        assert_eq!(roof["pitch"], "Custom");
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
        assert!(messages.contains(&"Main: mansard roof converted to dual pitch at the area-weighted mean pitch (approximation)."), "{messages:#?}");
        assert!(
            !messages.iter().any(|m| m.contains("hipped")),
            "{messages:#?}"
        );
        assert!(messages
            .iter()
            .any(|m| m.starts_with("Main: roof pitch 45.0°, the area-weighted mean")));
        let (model, errors, notices) = run(&house(tagged(gable_roof(), "gambrel", "")));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            model["Zone"]["building_parts"]["Main"]["roof"]["pitch"],
            "Custom"
        );
        assert!(notices.iter().any(|n| n.message == "Main: gambrel roof converted to dual pitch at the area-weighted mean pitch (approximation)."));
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
            assert_eq!(errors[0].message, format!("Postcode {area} is outside England, Wales, Scotland, Northern Ireland and the Isle of Man; HEM:EPC does not cover it."));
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
            .filter(|n| n.code != TARGET_EVIDENCE && n.path.ends_with("/areal_heat_capacity"))
            .map(|n| (n.path.as_str(), n.message.as_str()))
            .collect();
        assert_eq!(
            set_aside,
            [(
                "/Zone/Z/BuildingElement/Roof N/areal_heat_capacity",
                "The existing-building EPC takes this element's heat capacity from its construction type, not from its build-up."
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
            "'W00' takes its U-value from its build-up. Enter it only if documented: keep the document.".into()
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
                    "'W00' states its {message}. Enter it only if documented: keep the document."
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
                "'PW' states its mass distribution class: D. Enter it only if documented: keep the document."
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
            "'W00' states its layers: Lath and plaster 25 mm, PIR 100 mm, 50 mm at R 0.18 m²K/W, Brick 102.5 mm. Enter it only if documented: keep the document.".into()
        )), "{:#?}", evidence(&notices));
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
            "'W00' states its layers: Plasterboard 12.5 mm, Mineral wool 100 mm (conductivity 0.032 W/m·K, specific heat capacity 1030 J/kg·K), Brick 102.5 mm. Enter it only if documented: keep the document.".into()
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
                .any(|n| n.path == "/Zone/Z/BuildingElement/W00/wall_layers"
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
                assert_eq!(n.message, format!("{label}. {EVIDENCE_INSTRUCTION}"));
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
                "The air test states its result: 5 m³/(h·m²) at Standard pressure. Enter it only if documented: keep the document.".into()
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
                "'Floor' states its edge insulation: vertical, horizontal. Enter it only if documented: keep the document.".into()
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
                    "'PV 1' states its inverter AC peak power: 1.4 kW. Enter it only if documented: keep the document.".into()
                ),
                (
                    "/OnSiteGeneration/PV 1/inverter_peak_power_dc".into(),
                    "'PV 1' states its inverter DC peak power: 2 kW. Enter it only if documented: keep the document.".into()
                ),
                (
                    "/OnSiteGeneration/PV 1/inverter_type".into(),
                    "'PV 1' states its inverter: optimised inverter. Enter it only if documented: keep the document.".into()
                ),
                (
                    "/OnSiteGeneration/PV 1/panels/0/peak_power".into(),
                    "'PV 1' states its peak power: 2.5 kWp. Enter it only if documented: keep the document.".into()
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
                    "'Battery 1' states its battery age: 3 years. Enter it only if documented: keep the document.".into()
                ),
                (
                    "/EnergySupply/mains elec/ElectricBattery/grid_charging_possible".into(),
                    "'Battery 1' states its grid charging: no. Enter it only if documented: keep the document.".into()
                ),
                (
                    "/EnergySupply/second elec/ElectricBattery/grid_exporting_possible".into(),
                    "'Battery 2' states its grid export: yes. Enter it only if documented: keep the document.".into()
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
                format!("'{element}' states its {message}. {EVIDENCE_INSTRUCTION}"),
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
                    "'W1' states its {message}. Enter it only if documented: keep the document."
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
            notices.iter().any(|n| n.message.contains("'Roof S', 'Roof N' state no insulation location, so the existing-building EPC models no roof insulation")),
            "{notices:#?}"
        );
        // A thickness with no location would be ignored, so it fails.
        let text = house(gable_roof()).replace(
            "IsExistingBuilding,TRUE",
            "IsExistingBuilding,TRUE\nHEMIE_construction_unheated_pitched_roof,\"{\"\"insulation_thickness\"\":270}\"",
        );
        let (_, errors, _) = run(&text);
        assert!(
            errors.iter().any(|e| e.path.ends_with("/Roof S")
                && e.message
                    .contains("state an insulation thickness but no insulation location")),
            "{errors:#?}"
        );
    }

    fn orchestrator_schema() -> Value {
        serde_json::from_str(include_str!(
            "../../../data/schemas/hem_epc_orchestrator_input.schema.json"
        ))
        .unwrap()
    }

    /// The fields of a HEMIE construction type, from the schema's construction definitions.
    fn construction_fields(schema: &Value, construction_type: &str) -> BTreeSet<String> {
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
        let details: BTreeSet<&str> = ROOF_DETAILS
            .iter()
            .chain(&LOFT_DETAILS)
            .chain(&HEATED_ROOF_DETAILS)
            .chain(&FLOOR_DETAILS)
            .chain(&SURFACE)
            .copied()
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
                    .contains("only part of the outside surface: give its finish too")),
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
                    "The external wall fabric default states only part of the outside surface: give its surface material too"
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
                && e.message.contains("states joist_depth, which the existing-building EPC does not take for a thatched roof")),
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
                    && e.message.contains("states a surface material or finish, which the existing-building EPC does not take for a thatched roof")),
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
                    == "'Roof S' states its mass distribution class: I. Enter it only if documented: keep the document."),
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
                && e.message.contains("'Above joists', which is not a location for a pitched roof. Choose 'At rafters'. HEM:EPC models both as a warm roof.")),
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
                            "which is not a location for a flat roof. In Global Settings > Fabric, choose 'Above joists (warm roof)'"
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
    fn a_window_states_its_trickle_vent() {
        let window = |extra: &str| {
            let (model, errors, _) = run(&window_house(extra, ""));
            assert!(errors.is_empty(), "{errors:#?}");
            model["Zone"]["building_parts"]["Main"]["walls"]
                .as_array()
                .unwrap()
                .iter()
                .find_map(|w| w["windows"].get(0).cloned())
                .expect("window")
        };
        assert_eq!(
            window(r#","has_trickle_vent":true"#)["has_trickle_vent"],
            true
        );
        assert!(window("").get("has_trickle_vent").is_none());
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
        let (_, errors, _) = run_on(&text, model);
        for expected in [
            "Window 'W1' does not state its opening type",
            "Window 'W1' has a drawn overhang 0.5 m deep",
            "'Fan' does not name the wall, window or door it sits in",
        ] {
            assert!(
                errors.iter().any(|e| e.message.starts_with(expected)),
                "{expected}: {errors:#?}"
            );
        }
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
            "'Fan' is in the roof ('Roof N'). The existing-building EPC takes mechanical vents in walls, windows and doors only, so the run takes it at 'W12', an outside wall of its room. Its wind facade and height come from that wall."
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
}

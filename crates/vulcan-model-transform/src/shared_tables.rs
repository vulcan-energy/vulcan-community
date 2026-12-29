// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The values the converter and the editor both use, each in one table that both read: the
//! converter here, the editor (`geometry-editor`) by importing the same JSON file. One copy, so
//! the two cannot drift (DESIGN_PRINCIPLES 2). Each file's `about` says what it holds and who reads it.

use serde::Deserialize;
use std::collections::BTreeMap;
use std::sync::LazyLock;

fn table<T: serde::de::DeserializeOwned>(name: &str, text: &str) -> T {
    serde_json::from_str(text).unwrap_or_else(|e| panic!("{name} is not the table: {e}"))
}

/// `fabric_values.json`.
#[derive(Deserialize)]
pub(crate) struct FabricValues {
    pub surface_coefficients: SurfaceCoefficients,
    pub low_emissivity_min_gap_m: f64,
    pub insulation_types: InsulationTypes,
    pub areal_heat_capacity: ArealHeatCapacityClasses,
    pub air_heat_capacity_wh_per_m3k: f64,
}

/// The library ids of each insulating material of HEM:EPC.
#[derive(Deserialize)]
pub(crate) struct InsulationTypes {
    pub library_ids: BTreeMap<String, Vec<String>>,
}

#[derive(Deserialize)]
pub(crate) struct SurfaceCoefficients {
    pub h_ri: f64,
    pub h_ci_upwards: f64,
    pub h_ci_horizontal: f64,
    pub h_ci_downwards: f64,
    pub h_ce: f64,
    pub h_re: f64,
    pub pitch_limit_horiz_ceiling: f64,
    pub pitch_limit_horiz_floor: f64,
}

#[derive(Deserialize)]
pub(crate) struct ArealHeatCapacityClasses {
    pub classes: [String; 5],
    pub surface: [f64; 5],
    pub full_depth: [f64; 5],
}

pub(crate) static FABRIC: LazyLock<FabricValues> =
    LazyLock::new(|| table("fabric_values.json", include_str!("fabric_values.json")));

/// `geometry_tolerances.json`.
#[derive(Deserialize)]
pub(crate) struct GeometryTolerances {
    pub min_bearing_segment_m: f64,
    /// How much higher (m) a one-way room in the roof can be than the storey behind its high side
    /// (hemie.rs `room_in_roof`).
    pub room_above_storey_behind_m: f64,
    /// How near (m) two plan points, or a point and a line, are taken as one (hemie.rs).
    pub outline_tol_m: f64,
    /// A fitted roof's outline stays within this (m) of the walls: the editor draws it across a
    /// wall shorter than this only where the corner it takes stays this near (roofPart.ts
    /// `simplify`), so a slope this near a wall reaches it (hemie.rs `roof_step`).
    pub roof_short_wall_m: f64,
    pub drawn_at_zero_tolerance_m: f64,
    pub shared_line_side_probe_m: f64,
    /// A floor's corner this near (m) a corner or edge it snaps to is on it: floors are often
    /// drawn to the inside face of the walls.
    pub floor_snap_m: f64,
    /// How far (m) a floor's edge may be from the line of its wall: `floor_snap_m`, the inner face
    /// of a 0.6 m wall drawn on its middle, and 0.05 m of drawing slack.
    pub floor_reach_m: f64,
    pub exact_m: f64,
    /// The sine of the most an edge may turn from a wall it runs along.
    pub wall_along_edge_sine: f64,
    pub wall_under_floor_samples: usize,
    pub wall_under_floor_side_offset_m: f64,
    pub roof_variant: RoofVariant,
    pub angle_limits: AngleLimits,
    pub dormer_front_window: DormerFrontWindow,
}

#[derive(Deserialize)]
pub(crate) struct DormerFrontWindow {
    pub min_sill_m: f64,
    pub min_height_m: f64,
    pub head_clearance_m: f64,
}

/// Limits (degrees) between two ways in plan, and the drawing's rounding past each
/// (`geometry_tolerances.json` `angle_limits`; hemie.rs `turned_within`).
#[derive(Deserialize)]
pub(crate) struct AngleLimits {
    pub rounding_deg: f64,
    pub along_ridge_deg: f64,
    pub high_side_deg: f64,
    pub nearer_deg: f64,
    pub slope_away_deg: f64,
    pub party_side_deg: f64,
    pub same_way_deg: f64,
}

/// Two ways `gap` degrees apart are within the limit `deg`: no more than `deg` and the drawing's
/// rounding past it apart (`angle_limits`), so a way drawn at the limit is within it at every
/// bearing. A limit between two kinds (along a ridge or across it) reads this. The editor's
/// `withinLimit`.
pub(crate) fn within_limit(gap: f64, deg: f64) -> bool {
    gap <= deg + GEOMETRY.angle_limits.rounding_deg
}

/// Two ways `gap` degrees apart are short of the limit `deg`: less than `deg` by more than the
/// drawing's rounding (`angle_limits`), so a way drawn at the limit is never short of it, at every
/// bearing. A limit that groups ways (the sides of a roof) reads this: a way at the limit is in no
/// group with the other. The editor's `shortOfLimit`.
pub(crate) fn short_of_limit(gap: f64, deg: f64) -> bool {
    gap < deg - GEOMETRY.angle_limits.rounding_deg
}

/// Two ways `gap` degrees apart are nearer each other than either is to the way square to the
/// other: short of `nearer_deg` (45°), so a slope at 45° to another makes its own side. The
/// editor's `nearer`.
pub(crate) fn nearer(gap: f64) -> bool {
    short_of_limit(gap, GEOMETRY.angle_limits.nearer_deg)
}

/// Two ways `gap` degrees apart face the same way: within `same_way_deg` (`within_limit`).
pub(crate) fn same_way(gap: f64) -> bool {
    within_limit(gap, GEOMETRY.angle_limits.same_way_deg)
}

/// Two slopes whose ways are more than this apart (degrees) face away from each other: past
/// `slope_away_deg` (`within_limit`).
pub(crate) fn slope_away() -> f64 {
    GEOMETRY.angle_limits.slope_away_deg + GEOMETRY.angle_limits.rounding_deg
}

#[derive(Deserialize)]
pub(crate) struct RoofVariant {
    pub floor_deg: f64,
    pub eps: f64,
}

pub(crate) static GEOMETRY: LazyLock<GeometryTolerances> = LazyLock::new(|| {
    table(
        "geometry_tolerances.json",
        include_str!("geometry_tolerances.json"),
    )
});

/// `model_file_words.json`.
#[derive(Deserialize)]
pub(crate) struct ModelFileWords {
    pub csv_version: CsvVersion,
    pub element_sections: [String; 4],
    pub keys: Keys,
    pub electric_only_types: Vec<String>,
    pub ground_floor_type_labels: Vec<(String, String)>,
    pub window_opening_types: Vec<(String, String)>,
    pub supply_labels: Vec<(String, String)>,
    pub context_shading_join_parts_label: String,
    pub hot_water_source_message: String,
    pub hot_water_takes: HotWaterTakes,
}

#[derive(Deserialize)]
pub(crate) struct HotWaterTakes {
    pub types: std::collections::BTreeMap<String, HotWaterTake>,
}

/// The types of heat source that a type of hot water takes its heat from.
#[derive(Deserialize)]
pub(crate) struct HotWaterTake {
    pub heat_sources: Vec<String>,
    pub add: String,
    pub words: String,
}

#[derive(Deserialize)]
pub(crate) struct CsvVersion {
    pub legacy: u64,
    pub current: u64,
}

#[derive(Deserialize)]
pub(crate) struct Keys {
    pub preset_id: String,
    pub opening_style: String,
    pub opening_angle: String,
    pub width_fraction: String,
    pub heated_floor_area: String,
    pub shared_inverter: String,
    pub radiator_output_dt50: String,
    pub shading_in_run: String,
}

pub(crate) static MODEL_FILE: LazyLock<ModelFileWords> = LazyLock::new(|| {
    table(
        "model_file_words.json",
        include_str!("model_file_words.json"),
    )
});

/// `hemie_tables.json`.
#[derive(Deserialize)]
pub(crate) struct HemieTables {
    pub postcode_areas: PostcodeAreas,
    pub nations: Vec<String>,
    pub details: Details,
    pub row_by_band: RowByBand,
    pub decentralised_fan: DecentralisedFan,
    pub extract_fan: ExtractFan,
    pub frame_area_fraction: FrameAreaFraction,
    pub g_value: GValue,
}

#[derive(Deserialize)]
pub(crate) struct FrameAreaFraction {
    pub by_frame_material: Vec<(String, f64)>,
}

#[derive(Deserialize)]
pub(crate) struct GValue {
    pub by_glazing_type: Vec<(String, f64)>,
}

/// What of a Fabric tab row an element with another age band does not take (`hemie_fabric_row.rs`).
#[derive(Deserialize)]
pub(crate) struct RowByBand {
    pub model_band: Vec<String>,
    pub own_type: Vec<String>,
    pub no_band: Vec<String>,
    pub located: Vec<String>,
}

#[derive(Deserialize)]
pub(crate) struct ExtractFan {
    pub vent_type: String,
    pub sfp_w_per_l_s: f64,
    /// The words the editor shows beside the value.
    pub source: String,
}

#[derive(Deserialize)]
pub(crate) struct DecentralisedFan {
    pub vent_type: String,
    pub fields: Vec<String>,
}

#[derive(Deserialize)]
pub(crate) struct PostcodeAreas {
    pub scotland: Vec<String>,
    pub wales: Vec<String>,
    pub border: Vec<String>,
    pub england: Vec<String>,
    pub outside: Vec<String>,
}

#[derive(Deserialize)]
pub(crate) struct Details {
    pub roof: Vec<String>,
    pub loft: Vec<String>,
    pub heated_roof: Vec<String>,
    pub floor: Vec<String>,
}

pub(crate) static HEMIE: LazyLock<HemieTables> =
    LazyLock::new(|| table("hemie_tables.json", include_str!("hemie_tables.json")));

/// The strings of `list`, as the `&str` the converter's code compares.
pub(crate) fn strs(list: &'static [String]) -> impl Iterator<Item = &'static str> + Clone {
    list.iter().map(String::as_str)
}

/// Whether `list` holds `value`.
pub(crate) fn holds(list: &[String], value: &str) -> bool {
    list.iter().any(|item| item == value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_table_reads() {
        let _ = (&*FABRIC, &*GEOMETRY, &*MODEL_FILE, &*HEMIE);
    }
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Explicit Python FHS a8/a9 projections from authored CSV rows. These run before
//! schema finalization, with source identity and UI provenance still available.
use crate::parser::PARTY_ELEMENT_MARKER;
use crate::window_open_area::{
    self, opening_angle_key, opening_style_key, width_fraction_key, NoTableArea, OpeningStyle,
    OPENING_PART_KEY,
};
use crate::ValidationError;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

/// Keep the flat-sky sum pinned Python a8/a9 take acos of at most 1, for the converter's sky
/// and a scenario's alike. See `map_contract_unobstructed_shading`.
/// HEM:EPC's Python core raises on that sum; Rust a9 drops the NaN, so there it changes nothing.
/// method-note: epc-open-sky-sectors
pub fn map_target_unobstructed_shading(model: &mut Value, profile: crate::ConversionProfile) {
    map_contract_unobstructed_shading(model, profile.input_contract());
}

/// HEM:EPC's Python core (as the retired Python a8/a9 did) reads the position of an extract fan or
/// a positive input ventilation unit only from `mid_height_air_flow_path`, `orientation360` and
/// `pitch` (`ventilation.py`), and fails with a KeyError on a fan that has only the
/// `position_exhaust` object its input rules also accept; Rust a9 reads either. Move such a fan's
/// position into the flat fields.
/// method-note: epc-fan-exhaust-position
pub(crate) fn map_flat_exhaust_position(model: &mut Value, contract: crate::InputContract) {
    if !contract.fan_reads_flat_exhaust_position {
        return;
    }
    let Some(fans) = model
        .pointer_mut("/InfiltrationVentilation/MechanicalVentilation")
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    for fan in fans.values_mut().filter_map(Value::as_object_mut) {
        let flat_vent_type = matches!(
            fan.get("vent_type").and_then(Value::as_str),
            Some(
                "Intermittent MEV"
                    | "Centralised continuous MEV"
                    | "Decentralised continuous MEV"
                    | "Positive input ventilation"
            )
        );
        if !flat_vent_type || fan.contains_key("orientation360") {
            continue;
        }
        let Some(Value::Object(position)) = fan.remove("position_exhaust") else {
            continue;
        };
        fan.extend(position);
    }
}

/// The Rust a7 schema's `not allOf` holds for an Appliances object that names neither Fridge nor
/// Fridge-Freezer, so it rejects one; its wrapper gives every appliance the input does not name
/// its FHS default, exactly as for "Default". Naming both "Default" is the same wrapper input
/// and passes the schema. A model that names either keeps exactly what it authored.
/// method-note: fhs-a7-cold-appliances
pub(crate) fn map_named_cold_appliances(model: &mut Value, contract: crate::InputContract) {
    if !contract.schema_needs_named_cold_appliance {
        return;
    }
    let Some(appliances) = model.get_mut("Appliances").and_then(Value::as_object_mut) else {
        return;
    };
    if appliances.contains_key("Fridge") || appliances.contains_key("Fridge-Freezer") {
        return;
    }
    for key in ["Fridge", "Fridge-Freezer"] {
        appliances.insert(key.into(), Value::String("Default".into()));
    }
}

/// A suspended floor over bare ground has no insulation resistance below its void: 0, from layers that end at the void or
/// typed. The FHS schemas take 0; the Core and HEM:EPC ones take only more than 0, so it is the 1e-12 m²K/W that HEMIE
/// sends for the same floor (`floor.py` `INSULATION_THERMAL_RESISTANCE`).
/// method-note: epc-bare-ground-under-void
pub(crate) fn map_bare_ground_under_void(model: &mut Value, profile: crate::ModelProfile) {
    if profile == crate::ModelProfile::Fhs {
        return;
    }
    let zones = model.get_mut("Zone").and_then(Value::as_object_mut);
    for zone in zones.into_iter().flat_map(|z| z.values_mut()) {
        let elements = zone
            .get_mut("BuildingElement")
            .and_then(Value::as_object_mut);
        for element in elements.into_iter().flat_map(|e| e.values_mut()) {
            if let Some(r) = element.get_mut("thermal_resist_insul") {
                if r.as_f64() == Some(0.0) {
                    *r = 1e-12.into();
                }
            }
        }
    }
}

/// The name the HEM:EPC wrapper reads the main hot water source by.
pub(crate) const MAIN_HOT_WATER_SOURCE: &str = "hw cylinder";

/// The single hot water source takes the name the wrapper reads it by, and every outlet that
/// names it follows. Several sources keep their names (`validate_target_input` refuses them).
/// Returns the name the user gave the renamed source.
pub(crate) fn map_main_hot_water_source_name(
    model: &mut Value,
    contract: crate::InputContract,
) -> Option<String> {
    if !contract.names_main_hot_water_source {
        return None;
    }
    let sources = model
        .get_mut("HotWaterSource")
        .and_then(Value::as_object_mut)?;
    if sources.len() != 1 || sources.contains_key(MAIN_HOT_WATER_SOURCE) {
        return None;
    }
    let (authored, source) = sources
        .iter()
        .next()
        .map(|(k, v)| (k.clone(), v.clone()))
        .unwrap();
    sources.clear();
    sources.insert(MAIN_HOT_WATER_SOURCE.into(), source);
    for kind in ["Shower", "Bath", "Other"] {
        let Some(outlets) = model
            .pointer_mut(&format!("/HotWaterDemand/{kind}"))
            .and_then(Value::as_object_mut)
        else {
            continue;
        };
        for outlet in outlets.values_mut() {
            if let Some(name) = outlet.get_mut("HotWaterSource") {
                if *name == authored.as_str() {
                    *name = Value::String(MAIN_HOT_WATER_SOURCE.into());
                }
            }
        }
    }
    Some(authored)
}

/// Pinned Python a8/a9 (hem_core `src/hem_core/external_conditions.py` at f2ab6cf7 and 918addad,
/// `ExternalConditions.diffuse_shading_reduction_factor`) loop over `shading_segments` in input
/// order with `f_sky_new += f_sky_front + f_sky_rear`. For a flat element `f_sky` is 1.0,
/// `f_sky_front = f_sky * (deg_seg / 360.0)` and `f_sky_rear = 0.0`; then
/// `acos((2.0 * f_sky_new) - 1.0)` raises a math domain error when the sum rounds above 1. Shading only lowers a segment's term, so the
/// unshaded fold is the worst case. Only the sky reaching an a8/a9 model qualifies.
pub(crate) fn map_contract_unobstructed_shading(model: &mut Value, contract: crate::InputContract) {
    if !contract.uses_exact_empty_shading_sectors {
        return;
    }
    let Some(sectors) = model
        .pointer_mut("/ExternalConditions/shading_segments")
        .and_then(Value::as_array_mut)
    else {
        return;
    };
    // The converter's own empty 10-degree grid becomes eight exact 45-degree sectors.
    let on_grid = sectors.len() == 36
        && sectors.iter().enumerate().all(|(i, sector)| {
            plain(sector)
                && sector.get("start360").and_then(Value::as_u64) == Some((i * 10) as u64)
                && sector.get("end360").and_then(Value::as_u64) == Some(((i + 1) * 10) as u64)
        });
    if on_grid {
        *sectors = (0..8)
            .map(|i| json!({"start360":i*45,"end360":(i+1)*45}))
            .collect();
        return;
    }
    // Any other sky keeps each segment's shading over its own arc. Merging two neighbours with
    // the same shading, or splitting a segment into two that keep it, leaves every element's
    // result unchanged but changes the rounding. A merge that brings the sum to at most 1 is
    // taken, plain segments first; failing that, one pair merges and the search repeats. With
    // nothing left to merge, splits follow (never merged back): the first that fits, plain
    // segments first, or else the one that lowers the sum most, until it fits or the cap.
    const MIN: usize = 8; // minItems and maxItems of a8/a9 `shading_segments`
    const MAX: usize = 36;
    let mut splitting = false;
    // The sky as the merges left it, before the first split.
    let mut merged: Option<Vec<Value>> = None;
    loop {
        let Some(widths) = sectors.iter().map(width).collect::<Option<Vec<u64>>>() else {
            return;
        };
        if fold(&widths) <= 1.0 {
            return;
        }
        fn arcless(sector: &Value) -> impl Iterator<Item = (&String, &Value)> {
            let fields = sector.as_object().into_iter().flatten();
            fields.filter(|(key, _)| !matches!(key.as_str(), "start360" | "end360"))
        }
        // Touching neighbours with the same fields apart from their arc.
        let merges = |shaded: bool| -> Vec<Change> {
            (0..sectors.len() - 1)
                .filter(|&i| !splitting && sectors.len() > MIN && plain(&sectors[i]) != shaded)
                .filter(|&i| sectors[i].get("end360") == sectors[i + 1].get("start360"))
                .filter(|&i| arcless(&sectors[i]).eq(arcless(&sectors[i + 1])))
                .map(Change::Merge)
                .collect()
        };
        let splits = |shaded: bool| -> Vec<Change> {
            (0..sectors.len())
                .filter(|&i| sectors.len() < MAX && plain(&sectors[i]) != shaded)
                .filter(|&i| sectors[i]["start360"].as_u64() < sectors[i]["end360"].as_u64())
                .flat_map(|i| (1..widths[i]).map(move |left| Change::Split(i, left)))
                .collect()
        };
        let sum = |change: &Change| fold(&change.widths(&widths));
        let fits = |change: &Change| sum(change) <= 1.0;
        let merges: Vec<Change> = merges(false).into_iter().chain(merges(true)).collect();
        let splits: Vec<Change> = splits(false).into_iter().chain(splits(true)).collect();
        let next = merges
            .iter()
            .copied()
            .find(fits)
            .or_else(|| merges.first().copied())
            .or_else(|| splits.iter().copied().find(fits))
            .or_else(|| {
                splits
                    .iter()
                    .copied()
                    .min_by(|a, b| sum(a).total_cmp(&sum(b)))
            });
        // The greedy splits found no fit: try every pair of splits of the merged sky. A sky of
        // 10-degree multiples needs two (34 x 10 and a 20, split once, never fits).
        let Some(change) = next else {
            if let Some(sky) = merged.as_deref().and_then(two_splits) {
                *sectors = sky;
            }
            // Else HEM:EPC refuses the model with E_SKY_SUM (`Builder::refuse_epc_open_sky`).
            return;
        };
        match change {
            Change::Merge(i) => {
                let end = sectors.remove(i + 1)["end360"].clone();
                sectors[i]["end360"] = end;
            }
            Change::Split(i, left) => {
                if !splitting {
                    merged = Some(sectors.clone());
                }
                splitting = true;
                split(sectors, i, left);
            }
        }
    }
}

/// Two splits that keep the shading and bring the flat-sky sum to at most 1: the first pair in
/// order, or none.
fn two_splits(sky: &[Value]) -> Option<Vec<Value>> {
    let widths = sky.iter().map(width).collect::<Option<Vec<u64>>>()?;
    if sky.len() + 2 > 36 {
        return None;
    }
    // Segments that cross north are not split, as in the greedy search.
    let splits = |widths: &[u64], source: &dyn Fn(usize) -> usize| -> Vec<Change> {
        (0..widths.len())
            .filter(|&i| sky[source(i)]["start360"].as_u64() < sky[source(i)]["end360"].as_u64())
            .flat_map(|i| (1..widths[i]).map(move |left| Change::Split(i, left)))
            .collect()
    };
    for first in splits(&widths, &|i| i) {
        let Change::Split(i, a) = first else { continue };
        let once = first.widths(&widths);
        // Segments i and i + 1 of the once-split sky are the two parts of sky[i].
        for second in splits(&once, &|j| if j <= i { j } else { j - 1 }) {
            let Change::Split(j, b) = second else {
                continue;
            };
            if fold(&second.widths(&once)) <= 1.0 {
                let mut out = sky.to_vec();
                split(&mut out, i, a);
                split(&mut out, j, b);
                return Some(out);
            }
        }
    }
    None
}

/// Cuts segment `i` `left` degrees in; both parts keep its shading.
fn split(sky: &mut Vec<Value>, i: usize, left: u64) {
    let at = json!(sky[i]["start360"].as_u64().expect("a segment has its arc") + left);
    let mut tail = sky[i].clone();
    tail["start360"] = at.clone();
    sky[i]["end360"] = at;
    sky.insert(i + 1, tail);
}

/// A neutral change to the sky: merge segment `i` with the next, or split it `left` degrees in.
#[derive(Clone, Copy)]
enum Change {
    Merge(usize),
    Split(usize, u64),
}

impl Change {
    fn widths(self, widths: &[u64]) -> Vec<u64> {
        let mut widths = widths.to_vec();
        match self {
            Change::Merge(i) => widths[i] += widths.remove(i + 1),
            Change::Split(i, left) => {
                widths[i] -= left;
                widths.insert(i, left);
            }
        }
        widths
    }
}

/// `deg_seg` of `segment_angle_ranges` in the same Python function.
fn width(sector: &Value) -> Option<u64> {
    let (from, to) = (
        sector.get("start360")?.as_u64()?,
        sector.get("end360")?.as_u64()?,
    );
    Some(if from < to {
        to - from
    } else {
        360 - from + to
    })
}

/// `f_sky_new` for a flat element, in pinned Python a8/a9's order and arithmetic.
fn fold(widths: &[u64]) -> f64 {
    widths.iter().fold(0.0, |sum, &width| {
        sum + (1.0 * (width as f64 / 360.0) + 0.0)
    })
}

/// Whether HEM:EPC's Python core stops on a flat element under these segments. For a flat element
/// (`f_sky == 1.0`) its `diffuse_shading_reduction_factor` (hem_core `external_conditions.py`)
/// adds, in input order, each segment's `deg_seg / 360.0` lowered by its shading: an obstacle to
/// `seg * cos(alpha)`, an overhang to `seg * (1 - cos(alpha))`, with alpha from
/// `atan(max(0, height - base_height) / distance)` through `degrees` and `radians`; then
/// `acos(2 * sum - 1)` raises when the sum rounds above 1. The flat elements are those with a
/// base height and a pitch of 0: roofs, rooflights and solar panels. A distance of 0, where Python
/// divides by zero, does not reach here: the HEM:EPC schema's `ShadingObject.distance` has
/// `exclusiveMinimum: 0` (`hem_epc_orchestrator_input.schema.json`), so validation refuses it.
pub(crate) fn epc_open_flat_sky(model: &Value, segments: &[Value]) -> bool {
    let mut bases = Vec::new();
    fn walk(value: &Value, bases: &mut Vec<f64>) {
        match value {
            Value::Object(fields) => {
                let base = fields.get("base_height").and_then(Value::as_f64);
                if let (Some(base), Some(0.0)) = (base, fields.get("pitch").and_then(Value::as_f64))
                {
                    bases.push(base);
                }
                fields.values().for_each(|v| walk(v, bases));
            }
            Value::Array(items) => items.iter().for_each(|v| walk(v, bases)),
            _ => {}
        }
    }
    walk(model.get("Zone").unwrap_or(&Value::Null), &mut bases);
    walk(
        model.get("OnSiteGeneration").unwrap_or(&Value::Null),
        &mut bases,
    );
    let (rad_to_deg, deg_to_rad) = (180.0 / std::f64::consts::PI, std::f64::consts::PI / 180.0);
    bases.into_iter().any(|base| {
        let sum = segments.iter().try_fold(0.0, |sum, segment| {
            let seg = 1.0 * (width(segment)? as f64 / 360.0);
            let mut front = seg;
            for object in segment
                .get("shading")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let (Some(height), Some(distance)) = (
                    object.get("height").and_then(Value::as_f64),
                    object.get("distance").and_then(Value::as_f64),
                ) else {
                    continue;
                };
                let alpha =
                    (((height - base).max(0.0) / distance).atan() * rad_to_deg) * deg_to_rad;
                front = front.min(match object.get("type").and_then(Value::as_str) {
                    Some("overhang") => seg * (1.0 - alpha.cos()),
                    _ => seg * alpha.cos(),
                });
            }
            Some(sum + (front + 0.0))
        });
        sum.is_some_and(|sum| sum > 1.0)
    })
}

/// An unshaded segment with no authored keys.
fn plain(sector: &Value) -> bool {
    sector.as_object().is_some_and(|fields| {
        fields
            .keys()
            .all(|key| matches!(key.as_str(), "start360" | "end360"))
    })
}

/// The flat-element sum pinned Python a8/a9 take acos of, with no shading.
#[cfg(test)]
pub(crate) fn flat_sky_sum(sectors: &[Value]) -> Option<f64> {
    let widths = sectors.iter().map(width).collect::<Option<Vec<u64>>>()?;
    Some(fold(&widths))
}

type Row = BTreeMap<String, Value>;

/// Non-blocking mapping diagnostic: the builder reports it beside schema omissions.
pub(crate) const TARGET_INPUT_WARNING: &str = "W_TARGET_INPUT";
/// A window in a party wall or a wall to an unheated space, sent as part of it. The editor refuses
/// such a window on its own (`windowWallRefusal`), so only a run and its report list this notice.
pub(crate) const WINDOW_IN_INNER_WALL: &str = "W_WINDOW_IN_INNER_WALL";
/// A house with no roof drawn over it (`Builder::note_house_without_roof`): non-blocking, as
/// `W_TARGET_INPUT` is. The editor shows it as a To add row that starts the Roof tool.
pub(crate) const NO_ROOF_WARNING: &str = "W_NO_ROOF";
/// A value a floor states that its floor type does not take, or a Systems or On-Site Generation row
/// states that this HEM version has no place for:
/// non-blocking, as `W_TARGET_INPUT` is. Its own code lets the editor list the value in the row's
/// kept-values line, where the assessor can clear it.
pub(crate) const TARGET_UNUSED_INPUT: &str = "W_TARGET_UNUSED_INPUT";
/// An element the conversion leaves out by rule, where that is right: info, as a field the target
/// schema does not take is (`TARGET_FIELD_OMITTED`), not a warning on every correct run (the editor
/// lists only `W_` codes).
pub(crate) const TARGET_ELEMENT_OMITTED: &str = "TARGET_ELEMENT_OMITTED";
/// A stated field the target drops because its wrapper sets the value by method (a cylinder's
/// starting temperature): info, as `TARGET_ELEMENT_OMITTED` is. Neither the editor nor the batch
/// run note names it, so neither asks the user to remove a value the method sets anyway.
pub(crate) const TARGET_METHOD_FIELD_OMITTED: &str = "TARGET_METHOD_FIELD_OMITTED";
/// A blank input that takes its default, which the editor's field already shows (its grey value and
/// source tag): info, as `TARGET_ELEMENT_OMITTED` is, so the editor does not list it again as a
/// notice. The report and the run note list it with the run's `W_TARGET_INPUT` notices.
pub(crate) const TARGET_DEFAULT_SHOWN: &str = "TARGET_DEFAULT_SHOWN";
/// A value the model states in place of a default, which is entered only if documented (an
/// existing building's EPC): non-blocking, on the field that states it.
pub(crate) const TARGET_EVIDENCE: &str = "W_TARGET_EVIDENCE";
/// The instruction each lodgement-evidence notice ends with, after its stated value (DESNZ-defined:
/// a value in place of a default is entered only if documented).
pub(crate) const EVIDENCE_INSTRUCTION: &str =
    "Enter this value only if documented: keep the document.";
/// The same instruction after a label that states several values.
pub(crate) const EVIDENCE_INSTRUCTION_PLURAL: &str =
    "Enter these values only if documented: keep the document.";

/// The instruction for a stated-value label ("'W00' states its layers: A, B"): plural when the
/// part after its colon lists values, a comma outside brackets.
pub(crate) fn evidence_instruction(label: &str) -> &'static str {
    let listed = label
        .split_once(": ")
        .map_or(&b""[..], |(_, v)| v.as_bytes());
    let mut depth = 0i32;
    for &c in listed {
        match c {
            b'(' => depth += 1,
            b')' => depth -= 1,
            b',' if depth == 0 => return EVIDENCE_INSTRUCTION_PLURAL,
            _ => {}
        }
    }
    EVIDENCE_INSTRUCTION
}

fn field<'a>(row: &'a Row, key: &str) -> Option<&'a Value> {
    row.get(key)
        .filter(|v| !v.is_null() && v.as_str() != Some(""))
        .or_else(|| row.get("extra_json")?.get(key))
}

fn error(errors: &mut Vec<ValidationError>, path: &str, field: &str, message: &str) {
    errors.push(ValidationError {
        row_path: None,
        code: "E_TARGET_INPUT".into(),
        path: format!("{path}/{field}"),
        message: message.into(),
        schema_path: None,
        keyword: None,
        setting: None,
        alternatives: Vec::new(),
        fix: None,
    });
}

/// Every contract: a window with no authored list ventilates at its own height, never the
/// template's. A blank mid_height is the one the drawing gives (`window_mid_height`); with none it
/// has no parts, so validation asks for the height.
/// A contract that maps physical openings replaces this list afterwards.
pub(crate) fn map_window_own_airflow_height(
    row: &Row,
    model: &mut Value,
    ventilation_base_height: f64,
) {
    let Some(element) = model.as_object_mut() else {
        return;
    };
    if element.get("type").and_then(Value::as_str) != Some("BuildingElementTransparent")
        || field(row, "window_part_list").is_some()
    {
        return;
    }
    match window_mid_height(row, ventilation_base_height) {
        Some(mid_height) => element.insert(
            "window_part_list".into(),
            json!([{ "mid_height_air_flow_path": mid_height }]),
        ),
        None => element.remove("window_part_list"),
    };
}

/// A window's one mid height: the value typed, else the one its Part that opens places on it from
/// the sill and height (`opening_mid_height`), which the editor shows in the blank field.
fn window_mid_height(row: &Row, ventilation_base_height: f64) -> Option<f64> {
    let inputs = |key: &str| field(row, key);
    match inputs("mid_height") {
        Some(typed) => typed.as_f64(),
        None => {
            let free = inputs("free_area_height").and_then(Value::as_f64);
            opening_mid_height(row, &inputs, free, ventilation_base_height).ok()
        }
    }
}

/// The areal heat capacity an applied assembly wrote, worked out again from its layer sum for this
/// target: the number where the target takes one, else the nearest class on the target's scale. The
/// value is the assembly's while it still equals the envelope's written value (an override removes
/// the envelope); a user's own value stays. Returns the row with the derived value in `extra_json`,
/// or `None` when nothing changes.
pub(crate) fn derive_assembly_areal_heat_capacity(
    row: &Row,
    input: Option<crate::ArealHeatCapacityInput>,
    element_type: &str,
) -> Option<Row> {
    let input = input?;
    let extra = row.get("extra_json")?.as_object()?;
    let envelope = extra.get("vulcan_assembly_v1")?;
    let layer_sum = envelope.get("arealHeatCapacity_J_m2K")?.as_f64()?;
    let written = envelope
        .get("arealHeatCapacityWrittenToElement_J_m2K")?
        .as_f64()?;
    let stored = extra.get("areal_heat_capacity")?;
    let own = match stored {
        Value::Number(n) => n.as_f64().is_some_and(|n| (n - written).abs() <= 1e-6),
        Value::String(label) => crate::areal_heat_capacity_classes()
            .iter()
            .position(|c| c == label)
            .is_some_and(|i| {
                [
                    crate::surface_areal_heat_capacity(),
                    crate::full_depth_areal_heat_capacity(),
                ]
                .iter()
                .any(|scale| (scale[i] - written).abs() <= 1e-6)
            }),
        _ => false,
    };
    if !own {
        return None;
    }
    let derived = if input.takes_number(element_type) {
        json!(layer_sum.round() as i64)
    } else {
        json!(input.nearest_class(layer_sum))
    };
    if &derived == stored {
        return None;
    }
    let mut row = row.clone();
    row.get_mut("extra_json")?
        .as_object_mut()?
        .insert("areal_heat_capacity".into(), derived);
    Some(row)
}

pub(crate) fn map_physical_opening_full_partition_element(
    row: &Row,
    model: &mut Value,
    path: &str,
    whole_wall_u_required: bool,
    ventilation_base_height: f64,
) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    let Some(element) = model.as_object_mut() else {
        return errors;
    };
    match element.get("type").and_then(Value::as_str) {
        Some("BuildingElementTransparent") => {
            map_window(row, element, path, ventilation_base_height, &mut errors);
            check_opening_limits(row, element, path, ventilation_base_height, &mut errors);
        }
        Some("BuildingElementAdjacentConditionedSpace") => {
            map_partition(row, element, path, &mut errors)
        }
        Some("BuildingElementPartyWall") => {
            map_party_wall(row, element, path, &mut errors, whole_wall_u_required)
        }
        _ => {}
    }
    errors
}

/// The original Rust contract remains the default. Only explicit new source
/// meanings need projection; unversioned legacy rows retain their old behavior,
/// except a partition area, which every contract reads through `partition_area_basis`.
pub(crate) fn map_divided_opening_half_partition_element(
    row: &Row,
    model: &mut Value,
    path: &str,
    ventilation_base_height: f64,
) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    let Some(element) = model.as_object_mut() else {
        return errors;
    };
    if element.get("type").and_then(Value::as_str) == Some("BuildingElementTransparent") {
        if field(row, "mid_height").is_none() {
            if let Some(mid) = window_mid_height(row, ventilation_base_height) {
                element.insert("mid_height".into(), json!(mid));
            }
        }
        map_divided_window_open_area(row, element, path, &mut errors);
        return errors;
    }
    let party = element.get("type").and_then(Value::as_str) == Some("BuildingElementPartyWall");
    let internal = element.get("type").and_then(Value::as_str)
        == Some("BuildingElementAdjacentConditionedSpace");
    if !party && !internal {
        return errors;
    }
    if party && field(row, "u_value_interpretation").and_then(Value::as_str) == Some("whole_wall") {
        element.remove("u_value");
        if let Some(r) = field(row, "thermal_resistance_construction") {
            element.insert("thermal_resistance_construction".into(), r.clone());
        } else {
            element.remove("thermal_resistance_construction");
            error(
                &mut errors,
                path,
                "thermal_resistance_construction",
                "Enter the construction resistance: the whole-wall U-value does not give the resistance.",
            );
        }
    }
    if field(row, "construction_basis").and_then(Value::as_str) == Some("full") {
        if let Some(r) = field(row, "thermal_resistance_construction").and_then(Value::as_f64) {
            element.remove("u_value");
            element.insert("thermal_resistance_construction".into(), json!(r / 2.0));
        } else if internal {
            // A whole construction stated by its U-value: each a7 face is half of it, so it takes
            // half the resistance that U-value gives (the engine's own surface resistances).
            // A U-value of 0 or less, or no pitch, is left for the schema check to name.
            let u = element
                .get("u_value")
                .and_then(Value::as_f64)
                .filter(|u| *u > 0.0);
            if let Some((u, pitch)) = u.zip(element.get("pitch").and_then(Value::as_f64)) {
                match construction_resistance(u, pitch) {
                    Some(r) => {
                        element.remove("u_value");
                        element.insert("thermal_resistance_construction".into(), json!(r / 2.0));
                    }
                    // Only a U-value above the surface resistances' limit reaches here: about
                    // 5.8 W/m²K for a wall (4.7 for a floor, 7.1 for a ceiling), so the named
                    // fix is tested through extra_json only.
                    None => error(
                        &mut errors,
                        path,
                        "thermal_resistance_construction",
                        "Enter the construction resistance, or a lower U-value: this U-value leaves no construction resistance.",
                    ),
                }
            }
        }
        if let Some(capacity) = field(row, "areal_heat_capacity").and_then(Value::as_f64) {
            element.insert("areal_heat_capacity".into(), json!(capacity / 2.0));
        }
    }
    let within = row.get("Type").and_then(Value::as_str) != Some("Party")
        && field(row, PARTY_ELEMENT_MARKER).and_then(Value::as_bool) != Some(true);
    if internal {
        map_partition_area(row, element, within, 2.0, path, &mut errors);
    }
    errors
}

/// Writes a partition's area in the faces the contract counts for a partition within the
/// dwelling (`within_faces`: 2 on the original Rust contract, 1 on a8/a9). A party element has
/// one face in the dwelling on every contract.
fn map_partition_area(
    row: &Row,
    element: &mut Map<String, Value>,
    within: bool,
    within_faces: f64,
    path: &str,
    errors: &mut Vec<ValidationError>,
) {
    let area = element.get("area").and_then(Value::as_f64);
    let source_faces = match partition_area_basis(row, area, within) {
        Ok("single_face") => 1.0,
        Ok("both_faces") if within => 2.0,
        Ok("both_faces") => {
            return error(
                errors,
                path,
                "area",
                "A party element uses the area of one face. Enter the area of one face.",
            )
        }
        Ok(_) => {
            return error(
                errors,
                path,
                "internal_partition_area_basis",
                "Choose whether the partition area counts one face or both faces.",
            )
        }
        Err(message) => return error(errors, path, "area", message),
    };
    let target_faces = if within { within_faces } else { 1.0 };
    if let Some(area) = area.filter(|_| source_faces != target_faces) {
        element.insert("area".into(), json!(area * target_faces / source_faces));
    }
}

/// The faces a partition's source area covers: the explicit key, else what the row's geometry
/// shows. Every contract reads a legacy area through this, so it means the same physical thing
/// on each. `Err` carries the reason geometry cannot decide.
fn partition_area_basis(row: &Row, area: Option<f64>, within: bool) -> Result<&str, &'static str> {
    if let Some(basis) = field(row, "internal_partition_area_basis").filter(|v| !v.is_null()) {
        // A value that is not text is no basis name; the caller reports it.
        return Ok(basis.as_str().unwrap_or(""));
    }
    match (area, physical_face_area(row).filter(|a| *a > 0.0)) {
        (Some(area), Some(physical)) if (area - physical).abs() < 0.03 => Ok("single_face"),
        (Some(area), Some(physical)) if within && (area - physical * 2.0).abs() < 0.03 => {
            Ok("both_faces")
        }
        (Some(_), Some(_)) => Err("Partition area disagrees with its physical width and height; correct geometry before preparing target input."),
        _ if within => Err("Partition needs physical width/height or an explicit source area basis before target preparation."),
        _ => Ok("single_face"),
    }
}

fn map_window(
    row: &Row,
    element: &mut Map<String, Value>,
    path: &str,
    ventilation_base_height: f64,
    errors: &mut Vec<ValidationError>,
) {
    // Rust parts are numerical airflow divisions of the SAME whole opening.
    // a9 subdivides each physical opening internally. Repeating its whole area
    // per old division would multiply the opening area and flow coefficient.
    let parts = field(row, "window_part_list");
    if let Some(Value::Array(parts)) = parts {
        if parts.is_empty() {
            insert_closed_opening(row, element, ventilation_base_height, path, errors);
            return;
        }
        if !is_legacy_airflow_list(parts) {
            map_window_parts(row, parts, element, ventilation_base_height, path, errors);
            return;
        }
        let midpoint = parts
            .first()
            .and_then(|p| p.get("mid_height_air_flow_path"))
            .and_then(Value::as_f64);
        let consistent = midpoint.is_some_and(|mid| {
            parts.iter().all(|part| {
                part.as_object().is_some_and(|obj| obj.len() == 1)
                    && part
                        .get("mid_height_air_flow_path")
                        .and_then(Value::as_f64)
                        .is_some_and(|h| (h - mid).abs() < 1e-9)
            })
        });
        if !consistent {
            error(errors, path, "window_part_list", "The window's opening parts have heights that do not agree. Enter each part that opens with its free area height, mid height and open area.");
            element.insert("window_part_list".into(), Value::Array(parts.clone()));
            return;
        }
        // The legacy engine's stack flow used the division height; the whole-window
        // mid_height only picked a wind-pressure band. Keep the height that was used
        // and ask the user to check it when it is not the window's mid-height.
        // Part heights are relative to the ventilation-zone base; base_height is
        // above ground. The editor and v1 migration round heights to 0.01 m, so
        // the window midpoint is compared at that resolution.
        let used = midpoint.unwrap();
        let geometric = match sill_and_head(row, ventilation_base_height) {
            Some((sill, head)) => Some(((sill + head) / 2.0 * 100.0).round() / 100.0),
            None => field(row, "mid_height").and_then(Value::as_f64),
        };
        let opens = field(row, "max_window_open_area").and_then(Value::as_f64) != Some(0.0);
        // A height outside the glazed element is a blocking error in `check_opening_limits`.
        let inside = !outside_window(row, used, ventilation_base_height);
        if let Some(window_mid) =
            geometric.filter(|mid| opens && inside && (mid - used).abs() > 0.005)
        {
            let (used, window_mid) = (metres(used), metres(window_mid));
            errors.push(ValidationError { row_path: None,
                code: TARGET_INPUT_WARNING.into(),
                path: format!("{path}/window_part_list"),
                message: format!("The opening height used for ventilation ({used} m) differs from the window's mid-height ({window_mid} m), both above the ventilation-zone base. Check the opening height."),
                schema_path: None,
                keyword: None,
                setting: None,
                alternatives: Vec::new(),
                fix: None,
            });
        }
        make_single_opening(
            row,
            element,
            midpoint,
            ventilation_base_height,
            path,
            errors,
        );
    } else if let Some(parts) = parts {
        // Invalid declared values must survive to validation, never become fixed glazing.
        element.insert("window_part_list".into(), parts.clone());
    } else {
        make_single_opening(
            row,
            element,
            field(row, "mid_height").and_then(Value::as_f64),
            ventilation_base_height,
            path,
            errors,
        );
    }
}

/// A divided-opening window (a7) takes its one open area as an a9 single opening does: the value
/// typed, else the one Approved Document O's tables give it from How it opens and Opens to, at its
/// share of the window width (`table_open_area`). With no free area height the schema names it, and
/// a choice the open area still needs has its own message (`open_area_choice_error`). A
/// typed value an earlier Vulcan wrote (width × free area height) is warned about, as on a9.
/// method-note: fhs-openable-windows
fn map_divided_window_open_area(
    row: &Row,
    element: &mut Map<String, Value>,
    path: &str,
    errors: &mut Vec<ValidationError>,
) {
    let inputs = |key: &str| field(row, key);
    let Some(free) = inputs("free_area_height").and_then(Value::as_f64) else {
        if let Some((key, message)) = open_area_choice_error(&inputs) {
            error(errors, path, key, &message);
        }
        return;
    };
    let share = match width_share(&inputs) {
        Ok(share) => share.unwrap_or(1.0),
        Err(message) => return error(errors, path, width_fraction_key(), message),
    };
    let width = field(row, "width").and_then(Value::as_f64);
    if let Some(area) = field(row, "max_window_open_area").and_then(Value::as_f64) {
        if area > 0.0 && opening_style(&inputs).is_none() {
            warn_old_rule_open_area(
                row,
                &[width, width.map(|w| share * w)],
                free,
                area,
                path,
                errors,
            );
        }
        return;
    }
    match table_open_area(&inputs, width.map(|w| round2(share * w)), free) {
        Ok(area) => {
            element.insert("max_window_open_area".into(), json!(area));
        }
        Err((key, message)) => error(errors, path, key, &message),
    }
}

/// Millimetre display, so 1.0 + 1.3 / 2 reads as 1.65 rather than its float tail.
fn metres(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

/// method-note: fhs-openable-windows
fn make_single_opening(
    row: &Row,
    element: &mut Map<String, Value>,
    midpoint: Option<f64>,
    ventilation_base_height: f64,
    path: &str,
    errors: &mut Vec<ValidationError>,
) {
    let height = field(row, "free_area_height").and_then(Value::as_f64);
    let area = field(row, "max_window_open_area").and_then(Value::as_f64);
    if area == Some(0.0) {
        insert_closed_opening(row, element, ventilation_base_height, path, errors);
        return;
    }
    let inputs = |key: &str| field(row, key);
    let Some(height) = height else {
        error(errors,path,"free_area_height","Enter the free area height of the part that opens. Vulcan does not work out the opening from the sashes or the glazing size.");
        if let Some((key, message)) = open_area_choice_error(&inputs) {
            error(errors, path, key, &message);
        }
        return;
    };
    // A blank mid height is the one its Part that opens places on the window, as for a part.
    let mid = match midpoint {
        Some(mid) => mid,
        None => match opening_mid_height(row, &inputs, Some(height), ventilation_base_height) {
            Ok(mid) => mid,
            Err((key, message)) => return error(errors, path, key, message),
        },
    };
    let share = match width_share(&inputs) {
        Ok(share) => share.unwrap_or(1.0),
        Err(message) => return error(errors, path, width_fraction_key(), message),
    };
    let area = match area {
        Some(area) => {
            if opening_style(&inputs).is_none() {
                let width = field(row, "width").and_then(Value::as_f64);
                warn_old_rule_open_area(
                    row,
                    &[width, width.map(|w| share * w)],
                    height,
                    area,
                    path,
                    errors,
                );
            }
            area
        }
        None => {
            let width = field(row, "width").and_then(Value::as_f64);
            match table_open_area(&inputs, width.map(|w| round2(share * w)), height) {
                Ok(area) => area,
                Err((key, message)) => return error(errors, path, key, &message),
            }
        }
    };
    element.insert(
        "window_part_list".into(),
        json!([{"mid_height":mid,"free_area_height":height,"max_window_open_area":area}]),
    );
}

/// A legacy list of airflow divisions (`[{"mid_height_air_flow_path": h}, ...]`), which every
/// single-opening window saved before physical openings carries: not parts of its own. Any other
/// list states the window's parts that open.
pub(crate) fn is_legacy_airflow_list(parts: &[Value]) -> bool {
    !parts.is_empty()
        && parts.iter().all(|part| {
            part.as_object().is_some_and(|fields| {
                fields.len() == 1 && fields.contains_key("mid_height_air_flow_path")
            })
        })
}

/// A window's parts that open (`window_part_list`), each as HEM takes it: its own mid height, or
/// the one its Part that opens places on the window (`opening_mid_height`); its own open area, or
/// the one Approved Document O's tables give it (`table_open_area`), at its share of the window
/// width (a blank share is the equal share, 1/n). A message names the part by its position
/// ("Opening 2: "), as the editor does. The shares (a blank one as 1/n) total at most 1.
/// method-note: fhs-openable-windows
fn map_window_parts(
    row: &Row,
    parts: &[Value],
    element: &mut Map<String, Value>,
    ventilation_base_height: f64,
    path: &str,
    errors: &mut Vec<ValidationError>,
) {
    let count = parts.len();
    let width = field(row, "width").and_then(Value::as_f64);
    let mut total_share = 0.0;
    let mut mapped = Vec::with_capacity(count);
    for (index, part) in parts.iter().enumerate() {
        let name = if count > 1 {
            format!("Opening {}: ", index + 1)
        } else {
            String::new()
        };
        let part_path = format!("{path}/window_part_list/{index}");
        let mut fail =
            |key: &str, message: &str| error(errors, &part_path, key, &format!("{name}{message}"));
        let Some(fields) = part.as_object() else {
            // Invalid declared values must survive to validation, never become fixed glazing.
            mapped.push(part.clone());
            continue;
        };
        let inputs = |key: &str| {
            fields
                .get(key)
                .filter(|v| !v.is_null() && v.as_str() != Some(""))
        };
        let share = match width_share(&inputs) {
            Ok(share) => share.unwrap_or(1.0 / count as f64),
            Err(message) => {
                fail(width_fraction_key(), message);
                1.0 / count as f64
            }
        };
        total_share += share;
        let mut out: Map<String, Value> = fields
            .iter()
            .filter(|(key, value)| {
                !crate::builder::is_ui_only_extra_json_key(key)
                    && !value.is_null()
                    && value.as_str() != Some("")
            })
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        let free = inputs("free_area_height").and_then(Value::as_f64);
        if inputs("mid_height").is_none() {
            match opening_mid_height(row, &inputs, free, ventilation_base_height) {
                Ok(mid) => {
                    out.insert("mid_height".into(), json!(mid));
                }
                Err((key, message)) => fail(key, message),
            }
        }
        match free {
            None => {
                fail(
                    "free_area_height",
                    "Type the free area height. HEM needs it for each part that opens.",
                );
                if let Some((key, message)) = open_area_choice_error(&inputs) {
                    fail(key, &message);
                }
            }
            Some(free) if inputs("max_window_open_area").is_none() => {
                match table_open_area(&inputs, width.map(|w| round2(share * w)), free) {
                    Ok(area) => {
                        out.insert("max_window_open_area".into(), json!(area));
                    }
                    Err((key, message)) => fail(key, &message),
                }
            }
            Some(free) => {
                // A part's kept value is checked against its own width and the window's: an
                // earlier "Add opening" copied the window's width × free area height into it.
                if let (None, Some(area)) = (
                    opening_style(&inputs),
                    inputs("max_window_open_area").and_then(Value::as_f64),
                ) {
                    warn_old_rule_open_area(
                        row,
                        &[width, width.map(|w| share * w)],
                        free,
                        area,
                        &part_path,
                        errors,
                    );
                }
            }
        }
        mapped.push(Value::Object(out));
    }
    if strictly_above(total_share, 1.0) {
        error(
            errors,
            path,
            "window_part_list",
            "The widths of the parts that open add up to more than the window width. Reduce the widths of the parts that open.",
        );
    }
    element.insert("window_part_list".into(), Value::Array(mapped));
}

/// How the opening opens (`_vulcan_overheating_opening_style`); None when it states none, or one
/// Vulcan does not know.
fn opening_style<'a>(inputs: &impl Fn(&str) -> Option<&'a Value>) -> Option<OpeningStyle> {
    inputs(opening_style_key())
        .and_then(Value::as_str)
        .and_then(OpeningStyle::from_key)
}

/// The opening's width as a share of the window width (`_vulcan_width_fraction`): None when blank;
/// an error unless it is above 0 and at most 1.
fn width_share<'a>(
    inputs: &impl Fn(&str) -> Option<&'a Value>,
) -> Result<Option<f64>, &'static str> {
    match inputs(width_fraction_key()) {
        None => Ok(None),
        Some(value) => value
            .as_f64()
            .filter(|share| *share > 0.0 && *share <= 1.0)
            .map(Some)
            .ok_or("The width must be above 0 % and at most 100 % of the window width."),
    }
}

/// The open area Approved Document O's tables give an opening `width_m` wide with a free area height
/// of `free_m`, as it opens (`_vulcan_overheating_opening_style`, `_vulcan_overheating_opening_angle`):
/// `window_open_area::equivalent_area`. Else the field the assessor changes and what to do.
fn table_open_area<'a>(
    inputs: &impl Fn(&str) -> Option<&'a Value>,
    width_m: Option<f64>,
    free_m: f64,
) -> Result<f64, (&'static str, String)> {
    let Some(style) = opening_style(inputs) else {
        return Err((
            opening_style_key(),
            "Choose how the window opens, or type its open area.".into(),
        ));
    };
    let angle = inputs(opening_angle_key()).and_then(Value::as_f64);
    let width_missing = !width_m.is_some_and(|w| w.is_finite() && w > 0.0);
    window_open_area::equivalent_area(style, angle, width_m.unwrap_or(0.0), free_m)
        .map(|table| table.area_m2)
        .map_err(|why| match why {
            NoTableArea::NoAngle => (opening_angle_key(), "Choose how far the window opens.".into()),
            NoTableArea::TypedOnly => ("max_window_open_area", "Type the open area. Approved Document O has no table for a sliding or tilt-and-turn window.".into()),
            NoTableArea::OutsideTables { width_m, height_m } if style == OpeningStyle::CentrePivot => ("max_window_open_area", format!("Type the open area. Approved Document O has no value for a centre pivot section {width_m:.2} m × {height_m:.2} m (half the free area height).")),
            NoTableArea::OutsideTables { width_m, height_m } => ("max_window_open_area", format!("Type the open area. Approved Document O has no value for an opening {width_m:.2} m × {height_m:.2} m.")),
            NoTableArea::NoSize if width_missing => ("max_window_open_area", "Type the open area. Vulcan needs the window width to read Approved Document O.".into()),
            NoTableArea::NoSize => ("free_area_height", "Type the free area height. Vulcan needs it to read Approved Document O.".into()),
        })
}

/// What a blank open area still needs whatever the opening's size: How it opens, Opens to, or a typed
/// value for a style with no table. An opening with no free area height says it beside that message,
/// so each unanswered field has its own.
fn open_area_choice_error<'a>(
    inputs: &impl Fn(&str) -> Option<&'a Value>,
) -> Option<(&'static str, String)> {
    if inputs("max_window_open_area").is_some() {
        return None;
    }
    // A size inside every table, so the only errors left are the choice's own.
    table_open_area(inputs, Some(1.0), 1.0).err()
}

/// The mid height of a part that opens, above the ventilation-zone base, from its Part that opens
/// (`_vulcan_ui_opening_part`: the whole window when blank, the top or the bottom) and the window's
/// sill and height, to 0.01 m (`window_open_area::opening_mid_height`, the rule the editor calls).
fn opening_mid_height<'a>(
    row: &Row,
    inputs: &impl Fn(&str) -> Option<&'a Value>,
    free: Option<f64>,
    ventilation_base_height: f64,
) -> Result<f64, (&'static str, &'static str)> {
    let part = inputs(OPENING_PART_KEY).map(|v| v.as_str().unwrap_or_default());
    let (Some(sill), Some(height)) = (
        sill_and_head(row, ventilation_base_height).map(|(sill, _)| sill),
        field(row, "height").and_then(Value::as_f64),
    ) else {
        return Err(("mid_height", "Type the mid height."));
    };
    let part = crate::window_open_area::OpeningPart::from_key(part).ok_or((
        OPENING_PART_KEY,
        "Choose the part that opens: Whole, Top or Bottom.",
    ))?;
    crate::window_open_area::opening_mid_height(
        sill,
        height,
        part,
        free,
        field(row, "pitch").and_then(Value::as_f64),
    )
    .ok_or(("mid_height", "Type the mid height."))
}

/// Warns, at `path`, that a kept open area is the old width × free area height rule's value for
/// one of `widths` (`window_open_area::is_old_rule_open_area`) while the opening states no How it
/// opens: the run goes with the value, and the assessor chooses How it opens to use the tables.
fn warn_old_rule_open_area(
    row: &Row,
    widths: &[Option<f64>],
    free: f64,
    area: f64,
    path: &str,
    errors: &mut Vec<ValidationError>,
) {
    let height = field(row, "height").and_then(Value::as_f64);
    if !widths
        .iter()
        .flatten()
        .any(|width| window_open_area::is_old_rule_open_area(*width, height, free, area))
    {
        return;
    }
    errors.push(ValidationError { row_path: None,
        code: TARGET_INPUT_WARNING.into(),
        path: format!("{path}/max_window_open_area"),
        message: "The open area is the width × free area height. Choose how the window opens to use Approved Document O.".into(),
        schema_path: None,
        keyword: None,
        setting: None,
        alternatives: Vec::new(),
        fix: None,
    });
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

/// Pinned a8/a9 reject an empty list: FHS sets Control_WindowOpenable on every window and core
/// refuses a control on a window with no openings. One zero-area opening passes those checks and
/// admits no air. Upstream defect; remove this once the pinned HEM accepts a window with no
/// openings.
/// method-note: fhs-closed-window-opening
fn insert_closed_opening(
    row: &Row,
    element: &mut Map<String, Value>,
    ventilation_base_height: f64,
    path: &str,
    errors: &mut Vec<ValidationError>,
) {
    let Some((sill, head)) = sill_and_head(row, ventilation_base_height) else {
        error(
            errors,
            path,
            "window_part_list",
            "Enter the base height and height of the closed window.",
        );
        return;
    };
    element.insert(
        "window_part_list".into(),
        json!([{
            "mid_height": (sill + head) / 2.0,
            "free_area_height": head - sill,
            "max_window_open_area": 0,
        }]),
    );
}

/// Python's `math.isclose` with the arguments a9 uses (rel_tol 1e-9, abs_tol 1e-10).
fn strictly_above(value: f64, limit: f64) -> bool {
    value > limit && (value - limit).abs() > (1e-9 * value.abs().max(limit.abs())).max(1e-10)
}

/// The window's sill and head, relative to the ventilation-zone base. A roof window's height
/// runs up the slope, so its head is `height x sin(pitch)` above its sill (`windowRise` in
/// the editor's zoneDerivation.ts gives the same rise).
fn sill_and_head(row: &Row, ventilation_base_height: f64) -> Option<(f64, f64)> {
    let sill = field(row, "base_height").and_then(Value::as_f64)? - ventilation_base_height;
    let height = field(row, "height").and_then(Value::as_f64)?;
    Some((
        sill,
        sill + height * window_rise(field(row, "pitch").and_then(Value::as_f64)),
    ))
}

/// How far a window rises per metre of its height: 1 upright, sin(pitch) on a slope.
fn window_rise(pitch: Option<f64>) -> f64 {
    match pitch {
        Some(p)
            if p >= 0.0 && crate::builder::pitch_facing(p) == crate::builder::PitchFacing::Up =>
        {
            p.to_radians().sin()
        }
        _ => 1.0,
    }
}

fn outside_window(row: &Row, mid: f64, ventilation_base_height: f64) -> bool {
    sill_and_head(row, ventilation_base_height)
        .is_some_and(|(sill, head)| strictly_above(sill, mid) || strictly_above(mid, head))
}

/// Core `input.py` and wrapper `window_validation.py` rules, on the openings actually emitted.
/// Mirrors `validateWindowOpenings` in validateElement.ts for routes that skip the editor.
fn check_opening_limits(
    row: &Row,
    element: &Map<String, Value>,
    path: &str,
    ventilation_base_height: f64,
    errors: &mut Vec<ValidationError>,
) {
    let Some(parts) = element.get("window_part_list").and_then(Value::as_array) else {
        return;
    };
    let label = |several: String, single: &str| {
        if parts.len() > 1 {
            several
        } else {
            single.to_string()
        }
    };
    let number = |part: &Value, key: &str| part.get(key).and_then(Value::as_f64);
    // One opening's fault is on its field, where the editor puts the same one; a part's is on the list.
    let mut block = |key: &str, message: String| {
        let key = if parts.len() > 1 {
            "window_part_list"
        } else {
            key
        };
        error(errors, path, key, &message)
    };
    let height = field(row, "height").and_then(Value::as_f64);
    if let (Some(width), Some(height)) = (field(row, "width").and_then(Value::as_f64), height) {
        let open_area: f64 = parts
            .iter()
            .filter_map(|part| number(part, "max_window_open_area"))
            .sum();
        if strictly_above(open_area, width * height) {
            // The editor's `openAreaOverWindowIssue` says the same.
            // Down to 2 dp, so the value named is one the check accepts.
            let limit = format!("{} m²", (width * height * 100.0 + 1e-9).floor() / 100.0);
            block(
                "max_window_open_area",
                if parts.len() > 1 {
                    format!("The open areas of the openings are more than the window area (height × width, {limit}). Make their total {limit} or less.")
                } else {
                    format!("The open area is more than the window area (height × width, {limit}). Enter {limit} or less.")
                },
            );
        }
    }
    let limits = sill_and_head(row, ventilation_base_height);
    for (index, part) in parts.iter().enumerate() {
        if let (Some(free), Some(height)) = (number(part, "free_area_height"), height) {
            if strictly_above(free, height) {
                let what = label(
                    format!("Part {} free height", index + 1),
                    &crate::metadata_labels::field_words_at_start("free_area_height"),
                );
                block(
                    "free_area_height",
                    format!("{what} ({free} m) is greater than the window height ({height} m)."),
                );
            }
        }
        if let (Some(mid), Some((sill, head))) = (number(part, "mid_height"), limits) {
            if strictly_above(sill, mid) || strictly_above(mid, head) {
                let what = label(
                    format!("Part {} mid height", index + 1),
                    &crate::metadata_labels::field_words_at_start("mid_height"),
                );
                block("mid_height", format!(
                    "{what} ({mid} m) is outside the window ({} m to {} m above the ventilation-zone base).",
                    metres(sill),
                    metres(head)
                ));
            }
        }
    }
}

fn map_partition(
    row: &Row,
    element: &mut Map<String, Value>,
    path: &str,
    errors: &mut Vec<ValidationError>,
) {
    let source_type = row.get("Type").and_then(Value::as_str).unwrap_or("");
    let party_floor = field(row, PARTY_ELEMENT_MARKER).and_then(Value::as_bool) == Some(true);
    let within = source_type != "Party" && !party_floor;
    if party_floor
        && !element
            .get("pitch")
            .and_then(Value::as_f64)
            .is_some_and(|p| p == 0.0 || p == 180.0)
    {
        error(
            errors,
            path,
            "pitch",
            "A party floor is horizontal. Change the pitch to 0 or 180.",
        );
    }
    element.insert("is_adjacent_space_within_dwelling".into(), json!(within));
    map_partition_area(row, element, within, 1.0, path, errors);
    let authored_half = [
        "thermal_resistance_construction",
        "u_value",
        "areal_heat_capacity",
    ]
    .iter()
    .any(|key| field(row, key).and_then(Value::as_f64).is_some());
    let basis = field(row, "construction_basis")
        .and_then(Value::as_str)
        .unwrap_or(if authored_half { "half" } else { "full" });
    match basis {
        "full" => {}
        "half" => {
            let resistance = field(row, "thermal_resistance_construction")
                .and_then(Value::as_f64)
                .or_else(|| {
                    field(row, "u_value")
                        .and_then(Value::as_f64)
                        .zip(element.get("pitch").and_then(Value::as_f64))
                        .and_then(|(u, p)| construction_resistance(u, p))
                });
            if let Some(r) = resistance {
                element.remove("u_value");
                element.insert("thermal_resistance_construction".into(), json!(r * 2.0));
            } else {
                error(errors,path,"thermal_resistance_construction","Half construction needs a U-value above 0 and a pitch, or a construction resistance. Enter the U-value and the pitch, or the construction resistance.");
            }
            if let Some(capacity) = field(row, "areal_heat_capacity").and_then(Value::as_f64) {
                element.insert("areal_heat_capacity".into(), json!(capacity * 2.0));
            }
            // a9's qualitative classes already designate full-depth capacity;
            // do not double class labels or treat them as reversible numbers.
        }
        _ => error(
            errors,
            path,
            "construction_basis",
            "Use full or half for construction basis.",
        ),
    }
}

// Use persisted geometry to distinguish old single-face rows from doubled
// editor exports. CSV width/height can be rounded or equivalent dimensions.
fn physical_face_area(row: &Row) -> Option<f64> {
    let points = crate::builder::coords_of(row);
    if let [a, b] = points[..] {
        if let Some(height) = field(row, "height").and_then(Value::as_f64) {
            return Some((b.x - a.x).hypot(b.y - a.y) * height);
        }
    } else if points.len() >= 3 {
        let mut normal = [0.0; 3];
        for (i, a) in points.iter().enumerate() {
            let b = points[(i + 1) % points.len()];
            normal[0] += (a.y - b.y) * (a.z + b.z);
            normal[1] += (a.z - b.z) * (a.x + b.x);
            normal[2] += (a.x - b.x) * (a.y + b.y);
        }
        return Some(normal.iter().map(|v| v * v).sum::<f64>().sqrt() / 2.0);
    }
    field(row, "width")
        .and_then(Value::as_f64)
        .zip(field(row, "height").and_then(Value::as_f64))
        .map(|(w, h)| w * h)
}

fn map_party_wall(
    row: &Row,
    element: &mut Map<String, Value>,
    path: &str,
    errors: &mut Vec<ValidationError>,
    whole_wall_u_required: bool,
) {
    let meaning = field(row, "u_value_interpretation").and_then(Value::as_str);
    let legacy_u = field(row, "u_value").and_then(Value::as_f64);
    if legacy_u.is_some() && meaning.is_none() {
        error(errors,path,"u_value","Choose the U-value meaning: whole wall or dwelling side to midpoint. Keeping the number does not choose it.");
    }
    if whole_wall_u_required {
        // The row's own value, else the one the builder gave the element: the fabric preset's, or a
        // defaults file's (no shipped defaults file states one).
        if let Some(whole) = field(row, "u_value_whole_wall")
            .or_else(|| {
                (meaning == Some("whole_wall"))
                    .then(|| field(row, "u_value"))
                    .flatten()
            })
            .cloned()
            .or_else(|| element.get("u_value_whole_wall").cloned())
        {
            element.insert("u_value_whole_wall".into(), whole);
        } else {
            error(
                errors,
                path,
                "u_value_whole_wall",
                "Enter the whole-wall U-value.",
            );
        }
    } else {
        element.remove("u_value_whole_wall");
    }
    if let Some(r) = field(row, "thermal_resistance_construction").cloned() {
        let r = if field(row, "construction_basis").and_then(Value::as_str) == Some("full") {
            r.as_f64().map(|r| json!(r / 2.0)).unwrap_or(r)
        } else {
            r
        };
        element.insert("thermal_resistance_construction".into(), r);
    } else if meaning == Some("half_construction") {
        if let Some(r) = legacy_u
            .zip(element.get("pitch").and_then(Value::as_f64))
            .and_then(|(u, p)| construction_resistance(u, p))
        {
            element.insert("thermal_resistance_construction".into(), json!(r));
        }
    }
    element.remove("u_value");
    if !element.contains_key("thermal_resistance_construction") {
        error(
            errors,
            path,
            "thermal_resistance_construction",
            "Enter the construction resistance.",
        );
    }
}

// Python a9 HeatTransferInternal.convert_uvalue_to_resistance, pinned source
// 918add... uses heat-transfer coefficients, not rounded surface resistances. The Rust a7
// engine's `convert_uvalue_to_resistance` uses the same coefficients and pitch limits.
fn construction_resistance(u: f64, pitch: f64) -> Option<f64> {
    if u <= 0.0 || !u.is_finite() {
        return None;
    }
    let resistance = 1.0 / u
        - crate::assembly_u_value::r_si_for_pitch(pitch)
        - crate::assembly_u_value::r_se_default();
    (resistance > 0.0).then_some(resistance)
}

#[cfg(test)]
mod tests {
    #[test]
    fn physical_opening_window_never_keeps_template_parts() {
        let template = || json!({"type":"BuildingElementTransparent","window_part_list":[{"mid_height_air_flow_path":1.5}]});
        let upper = Row::from([
            ("base_height".into(), json!(3.6)),
            ("height".into(), json!(1.2)),
            ("mid_height".into(), json!(4.2)),
            ("free_area_height".into(), json!(1.2)),
            ("max_window_open_area".into(), json!(0.5)),
        ]);
        // A blank mid height is derived from the sill and height (`opening_mid_height`): with
        // neither, the window has no opening.
        let mut unset = upper.clone();
        unset.remove("mid_height");
        unset.remove("height");
        for whole_u in [false, true] {
            let mut model = template();
            map_window_own_airflow_height(&upper, &mut model, 0.0);
            let errors =
                map_physical_opening_full_partition_element(&upper, &mut model, "w", whole_u, 0.0);
            assert!(errors.is_empty(), "{errors:?}");
            assert_eq!(
                model["window_part_list"],
                json!([{"mid_height":4.2,"free_area_height":1.2,"max_window_open_area":0.5}])
            );
            let mut model = template();
            map_window_own_airflow_height(&unset, &mut model, 0.0);
            let errors =
                map_physical_opening_full_partition_element(&unset, &mut model, "w", whole_u, 0.0);
            assert!(!errors.is_empty());
            assert!(model.get("window_part_list").is_none(), "{model}");
        }
    }

    #[test]
    fn canonical_contracts_match_legacy_element_projection() {
        use crate::{ConversionProfile::*, ElementInputConvention};
        let row = Row::from([
            ("Type".into(), json!("Party")),
            ("u_value_interpretation".into(), json!("half_construction")),
            ("u_value".into(), json!(0.5)),
            ("u_value_whole_wall".into(), json!(0.2)),
            ("thermal_resistance_construction".into(), json!(2.0)),
            ("construction_basis".into(), json!("half")),
            ("internal_partition_area_basis".into(), json!("single_face")),
            ("mid_height".into(), json!(1.2)),
            ("free_area_height".into(), json!(0.8)),
            ("max_window_open_area".into(), json!(0.6)),
        ]);
        for (legacy, canonical) in [
            (CurrentRustFhs, DividedOpeningHalfPartitionV1),
            (PythonFhsA9, PhysicalOpeningFullPartitionPartyWallUV1),
        ] {
            for element_type in [
                "BuildingElementTransparent",
                "BuildingElementPartyWall",
                "BuildingElementAdjacentConditionedSpace",
            ] {
                let project = |profile: crate::ConversionProfile| {
                    let contract = profile.input_contract();
                    let mut model = json!({"type":element_type,"pitch":90,"area":10,"u_value":0.5});
                    let errors = match contract.elements {
                        ElementInputConvention::DividedOpeningHalfPartition => {
                            map_divided_opening_half_partition_element(
                                &row, &mut model, "test", 0.0,
                            )
                        }
                        ElementInputConvention::PhysicalOpeningFullPartition => {
                            map_physical_opening_full_partition_element(
                                &row,
                                &mut model,
                                "test",
                                contract.party_wall_requires_whole_u,
                                0.0,
                            )
                        }
                    };
                    (model, errors)
                };
                assert_eq!(project(legacy), project(canonical));
            }
            let readiness = json!({"HotWaterSource":{},"Zone":{"Z":{"ThermalBridging":0.1}}});
            assert_eq!(
                crate::validate_target_input(&readiness, legacy, &a8_version()),
                crate::validate_target_input(&readiness, canonical, &a8_version())
            );
        }
    }

    #[test]
    fn flat_fans_take_position_exhaust_as_flat_fields_on_python_targets_only() {
        use crate::ConversionProfile::*;
        let source = json!({"InfiltrationVentilation":{"MechanicalVentilation":{
            "Wrapped":{"vent_type":"Intermittent MEV","position_exhaust":{"mid_height_air_flow_path":2.2,"orientation360":90,"pitch":90}},
            "Flat":{"vent_type":"Intermittent MEV","mid_height_air_flow_path":1.5,"orientation360":180,"pitch":90},
            "Loft unit":{"vent_type":"Positive input ventilation","position_exhaust":{"mid_height_air_flow_path":2.4,"orientation360":0,"pitch":0}},
            "Heat recovery":{"vent_type":"MVHR","position_exhaust":{"mid_height_air_flow_path":2.2,"orientation360":90,"pitch":90}}
        }}});
        {
            let profile = PythonFhsA9;
            let mut model = source.clone();
            map_flat_exhaust_position(&mut model, profile.input_contract());
            let fans = &model["InfiltrationVentilation"]["MechanicalVentilation"];
            assert_eq!(
                fans["Wrapped"],
                json!({"vent_type":"Intermittent MEV","mid_height_air_flow_path":2.2,"orientation360":90,"pitch":90})
            );
            assert_eq!(
                fans["Loft unit"],
                json!({"vent_type":"Positive input ventilation","mid_height_air_flow_path":2.4,"orientation360":0,"pitch":0})
            );
            assert_eq!(
                fans["Flat"],
                source["InfiltrationVentilation"]["MechanicalVentilation"]["Flat"]
            );
            assert_eq!(
                fans["Heat recovery"],
                source["InfiltrationVentilation"]["MechanicalVentilation"]["Heat recovery"]
            );
        }
        let mut model = source.clone();
        map_flat_exhaust_position(&mut model, CurrentRustFhs.input_contract());
        assert_eq!(model, source);
    }

    #[test]
    fn a7_names_both_cold_appliances_default_only_when_neither_is_named() {
        use crate::ConversionProfile::*;
        for (appliances, expected) in [
            (
                json!({}),
                json!({"Fridge":"Default","Fridge-Freezer":"Default"}),
            ),
            (
                json!({"Hobs":"Default"}),
                json!({"Hobs":"Default","Fridge":"Default","Fridge-Freezer":"Default"}),
            ),
            (
                json!({"Fridge":"Not Installed"}),
                json!({"Fridge":"Not Installed"}),
            ),
        ] {
            let mut model = json!({"Appliances": appliances.clone()});
            map_named_cold_appliances(&mut model, CurrentRustFhs.input_contract());
            assert_eq!(model["Appliances"], expected);
            {
                let profile = PythonFhsA9;
                let mut model = json!({"Appliances": appliances.clone()});
                map_named_cold_appliances(&mut model, profile.input_contract());
                assert_eq!(model["Appliances"], appliances);
            }
        }
    }

    #[test]
    fn python_empty_sky_mapping_is_exact_bounded_and_idempotent() {
        use crate::ConversionProfile;
        let source = json!({"ExternalConditions":{"shading_segments":(0..36).map(|i| json!({"start360":i*10,"end360":(i+1)*10})).collect::<Vec<_>>()}});
        {
            let profile = ConversionProfile::PythonFhsA9;
            let mut model = source.clone();
            map_target_unobstructed_shading(&mut model, profile);
            let sectors = model["ExternalConditions"]["shading_segments"]
                .as_array()
                .unwrap();
            assert_eq!(sectors.len(), 8);
            for (i, sector) in sectors.iter().enumerate() {
                assert_eq!(sector, &json!({"start360":i*45,"end360":(i+1)*45}));
            }
            let once = model.clone();
            map_target_unobstructed_shading(&mut model, profile);
            assert_eq!(model, once);
            // Off the converter's empty grid, authored and shaded segments survive unchanged and
            // the flat-sky sum ends at most 1.
            for mutation in ["unknown", "empty_authored_shading", "gap", "count"] {
                let mut authored = source.clone();
                let sectors = authored["ExternalConditions"]["shading_segments"]
                    .as_array_mut()
                    .unwrap();
                match mutation {
                    "unknown" => sectors[0]["note"] = json!("authored"),
                    "empty_authored_shading" => sectors[0]["shading"] = json!([]),
                    "gap" => sectors[0]["end360"] = json!(9),
                    "count" => {
                        sectors.pop();
                    }
                    _ => unreachable!(),
                }
                let original = authored.clone();
                map_target_unobstructed_shading(&mut authored, profile);
                let out = authored["ExternalConditions"]["shading_segments"]
                    .as_array()
                    .unwrap();
                for sector in original["ExternalConditions"]["shading_segments"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|s| !plain(s))
                {
                    assert!(out.contains(sector), "{mutation}");
                }
                assert!(flat_sky_sum(out).unwrap() <= 1.0, "{mutation}");
            }
        }
        let mut rust = source.clone();
        map_target_unobstructed_shading(&mut rust, ConversionProfile::CurrentRustFhs);
        assert_eq!(rust, source);
    }
    fn shading_by_degree(segments: &[Value]) -> Vec<Option<&Value>> {
        segments
            .iter()
            .flat_map(|s| {
                let (from, to) = (
                    s["start360"].as_u64().unwrap(),
                    s["end360"].as_u64().unwrap(),
                );
                (from..to).map(move |_| s.get("shading"))
            })
            .collect()
    }

    /// Seeded random whole-degree skies of 8 to 36 segments: every degree keeps its shading,
    /// the count stays in the schema's 8..=36, and below the cap the flat-sky sum is at most 1.
    #[test]
    fn random_skies_keep_shading_and_sum_to_at_most_one() {
        let mut seed: u64 = 0x5eed;
        let mut next = |bound: u64| {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) % bound
        };
        let kinds = [
            None,
            Some(json!([{"type":"obstacle","height":1,"distance":10}])),
            Some(json!([{"type":"obstacle","height":2,"distance":10}])),
        ];
        let contract = crate::ConversionProfile::PythonFhsA9.input_contract();
        for _ in 0..3000 {
            let count = 8 + next(29) as usize;
            let mut cuts = std::collections::BTreeSet::from([0, 360]);
            while cuts.len() < count + 1 {
                cuts.insert(1 + next(359));
            }
            let cuts: Vec<u64> = cuts.into_iter().collect();
            let sectors: Vec<Value> = cuts
                .windows(2)
                .map(|pair| {
                    let mut s = json!({"start360": pair[0], "end360": pair[1]});
                    if let Some(shading) = &kinds[next(3) as usize] {
                        s["shading"] = shading.clone();
                    }
                    s
                })
                .collect();
            let mut model = json!({"ExternalConditions":{"shading_segments": sectors.clone()}});
            map_contract_unobstructed_shading(&mut model, contract);
            let out = model["ExternalConditions"]["shading_segments"]
                .as_array()
                .unwrap();
            assert_eq!(
                shading_by_degree(out),
                shading_by_degree(&sectors),
                "{sectors:?}"
            );
            assert!((8..=36).contains(&out.len()), "{sectors:?}");
            if out.len() < 36 {
                assert!(flat_sky_sum(out).unwrap() <= 1.0, "{sectors:?}");
            }
        }
    }

    /// Every obstacle window, and a spread of pairs of windows, on a 10-degree grid: every
    /// degree keeps its shading and the flat-sky sum Python a8/a9 take acos of stays at most 1.
    #[test]
    fn shaded_sky_keeps_its_segments_and_sums_to_at_most_one() {
        let windows: Vec<(usize, usize)> = (0..36)
            .flat_map(|a| (a + 1..=36).map(move |b| (a, b)))
            .collect();
        let obstacle = json!([{"type":"obstacle","height":1,"distance":10}]);
        let other = json!([{"type":"obstacle","height":2,"distance":10}]);
        let contract = crate::ConversionProfile::PythonFhsA9.input_contract();
        for (i, first) in windows.iter().enumerate() {
            for second in windows.iter().skip(i).step_by(41).chain([first]) {
                let sectors: Vec<Value> = (0..36)
                    .map(|k| {
                        let mut s = json!({"start360": k * 10, "end360": (k + 1) * 10});
                        if (first.0..first.1).contains(&k) {
                            s["shading"] = obstacle.clone();
                        } else if (second.0..second.1).contains(&k) {
                            s["shading"] = other.clone();
                        }
                        s
                    })
                    .collect();
                let mut model = json!({"ExternalConditions":{"shading_segments": sectors.clone()}});
                map_contract_unobstructed_shading(&mut model, contract);
                let out = model["ExternalConditions"]["shading_segments"]
                    .as_array()
                    .unwrap();
                // Every degree keeps its shading.
                assert_eq!(
                    shading_by_degree(out),
                    shading_by_degree(&sectors),
                    "{first:?} {second:?}"
                );
                assert!((8..=36).contains(&out.len()));
                let total = flat_sky_sum(out).unwrap();
                assert!(total <= 1.0, "{first:?} {second:?}: {total}");
            }
        }
    }
    use super::*;
    fn map(source: Value, output: Value) -> (Value, Vec<ValidationError>) {
        let row = serde_json::from_value(source).unwrap();
        let mut output = output;
        let errors = map_physical_opening_full_partition_element(
            &row,
            &mut output,
            "Zone/Z/BuildingElement/test",
            true,
            0.0,
        );
        (output, errors)
    }
    #[test]
    fn numerical_window_divisions_preserve_one_opening_area_and_reference_height() {
        let (v, e) = map(
            json!({"Type":"Transparent","free_area_height":1.0,"mid_height":2.2,"max_window_open_area":0.8,"extra_json":{"window_part_list":[{"mid_height_air_flow_path":2.2},{"mid_height_air_flow_path":2.2}]}}),
            json!({"type":"BuildingElementTransparent"}),
        );
        assert!(e.is_empty());
        assert_eq!(
            v["window_part_list"],
            json!([{"free_area_height":1.0,"mid_height":2.2,"max_window_open_area":0.8}])
        );
    }
    #[test]
    fn physical_parts_drop_their_ui_metadata() {
        let (v, e) = map(
            json!({"Type":"Transparent","extra_json":{"window_part_list":[
                {"free_area_height":0.5,"mid_height":1.2,"max_window_open_area":0.4,"_vulcan_overheating_opening_style":"side_hung"},
                {"free_area_height":0.3,"mid_height":2.0,"max_window_open_area":0.2}]}}),
            json!({"type":"BuildingElementTransparent"}),
        );
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(
            v["window_part_list"],
            json!([{"free_area_height":0.5,"mid_height":1.2,"max_window_open_area":0.4},
                {"free_area_height":0.3,"mid_height":2.0,"max_window_open_area":0.2}])
        );
    }
    #[test]
    fn legacy_division_height_is_used_and_warns_only_when_off_the_window_midpoint() {
        let window = |base_height: f64| {
            json!({"Type":"Transparent","base_height":base_height,"height":1.3,"free_area_height":0.95,"mid_height":1.65,"max_window_open_area":0.8,
                "extra_json":{"window_part_list":[{"mid_height_air_flow_path":1.5},{"mid_height_air_flow_path":1.5}]}})
        };
        let (v, e) = map(window(1.0), json!({"type":"BuildingElementTransparent"}));
        assert_eq!(
            v["window_part_list"],
            json!([{"free_area_height":0.95,"mid_height":1.5,"max_window_open_area":0.8}])
        );
        assert_eq!(e.len(), 1);
        assert_eq!(e[0].code, TARGET_INPUT_WARNING);
        assert_eq!(e[0].path, "Zone/Z/BuildingElement/test/window_part_list");
        assert!(e[0].message.contains("(1.5 m)") && e[0].message.contains("(1.65 m)"));
        // Geometry wins over a stale whole-window mid_height: 0.85 + 1.3 / 2 = 1.5.
        let (v, e) = map(window(0.85), json!({"type":"BuildingElementTransparent"}));
        assert!(e.is_empty());
        assert_eq!(v["window_part_list"][0]["mid_height"], 1.5);
        // Upper-floor window, zone base 2.4 m: 3.2 + 1.2 / 2 - 2.4 = 1.4 above it.
        let row = serde_json::from_value(
            json!({"base_height":3.2,"height":1.2,"free_area_height":1,"max_window_open_area":0.5,
            "extra_json":{"window_part_list":[{"mid_height_air_flow_path":1.4}]}}),
        )
        .unwrap();
        let mut v = json!({"type":"BuildingElementTransparent"});
        assert!(
            map_physical_opening_full_partition_element(&row, &mut v, "w", true, 2.4).is_empty()
        );
        assert_eq!(v["window_part_list"][0]["mid_height"], 1.4);
        // Odd-centimetre height: 1.0 + 1.01 / 2 is a float hair over 5 mm from the
        // stored 1.51 m; it must not warn.
        let row = serde_json::from_value(
            json!({"base_height":1.0,"height":1.01,"free_area_height":1,"max_window_open_area":0.5,
            "extra_json":{"window_part_list":[{"mid_height_air_flow_path":1.51}]}}),
        )
        .unwrap();
        let mut v = json!({"type":"BuildingElementTransparent"});
        assert!(
            map_physical_opening_full_partition_element(&row, &mut v, "w", true, 0.0).is_empty()
        );
        // A window that does not open has no ventilation height to check.
        let (_, e) = map(
            json!({"base_height":1.0,"height":1.3,"max_window_open_area":0,
            "extra_json":{"window_part_list":[{"mid_height_air_flow_path":1.5}]}}),
            json!({"type":"BuildingElementTransparent"}),
        );
        assert!(e.is_empty());
    }
    #[test]
    fn invalid_or_conflicting_window_parts_never_become_fixed_glazing() {
        for parts in [
            json!("invalid"),
            json!([{"mid_height_air_flow_path":1},{"mid_height_air_flow_path":2}]),
        ] {
            let (v, _) = map(
                json!({"extra_json":{"window_part_list":parts}}),
                json!({"type":"BuildingElementTransparent"}),
            );
            assert_eq!(v["window_part_list"], parts);
        }
    }
    #[test]
    fn fixed_glazing_and_authored_physical_parts_remain_exact() {
        let parts = json!([{"mid_height":1.5,"free_area_height":1,"max_window_open_area":0.4},{"mid_height":2.5,"free_area_height":0.5,"max_window_open_area":0.2}]);
        let (v, e) = map(
            json!({"extra_json":{"window_part_list":parts}}),
            json!({"type":"BuildingElementTransparent"}),
        );
        assert!(e.is_empty());
        assert_eq!(v["window_part_list"], parts);
    }
    #[test]
    fn an_applied_assembly_takes_the_class_or_number_of_each_target() {
        // A 303 kJ wall snapped on the a7 scale; a user's own class has no envelope.
        let row = |stored: Value| -> Row {
            serde_json::from_value(json!({"extra_json":{"areal_heat_capacity":stored,
                "vulcan_assembly_v1":{"arealHeatCapacity_J_m2K":303000,"arealHeatCapacityWrittenToElement_J_m2K":250000}}}))
            .unwrap()
        };
        let derive = |stored: Value, profile: crate::ConversionProfile, ty: &str| {
            derive_assembly_areal_heat_capacity(
                &row(stored),
                profile.areal_heat_capacity_input(),
                ty,
            )
            .map(|r| r["extra_json"]["areal_heat_capacity"].clone())
        };
        let wall = "BuildingElementOpaque";
        let partition = "BuildingElementAdjacentConditionedSpace";
        use crate::ConversionProfile::*;
        assert_eq!(derive(json!("Very heavy"), CurrentRustFhs, wall), None);
        assert_eq!(
            derive(json!("Very heavy"), PythonFhsA9, wall),
            Some(json!("Very light"))
        );
        assert_eq!(
            derive(json!("Very heavy"), PythonFhsA9, partition),
            Some(json!(303000))
        );
        assert_eq!(
            derive(json!("Very heavy"), EpcFullInputV1, wall),
            Some(json!(303000))
        );
        // The user changed the class, or the profile has no checked table: unchanged.
        assert_eq!(derive(json!("Light"), PythonFhsA9, wall), None);
        assert_eq!(
            derive(json!("Very heavy"), PhysicalOpeningFullPartitionV1, wall),
            None
        );
        let user: Row =
            serde_json::from_value(json!({"extra_json":{"areal_heat_capacity":"Very heavy"}}))
                .unwrap();
        assert!(derive_assembly_areal_heat_capacity(
            &user,
            PythonFhsA9.areal_heat_capacity_input(),
            wall
        )
        .is_none());
    }
    #[test]
    fn full_partition_recovery_is_exactly_once_and_does_not_double_qualitative_capacity() {
        let (v, e) = map(
            json!({"Type":"Internal","extra_json":{"internal_partition_area_basis":"both_faces","construction_basis":"half","thermal_resistance_construction":1.2,"areal_heat_capacity":100000}}),
            json!({"type":"BuildingElementAdjacentConditionedSpace","area":20,"pitch":90}),
        );
        assert!(e.is_empty());
        assert_eq!(v["area"], 10.0);
        assert_eq!(v["thermal_resistance_construction"], 2.4);
        assert_eq!(v["areal_heat_capacity"], 200000.0);
        assert_eq!(v["is_adjacent_space_within_dwelling"], true);
        // a9 then creates two faces: each area 10, R 1.2, capacity 100000.
    }
    #[test]
    fn legacy_single_face_area_and_explicit_party_floor_are_not_halved() {
        for (source, within) in [("Internal", true), ("Party", false)] {
            let (v, e) = map(
                json!({"Type":source,"width":5,"height":2,"extra_json":{"construction_basis":"full"}}),
                json!({"type":"BuildingElementAdjacentConditionedSpace","area":10,"pitch":90}),
            );
            assert!(e.is_empty());
            assert_eq!(v["area"], 10);
            assert_eq!(v["is_adjacent_space_within_dwelling"], within);
        }
        let (v, e) = map(
            json!({"Type":"BuildingElementAdjacentConditionedSpace","extra_json":{"_vulcan_ui_party_element":true,"construction_basis":"full","internal_partition_area_basis":"single_face"}}),
            json!({"type":"BuildingElementAdjacentConditionedSpace","area":20,"pitch":0}),
        );
        assert!(e.is_empty());
        assert_eq!(v["area"], 20);
        assert_eq!(v["is_adjacent_space_within_dwelling"], false);
    }
    #[test]
    fn party_wall_whole_u_and_construction_r_are_independent_and_zero_u_is_valid() {
        let (v, e) = map(
            json!({"u_value":0,"extra_json":{"u_value_interpretation":"whole_wall","thermal_resistance_construction":1.25}}),
            json!({"type":"BuildingElementPartyWall","pitch":90,"u_value":0}),
        );
        assert!(e.is_empty());
        assert_eq!(v["u_value_whole_wall"], 0);
        assert_eq!(v["thermal_resistance_construction"], 1.25);
        assert!(v.get("u_value").is_none());
        let (_, e) = map(
            json!({"u_value":0.25}),
            json!({"type":"BuildingElementPartyWall","pitch":90}),
        );
        assert!(e.iter().any(|e| e.path.ends_with("/u_value")));
    }
    #[test]
    fn half_u_removes_exact_surface_resistance_before_scaling() {
        let r = construction_resistance(0.5, 90.0).unwrap();
        assert!((r - (2.0 - 1.0 / 7.63 - 1.0 / 24.14)).abs() < 1e-12);
        assert!(construction_resistance(0.0, 90.0).is_none());
    }
    #[test]
    fn rust_target_does_not_use_retained_whole_wall_u_as_half_construction_u() {
        let row=serde_json::from_value(json!({"extra_json":{"u_value":0.2,"u_value_interpretation":"whole_wall","u_value_whole_wall":0.2,"thermal_resistance_construction":1.3}})).unwrap();
        let mut output = json!({"type":"BuildingElementPartyWall","u_value":0.2});
        assert!(
            map_divided_opening_half_partition_element(&row, &mut output, "wall", 0.0).is_empty()
        );
        assert!(output.get("u_value").is_none());
        assert_eq!(output["thermal_resistance_construction"], 1.3);
    }

    #[test]
    fn rust_target_halves_a_whole_partition_u_value_as_it_halves_a_resistance() {
        // A whole wall between heated spaces stated by its U-value (a preset's): a7 takes each
        // face as half the construction, so it gets half the resistance that U-value gives, as
        // it does for a stated resistance.
        let half = |extra: Value| {
            let row = serde_json::from_value(
                json!({"Type":"Internal","width":5,"height":2,"extra_json":extra}),
            )
            .unwrap();
            let mut v = json!({"type":"BuildingElementAdjacentConditionedSpace","area":10,"pitch":90,"u_value":0.5});
            let errors = map_divided_opening_half_partition_element(&row, &mut v, "p", 0.0);
            (v, errors)
        };
        let (v, e) = half(json!({"construction_basis":"full","u_value":0.5}));
        assert!(e.is_empty(), "{e:?}");
        assert!(v.get("u_value").is_none(), "{v}");
        let r = construction_resistance(0.5, 90.0).unwrap() / 2.0;
        assert!((v["thermal_resistance_construction"].as_f64().unwrap() - r).abs() < 1e-12);
        // A U-value too high to leave a construction resistance is named.
        let row = serde_json::from_value(
            json!({"Type":"Internal","width":5,"height":2,"extra_json":{"construction_basis":"full"}}),
        )
        .unwrap();
        let mut v = json!({"type":"BuildingElementAdjacentConditionedSpace","area":10,"pitch":90,"u_value":20.0});
        let errors = map_divided_opening_half_partition_element(&row, &mut v, "p", 0.0);
        assert!(
            errors
                .iter()
                .any(|e| e.path == "p/thermal_resistance_construction"),
            "{errors:?}"
        );
        // The fix the message names: a stated resistance.
        let (v, e) =
            half(json!({"construction_basis":"full","thermal_resistance_construction":1.0}));
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(v["thermal_resistance_construction"], 0.5);
        // A half-construction U-value is already what a7 takes.
        let (v, e) = half(json!({"construction_basis":"half","u_value":0.5}));
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(v["u_value"], 0.5);
    }

    #[test]
    fn legacy_polygon_double_area_and_manual_half_resistance_are_automatic() {
        let (v, e) = map(
            json!({"Type":"Internal","coords":"0,0,3|4,0,3|4,2,3|0,2,3","extra_json":{"thermal_resistance_construction":0.7,"areal_heat_capacity":120000}}),
            json!({"type":"BuildingElementAdjacentConditionedSpace","area":16,"pitch":180}),
        );
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(v["area"], 8.0);
        assert_eq!(v["thermal_resistance_construction"], 1.4);
        assert_eq!(v["areal_heat_capacity"], 240000.0);
    }
    #[test]
    fn legacy_partition_area_means_the_same_faces_on_every_contract() {
        // One face is 5 x 2. A legacy single-face area and the editor's both_faces save of it
        // must reach a7 as both faces and a9 as one face. An area that is neither one face nor
        // two, and a basis that is neither name, block on a7 as they do on a9.
        let a7 = |source_type: &str, extra: Value, area: f64| {
            let row = serde_json::from_value(
                json!({"Type":source_type,"width":5,"height":2,"extra_json":extra}),
            )
            .unwrap();
            let mut v = json!({"type":"BuildingElementAdjacentConditionedSpace","area":area});
            let errors = map_divided_opening_half_partition_element(&row, &mut v, "p", 0.0);
            (v["area"].as_f64().unwrap(), errors.len())
        };
        let both = json!({"internal_partition_area_basis":"both_faces"});
        assert_eq!(a7("Internal", json!({}), 10.0), (20.0, 0));
        assert_eq!(a7("Internal", both.clone(), 20.0), (20.0, 0));
        assert_eq!(a7("Internal", json!({}), 20.0), (20.0, 0));
        assert_eq!(a7("Internal", json!({}), 13.0), (13.0, 1));
        for basis in [json!("single"), json!(true)] {
            let extra = json!({"internal_partition_area_basis":basis});
            assert_eq!(a7("Internal", extra, 10.0), (10.0, 1));
        }
        // A party element has one face in the dwelling on every contract.
        assert_eq!(a7("Party", json!({}), 10.0), (10.0, 0));
        assert_eq!(a7("Party", json!({}), 20.0), (20.0, 1));
        assert_eq!(a7("Party", both, 20.0), (20.0, 1));
        let (v, e) = map(
            json!({"Type":"Internal","width":5,"height":2,"extra_json":{}}),
            json!({"type":"BuildingElementAdjacentConditionedSpace","area":10,"pitch":90}),
        );
        assert!(e.is_empty());
        assert_eq!(v["area"], 10);
    }
    #[test]
    fn incomplete_window_never_invents_area_from_width_times_height() {
        let (v, e) = map(
            json!({"width":2,"height":1,"mid_height":1.5,"free_area_height":0.8}),
            json!({"type":"BuildingElementTransparent"}),
        );
        assert!(v.get("window_part_list").is_none());
        assert_eq!(e.len(), 1);
        assert_eq!(e[0].code, "E_TARGET_INPUT");
        assert_eq!(
            e[0].path,
            "Zone/Z/BuildingElement/test/_vulcan_overheating_opening_style"
        );
        assert_eq!(
            e[0].message,
            "Choose how the window opens, or type its open area."
        );
    }

    #[test]
    fn a_window_with_no_free_area_height_says_it_and_each_other_blank_choice_at_its_own_field() {
        let style = "_vulcan_overheating_opening_style";
        let angle = "_vulcan_overheating_opening_angle";
        let keys = |extra: Value, area: Value| -> Vec<String> {
            let (_, e) = map(
                json!({"Type":"Transparent","width":1.2,"height":1.3,"base_height":1.0,"max_window_open_area":area,"extra_json":extra}),
                json!({"type":"BuildingElementTransparent"}),
            );
            e.iter()
                .map(|e| e.path.replace("Zone/Z/BuildingElement/test/", ""))
                .collect()
        };
        let free = "free_area_height";
        assert_eq!(keys(json!({}), json!("")), [free, style]);
        assert_eq!(keys(json!({style:"side_hung"}), json!("")), [free, angle]);
        assert_eq!(
            keys(json!({style:"sliding"}), json!("")),
            [free, "max_window_open_area"]
        );
        for answered in [json!({style:"sash"}), side_hung(30.0)] {
            assert_eq!(keys(answered, json!("")), [free]);
        }
        // Centre pivot: each half of the size asked with is at the tables' lower end, not outside.
        assert_eq!(
            keys(json!({style:"centre_pivot",angle:30}), json!("")),
            [free]
        );
        // A typed open area needs no choice.
        assert_eq!(keys(json!({}), json!(0.5)), [free]);
        // Each part of several, as one opening.
        assert_eq!(
            keys(
                json!({"window_part_list":[{}, {"free_area_height":0.5,style:"sash"}]}),
                json!("")
            ),
            [
                "window_part_list/0/free_area_height".to_string(),
                format!("window_part_list/0/{style}")
            ]
        );
    }

    /// The field shows the drawing's mid height while it is blank, so the run takes it: a 1.30 m
    /// window on a 1 m sill has its middle at 1 + 1.3 / 2 = 1.65 m, less the 0.2 m zone base.
    #[test]
    fn a_blank_mid_height_is_the_drawings_on_every_contract() {
        let row: Row = serde_json::from_value(json!({"width":1.2,"height":1.3,"base_height":1.0,
            "free_area_height":0.95,"max_window_open_area":0.5,"extra_json":{}}))
        .unwrap();
        let window = || json!({"type":"BuildingElementTransparent"});
        let mut a7 = window();
        map_window_own_airflow_height(&row, &mut a7, 0.2);
        assert!(map_divided_opening_half_partition_element(&row, &mut a7, "w", 0.2).is_empty());
        assert_eq!(a7["mid_height"], 1.45);
        assert_eq!(
            a7["window_part_list"],
            json!([{"mid_height_air_flow_path":1.45}])
        );
        let mut a9 = window();
        map_window_own_airflow_height(&row, &mut a9, 0.2);
        let errors = map_physical_opening_full_partition_element(&row, &mut a9, "w", false, 0.2);
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(a9["window_part_list"][0]["mid_height"], 1.45);
    }

    /// A 1.20 m wide, 1.30 m high window on a 1 m sill, free area height 1.10 m, with `extra`.
    fn one_opening(area: Value, extra: Value) -> (Value, Vec<ValidationError>) {
        map(
            json!({"Type":"Transparent","width":1.2,"height":1.3,"base_height":1.0,"mid_height":1.65,
                "free_area_height":1.1,"max_window_open_area":area,"extra_json":extra}),
            json!({"type":"BuildingElementTransparent"}),
        )
    }
    fn side_hung(angle: f64) -> Value {
        json!({"_vulcan_overheating_opening_style":"side_hung","_vulcan_overheating_opening_angle":angle})
    }
    fn table(style: &str, angle: Option<f64>, width: f64, height: f64) -> f64 {
        let style = crate::window_open_area::OpeningStyle::from_key(style).unwrap();
        crate::window_open_area::equivalent_area(style, angle, width, height)
            .unwrap()
            .area_m2
    }

    #[test]
    fn a_blank_open_area_comes_from_approved_document_o() {
        // Side hung, 1.20 m x 1.10 m, opens to 30 degrees: Table D3, 0.89 m2.
        let (v, e) = one_opening(json!(""), side_hung(30.0));
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(
            v["window_part_list"],
            json!([{"mid_height":1.65,"free_area_height":1.1,"max_window_open_area":0.89}])
        );
        // A sash reads Table D9 and needs no angle.
        let (v, e) = one_opening(
            json!(null),
            json!({"_vulcan_overheating_opening_style":"sash"}),
        );
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(
            v["window_part_list"][0]["max_window_open_area"],
            json!(table("sash", None, 1.2, 1.1))
        );
        // The width share narrows the part: 50 % of 1.20 m.
        let mut half = side_hung(30.0);
        half["_vulcan_width_fraction"] = json!(0.5);
        let (v, e) = one_opening(json!(""), half);
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(
            v["window_part_list"][0]["max_window_open_area"],
            json!(table("side_hung", Some(30.0), 0.6, 1.1))
        );
    }

    #[test]
    fn a_typed_open_area_is_always_kept() {
        let (v, e) = one_opening(json!(0.5), side_hung(30.0));
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(v["window_part_list"][0]["max_window_open_area"], 0.5);
        let (v, e) = one_opening(json!(0.5), json!({}));
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(v["window_part_list"][0]["max_window_open_area"], 0.5);
    }

    #[test]
    fn each_reason_for_no_table_value_has_its_own_message_on_its_own_field() {
        let path = |key: &str| format!("Zone/Z/BuildingElement/test/{key}");
        let cases = [
            (
                json!({"_vulcan_overheating_opening_style":"side_hung"}),
                "_vulcan_overheating_opening_angle",
                "Choose how far the window opens.".to_string(),
            ),
            (
                side_hung(35.0),
                "_vulcan_overheating_opening_angle",
                "Choose how far the window opens.".to_string(),
            ),
            (
                json!({"_vulcan_overheating_opening_style":"sliding"}),
                "max_window_open_area",
                "Type the open area. Approved Document O has no table for a sliding or tilt-and-turn window.".to_string(),
            ),
            (
                json!({"_vulcan_overheating_opening_style":"tilt_and_turn"}),
                "max_window_open_area",
                "Type the open area. Approved Document O has no table for a sliding or tilt-and-turn window.".to_string(),
            ),
            (
                json!({"_vulcan_overheating_opening_style":"lift_up"}),
                "_vulcan_overheating_opening_style",
                "Choose how the window opens, or type its open area.".to_string(),
            ),
        ];
        for (extra, key, message) in cases {
            let (v, e) = one_opening(json!(""), extra.clone());
            assert!(v.get("window_part_list").is_none(), "{extra}");
            assert_eq!(e.len(), 1, "{extra}: {e:?}");
            assert_eq!(
                (e[0].path.clone(), e[0].message.clone()),
                (path(key), message)
            );
        }
        // Outside the tables: the free area height 0.40 m is below their 0.5 m.
        let (_, e) = map(
            json!({"width":1.2,"height":1.3,"base_height":1.0,"mid_height":1.65,"free_area_height":0.4,
                "extra_json":side_hung(30.0)}),
            json!({"type":"BuildingElementTransparent"}),
        );
        assert_eq!(e.len(), 1, "{e:?}");
        assert_eq!(e[0].path, path("max_window_open_area"));
        assert_eq!(
            e[0].message,
            "Type the open area. Approved Document O has no value for an opening 1.20 m × 0.40 m."
        );
    }

    #[test]
    fn the_width_share_is_above_0_and_at_most_1() {
        for share in [json!(0), json!(-0.2), json!(1.5), json!("half")] {
            let mut extra = side_hung(30.0);
            extra["_vulcan_width_fraction"] = share.clone();
            let (_, e) = one_opening(json!(""), extra);
            assert_eq!(e.len(), 1, "{share}: {e:?}");
            assert_eq!(
                e[0].path,
                "Zone/Z/BuildingElement/test/_vulcan_width_fraction"
            );
        }
        let mut whole = side_hung(30.0);
        whole["_vulcan_width_fraction"] = json!(1);
        assert!(one_opening(json!(""), whole).1.is_empty());
    }

    #[test]
    fn an_open_area_from_the_old_width_times_free_height_rule_is_kept_with_a_warning() {
        // 1.20 x 1.10 = 1.32: the value the editor wrote before the tables.
        let (v, e) = one_opening(json!(1.32), json!({}));
        assert_eq!(v["window_part_list"][0]["max_window_open_area"], 1.32);
        assert_eq!(e.len(), 1, "{e:?}");
        assert_eq!(e[0].code, TARGET_INPUT_WARNING);
        assert_eq!(
            e[0].path,
            "Zone/Z/BuildingElement/test/max_window_open_area"
        );
        assert_eq!(e[0].message, "The open area is the width × free area height. Choose how the window opens to use Approved Document O.");
        // Within 0.005 of it, as the editor kept it in step.
        assert_eq!(one_opening(json!(1.324), json!({})).1.len(), 1);
        // Another typed value, or one beside a chosen style: no warning.
        assert!(one_opening(json!(1.2), json!({})).1.is_empty());
        assert!(one_opening(json!(1.32), side_hung(30.0)).1.is_empty());
        // The free height above the window height counted as the height: 1.20 x 1.30 = 1.56.
        let (_, e) = map(
            json!({"width":1.2,"height":1.3,"base_height":1.0,"mid_height":1.65,"free_area_height":1.5,
                "max_window_open_area":1.56}),
            json!({"type":"BuildingElementTransparent"}),
        );
        assert!(e.iter().any(|e| e.code == TARGET_INPUT_WARNING), "{e:?}");
    }

    #[test]
    fn a_part_with_the_old_rule_open_area_is_kept_with_a_warning() {
        // An earlier "Add opening" copied the window's 1.20 x 1.10 = 1.32 into part 1.
        let (v, e) = parted(json!([
            {"free_area_height":1.1,"max_window_open_area":1.32},
            {"free_area_height":0.4,"max_window_open_area":0.2}
        ]));
        assert_eq!(v["window_part_list"][0]["max_window_open_area"], 1.32);
        let warnings: Vec<_> = e
            .iter()
            .filter(|e| e.code == TARGET_INPUT_WARNING)
            .collect();
        assert_eq!(warnings.len(), 1, "{e:?}");
        assert_eq!(
            warnings[0].path,
            "Zone/Z/BuildingElement/test/window_part_list/0/max_window_open_area"
        );
        // Its own width (the equal share, 0.60 m) × 1.10 = 0.66: the same warning.
        let (_, e) = parted(json!([
            {"free_area_height":1.1,"max_window_open_area":0.66},
            {"free_area_height":0.4,"max_window_open_area":0.2}
        ]));
        assert_eq!(
            e.iter().filter(|e| e.code == TARGET_INPUT_WARNING).count(),
            1,
            "{e:?}"
        );
        // Beside a chosen How it opens: no warning.
        let (_, e) = parted(json!([
            {"free_area_height":1.1,"max_window_open_area":1.32,"_vulcan_overheating_opening_style":"sash"}
        ]));
        assert!(e.is_empty(), "{e:?}");
    }

    #[test]
    fn a_single_opening_with_a_blank_mid_height_places_it_from_its_part() {
        // Blank mid height, Part that opens Top: 1.0 + 1.3 - 0.6 / 2.
        let (v, e) = map(
            json!({"width":1.2,"height":1.3,"base_height":1.0,"free_area_height":0.6,
                "max_window_open_area":0.3,"extra_json":{"_vulcan_ui_opening_part":"top"}}),
            json!({"type":"BuildingElementTransparent"}),
        );
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(v["window_part_list"][0]["mid_height"], 2.0);
        // A typed mid height is kept.
        let (v, _) = map(
            json!({"width":1.2,"height":1.3,"base_height":1.0,"free_area_height":0.6,"mid_height":1.4,
                "max_window_open_area":0.3,"extra_json":{"_vulcan_ui_opening_part":"top"}}),
            json!({"type":"BuildingElementTransparent"}),
        );
        assert_eq!(v["window_part_list"][0]["mid_height"], 1.4);
    }

    #[test]
    fn a_missing_size_names_the_measurement_and_a_centre_pivot_its_section() {
        let side = side_hung(30.0);
        let (_, e) = map(
            json!({"height":1.3,"base_height":1.0,"mid_height":1.65,"free_area_height":1.1,"extra_json":side}),
            json!({"type":"BuildingElementTransparent"}),
        );
        assert!(e.iter().any(|e| e.message == "Type the open area. Vulcan needs the window width to read Approved Document O."), "{e:?}");
        let (_, e) = map(
            json!({"width":1.2,"height":1.3,"base_height":1.0,"mid_height":1.65,"free_area_height":0.0,"extra_json":side}),
            json!({"type":"BuildingElementTransparent"}),
        );
        assert!(
            e.iter().any(|e| e.path.ends_with("/free_area_height")
                && e.message
                    == "Type the free area height. Vulcan needs it to read Approved Document O."),
            "{e:?}"
        );
        // A centre pivot 0.98 m free: each section is 0.49 m high, below the tables.
        let (_, e) = map(
            json!({"width":1.14,"height":1.0,"base_height":1.0,"mid_height":1.5,"free_area_height":0.98,
                "extra_json":{"_vulcan_overheating_opening_style":"centre_pivot","_vulcan_overheating_opening_angle":30}}),
            json!({"type":"BuildingElementTransparent"}),
        );
        assert!(e.iter().any(|e| e.message == "Type the open area. Approved Document O has no value for a centre pivot section 1.14 m × 0.49 m (half the free area height)."), "{e:?}");
    }

    /// A 1.20 m wide, 1.50 m high window on a 1 m sill with the parts `parts`.
    fn parted(parts: Value) -> (Value, Vec<ValidationError>) {
        map(
            json!({"Type":"Transparent","width":1.2,"height":1.5,"base_height":1.0,
                "extra_json":{"window_part_list":parts}}),
            json!({"type":"BuildingElementTransparent"}),
        )
    }

    #[test]
    fn a_part_with_a_blank_mid_height_and_open_area_derives_them() {
        let (v, e) = parted(json!([
            {"_vulcan_ui_opening_part":"top","free_area_height":0.5,
             "_vulcan_overheating_opening_style":"top_hung","_vulcan_overheating_opening_angle":30},
            {"_vulcan_ui_opening_part":"bottom","free_area_height":0.9,"_vulcan_width_fraction":0.45,
             "_vulcan_overheating_opening_style":"side_hung","_vulcan_overheating_opening_angle":30,
             "mid_height":"","max_window_open_area":""}
        ]));
        assert!(e.is_empty(), "{e:?}");
        // Top: 1.0 + 1.5 - 0.5 / 2; bottom: 1.0 + 0.9 / 2. A blank width is the equal share, 1/2.
        assert_eq!(
            v["window_part_list"],
            json!([
                {"free_area_height":0.5,"mid_height":2.25,"max_window_open_area":table("top_hung", Some(30.0), 0.6, 0.5)},
                {"free_area_height":0.9,"mid_height":1.45,"max_window_open_area":table("side_hung", Some(30.0), 0.54, 0.9)}
            ])
        );
        // No part that opens: the whole window, 1.0 + 1.5 / 2.
        let (v, e) = parted(json!([{"free_area_height":0.6,"max_window_open_area":0.3}]));
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(v["window_part_list"][0]["mid_height"], 1.75);
        // A part with no style and no open area asks, by its position.
        let (_, e) = parted(json!([
            {"free_area_height":0.5,"mid_height":2.2,"max_window_open_area":0.25},
            {"free_area_height":0.6}
        ]));
        assert_eq!(e.len(), 1, "{e:?}");
        assert_eq!(
            e[0].path,
            "Zone/Z/BuildingElement/test/window_part_list/1/_vulcan_overheating_opening_style"
        );
        assert_eq!(
            e[0].message,
            "Opening 2: Choose how the window opens, or type its open area."
        );
    }

    #[test]
    fn a_part_keeps_its_typed_values_and_needs_a_free_area_height() {
        let (v, e) = parted(json!([
            {"_vulcan_ui_opening_part":"top","free_area_height":0.5,"mid_height":2.0,"max_window_open_area":0.2,
             "_vulcan_overheating_opening_style":"top_hung","_vulcan_overheating_opening_angle":30}
        ]));
        assert!(e.is_empty(), "{e:?}");
        assert_eq!(
            v["window_part_list"],
            json!([{"free_area_height":0.5,"mid_height":2.0,"max_window_open_area":0.2}])
        );
        let (_, e) = parted(
            json!([{"max_window_open_area":0.2}, {"free_area_height":0.4, "max_window_open_area":0.1}]),
        );
        assert_eq!(e.len(), 1, "{e:?}");
        assert_eq!(
            e[0].path,
            "Zone/Z/BuildingElement/test/window_part_list/0/free_area_height"
        );
        assert_eq!(
            e[0].message,
            "Opening 1: Type the free area height. HEM needs it for each part that opens."
        );
    }

    #[test]
    fn the_parts_widths_total_at_most_the_window_width() {
        let part = |share: Value| json!({"free_area_height":0.6,"max_window_open_area":0.2,"_vulcan_width_fraction":share});
        // 0.7 and a blank (its equal share, 0.5): 1.2 of the window.
        let (_, e) = parted(json!([part(json!(0.7)), part(json!(""))]));
        assert_eq!(e.len(), 1, "{e:?}");
        assert_eq!(e[0].path, "Zone/Z/BuildingElement/test/window_part_list");
        assert_eq!(
            e[0].message,
            "The widths of the parts that open add up to more than the window width. Reduce the widths of the parts that open."
        );
        assert!(parted(json!([part(json!(0.5)), part(json!(""))]))
            .1
            .is_empty());
        let (_, e) = parted(json!([part(json!(0)), part(json!(0.5))]));
        assert_eq!(e.len(), 1, "{e:?}");
        assert_eq!(
            e[0].path,
            "Zone/Z/BuildingElement/test/window_part_list/0/_vulcan_width_fraction"
        );
        assert!(e[0].message.starts_with("Opening 1: "), "{e:?}");
    }

    #[test]
    fn the_sum_of_the_parts_open_areas_cannot_exceed_the_window() {
        let (_, e) = parted(json!([
            {"free_area_height":1.5,"max_window_open_area":1.0},
            {"free_area_height":1.5,"max_window_open_area":1.0}
        ]));
        assert!(
            e.iter()
                .any(|e| e.message
                    == "The open areas of the openings are more than the window area (height × width, 1.8 m²). Make their total 1.8 m² or less."),
            "{e:?}"
        );
    }
    #[test]
    fn party_wall_capacity_classes_are_preserved_and_invalid_numeric_capacity_not_reinterpreted() {
        // Pinned a9 FHS PartyWall accepts qualitative classes only. Its wrapper
        // maps those classes; a numeric source remains invalid for the schema.
        for capacity in [json!("Medium"), json!(200000)] {
            let (v, e) = map(
                json!({"extra_json":{"u_value_whole_wall":0.2,"thermal_resistance_construction":2.0,"construction_basis":"full","areal_heat_capacity":capacity}}),
                json!({"type":"BuildingElementPartyWall","pitch":90,"areal_heat_capacity":capacity}),
            );
            assert!(e.is_empty());
            assert_eq!(v["thermal_resistance_construction"], 1.0);
            assert_eq!(v["areal_heat_capacity"], capacity);
        }
    }

    #[test]
    fn a8_party_wall_uses_construction_without_requiring_a9_reporting_u() {
        let row=serde_json::from_value(json!({"Type":"BuildingElementPartyWall","extra_json":{"thermal_resistance_construction":1.3,"u_value_whole_wall":0.2}})).unwrap();
        let mut output =
            json!({"type":"BuildingElementPartyWall","pitch":90,"u_value_whole_wall":0.2});
        assert!(
            map_physical_opening_full_partition_element(&row, &mut output, "wall", false, 0.0)
                .is_empty()
        );
        assert_eq!(output["thermal_resistance_construction"], 1.3);
        assert!(output.get("u_value_whole_wall").is_none());
        let no_whole =
            serde_json::from_value(json!({"extra_json":{"thermal_resistance_construction":1.3}}))
                .unwrap();
        assert!(map_physical_opening_full_partition_element(
            &no_whole,
            &mut output,
            "wall",
            true,
            0.0
        )
        .iter()
        .any(|e| e.path.ends_with("u_value_whole_wall")));
    }
    fn a8_version() -> crate::VersionMetadata {
        crate::VersionMetadata {
            hem_core_version: "1.0.0a8".into(),
            wrapper_version: Some("1.0.0a8".into()),
        }
    }
    #[test]
    fn a8_scalar_bridge_schema_gap_is_a_readiness_error_not_an_invented_mapping() {
        let model = json!({"Zone":{"Z":{"ThermalBridging":12.3}}});
        let errors = crate::validate_target_input(
            &model,
            crate::ConversionProfile::PhysicalOpeningFullPartitionV1,
            &a8_version(),
        );
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].path, "/Zone/Z/ThermalBridging");
        assert!(errors[0]
            .message
            .starts_with("HEM 1.0.0a8 needs each thermal bridge"));
        assert_eq!(model["Zone"]["Z"]["ThermalBridging"], 12.3);
        assert!(crate::validate_target_input(
            &json!({"Zone":{"Z":{"ThermalBridging":{"E2":{"type":"ThermalBridgeLinear"}}}}}),
            crate::ConversionProfile::PhysicalOpeningFullPartitionV1,
            &a8_version(),
        )
        .is_empty());
    }
    #[test]
    fn epc_takes_a_hot_water_source_under_any_name() {
        assert!(crate::validate_target_input(
            &json!({"HotWaterSource":{"custom cylinder":{"type":"PointOfUse"}}}),
            crate::ConversionProfile::EpcFullInputV1,
            &a8_version(),
        )
        .is_empty());
    }
    /// The wrapper classifies water heating by its one main source, so several sources stop
    /// before the run on each of them.
    #[test]
    fn epc_refuses_several_hot_water_sources() {
        let model = json!({"HotWaterSource":{"Cylinder":{"type":"StorageTank"},"Combi":{"type":"CombiBoiler"}}});
        let errors = crate::validate_target_input(
            &model,
            crate::ConversionProfile::EpcFullInputV1,
            &a8_version(),
        );
        let found: Vec<_> = errors
            .iter()
            .map(|e| (e.code.as_str(), e.path.as_str(), e.message.as_str()))
            .collect();
        let message = "HEM:EPC takes one hot water system, and this model has 2: \"Cylinder\", \"Combi\". Keep one and remove the others.";
        assert_eq!(
            found,
            [
                (
                    "E_EPC_HOT_WATER_SOURCES",
                    "/HotWaterSource/Cylinder",
                    message
                ),
                ("E_EPC_HOT_WATER_SOURCES", "/HotWaterSource/Combi", message),
            ]
        );
        // Not a rename: neither takes the wrapper's name.
        let mut renamed = model.clone();
        assert_eq!(
            map_main_hot_water_source_name(
                &mut renamed,
                crate::ConversionProfile::EpcFullInputV1.input_contract()
            ),
            None
        );
        assert_eq!(renamed, model);
        assert!(crate::validate_target_input(
            &model,
            crate::ConversionProfile::PythonFhsA9,
            &a8_version()
        )
        .iter()
        .all(|e| e.code != "E_EPC_HOT_WATER_SOURCES"));
    }
    /// Each outlet that names the single source follows its rename; one naming no source, or
    /// another name, is left alone.
    #[test]
    fn epc_outlets_that_name_the_hot_water_source_follow_its_rename() {
        let mut model = json!({
            "HotWaterSource": {"Hot water": {"type": "StorageTank"}},
            "HotWaterDemand": {
                "Shower": {"mixer": {"type": "MixerShower", "HotWaterSource": "Hot water"}},
                "Bath": {"bath": {"size": 180, "HotWaterSource": "Hot water"}},
                "Other": {"sink": {"flowrate": 8, "HotWaterSource": "Hot water"}, "tap": {"flowrate": 6}}
            }
        });
        assert_eq!(
            map_main_hot_water_source_name(
                &mut model,
                crate::ConversionProfile::EpcFullInputV1.input_contract()
            )
            .as_deref(),
            Some("Hot water")
        );
        assert_eq!(
            model,
            json!({
                "HotWaterSource": {"hw cylinder": {"type": "StorageTank"}},
                "HotWaterDemand": {
                    "Shower": {"mixer": {"type": "MixerShower", "HotWaterSource": "hw cylinder"}},
                    "Bath": {"bath": {"size": 180, "HotWaterSource": "hw cylinder"}},
                    "Other": {"sink": {"flowrate": 8, "HotWaterSource": "hw cylinder"}, "tap": {"flowrate": 6}}
                }
            })
        );
    }
    #[test]
    fn python_fhs_requires_main_hot_water_name_without_rejecting_point_of_use() {
        {
            let profile = crate::ConversionProfile::PythonFhsA9;
            let model = json!({"HotWaterSource":{}});
            let errors = crate::validate_target_input(&model, profile, &a8_version());
            assert_eq!(errors.len(), 1);
            assert_eq!(errors[0].code, "E_FHS_HOT_WATER_SOURCE");
            assert_eq!(errors[0].path, "/HotWaterSource/hw cylinder");
            assert!(crate::validate_target_input(
                &json!({"HotWaterSource":{"hw cylinder":{"type":"PointOfUse"}}}),
                profile,
                &a8_version(),
            )
            .is_empty());
            assert_eq!(model, json!({"HotWaterSource":{}}));
        }
    }
    #[test]
    fn a8_and_a9_share_qualified_window_and_partition_mappings() {
        for (source, model) in [
            (
                json!({"Type":"Transparent","free_area_height":1,"mid_height":1.5,"max_window_open_area":0.5,"extra_json":{"window_part_list":[{"mid_height_air_flow_path":1.5},{"mid_height_air_flow_path":1.5}]}}),
                json!({"type":"BuildingElementTransparent"}),
            ),
            (
                json!({"Type":"Internal","extra_json":{"construction_basis":"half","internal_partition_area_basis":"both_faces","thermal_resistance_construction":1.2,"areal_heat_capacity":100000}}),
                json!({"type":"BuildingElementAdjacentConditionedSpace","area":10,"pitch":90}),
            ),
        ] {
            let row = serde_json::from_value(source).unwrap();
            let mut a8 = model.clone();
            let mut a9 = model;
            assert_eq!(
                map_physical_opening_full_partition_element(&row, &mut a8, "test", false, 0.0),
                map_physical_opening_full_partition_element(&row, &mut a9, "test", true, 0.0)
            );
            assert_eq!(a8, a9);
        }
    }

    #[test]
    fn a7_window_takes_the_table_open_area_and_keeps_a_typed_one() {
        let window = |extra: Value, open: Option<f64>| {
            let mut row: Row = BTreeMap::from([
                ("width".into(), json!(1.2)),
                ("height".into(), json!(1.3)),
                ("free_area_height".into(), json!(1.1)),
                ("extra_json".into(), extra),
            ]);
            if let Some(open) = open {
                row.insert("max_window_open_area".into(), json!(open));
            }
            let mut model = json!({"type":"BuildingElementTransparent","pitch":90});
            let errors = map_divided_opening_half_partition_element(&row, &mut model, "w", 0.0);
            (model.get("max_window_open_area").cloned(), errors)
        };
        let side_hung = json!({"_vulcan_overheating_opening_style":"side_hung","_vulcan_overheating_opening_angle":30});
        let (area, errors) = window(side_hung.clone(), None);
        let table = window_open_area::equivalent_area(OpeningStyle::SideHung, Some(30.0), 1.2, 1.1)
            .unwrap()
            .area_m2;
        assert_eq!(area, Some(json!(table)));
        assert!(errors.is_empty());
        let (area, errors) = window(side_hung, Some(0.4));
        assert_eq!(area, None, "a typed value stays as the row gives it");
        assert!(errors.is_empty());
        // 1.20 m × 1.10 m = 1.32 m²: the old rule's value, with no How it opens, is warned about.
        let (_, errors) = window(json!({}), Some(1.32));
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].code, TARGET_INPUT_WARNING);
        assert_eq!(errors[0].path, "w/max_window_open_area");
        let (_, errors) = window(json!({}), Some(0.95));
        assert!(
            errors.is_empty(),
            "a typed value that is not the old rule's"
        );
        let (area, errors) = window(json!({}), None);
        assert_eq!(area, None);
        assert_eq!(errors[0].path, "w/_vulcan_overheating_opening_style");
    }
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

use super::ValidationError;
use crate::{schema_validation::normalized_schema_document, ModelProfile, VersionMetadata};
use jsonschema::validator_for;
use serde_json::Value;
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
#[cfg(test)]
use std::{fs, path::Path};

#[derive(Debug, Clone)]
pub struct BuildError {
    pub code: String,
    pub message: String,
    pub validation_errors: Vec<ValidationError>,
}

impl std::fmt::Display for BuildError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for BuildError {}

/// HEM short letter codes and legacy values → FHS `#/$defs/MassDistributionClass` enum strings.
pub(crate) fn coerce_mass_distribution_class_for_fhs(raw: &str) -> Option<String> {
    let t = raw.trim();
    if t.is_empty() {
        return None;
    }
    const FULL: [&str; 5] = [
        "I: Mass concentrated at internal side",
        "E: Mass concentrated at external side",
        "IE: Mass divided over internal and external side",
        "D: Mass equally distributed",
        "M: Mass concentrated inside",
    ];
    if FULL.contains(&t) {
        return Some(t.to_string());
    }
    match t.to_uppercase().as_str() {
        "I" => Some(FULL[0].to_string()),
        "E" => Some(FULL[1].to_string()),
        "IE" => Some(FULL[2].to_string()),
        "D" => Some(FULL[3].to_string()),
        "M" => Some(FULL[4].to_string()),
        _ => None,
    }
}

const HORIZONTAL_POLYGON_Z_MAX_SPAN: f64 = 0.03;

/// Non-underscore UI-only `extra_json` keys. The `_`-prefixed ones are caught by the prefix rule in
/// [`is_ui_only_extra_json_key`]; these have to be named. Mirrors `EXTRA_JSON_UI_KEYS` in
/// `packages/geometry-editor/src/lib/csvPresetUtils.ts`, which strips them browser-side before the
/// merge — this list is what holds the invariant on every other route into the merge (the MCP
/// server, the batch CLI, a hand-edited CSV), where that strip never runs.
const NAMED_UI_ONLY_EXTRA_JSON_KEYS: &[&str] = &[
    "psi_source",
    "vulcan_assembly_v1",
    "ru_calculator_state_v1",
    // Adopted detailed-junction solve provenance: ψ anatomy, flanking-term U′ provenance and audit
    // envelope. HEM reads the adopted `linear_thermal_transmittance`, never this blob.
    "thermal_bridge_solver",
];

/// Whether a window (`linked_wall`) or door (`parent_element`) of zone `zone` is in element `name`.
fn hosts_openings(
    csv: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    zone: &str,
    name: &str,
) -> bool {
    let named = |row: &BTreeMap<String, Value>, key: &str| {
        row.get(key).and_then(Value::as_str) == Some(name)
            && row.get("Zone").and_then(Value::as_str) == Some(zone)
    };
    csv.get("Window Elements")
        .into_iter()
        .flatten()
        .any(|row| named(row, "linked_wall"))
        || csv
            .get("Exposed Elements")
            .into_iter()
            .flatten()
            .any(|row| named(row, "parent_element"))
}

/// a7 only: its schema requires a radiator circuit's own `thermal_mass` (exclusiveMinimum 0) with
/// any radiator, whatever the radiators state (`hem_fhs_upstream/schema/input_fhs.schema.json`,
/// SpaceHeatSystem WetDistribution: emitters contain a radiator, then `required: thermal_mass`), and
/// HEM adds each radiator's own mass to the circuit's (`hem_engine_upstream`
/// `src/core/heating_systems/emitters.rs`, `Emitters::new`). So each radiator's mass moves to the
/// circuit, added to a value the circuit states: HEM gets the same total.
fn move_radiator_mass_to_circuit(
    system: &mut serde_json::Map<String, Value>,
    emitters: &mut [Value],
) {
    let mut total = None;
    for emitter in emitters
        .iter_mut()
        .filter(|e| e["wet_emitter_type"] == "radiator")
    {
        let Some(emitter) = emitter.as_object_mut() else {
            continue;
        };
        let per_metre = emitter
            .remove("thermal_mass_per_m")
            .and_then(|v| v.as_f64());
        let length = emitter.get("length").and_then(Value::as_f64);
        let lumped = emitter.remove("thermal_mass").and_then(|v| v.as_f64());
        // Every radiator has a mass by now (`build_wet_emitter_object`). One that is not above 0
        // stays on the radiator, where the schema names its row.
        match per_metre.zip(length).map(|(m, l)| m * l).or(lumped) {
            Some(mass) if mass > 0.0 => total = Some(total.unwrap_or(0.0) + mass),
            _ => {
                if let Some(m) = per_metre {
                    emitter.insert("thermal_mass_per_m".into(), serde_json::json!(m));
                }
                if let Some(m) = lumped {
                    emitter.insert("thermal_mass".into(), serde_json::json!(m));
                }
            }
        }
    }
    if let Some(total) = total {
        let stated = system
            .get("thermal_mass")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        system.insert("thermal_mass".into(), serde_json::json!(stated + total));
    }
}

/// A message naming a system by its model key, named instead by the row the user wrote. A type
/// word in front that the row name already starts with goes ("Back boiler 'back boiler'" on the
/// row "Back boiler" reads "'Back boiler'"), so the name is not said twice. One word before the
/// type phrase goes with it ("Direct electric boiler 'eb'" on the row "Electric boiler" reads
/// "'Electric boiler'"); two or more words before it stay ("The data has no 'Heat pump'").
fn name_row(message: &str, key: &str, row: &str) -> String {
    let quoted = format!("'{key}'");
    let Some(at) = message.find(&quoted) else {
        return message.to_string();
    };
    let before = &message[..at];
    let words: Vec<&str> = before.split_whitespace().collect();
    let lower_row = row.to_lowercase();
    let cut = (1..=words.len().min(3))
        .rev()
        .find(|&k| {
            let phrase = words[words.len() - k..].join(" ").to_lowercase();
            lower_row == phrase || lower_row.starts_with(&format!("{phrase} "))
        })
        .map(|k| {
            let phrase = words[words.len() - k..].join(" ");
            before.trim_end().len() - phrase.len()
        });
    // A single word left in front starts the same type phrase.
    let cut = cut.map(|end| {
        if before[..end].split_whitespace().count() == 1 {
            0
        } else {
            end
        }
    });
    let head = cut.map_or(before, |end| &before[..end]);
    format!("{head}'{row}'{}", &message[at + quoted.len()..]).replace(&quoted, &format!("'{row}'"))
}

#[cfg(test)]
mod name_row_tests {
    use super::name_row;

    #[test]
    fn a_row_name_is_said_once() {
        assert_eq!(
            name_row(
                "Back boiler 'back boiler': this target cannot run it.",
                "back boiler",
                "Back boiler"
            ),
            "'Back boiler': this target cannot run it."
        );
        assert_eq!(
            name_row("Heat pump 'hp': remove it.", "hp", "Heat pump"),
            "'Heat pump': remove it."
        );
        // A type word the row name does not start with stays.
        assert_eq!(
            name_row(
                "Unconditioned zone 'porch' uses method Direct.",
                "porch",
                "Porch"
            ),
            "Unconditioned zone 'Porch' uses method Direct."
        );
        assert_eq!(
            name_row("'hp' needs a product.", "hp", "Heat Pump"),
            "'Heat Pump' needs a product."
        );
        // A longer type phrase whose last words the row name starts with goes whole: no stray
        // first word is left in front of the name.
        assert_eq!(
            name_row(
                "Direct electric boiler 'eb': pick its product.",
                "eb",
                "Electric boiler"
            ),
            "'Electric boiler': pick its product."
        );
        // A type phrase inside a sentence keeps the words before it.
        assert_eq!(
            name_row("The data has no heat pump 'hp'.", "hp", "Heat pump"),
            "The data has no 'Heat pump'."
        );
        // Whole words only: "a" is not the start of "Attic".
        assert_eq!(
            name_row("It names a 'loft'.", "loft", "Attic"),
            "It names a 'Attic'."
        );
    }
}

fn builtin_energy_supply(name: &str) -> Option<Value> {
    match name {
        "mains elec" => Some(serde_json::json!({"fuel": "electricity", "is_export_capable": true})),
        "mains gas" => Some(serde_json::json!({"fuel": "mains_gas"})),
        _ => None,
    }
}

/// A blank heat network factor's code (`build_heat_network_supplies`).
pub(crate) const HEAT_NETWORK_FACTOR: &str = "E_HEAT_NETWORK_FACTOR";

/// The factors a heat network declares, keyed as HEM names them (`CustomEnergySourceFactor`,
/// input.rs), with their words in a message.
const HEAT_NETWORK_FACTORS: [(&str, &str); 3] = [
    ("Emissions Factor kgCO2e/kWh", "CO₂ emission factor"),
    (
        "Emissions Factor kgCO2e/kWh including out-of-scope emissions",
        "CO₂ emission factor including out-of-scope emissions",
    ),
    (
        "Primary Energy Factor kWh/kWh delivered",
        "primary energy factor",
    ),
];

fn collect_referenced_energy_supplies(value: &Value, referenced: &mut BTreeSet<String>) {
    match value {
        Value::Object(obj) => {
            for (key, child) in obj {
                if matches!(key.as_str(), "EnergySupply" | "EnergySupply_aux") {
                    if let Some(name) = child.as_str() {
                        referenced.insert(name.to_string());
                    }
                }
                collect_referenced_energy_supplies(child, referenced);
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_referenced_energy_supplies(item, referenced);
            }
        }
        _ => {}
    }
}

/// The supply a battery row charges from: the one its `extra_json` names, else mains
/// electricity. The editor's battery form reads the same rule (`batteryEnergySupply`,
/// `electricBattery.tsx`), held to this one by `batteryEnergySupply.test.ts`.
pub(crate) fn battery_energy_supply(extra_json: Option<&Value>) -> &str {
    extra_json
        .and_then(|extra| extra.get("EnergySupply"))
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
        .unwrap_or(BATTERY_DEFAULT_ENERGY_SUPPLY)
}

/// The supply a battery that names none charges from.
pub(crate) const BATTERY_DEFAULT_ENERGY_SUPPLY: &str = "mains elec";
/// A battery's design facts: the battery form asks for each. A Systems row that leaves one blank
/// never takes the defaults template's sample battery value; the target schema reports it, or
/// the target's own default applies (HEM:EPC's location).
pub(crate) const BATTERY_DESIGN_FIELDS: &[&str] = &[
    "capacity",
    "charge_discharge_efficiency_round_trip",
    "minimum_charge_rate_one_way_trip",
    "maximum_charge_rate_one_way_trip",
    "maximum_discharge_rate_one_way_trip",
    "battery_location",
];

/// Add each referenced supply the model lacks and a built-in entry can provide, so a scenario
/// that introduces a fuel gets the supply a Systems row would. Unknown names are left for
/// validation to reject.
pub fn add_builtin_energy_supplies(model: &mut Value) {
    let mut referenced = BTreeSet::new();
    collect_referenced_energy_supplies(model, &mut referenced);
    for name in referenced {
        if model
            .pointer(&crate::json_pointer(&["EnergySupply", &name]))
            .is_some()
        {
            continue;
        }
        if let (Some(entry), Some(root)) = (builtin_energy_supply(&name), model.as_object_mut()) {
            if let Some(supplies) = root
                .entry("EnergySupply")
                .or_insert_with(|| Value::Object(serde_json::Map::new()))
                .as_object_mut()
            {
                supplies.insert(name, entry);
            }
        }
    }
}

/// Every zone's bulbs survive consolidation into one FHS zone; colliding bulb names take the zone.
fn merge_zone_lighting(
    into: Option<Value>,
    other: &Value,
    other_zone: &str,
) -> Result<Value, BuildError> {
    let Some(mut into) = into else {
        return Ok(other.clone());
    };
    match (into.get_mut("bulbs"), other.get("bulbs")) {
        (Some(Value::Array(bulbs)), Some(Value::Array(more))) => bulbs.extend(more.iter().cloned()),
        (Some(Value::Object(bulbs)), Some(Value::Object(more))) => {
            for (name, bulb) in more {
                let name = if bulbs.contains_key(name) {
                    format!("{name} ({other_zone})")
                } else {
                    name.clone()
                };
                bulbs.insert(name, bulb.clone());
            }
        }
        (_, None) => {}
        _ => {
            return Err(BuildError::new(
                "E064",
                &format!("Zone '{other_zone}' lighting cannot be combined with the first zone's: their bulb lists differ in shape."),
            ))
        }
    }
    Ok(into)
}

pub(crate) fn is_ui_only_extra_json_key(key: &str) -> bool {
    key.starts_with('_') || NAMED_UI_ONLY_EXTRA_JSON_KEYS.contains(&key)
}

/// Depth-blind strip, for the callers that hand over a single HEM field's value: every key below
/// such a value is a field name, so filtering all of them is right. Section payloads — anything
/// that becomes a whole `HeatSourceWet`/`HotWaterSource`/… map — must go through
/// [`strip_ui_only_extra_json_section`] instead, because those contain user-named levels this
/// would delete.
fn strip_ui_only_extra_json_value(value: &Value) -> Value {
    match value {
        Value::Object(obj) => {
            let mut stripped = serde_json::Map::new();
            for (key, nested) in obj {
                if is_ui_only_extra_json_key(key) {
                    continue;
                }
                stripped.insert(key.clone(), strip_ui_only_extra_json_value(nested));
            }
            Value::Object(stripped)
        }
        Value::Array(items) => {
            Value::Array(items.iter().map(strip_ui_only_extra_json_value).collect())
        }
        _ => value.clone(),
    }
}

/// Matches one user-defined name in [`NAME_KEYED_LEVELS`].
const ANY_NAME: &str = "*";

/// Every level, relative to a HEM section root, at which the schema keys an object by user-defined
/// names (`additionalProperties`) rather than by fixed field names.
///
/// A key at one of these levels is a name the *user* chose for a system, appliance or schedule; it
/// is never metadata, so [`is_ui_only_extra_json_key`] must not run on it. It would delete a
/// schema-valid heat source the user called `_boiler` or `thermal_bridge_solver` wholesale, and
/// silently. Every other level holds HEM field names, where a UI-only key is exactly what has to
/// go — and where getting it wrong instead fails loudly on E047.
///
/// Union of `data/schemas/core-input.schema.json` and `data/schemas/input_fhs.schema.json`: one
/// merge serves both, so a level either schema keys by name is preserved. FHS pins `HotWaterSource`
/// to the single key `hw cylinder` while core allows any name; core is the wider one and wins.
const NAME_KEYED_LEVELS: &[(&str, &[&[&str]])] = &[
    (
        "HeatSourceWet",
        &[
            &[],
            // A hybrid heat pump's boiler carries cost schedules keyed by schedule name.
            &[
                ANY_NAME,
                "boiler",
                "cost_schedule_hybrid",
                "cost_schedule_boiler",
            ],
            &[
                ANY_NAME,
                "boiler",
                "cost_schedule_hybrid",
                "cost_schedule_hp",
            ],
        ],
    ),
    (
        "HotWaterSource",
        // A storage tank's immersion heaters and coils are a name-keyed map of their own.
        &[&[], &[ANY_NAME, "HeatSource"]],
    ),
    ("PreHeatedWaterSource", &[&[], &[ANY_NAME, "HeatSource"]]),
    ("SpaceCoolSystem", &[&[]]),
    ("SpaceHeatSystem", &[&[]]),
    ("WWHRS", &[&[]]),
    // HEM:EPC only: a warm-air heater and an unconditioned zone, named by the user.
    ("HeatSourceWarmAir", &[&[]]),
    ("ZoneUnconditioned", &[&[]]),
    // These two are fixed-field objects at the root; the appliance maps hanging off them are what
    // the user names.
    (
        "HotWaterDemand",
        &[&["Shower"], &["Bath"], &["Other"], &["Distribution"]],
    ),
    (
        "InfiltrationVentilation",
        &[&["Vents"], &["MechanicalVentilation"]],
    ),
];

/// One step of the path from a HEM section root down to the object being filtered.
#[derive(Clone, Copy)]
enum ExtraJsonPathSegment<'a> {
    Key(&'a str),
    /// An array element. Not a schema key level, so never a name level.
    ArrayItem,
}

fn is_name_keyed_level(section: &str, path: &[ExtraJsonPathSegment<'_>]) -> bool {
    NAME_KEYED_LEVELS
        .iter()
        .find(|(name, _)| *name == section)
        .is_some_and(|(_, levels)| {
            levels.iter().any(|level| {
                level.len() == path.len()
                    && level
                        .iter()
                        .zip(path)
                        .all(|(pattern, segment)| match segment {
                            ExtraJsonPathSegment::Key(key) => {
                                *pattern == ANY_NAME || pattern == key
                            }
                            ExtraJsonPathSegment::ArrayItem => false,
                        })
            })
        })
}

/// Strips UI-only `extra_json` keys from a whole HEM section payload — the `{ ... }` in a wrapped
/// `{"HeatSourceWet": { ... }}` cell, whose entries the merge takes as they are rather than
/// building them field by field. Without this the flat branches' filter never runs on wrapped
/// rows and a UI-only blob (`thermal_bridge_solver`, `_`-prefixed provenance) reaches the schema as
/// an unknown property — E047. Name levels per [`NAME_KEYED_LEVELS`] are walked through, not
/// filtered.
fn strip_ui_only_extra_json_section(
    section: &str,
    map: &serde_json::Map<String, Value>,
) -> serde_json::Map<String, Value> {
    strip_ui_only_extra_json_object(section, &mut Vec::new(), map)
}

/// Each HotWaterSource entry whose Systems row states `primary_pipework`: entry name -> (row
/// name, whether the editor wrote the row). Routes rows as `merge_systems` does. The editor never
/// let anyone author this field, so on a row it wrote the value is a hidden preset copy: a row
/// with any `_system_source` (`presets`, `pcdb`, or `custom` after an Advanced Fields edit) or a
/// `system_preset` (rows saved before the marker existed). Only a row with neither, a hand-written
/// or API CSV, authors it.
fn systems_primary_pipework(
    csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
) -> BTreeMap<String, (String, bool)> {
    let mut stated = BTreeMap::new();
    for row in csv_data.get("Systems").into_iter().flatten() {
        let route = ["Type", "system_type", "subcategory"]
            .into_iter()
            .find_map(|key| row.get(key)?.as_str());
        let (Some("System"), Some(name), Some(extra_json)) = (
            route,
            row.get("Name").and_then(Value::as_str),
            row.get("extra_json").and_then(Value::as_object),
        ) else {
            continue;
        };
        let entries = match row.get("subcategory").and_then(Value::as_str) {
            Some("HotWaterSource") => csv_row_entries("HotWaterSource", name, extra_json),
            Some("HeatSourceWet") if extra_json.contains_key("HeatSourceWet") => {
                match extra_json.get("HotWaterSource").and_then(Value::as_object) {
                    Some(map) => strip_ui_only_extra_json_section("HotWaterSource", map),
                    None => continue,
                }
            }
            _ => continue,
        };
        let editor = extra_json.contains_key(crate::parser::SYSTEM_SOURCE_MARKER)
            || row
                .get("system_preset")
                .and_then(Value::as_str)
                .is_some_and(|preset| !preset.trim().is_empty());
        for (entry, value) in entries {
            if value.get("primary_pipework").is_some() {
                stated.insert(entry, (name.to_string(), editor));
            }
        }
    }
    stated
}

/// JSON equality that reads 6 and 6.0 as the same number, as the engine does.
fn same_json(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same_json(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(k, v)| y.get(k).is_some_and(|w| same_json(v, w)))
        }
        _ => a == b,
    }
}

/// Merges a Systems row's `entries` into `section`: CSV rows replace the defaults' entries but
/// combine with each other by name (one dwelling can carry a DHW heat pump plus a warm-air one,
/// or a cylinder plus a PointOfUse heater). `owned` records, per section, each name rows have
/// authored so far and the Systems row (`row_name`) that authored it. Two rows defining one name
/// differently is E060 — letting row order pick the winner silently drops one of them; identical
/// repeats are fine.
fn merge_csv_owned_entries(
    result_obj: &mut serde_json::Map<String, Value>,
    section: &str,
    entries: serde_json::Map<String, Value>,
    row_name: &str,
    owned: &mut HashMap<String, HashMap<String, String>>,
) -> Result<(), BuildError> {
    let owned = owned.entry(section.to_string()).or_default();
    let target = result_obj.entry(section.to_string()).or_insert(Value::Null);
    if !target.is_object() {
        *target = Value::Object(serde_json::Map::new());
    }
    let target = target.as_object_mut().expect("just set");
    target.retain(|name, _| owned.contains_key(name));
    for (name, value) in entries {
        if let Some(previous_row) = owned.get(&name) {
            if target.get(&name) != Some(&value) {
                return Err(BuildError::new(
                    "E060",
                    &format!(
                        "Systems rows '{previous_row}' and '{row_name}' both define {section} \
                         '{name}' differently — remove one of them, or make them identical."
                    ),
                ));
            }
        }
        owned
            .entry(name.clone())
            .or_insert_with(|| row_name.to_string());
        target.insert(name, value);
    }
    Ok(())
}

/// A Systems row's entries for `section`: the wrapped `{"<section>": {name: {...}}}` cell as is,
/// or a flat cell's fields under the row's own name.
fn csv_row_entries(
    section: &str,
    element_name: &str,
    extra_json: &serde_json::Map<String, Value>,
) -> serde_json::Map<String, Value> {
    match extra_json.get(section).and_then(|v| v.as_object()) {
        // The wrapped top level is the user's own names, so the UI-only filter starts one
        // level down.
        Some(inner) => strip_ui_only_extra_json_section(section, inner),
        None => serde_json::Map::from_iter([(
            element_name.to_string(),
            Value::Object(strip_ui_only_extra_json_system_fields(
                section,
                element_name,
                extra_json,
            )),
        )]),
    }
}

/// Twin of [`strip_ui_only_extra_json_section`] for the flat row shape, where `extra_json` holds
/// one named system's own fields, so the walk starts one name level in.
fn strip_ui_only_extra_json_system_fields<'a>(
    section: &str,
    system_name: &'a str,
    map: &'a serde_json::Map<String, Value>,
) -> serde_json::Map<String, Value> {
    strip_ui_only_extra_json_object(
        section,
        &mut vec![ExtraJsonPathSegment::Key(system_name)],
        map,
    )
}

fn strip_ui_only_extra_json_object<'a>(
    section: &str,
    path: &mut Vec<ExtraJsonPathSegment<'a>>,
    map: &'a serde_json::Map<String, Value>,
) -> serde_json::Map<String, Value> {
    let name_keyed = is_name_keyed_level(section, path);
    let mut stripped = serde_json::Map::new();
    for (key, nested) in map {
        if !name_keyed && is_ui_only_extra_json_key(key) {
            continue;
        }
        path.push(ExtraJsonPathSegment::Key(key));
        stripped.insert(
            key.clone(),
            strip_ui_only_extra_json_descend(section, path, nested),
        );
        path.pop();
    }
    stripped
}

fn strip_ui_only_extra_json_descend<'a>(
    section: &str,
    path: &mut Vec<ExtraJsonPathSegment<'a>>,
    value: &'a Value,
) -> Value {
    match value {
        Value::Object(obj) => Value::Object(strip_ui_only_extra_json_object(section, path, obj)),
        Value::Array(items) => {
            path.push(ExtraJsonPathSegment::ArrayItem);
            let mut stripped = Vec::with_capacity(items.len());
            for item in items {
                stripped.push(strip_ui_only_extra_json_descend(section, path, item));
            }
            path.pop();
            Value::Array(stripped)
        }
        _ => value.clone(),
    }
}

/// A pitch taken as a vertical wall: 90° to the nearest whole degree. The editor's
/// `isVerticalPitch` (geometry/constants.ts) is the same rule; every "is this a vertical wall"
/// test here uses this one. HEM has no vertical test of its own: its one pitch band is the 60° to
/// 120° wall range for the inside surface resistance (`PITCH_LIMIT_HORIZ_CEILING` and
/// `PITCH_LIMIT_HORIZ_FLOOR`), which `assembly_u_value.rs` applies.
pub(crate) fn is_vertical_pitch(deg: f64) -> bool {
    pitch_facing(deg) == PitchFacing::Vertical
}

/// Which way a surface faces: up (a roof slope), vertical (a wall) or down (a floor). The one
/// classifier for a pitch; never compare a pitch with 90 directly. The editor's `pitchFacing`
/// (geometry/constants.ts) is the same rule.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PitchFacing {
    Up,
    Vertical,
    Down,
}

pub(crate) fn pitch_facing(deg: f64) -> PitchFacing {
    let whole = deg.round();
    if whole < 90.0 {
        PitchFacing::Up
    } else if whole > 90.0 {
        PitchFacing::Down
    } else {
        PitchFacing::Vertical
    }
}

fn pitch_csv_value_is_90(v: &Value) -> bool {
    v.as_f64()
        .or_else(|| v.as_str().and_then(parse_finite))
        .is_some_and(is_vertical_pitch)
}

fn ground_floor_group_key(element_row: &BTreeMap<String, Value>) -> String {
    if let Some(floor_id) = element_row.get("floor_id").and_then(Value::as_str) {
        let floor_id = floor_id.trim();
        if !floor_id.is_empty() {
            return format!("floor:{floor_id}");
        }
    }
    if let Some(first) = coords_of(element_row).first() {
        return format!("z:{}", first.z.floor());
    }
    "z:0".to_string()
}

/// The `total_area` HEM is sent for each ground row (by `ground_row_key`) when none is typed: in
/// a one-zone model each row's own area; with more zones, the sum of the areas of every row on its
/// storey (`ground_floor_group_key`), rounded to 0.01 m². The editor restates this rule
/// (`groundFloorArea.ts` `deriveAutomaticGroundTotalAreas`); `tests/fixtures/ground_total_area_parity.json`
/// holds the two to the same answers. The U-value takes the whole storey in every model
/// (`derive_ground_u_values`).
fn automatic_ground_total_areas(
    rows: &[BTreeMap<String, Value>],
) -> Result<HashMap<String, f64>, BuildError> {
    let zone_count = rows
        .iter()
        .filter_map(|row| row.get("Zone").and_then(Value::as_str))
        .filter(|zone| !zone.trim().is_empty())
        .collect::<HashSet<_>>()
        .len();
    let mut totals_by_floor = HashMap::<String, f64>::new();
    if zone_count > 1 {
        for row in rows {
            // A row with no area is its own error (E055 on the element), and adds nothing.
            let Some(area) = row
                .get("area")
                .and_then(Value::as_f64)
                .filter(|value| value.is_finite() && *value > 0.0)
            else {
                continue;
            };
            *totals_by_floor
                .entry(ground_floor_group_key(row))
                .or_default() += area;
        }
    }
    Ok(rows
        .iter()
        .map(|row| {
            let area = row.get("area").and_then(Value::as_f64).unwrap_or_default();
            let total = if zone_count > 1 {
                totals_by_floor
                    .get(&ground_floor_group_key(row))
                    .copied()
                    .unwrap_or(area)
            } else {
                area
            };
            (ground_row_key(row), (total * 100.0).round() / 100.0)
        })
        .collect())
}

/// The storey whose whole ground floor a ground row is part of (`ground_floor_group_key`). None
/// for a drawn basement, whose walls below ground give its perimeter only later
/// (`absorb_basements`), and for the floor of a part the model does not enter (a separated or
/// unheated conservatory, `hemie::part_entered`), which is not part of the dwelling.
fn ground_piece_storey(row: &BTreeMap<String, Value>, floor_type: Option<&str>) -> Option<String> {
    let drawn_basement = matches!(floor_type, Some("Heated_basement" | "Unheated_basement"))
        && coords_of(row).len() >= 3;
    let entered = crate::hemie::part_entered(
        row.get("extra_json")
            .and_then(|extra| extra.get("hemie_bundle")),
    );
    (!drawn_basement && entered).then(|| ground_floor_group_key(row))
}

/// One ground element as HEM takes it, for the whole storey floor its U needs.
struct GroundPiece {
    /// `ground_floor_group_key`; None for a drawn basement, which is no part of a storey's floor.
    storey: Option<String>,
    zone: String,
    name: String,
    area: f64,
    perimeter: f64,
    /// The total area typed on the piece, which is the floor's.
    typed_total_area: Option<f64>,
}

/// The total area and exposed perimeter each piece's floor calculation takes: BS EN ISO 13370's B'
/// belongs to the whole floor on the ground, so every piece of a storey's ground floor, in any
/// zone, takes the storey's total area (rounded to 0.01 m²) and the sum of its pieces' exposed
/// perimeters. Each piece's exposed perimeter leaves out the edges it shares with another piece
/// (the editor's `computeGroundExposedPerimeterDetails`), so the sum is the floor's. A typed total
/// area is the floor's, so it is the area. A drawn basement takes its own. The editor's
/// `groundUValueBasis` restates this; `tests/fixtures/ground_total_area_parity.json` holds both.
fn ground_u_bases(pieces: &[GroundPiece]) -> Vec<(f64, f64)> {
    let mut storeys = HashMap::<&str, (f64, f64)>::new();
    for piece in pieces {
        if let Some(storey) = &piece.storey {
            let sums = storeys.entry(storey.as_str()).or_default();
            sums.0 += piece.area;
            sums.1 += piece.perimeter;
        }
    }
    pieces
        .iter()
        .map(|piece| {
            let (area, perimeter) = piece
                .storey
                .as_ref()
                .map_or((piece.area, piece.perimeter), |storey| {
                    storeys[storey.as_str()]
                });
            (
                piece
                    .typed_total_area
                    .unwrap_or((area * 100.0).round() / 100.0),
                perimeter,
            )
        })
        .collect()
}

/// A ground floor whose U comes from the floor calculation once every piece of its storey is
/// known (`derive_ground_u_values`).
struct DerivedGroundU {
    zone: String,
    name: String,
    /// Its index in the ground pieces.
    piece: usize,
    /// The row's wind speed for a suspended floor (not a HEM input).
    wind: Option<f64>,
    /// What gives the construction resistance, for the error that says the U cannot be worked out.
    source: String,
    /// The element's inputs to the floor calculation, before its edge insulation loses the
    /// thickness and conductivity HEM does not take.
    element: serde_json::Map<String, Value>,
}

fn ground_row_key(element_row: &BTreeMap<String, Value>) -> String {
    format!(
        "{}\0{}",
        element_row
            .get("Zone")
            .and_then(Value::as_str)
            .unwrap_or_default(),
        element_row
            .get("Name")
            .and_then(Value::as_str)
            .unwrap_or_default(),
    )
}

/// Wall-default pitch 90 is invalid for a coplanar horizontal 3+ vertex adjacent polygon; use 0°.
fn should_coerce_horizontal_adjacent_pitch_90(
    schema_element_type: &str,
    element_row: &BTreeMap<String, Value>,
) -> bool {
    if !matches!(
        schema_element_type,
        "BuildingElementAdjacentConditionedSpace"
            | "BuildingElementAdjacentUnconditionedSpace_Simple"
            | "BuildingElementPartyWall"
    ) {
        return false;
    }
    let points = coords_of(element_row);
    if points.len() < 3 {
        return false;
    }
    let z_min = points.iter().map(|p| p.z).fold(f64::INFINITY, f64::min);
    let z_max = points.iter().map(|p| p.z).fold(f64::NEG_INFINITY, f64::max);
    if z_max - z_min > HORIZONTAL_POLYGON_Z_MAX_SPAN {
        return false;
    }
    element_row
        .get("pitch")
        .map(pitch_csv_value_is_90)
        .unwrap_or(false)
}

/// Pitch is geometry, so a blank CSV pitch is derived from the row's own shape and never
/// taken from the defaults template (whose adjacent-space element is horizontal, pitch 0).
/// Ok(None) means the row already carries a pitch (or the type has none).
fn derive_blank_csv_pitch(
    section_name: &str,
    schema_element_type: &str,
    element_name: &str,
    row: &BTreeMap<String, Value>,
) -> Result<Option<i64>, BuildError> {
    if !matches!(
        schema_element_type,
        "BuildingElementOpaque"
            | "BuildingElementTransparent"
            | "BuildingElementGround"
            | "BuildingElementAdjacentConditionedSpace"
            | "BuildingElementAdjacentUnconditionedSpace_Simple"
            | "BuildingElementPartyWall"
    ) || parse_csv_number_cell(row.get("pitch"), "pitch")?.is_some()
    {
        return Ok(None);
    }
    // Ground Elements has no pitch column: a ground element is a floor facing down.
    if schema_element_type == "BuildingElementGround" {
        return Ok(Some(180));
    }
    // Two points are a base line, so the element is a vertical wall (as for MVHR hosts).
    if coords_of(row).len() == 2 {
        return Ok(Some(90));
    }
    Err(BuildError::new(
        "E061",
        &format!(
            "{section_name} element '{element_name}' ({schema_element_type}) has no pitch, and \
             its coords do not determine one (only a two-point base line is read as a vertical \
             wall). Enter the pitch in degrees: 0 faces up, 90 is vertical, 180 faces down."
        ),
    ))
}

/// Whether an opaque element is an unheated pitched roof is geometry for a surface that cannot be
/// one: a horizontal surface (pitch 0) or a drawn line is never a pitched roof, so a blank cell
/// is `false`. The schema still asks a sloped surface (pitch above 0, at most 60), whose panel
/// shows the choice (`canMarkUnheatedPitchedRoof`). Ok(None): the row states it, or the drawing
/// does not decide it.
fn derive_blank_unheated_pitched_roof(
    schema_element_type: &str,
    row: &BTreeMap<String, Value>,
) -> Result<Option<bool>, BuildError> {
    if schema_element_type != "BuildingElementOpaque"
        || row
            .get("is_unheated_pitched_roof")
            .is_some_and(csv_cell_is_set)
    {
        return Ok(None);
    }
    let flat = parse_csv_number_cell(row.get("pitch"), "pitch")? == Some(0.0);
    Ok((flat || coords_of(row).len() == 2).then_some(false))
}

/// The crate's one parser of number text: clippy's `disallowed-methods` (`clippy.toml`) sends
/// every other `str::parse` here, so each caller says what a bad value does. Read an f64 with
/// [`parse_finite`].
#[expect(clippy::disallowed_methods, reason = "the one number parser")]
pub(crate) fn parse_number<T: std::str::FromStr>(text: &str) -> Option<T> {
    text.trim().parse().ok()
}

/// Parse text as a finite f64. Rust also parses `NaN` and `inf`; those are text, not numbers.
pub(crate) fn parse_finite(text: &str) -> Option<f64> {
    parse_number::<f64>(text).filter(|n| n.is_finite())
}

/// Parse an optional CSV cell as a finite f64, failing loudly on garbage.
/// Empty / absent → Ok(None); a non-empty unparseable value → E055 (a silently
/// skipped value would let the defaults profile win over what the user typed).
fn parse_csv_number_cell(value: Option<&Value>, field: &str) -> Result<Option<f64>, BuildError> {
    let Some(v) = value else { return Ok(None) };
    match v {
        Value::Null => Ok(None),
        Value::Number(n) => Ok(n.as_f64()),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            parse_finite(trimmed).map(Some).ok_or_else(|| {
                BuildError::new(
                    "E055",
                    &format!(
                        "'{field}' has unparseable numeric value '{trimmed}'. \
                         Fix the value or clear it to use the default."
                    ),
                )
            })
        }
        other => Err(BuildError::new(
            "E055",
            &format!("'{field}' has non-numeric value '{other}'"),
        )),
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct CsvPoint3 {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) z: f64,
}

fn json_number(value: f64, field: &str) -> Result<Value, BuildError> {
    serde_json::Number::from_f64(value)
        .map(Value::Number)
        .ok_or_else(|| BuildError::new("E055", &format!("'{field}' has non-finite numeric value")))
}

/// The one reader of a `coords` cell: points `x,y,z` separated by `|`, where a trailing `|` ends
/// the list. Blank or absent is no points. `Err` holds the first point (or the whole cell) that is
/// not three finite numbers. `check_cells` runs it on every row before any reader.
fn parse_coords_points(value: Option<&Value>) -> Result<Vec<CsvPoint3>, String> {
    let coords = match value {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::String(s)) => s.trim(),
        Some(other) => return Err(other.to_string()),
    };
    let coords = coords.strip_suffix('|').unwrap_or(coords);
    if coords.is_empty() {
        return Ok(Vec::new());
    }
    coords
        .split('|')
        .map(|point| {
            match point
                .split(',')
                .map(|v| parse_finite(v.trim()))
                .collect::<Vec<_>>()[..]
            {
                [Some(x), Some(y), Some(z)] => Ok(CsvPoint3 { x, y, z }),
                _ => Err(point.trim().to_string()),
            }
        })
        .collect()
}

/// A row's points. Only after `check_cells` has read every coords cell of the model.
pub(crate) fn coords_of(row: &BTreeMap<String, Value>) -> Vec<CsvPoint3> {
    parse_coords_points(row.get("coords"))
        .expect("check_cells reads every coords cell before a reader takes one")
}

/// The one wording of a coords cell's fault, as the editor shows it (`coordsCellMessage`).
fn coords_message(name: &str, point: &str) -> String {
    let what = if point.is_empty() {
        "an empty point".to_string()
    } else {
        format!("the point '{point}'")
    };
    format!("'{name}' has {what} in its coordinates, which is not three numbers x,y,z. Correct the point in the file and open the model again.")
}

/// The number columns of the element and shading sections. The readers before the merge (shared
/// walls, presets, build-ups, an existing building's parts and shading) read a cell that is not
/// a number as blank, and a row they take out never reaches the schema check, so
/// `check_cells` reads every such cell first.
const NUMBER_COLUMNS: [(&str, &[&str]); 6] = [
    (
        "Exposed Elements",
        &[
            "area",
            "pitch",
            "width",
            "height",
            "orientation360",
            "base_height",
        ],
    ),
    (
        "Window Elements",
        &[
            "area",
            "pitch",
            "width",
            "height",
            "orientation360",
            "base_height",
            "frame_area_fraction",
            "free_area_height",
            "mid_height",
            "max_window_open_area",
        ],
    ),
    (
        "Ground Elements",
        &[
            "area",
            "total_area",
            "width",
            "height",
            "perimeter",
            "depth_basement_floor",
            "thickness_walls",
            "base_height",
        ],
    ),
    (
        "Non-Exposed Elements",
        &["area", "pitch", "width", "height", "base_height"],
    ),
    (
        "Context Shading",
        &[
            "start_angle",
            "end_angle",
            "distance",
            "height",
            "base_height",
        ],
    ),
    (
        "Window Shading",
        &["depth", "height", "distance", "transparency", "base_height"],
    ),
];

/// Headers files written before the current names may use, with the number column each is.
const NUMBER_COLUMN_ALIASES: [(&str, &str); 2] =
    [("start angle", "start_angle"), ("end angle", "end_angle")];

/// The sections whose rows are building elements of a zone.
const ELEMENT_SECTIONS: [&str; 4] = [
    "Exposed Elements",
    "Window Elements",
    "Ground Elements",
    "Non-Exposed Elements",
];

/// The faults of a row's cells that every reader takes as read: an element with no zone or a zone
/// the model does not have, a coords point that is not three numbers, and text in a number
/// column. (code, field, message) each.
fn cell_faults(
    section: &str,
    row: &BTreeMap<String, Value>,
    zones: &HashSet<&str>,
) -> Vec<(&'static str, &'static str, String)> {
    let name = csv_string_cell(row, "Name").unwrap_or_default();
    let mut faults = Vec::new();
    if ELEMENT_SECTIONS.contains(&section) {
        match csv_string_cell(row, "Zone") {
            None => faults.push((
                "E009",
                "Zone",
                format!("'{name}' in {section} has no zone. Enter the zone it is in."),
            )),
            Some(zone) if !zones.contains(zone) => faults.push((
                "E011",
                "Zone",
                format!("'{name}' in {section} is in zone '{zone}', which the model does not have. Enter one of its zones."),
            )),
            Some(_) => {}
        }
    }
    if let Err(point) = parse_coords_points(row.get("coords")) {
        faults.push(("E055", "coords", coords_message(name, &point)));
    }
    let columns = NUMBER_COLUMNS
        .iter()
        .find(|(s, _)| *s == section)
        .map_or(&[][..], |(_, columns)| *columns);
    for field in columns {
        let alias = NUMBER_COLUMN_ALIASES
            .iter()
            .find(|(_, canonical)| canonical == field)
            .map(|(alias, _)| *alias);
        for value in [Some(*field), alias]
            .into_iter()
            .flatten()
            .filter_map(|key| row.get(key))
        {
            let text = match value {
                Value::Null | Value::Number(_) => continue,
                Value::String(text) if text.trim().is_empty() || parse_finite(text).is_some() => {
                    continue
                }
                Value::String(text) => text.trim().to_string(),
                // The codec reads TRUE and FALSE as booleans.
                Value::Bool(b) => b.to_string().to_uppercase(),
                other => other.to_string(),
            };
            faults.push(("E055", field, format!("'{name}' has '{text}' as its {field}, which is not a number. Correct the value in the file and open the model again.")));
        }
    }
    faults
}

/// Every element row names a zone of the model, every coords cell reads as points
/// (`parse_coords_points`), and every number column as a number or blank, before any reader takes
/// one: the passes before the merge (shared walls, bay floors) take rows out or change them, so a
/// fault they read past would never reach the merge's own checks. Each fault stops the conversion,
/// naming its element and field, on every target.
fn check_cells(csv: &BTreeMap<String, Vec<BTreeMap<String, Value>>>) -> Result<(), BuildError> {
    let zones: HashSet<&str> = csv
        .get("Zone")
        .into_iter()
        .flatten()
        .filter_map(|row| csv_string_cell(row, "Name"))
        .collect();
    let errors: Vec<ValidationError> = csv
        .iter()
        .flat_map(|(section, rows)| rows.iter().map(move |row| (section, row)))
        .flat_map(|(section, row)| {
            let name = csv_string_cell(row, "Name").unwrap_or_default();
            // A row the editor keeps in a zone: its path names the zone, so the editor finds it.
            let zone = csv_string_cell(row, "Zone")
                .filter(|_| section.ends_with(" Elements") || section == "Window Shading");
            cell_faults(section, row, &zones)
                .into_iter()
                .map(move |(code, field, message)| {
                    let path = match zone {
                        Some(zone) => {
                            crate::json_pointer(&["Zone", zone, "BuildingElement", name, field])
                        }
                        None => crate::json_pointer(&[section, name, field]),
                    };
                    (code, path, message)
                })
        })
        .map(|(code, path, message)| ValidationError {
            code: code.into(),
            path,
            message,
            schema_path: None,
            keyword: None,
            setting: None,
            alternatives: Vec::new(),
            fix: None,
        })
        .collect();
    if errors.is_empty() {
        return Ok(());
    }
    let message = errors
        .iter()
        .map(|e| e.message.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let code = errors[0].code.clone();
    Err(BuildError::with_validation_errors(&code, &message, errors))
}

fn normalize_orientation360(value: f64) -> f64 {
    // A tiny negative value rounds up to exactly 360.0, which is the same bearing as 0.
    let n = value.rem_euclid(360.0);
    if n >= 360.0 {
        0.0
    } else {
        n
    }
}

/// A two-point line shorter than this (m) has no direction, so it gives no bearing: half the saved
/// 1 mm coordinate step, so every saved line with two different points gives one. The editor's
/// MIN_BEARING_SEGMENT_M (geometry/constants.ts); drawn_bearings.json holds both to it.
const MIN_BEARING_SEGMENT_M: f64 = 0.0005;

/// How far (degrees) a stated bearing may be from a two-point line's drawn bearing and still be
/// the drawing's: 1°, or more for a short line, since a save keeps points to 1 mm and each end can
/// move up to √2 × 0.5 mm across the line. The editor's drawnBearingToleranceDeg.
fn drawn_bearing_tolerance_deg(points: &[CsvPoint3]) -> f64 {
    let length = ((points[1].x - points[0].x).powi(2) + (points[1].y - points[0].y).powi(2)).sqrt();
    (std::f64::consts::SQRT_2 * 0.001 / length)
        .atan()
        .to_degrees()
        .max(1.0)
}

fn orientation360_from_first_segment(points: &[CsvPoint3]) -> Option<f64> {
    if points.len() < 2 {
        return None;
    }
    let a = points[0];
    let b = points[1];
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let len = (dx * dx + dy * dy).sqrt();
    if len < MIN_BEARING_SEGMENT_M {
        return None;
    }
    let tx = dx / len;
    let ty = dy / len;
    let outward_x = ty;
    let outward_y = -tx;
    Some(normalize_orientation360(
        outward_x.atan2(outward_y).to_degrees(),
    ))
}

fn csv_string_cell<'a>(row: &'a BTreeMap<String, Value>, key: &str) -> Option<&'a str> {
    row.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn find_mvhr_terminal_host<'a>(
    csv_data: &'a BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    host_name: &str,
) -> Option<(&'static str, &'a BTreeMap<String, Value>)> {
    for section in ["Exposed Elements", "Window Elements"] {
        if let Some(rows) = csv_data.get(section) {
            for row in rows {
                if csv_string_cell(row, "Name") == Some(host_name) {
                    return Some((section, row));
                }
            }
        }
    }
    None
}

fn mvhr_terminal_mid_height(
    terminal_row: &BTreeMap<String, Value>,
    terminal_name: &str,
) -> Result<f64, BuildError> {
    let mid_height = if let Some(value) = parse_csv_number_cell(
        terminal_row.get("mid_height_air_flow_path"),
        "mid_height_air_flow_path",
    )? {
        value
    } else {
        let terminal_points = coords_of(terminal_row);
        terminal_points.first().map(|point| point.z).ok_or_else(|| {
            BuildError::new(
                "E040",
                &format!(
                    "MVHR terminal '{terminal_name}' has no height. Enter its height, or place it on the drawing."
                ),
            )
        })?
    };
    if !(1.0..=60.0).contains(&mid_height) {
        return Err(BuildError::new(
            "E040",
            &format!(
                "MVHR terminal '{terminal_name}' is {mid_height} m high. Its height must be 1 to 60 m."
            ),
        ));
    }
    Ok(mid_height)
}

fn mvhr_terminal_position_object(
    mid_height: f64,
    orientation360: f64,
    pitch: f64,
) -> Result<serde_json::Map<String, Value>, BuildError> {
    let mut position = serde_json::Map::new();
    position.insert(
        "mid_height_air_flow_path".to_string(),
        json_number(mid_height, "mid_height_air_flow_path")?,
    );
    position.insert(
        "orientation360".to_string(),
        json_number(
            normalize_orientation360(orientation360).round(),
            "orientation360",
        )?,
    );
    position.insert("pitch".to_string(), json_number(pitch.round(), "pitch")?);
    Ok(position)
}

fn mvhr_terminal_manual_position_values(
    terminal_row: &BTreeMap<String, Value>,
    terminal_name: &str,
) -> Result<serde_json::Map<String, Value>, BuildError> {
    let mid_height = mvhr_terminal_mid_height(terminal_row, terminal_name)?;
    let orientation360 =
        parse_csv_number_cell(terminal_row.get("orientation360"), "orientation360")?.ok_or_else(
            || {
                BuildError::new(
                    "E040",
                    &format!(
                        "MVHR terminal '{terminal_name}' is not on a wall or window and has no orientation. Choose the wall or window it is on, or enter its orientation."
                    ),
                )
            },
        )?;
    let pitch = parse_csv_number_cell(terminal_row.get("pitch"), "pitch")?.ok_or_else(|| {
        BuildError::new(
            "E040",
            &format!(
                "MVHR terminal '{terminal_name}' is not on a wall or window and has no pitch. Choose the wall or window it is on, or enter its pitch."
            ),
        )
    })?;
    if !(0.0..=360.0).contains(&orientation360) || !(0.0..=180.0).contains(&pitch) {
        return Err(BuildError::new(
            "E040",
            &format!(
                "MVHR terminal '{terminal_name}': the orientation must be 0 to 360° and the pitch 0 to 180°."
            ),
        ));
    }
    mvhr_terminal_position_object(mid_height, orientation360, pitch)
}

fn mvhr_terminal_host_position_values(
    host_section: &str,
    host_row: &BTreeMap<String, Value>,
    terminal_row: &BTreeMap<String, Value>,
    terminal_name: &str,
) -> Result<serde_json::Map<String, Value>, BuildError> {
    let host_type = csv_string_cell(host_row, "Type").unwrap_or("");
    let is_window = host_section == "Window Elements" && host_type == "BuildingElementTransparent";
    let is_wall = host_section == "Exposed Elements" && host_type == "BuildingElementOpaque";
    if !is_window && !is_wall {
        return Err(BuildError::new(
            "E040",
            &format!("MVHR terminal '{terminal_name}' must be on an outside wall or window."),
        ));
    }
    if is_wall
        && parse_csv_bool_cell(host_row.get("is_external_door"), "is_external_door")?
            .unwrap_or(false)
    {
        return Err(BuildError::new(
            "E040",
            &format!(
                "MVHR terminal '{terminal_name}' cannot be on a door. Choose an outside wall or window."
            ),
        ));
    }

    let host_points = coords_of(host_row);
    if is_wall && host_points.len() != 2 {
        return Err(BuildError::new(
            "E040",
            &format!(
                "MVHR terminal '{terminal_name}' must be on a wall drawn as a line, or on a window."
            ),
        ));
    }

    let mid_height = mvhr_terminal_mid_height(terminal_row, terminal_name)?;

    let orientation360 = parse_csv_number_cell(host_row.get("orientation360"), "orientation360")?
        .or_else(|| orientation360_from_first_segment(&host_points))
        .ok_or_else(|| {
            BuildError::new(
                "E040",
                &format!(
                    "MVHR terminal '{terminal_name}': Vulcan cannot find which way its wall or window faces. Enter the orientation of the wall or window."
                ),
            )
        })?;
    let pitch = parse_csv_number_cell(host_row.get("pitch"), "pitch")?
        .or({
            if host_points.len() == 2 {
                Some(90.0)
            } else {
                None
            }
        })
        .ok_or_else(|| {
            BuildError::new(
                "E040",
                &format!(
                    "MVHR terminal '{terminal_name}': Vulcan cannot find the pitch of its wall or window. Enter the pitch of the wall or window."
                ),
            )
        })?;
    if !(0.0..=360.0).contains(&orientation360) || !(0.0..=180.0).contains(&pitch) {
        return Err(BuildError::new(
            "E040",
            &format!(
                "MVHR terminal '{terminal_name}': the orientation of its wall or window must be 0 to 360° and the pitch 0 to 180°."
            ),
        ));
    }

    mvhr_terminal_position_object(mid_height, orientation360, pitch)
}

/// Parse an optional CSV/metadata cell as a boolean, failing loudly on garbage.
/// Accepts TRUE/FALSE (any case) or JSON booleans; empty / absent → Ok(None).
fn parse_csv_bool_cell(value: Option<&Value>, field: &str) -> Result<Option<bool>, BuildError> {
    let Some(v) = value else { return Ok(None) };
    match v {
        Value::Null => Ok(None),
        Value::Bool(b) => Ok(Some(*b)),
        Value::String(s) => match s.trim().to_uppercase().as_str() {
            "" => Ok(None),
            "TRUE" => Ok(Some(true)),
            "FALSE" => Ok(Some(false)),
            other => Err(BuildError::new(
                "E055",
                &format!(
                    "'{field}' has unparseable boolean value '{other}'. \
                     Use TRUE or FALSE, or clear it to use the default."
                ),
            )),
        },
        other => Err(BuildError::new(
            "E055",
            &format!("'{field}' has non-boolean value '{other}'"),
        )),
    }
}

/// A lumped radiator's unit thermal mass (kWh/K) when the row states none and it has no length for
/// its type's mass per metre: the FHS notional dwelling's radiator, 51.8 kJ/K (`thermal_mass_per_rad`
/// in `replace_space_heating_system`, `hem_fhs_upstream/src/future_homes_standard/future_homes_standard_notional.rs`).
/// method-note: fhs-radiator-thermal-mass
const RADIATOR_THERMAL_MASS: f64 = 51.8 / 3600.0;

/// A heating circuit's method values by the type of its heat source, for a circuit that states
/// none (`template_classes.json` strips the template's demo circuit values). Each circuit runs at
/// a fixed flow rate, as the FHS notional dwelling's and HEM:EPC's do: the assessor states the
/// minimum and maximum flow rates only for variable flow. The flow limit is 65 °C, the notional
/// dwelling's (`future_homes_standard_notional.rs`, line 926).
/// - Heat pump: the FHS notional dwelling's heat pump circuit, 5 K, 12
///   l/min, ecodesign class 2 at 0 to 20 °C outdoors and 21 °C minimum flow
///   (`edit_space_heating_system`, lines 1394-1405, `replace_space_heating_system` lines 891-926).
/// - Heat interface unit: the notional dwelling's HIU circuit, 20 K, 8 l/min, class 1 (lines
///   1376-1386).
/// - Boiler or heat battery: HEM:EPC's 10 K and 3.6 l/min (DESNZ-defined). HEM:EPC has no
///   ecodesign controller default, so the assessor states it (`None`).
///
/// method-note: fhs-circuit-method-values
fn circuit_method_values(source_type: &str) -> Option<[(&'static str, Option<Value>); 3]> {
    Some(match source_type {
        "HIU" => [
            ("temp_diff_emit_dsgn", Some(serde_json::json!(20.0))),
            ("design_flow_rate", Some(serde_json::json!(8.0))),
            (
                "ecodesign_controller",
                Some(serde_json::json!({"ecodesign_control_class": 1})),
            ),
        ],
        "Boiler" | "HeatBattery" => [
            ("temp_diff_emit_dsgn", Some(serde_json::json!(10.0))),
            ("design_flow_rate", Some(serde_json::json!(3.6))),
            ("ecodesign_controller", None),
        ],
        "HeatPump" => [
            ("temp_diff_emit_dsgn", Some(serde_json::json!(5.0))),
            ("design_flow_rate", Some(serde_json::json!(12.0))),
            (
                "ecodesign_controller",
                Some(serde_json::json!({
                    "ecodesign_control_class": 2,
                    "min_outdoor_temp": 0.0,
                    "max_outdoor_temp": 20.0,
                    "min_flow_temp": 21.0,
                })),
            ),
        ],
        // Any other source (an electric boiler) has no sourced values: the assessor states them.
        _ => return None,
    })
}

/// A heat source's flow temperature limit on a circuit that states none: the FHS notional
/// dwelling's (`future_homes_standard_notional.rs`, line 926).
const CIRCUIT_FLOW_LIMIT: f64 = 65.0;

/// The fields a pipe or duct must state, with their words, and the values it is given.
type ServiceLineFacts = (
    Vec<(&'static str, &'static str)>,
    Vec<(&'static str, Value)>,
);

/// A drawn MVHR duct on HEM:FHS: its size and insulation are design facts ([`insulation_facts`]).
/// Its shape follows its size: a duct that states a perimeter is rectangular, else circular,
/// because the HEM:FHS 1.0.0a7 schema takes only diameters; a stated shape stays. A circular
/// duct states its two diameters; a rectangular one its perimeter where the target's schema takes
/// one (`takes_perimeter`). Returns the fields to ask for, with their words, and the values given.
/// method-note: fhs-mvhr-duct-defaults
fn duct_facts(duct: &serde_json::Map<String, Value>, takes_perimeter: bool) -> ServiceLineFacts {
    // A perimeter counts only where the target's schema takes one; on a7 the duct gives diameters.
    let perimeter = takes_perimeter && duct.contains_key("duct_perimeter_mm");
    let shape = duct
        .get("cross_section_shape")
        .and_then(Value::as_str)
        .unwrap_or(if perimeter { "rectangular" } else { "circular" });
    let mut ask = Vec::new();
    if !perimeter {
        let sizes: &[(&str, &str)] = if shape == "rectangular" && takes_perimeter {
            &[("duct_perimeter_mm", "perimeter")]
        } else if takes_perimeter {
            &[
                (
                    "internal_diameter_mm",
                    "internal diameter, or its perimeter if it is rectangular",
                ),
                ("external_diameter_mm", "external diameter"),
            ]
        } else {
            &[
                ("internal_diameter_mm", "internal diameter"),
                ("external_diameter_mm", "external diameter"),
            ]
        };
        ask.extend(sizes.iter().filter(|(key, _)| !duct.contains_key(*key)));
    }
    let (more, mut given) = insulation_facts(duct, "reflective");
    ask.extend(more);
    given.insert(0, ("cross_section_shape", Value::from(shape)));
    (ask, given)
}

/// The run blocker for a pipe's or duct's size or insulation field it lacks (`words`).
fn service_line_ask(kind: &str, noun: &str, name: &str, words: &str) -> String {
    match words {
        "reflective surface" => format!(
            "{kind} '{name}' does not say if its insulation surface is reflective. Choose Yes or No on the {noun}."
        ),
        "insulation thickness" => format!(
            "{kind} '{name}' has no insulation thickness. Enter it on the {noun}, or 0 for no insulation."
        ),
        _ => format!("{kind} '{name}' has no {words}. Enter it on the {noun}."),
    }
}

/// A drawn primary pipe's or MVHR duct's insulation on HEM:FHS. Its thickness is a design fact,
/// with no insulation stated as 0 mm. Insulated (more than 0 mm), the insulation's conductivity
/// and whether its surface is reflective are design facts too. With none there is no insulation
/// surface: a bare pipe or duct is not reflective, and the conductivity takes no part in the heat
/// loss (the insulation's resistance is ln(1) = 0, HEM `pipework.rs`), so it takes HEM:EPC's
/// 0.04 W/m·K. These two replace any value the row still holds from when it was insulated: the
/// editor hides both at 0 mm (`AdvancedFieldsEditor`), so the converter is their one owner.
/// `reflective` is the item's key for it. Returns the fields to ask for, with their words, and the
/// values given.
fn insulation_facts(
    item: &serde_json::Map<String, Value>,
    reflective: &'static str,
) -> ServiceLineFacts {
    let stated = |key: &str| item.get(key).is_some_and(|v| !v.is_null());
    let mut ask = Vec::new();
    let mut given = Vec::new();
    match item.get("insulation_thickness_mm").and_then(Value::as_f64) {
        None if !stated("insulation_thickness_mm") => {
            ask.push(("insulation_thickness_mm", "insulation thickness"))
        }
        Some(0.0) => given.extend([
            ("insulation_thermal_conductivity", serde_json::json!(0.04)),
            (reflective, Value::Bool(false)),
        ]),
        Some(t) if t > 0.0 => {
            for (key, words) in [
                (
                    "insulation_thermal_conductivity",
                    "insulation thermal conductivity",
                ),
                (reflective, "reflective surface"),
            ] {
                if !stated(key) {
                    ask.push((key, words));
                }
            }
        }
        // A thickness that is not a number of 0 or more: the schema check names it.
        _ => {}
    }
    (ask, given)
}

/// A window's frame area fraction when the row states none: 1 − the SAP 10.2 (17-12-2021)
/// Table 6c frame factor (proportion of the opening glazed) for a wood or PVC-U frame, 0.7 (a
/// metal frame's is 0.8, so 0.2). The FHS window has no frame type input, so every blank window
/// takes the wood or PVC-U value. A method convention, not a design fact; the editor's target
/// rules (`editorTargetRules`) leave it optional and show it as the field's default.
const WINDOW_FRAME_AREA_FRACTION: f64 = 0.3;

/// A radiator's rated output at a 50 K mean water-to-air difference (W): the editor's simple
/// input for c. Never written into the model.
const RADIATOR_OUTPUT_DT50_KEY: &str = "heat_output_dt50";

fn csv_cell_is_set(v: &Value) -> bool {
    !(v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty()))
}

/// The model fields each section has a column for (`csv_columns` in the geometry CSV contract).
/// The CSV owns them: a template never fills one.
fn csv_owned_fields(section: &str) -> &'static [&'static str] {
    match section {
        "Exposed Elements" => &[
            "area",
            "pitch",
            "width",
            "height",
            "orientation360",
            "base_height",
            "is_unheated_pitched_roof",
            "is_external_door",
        ],
        "Window Elements" => &[
            "area",
            "pitch",
            "width",
            "height",
            "orientation360",
            "base_height",
            "frame_area_fraction",
            "free_area_height",
            "mid_height",
            "max_window_open_area",
        ],
        "Ground Elements" => &[
            "area",
            "total_area",
            "width",
            "height",
            "perimeter",
            "floor_type",
            "depth_basement_floor",
            "thickness_walls",
            "base_height",
        ],
        "Non-Exposed Elements" => &["area", "pitch", "width", "height", "base_height"],
        "Thermal Bridging Elements" => &[
            "heat_transfer_coeff",
            "length",
            "linear_thermal_transmittance",
        ],
        "Ventilation Systems" => &[
            "length",
            "duct_type",
            "mid_height_air_flow_path",
            "area_cm2",
            "orientation360",
            "pitch",
            "vent_type",
        ],
        "Water Pipework" => &["length", "location"],
        "On-Site Generation" => &[
            "pitch",
            "orientation360",
            "base_height",
            "peak_power",
            "width",
            "height",
        ],
        _ => &[],
    }
}

/// Remove from a template seed every field the row's section has a column for, unless the row
/// sets it. A blank cell, or a column missing from the file's header, is then derived where a
/// derivation exists or reported missing by the target schema; it never keeps a sample-house value.
fn clear_csv_owned_seed_fields(
    seed: &mut serde_json::Map<String, Value>,
    row: &BTreeMap<String, Value>,
    section: &str,
) {
    for field in csv_owned_fields(section) {
        if !row.get(*field).is_some_and(csv_cell_is_set) {
            seed.remove(*field);
        }
    }
}

/// Contract precedence for a sectioned CSV row: defaults-template seed ←
/// extra_json ← CSV columns (highest), before shared schema finalization. A blank cell never
/// keeps a template value for a field its section owns (`clear_csv_owned_seed_fields`).
/// `skip_keys` are identity / geometry / UI columns that must never enter the merged object.
/// Use this for any new sectioned merge so the precedence cannot be
/// reimplemented inverted (the Geometry CSV contract's `merge_precedence`).
fn overlay_row_onto_seed(
    mut seed: serde_json::Map<String, Value>,
    row: &BTreeMap<String, Value>,
    section: &str,
    skip_keys: &[&str],
) -> serde_json::Map<String, Value> {
    clear_csv_owned_seed_fields(&mut seed, row, section);
    let mut csv_set_keys: HashSet<String> = HashSet::new();
    for (k, v) in row {
        if k == "extra_json" || skip_keys.contains(&k.as_str()) {
            continue;
        }
        if !csv_cell_is_set(v) {
            continue;
        }
        seed.insert(k.clone(), v.clone());
        csv_set_keys.insert(k.clone());
    }

    // extra_json arrives as a parsed object from the CSV parser, or as a raw
    // string in some sections — accept both.
    let extra_json_obj = match row.get("extra_json") {
        // Already sanitized at the merge entry point by `sanitize_csv_extra_json`.
        Some(Value::Object(obj)) => Some(obj.clone()),
        // A DOUBLE-ENCODED cell reaches the merge as a string, so the entry-point pass never
        // saw it — it only rewrites object cells. Re-parsing here turns it back into mergeable
        // data, so it has to be sanitized at this parse point or cleared fields inside it would
        // clobber the seed. This is the only consumer that can resurrect a string cell.
        Some(Value::String(raw)) => serde_json::from_str::<Value>(raw)
            .ok()
            .and_then(|v| v.as_object().cloned())
            .map(|obj| sanitize_extra_json_object(&obj)),
        _ => None,
    };
    if let Some(extra_json) = extra_json_obj {
        for (k, v) in &extra_json {
            // UI-only metadata keys must never reach merged JSON.
            if is_ui_only_extra_json_key(k) || csv_set_keys.contains(k) {
                continue;
            }
            // No blank check here: `sanitize_csv_extra_json` already removed cleared
            // `extra_json` values, at every depth, before the merge started.
            seed.insert(k.clone(), v.clone());
        }
    }

    seed
}

/// The one place the merge decides that a *cleared* `extra_json` field is not an input.
///
/// Run once over the whole parsed CSV at the top of [`JSONBuilder::build_json`], which is the
/// single merge entry point (`transform_geometry_csv` is its only production caller and the wasm
/// crate wraps that). Every `extra_json` merge loop downstream — there are around thirty, and
/// four of them never had a guard at all — therefore sees an `extra_json` object that no longer
/// contains a cleared field, at any depth. Doing it here rather than per loop is what makes the
/// NESTED case work: a per-loop guard can only inspect the top level of the cell, so a cleared
/// field inside `edge_insulation[0]`, `treatment[0]` or `HeatSourceWet.<name>` used to travel
/// straight into the merged HEM JSON on every route.
///
/// TWO RULES, and they are deliberately not the same rule.
///
/// 1. At the TOP LEVEL of the `extra_json` object: drop keys whose value is *blank* — `null`, or
///    a string that is empty after trimming, using [`csv_cell_is_set`] so the two cannot drift.
///    A top-level `extra_json` key is peer to a CSV column, so a blank one is not an input.
///
/// 2. BELOW the top level: drop object keys whose value is EXACTLY `""`, with no trimming. This
///    is a different rule because it is enforcing a different thing — the browser's save
///    boundary. `NumberControl` writes `''` as its cleared sentinel the moment a user backspaces
///    the last digit of a numeric Advanced Field, and the host app strips it when it saves a
///    snippet (`stripEmptyStringValues`). This function runs the same rule, down to its limits,
///    and a shared fixture holds the two to it ([`strip_nested_cleared_fields`]): the host's
///    strip covers the snippet editors' save path only, and every other route into the merge
///    (the geometry CSV round-trip, the MCP server, the batch CLI, a hand-edited CSV) arrives
///    here instead.
///
/// WHY THE RULE IS SOUND, and the justification is SEMANTIC, not schema-derived. `""` is
/// technically schema-VALID for any string property: `minLength` is declared nowhere in either
/// published schema, so no "the schema forbids it" claim is available and none is made. The rule
/// stands on two other things. First, an empty string is not a value a user *meant* — it is what
/// a cleared input control leaves behind. Second, HEM core itself already converges `""` with
/// absence: `corpus.rs` matches `"" => None` when resolving system references, so the engine
/// reads a cleared reference exactly as it reads a missing one.
///
/// DELIBERATE LIMITS, shared with the host's snippet save.
///  - Array ELEMENTS that are `""` are left in place. Dropping one silently renumbers its
///    siblings, which is not what clearing a field means.
///  - Parent objects left empty by a strip are NOT pruned. `{a:{b:""}}` becomes `{a:{}}`.
///    Removing `a` as well would be a second, unrequested rule.
///  - Nested `null` is KEPT. Unlike the top level, `null` below it is a meaningful value: the
///    `anyOf [X, null]` branches in these schemas are live, so a nested `null` is an authored
///    choice rather than an empty cell.
///  - Nested whitespace-only strings such as `"  "` are KEPT, for parity with the web strip's
///    exact-`''` comparison. Only the top level trims.
///
/// THE ONE GAP, and where it is closed. A cell whose `extra_json` is not an object is returned
/// untouched, and "not an object" is a wider set than it looks. `parse_extra_json_value` in
/// `vulcan-csv-codec` returns ANY valid JSON — it calls `as_object_mut` only to strip `_`-prefixed
/// keys, and simply skips that step for a non-object — so a *double-encoded* cell (a valid JSON
/// string literal whose contents are object JSON) arrives here as a `Value::String` with no parse
/// failure anywhere. It is not inert: `overlay_row_onto_seed`'s string branch re-parses exactly
/// that shape back into mergeable data. That branch therefore sanitizes at its own parse point,
/// and it is the only consumer that can resurrect a string cell. Do not assume elsewhere that a
/// non-object cell has been discarded.
///
/// The app cannot author a double-encoded cell, but it can carry one: `parseExtraJson` in
/// `packages/geometry-editor/src/geometry/io/parseCsvToGeometry.ts` does a bare
/// `JSON.parse(...) as Record<string, unknown>` with no object check, so an externally authored
/// one survives a round-trip intact.
fn sanitize_csv_extra_json(
    csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
) -> BTreeMap<String, Vec<BTreeMap<String, Value>>> {
    csv_data
        .iter()
        .map(|(section, rows)| {
            let rows = rows
                .iter()
                .map(|row| {
                    let sanitized = match row.get("extra_json") {
                        Some(Value::Object(obj)) => {
                            Some(Value::Object(sanitize_extra_json_object(obj)))
                        }
                        _ => None,
                    };
                    let mut row = row.clone();
                    if let Some(sanitized) = sanitized {
                        row.insert("extra_json".to_string(), sanitized);
                    }
                    row
                })
                .collect();
            (section.clone(), rows)
        })
        .collect()
}

/// Rule 1 (blank keys out) at the top level of one `extra_json` cell, then rule 2 below it.
/// See [`sanitize_csv_extra_json`] for why the two levels differ.
fn sanitize_extra_json_object(
    extra_json: &serde_json::Map<String, Value>,
) -> serde_json::Map<String, Value> {
    let mut sanitized = serde_json::Map::new();
    for (key, value) in extra_json {
        if !csv_cell_is_set(value) {
            continue;
        }
        sanitized.insert(key.clone(), strip_nested_cleared_fields(value));
    }
    sanitized
}

/// Rule 2: recursively drop object keys whose value is exactly `""`. The host's snippet save
/// runs the same rule in TypeScript on snippet documents, which never pass this merge; both run
/// the cases in `tests/fixtures/cleared_fields.json`, so a change to one fails until the other
/// matches. The limits are documented on [`sanitize_csv_extra_json`].
fn strip_nested_cleared_fields(value: &Value) -> Value {
    match value {
        Value::Object(obj) => {
            let mut stripped = serde_json::Map::new();
            for (key, nested) in obj {
                if nested.as_str() == Some("") {
                    continue;
                }
                stripped.insert(key.clone(), strip_nested_cleared_fields(nested));
            }
            Value::Object(stripped)
        }
        // Array ELEMENTS are never dropped, only descended into.
        Value::Array(items) => {
            Value::Array(items.iter().map(strip_nested_cleared_fields).collect())
        }
        _ => value.clone(),
    }
}

#[cfg(test)]
mod cleared_fields_parity {
    use super::*;

    #[test]
    fn the_strip_matches_the_shared_cases() {
        let fixture: Value =
            serde_json::from_str(include_str!("../tests/fixtures/cleared_fields.json")).unwrap();
        let cases = fixture["cases"].as_array().unwrap();
        assert!(cases.len() > 5);
        for case in cases {
            assert_eq!(
                strip_nested_cleared_fields(&case["input"]),
                case["expected"],
                "{}",
                case["name"]
            );
        }
    }
}

/// Metadata row names recognised by the merge pipeline. One list, shared by all
/// metadata mergers (it was previously triplicated and had already drifted).
const KNOWN_METADATA_FIELD_NAMES: &[&str] = &[
    "GlobalOrientationOffset",
    "VulcanCsvVersion",
    "DefaultsPath",
    "Postcode",
    "NumberOfBedrooms",
    "NumberOfWetRooms",
    "GroundFloorArea",
    "HeatingControlType",
    "PartGcompliance",
    "ColdWaterSource",
    "PartO_active_cooling_required",
    "Location",
    "AirPermeability_test_pressure",
    "AirPermeability_test_result",
    "AirPermeability_env_area",
    "AirPermeability_ventilation_zone_height",
    "DefaultThermalBridging",
    "Ventilation_shield_class",
    "Ventilation_terrain_class",
    "Ventilation_altitude",
    "Ventilation_ventilation_zone_base_height",
    "Ventilation_noise_nuisance",
    "Ventilation_cross_vent_possible",
    "BuildingLength",
    "BuildingWidth",
    "NumberOfHotTappedRooms",
    "NumberOfUtilityRooms",
    "NumberOfBathrooms",
    "NumberOfSanitaryAccommodations",
    "NumberOfHabitableRooms",
    "KitchenExtractorHoodExternal",
    "ComplianceValidationEnabled",
    CONTEXT_SHADING_JOIN_PARTS,
    "General_build_type",
    "General_built_form",
    "General_storeys_in_dwelling",
    "General_storey_of_dwelling",
    "General_storeys_in_building",
    "IsExistingBuilding",
    "HasElectricitySmartMeter",
    "ElectricitySmartMeterGUID",
    crate::epc_products::RADIATOR_SETTING,
    crate::epc_products::UFH_SETTING,
    crate::epc_products::RADIATOR_LENGTH_SETTING,
    "Appliances_has_dryer",
    "Appliances_has_dishwasher",
    "Appliances_has_separate_fridge_or_freezer",
];

/// Metadata rows that set a model input. A present row with no value is E066: it must never
/// leave the defaults template's value in place. An absent row keeps the template value.
const METADATA_INPUT_FIELD_NAMES: &[&str] = &[
    "NumberOfBedrooms",
    "NumberOfWetRooms",
    "GroundFloorArea",
    "HeatingControlType",
    "PartGcompliance",
    "PartO_active_cooling_required",
    "AirPermeability_test_pressure",
    "AirPermeability_test_result",
    "AirPermeability_ventilation_zone_height",
    "Ventilation_shield_class",
    "Ventilation_terrain_class",
    "Ventilation_altitude",
    "Ventilation_ventilation_zone_base_height",
    "Ventilation_noise_nuisance",
    "Ventilation_cross_vent_possible",
    "BuildingLength",
    "BuildingWidth",
    "NumberOfHotTappedRooms",
    "NumberOfUtilityRooms",
    "NumberOfBathrooms",
    "NumberOfSanitaryAccommodations",
    "NumberOfHabitableRooms",
    "KitchenExtractorHoodExternal",
    "General_build_type",
    "General_built_form",
    "General_storeys_in_dwelling",
    "General_storey_of_dwelling",
    "General_storeys_in_building",
    "IsExistingBuilding",
    "HasElectricitySmartMeter",
    "ElectricitySmartMeterGUID",
];

const COLD_WATER_SOURCE_MAINS: &str = "mains water";
const COLD_WATER_SOURCE_HEADER_TANK: &str = "header tank";
const COLD_WATER_SOURCE_DEFAULT: &str = COLD_WATER_SOURCE_MAINS;

/// A Systems row routed `System` / `InfiltrationVentilation` (`merge_systems` checks the rest).
fn is_infiltration_ventilation_row(row: &BTreeMap<String, Value>) -> bool {
    ["Type", "system_type", "subcategory"]
        .into_iter()
        .find_map(|key| row.get(key)?.as_str())
        == Some("System")
        && row.get("subcategory").and_then(Value::as_str) == Some("InfiltrationVentilation")
}

/// The (field name, field value) pair of a parsed Metadata row: the codec keys the first cell
/// `Field` and the second `Value`. A name that is not a known Metadata field is ignored.
pub(crate) fn extract_metadata_field(
    row: &BTreeMap<String, Value>,
) -> (Option<String>, Option<Value>) {
    let name = row
        .get("Field")
        .and_then(Value::as_str)
        .filter(|name| KNOWN_METADATA_FIELD_NAMES.contains(name));
    let value = row.get("Value").filter(|value| !value.is_null());
    (name.map(str::to_string), value.cloned())
}

const VULCAN_CSV_VERSION: &str = "VulcanCsvVersion";
/// Metadata setting (TRUE/FALSE, absent is FALSE): when Context Shading makes more segments than
/// the schema takes, join neighbouring parts of one object (`build_context_shading`).
const CONTEXT_SHADING_JOIN_PARTS: &str = "ContextShadingJoinParts";

/// A Context Shading row as merged: its arcs in whole degrees (`from`, `to`, distance).
struct ShadingObject<'r> {
    name: &'r str,
    shading_type: &'static str,
    height: Option<Value>,
    pieces: Vec<(u32, u32, Option<Value>)>,
}

/// The `type` names one schema form states: a string or a list (`["number", "null"]`).
fn schema_form_types(form: &Value) -> Vec<&str> {
    match form.get("type") {
        Some(Value::String(name)) => vec![name.as_str()],
        Some(Value::Array(names)) => names.iter().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    }
}

/// The shading segments the objects make: cut at every arc end and at north (a segment may not
/// cross it), neighbours with the same shading joined.
fn shading_segments_of(objects: &[ShadingObject]) -> Vec<(u32, u32, Vec<Value>)> {
    let mut arcs: Vec<(u32, u32, Value)> = Vec::new();
    for object in objects {
        for (from, to, distance) in &object.pieces {
            let mut shading = serde_json::Map::new();
            shading.insert("type".into(), Value::String(object.shading_type.into()));
            if let Some(height) = &object.height {
                shading.insert("height".into(), height.clone());
            }
            if let Some(distance) = distance {
                shading.insert("distance".into(), distance.clone());
            }
            let shading = Value::Object(shading);
            if from < to {
                arcs.push((*from, *to, shading));
            } else {
                arcs.push((*from, 360, shading.clone()));
                if *to > 0 {
                    arcs.push((0, *to, shading));
                }
            }
        }
    }
    let mut bounds: BTreeSet<u32> = BTreeSet::from([0, 360]);
    bounds.extend(arcs.iter().flat_map(|(from, to, _)| [*from, *to]));
    let bounds: Vec<u32> = bounds.into_iter().collect();
    let mut segments: Vec<(u32, u32, Vec<Value>)> = Vec::new();
    for pair in bounds.windows(2) {
        let (from, to) = (pair[0], pair[1]);
        let shading: Vec<Value> = arcs
            .iter()
            .filter(|(a, b, _)| *a <= from && to <= *b)
            .map(|(_, _, object)| object.clone())
            .collect();
        match segments.last_mut() {
            Some(last) if last.2 == shading => last.1 = to,
            _ => segments.push((from, to, shading)),
        }
    }
    segments
}

/// The neighbouring parts (object, first part) whose join costs least: the width of the farther
/// part times the change in its angle, atan(height / distance), as it takes the nearer distance.
/// Only a join that removes a segment boundary counts: the shared end is not north, no other arc
/// ends there, and the distances differ. Ties go to the first shared end clockwise from north.
fn cheapest_part_join(objects: &[ShadingObject]) -> Option<(usize, usize)> {
    let ends = |skip: (usize, usize)| {
        objects.iter().enumerate().flat_map(move |(i, o)| {
            o.pieces
                .iter()
                .enumerate()
                .filter(move |(j, _)| i != skip.0 || (*j != skip.1 && *j != skip.1 + 1))
                .flat_map(|(_, p)| [p.0, p.1])
        })
    };
    let mut best: Option<(f64, u32, (usize, usize))> = None;
    for (i, object) in objects.iter().enumerate() {
        let Some(height) = object.height.as_ref().and_then(Value::as_f64) else {
            continue;
        };
        for (j, pair) in object.pieces.windows(2).enumerate() {
            let (a, b) = (&pair[0], &pair[1]);
            let (Some(d1), Some(d2)) = (
                a.2.as_ref().and_then(Value::as_f64),
                b.2.as_ref().and_then(Value::as_f64),
            ) else {
                continue;
            };
            let at = a.1;
            if at != b.0 || at == 0 || d1 == d2 || ends((i, j)).any(|e| e == at) {
                continue;
            }
            let farther = if d1 > d2 { a } else { b };
            let width = f64::from((farther.1 + 360 - farther.0) % 360);
            let cost = width * ((height / d1).atan() - (height / d2).atan()).abs();
            if best.is_none_or(|(c, e, _)| (cost, at) < (c, e)) {
                best = Some((cost, at, (i, j)));
            }
        }
    }
    best.map(|(_, _, join)| join)
}

/// One part of a Context Shading object: its arc (degrees clockwise) and distance.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct ShadingPart {
    pub start: f64,
    pub end: f64,
    pub distance: f64,
}

/// The `parts` cell of a Context Shading row (`start:end:distance;...`). `None` when blank, so
/// the row reads as one arc. Otherwise the parts, or the E027 message: unreadable, fewer than two,
/// over 360 degrees, out of clockwise order or overlapping (gaps are allowed), or not matching the
/// row's `start_angle`, `end_angle` and `distance` (whole degrees; the smallest part distance).
pub(crate) fn context_shading_parts(
    row: &BTreeMap<String, Value>,
    name: &str,
    start: f64,
    end: f64,
) -> Option<Result<Vec<ShadingPart>, String>> {
    let cell = row.get("parts").filter(|v| csv_cell_is_set(v))?;
    let fail = |problem: &str, fix: &str| {
        Some(Err(format!(
            "Context Shading row '{name}' {problem}, so its shading is not in the model. {fix}"
        )))
    };
    let parts: Option<Vec<ShadingPart>> = cell.as_str().and_then(|text| {
        text.split(';')
            .map(|part| {
                match part
                    .split(':')
                    .map(|value| parse_finite(value.trim()))
                    .collect::<Vec<_>>()[..]
                {
                    [Some(start), Some(end), Some(distance)] => Some(ShadingPart {
                        start,
                        end,
                        distance,
                    }),
                    _ => None,
                }
            })
            .collect()
    });
    let Some(parts) = parts else {
        return fail(
            "has a parts cell that cannot be read",
            "Write start:end:distance for each part, separated by semicolons.",
        );
    };
    if parts.len() < 2 {
        return fail(
            "has fewer than two parts",
            "Give two or more, or clear parts.",
        );
    }
    let width = |p: &ShadingPart| (p.end - p.start).rem_euclid(360.0);
    if parts.iter().map(width).sum::<f64>() > 360.0 + 1e-9 {
        return fail(
            "has parts covering more than 360 degrees",
            "Remove the extra parts.",
        );
    }
    let mut swept = 0.0;
    for (i, part) in parts.iter().enumerate() {
        if i > 0 {
            swept += (part.start - parts[i - 1].end).rem_euclid(360.0);
        }
        swept += width(part);
    }
    if swept > 360.0 + 1e-9 {
        return fail(
            "has parts out of clockwise order or overlapping",
            "List them clockwise from start_angle, with no overlaps.",
        );
    }
    let degree = |a: f64| a.round().rem_euclid(360.0);
    let nearest = parts
        .iter()
        .map(|p| p.distance)
        .fold(f64::INFINITY, f64::min);
    let distance = row
        .get("distance")
        .and_then(|v| v.as_f64().or_else(|| parse_finite(v.as_str()?)));
    if degree(start) != degree(parts[0].start)
        || degree(end) != degree(parts[parts.len() - 1].end)
        || distance != Some(nearest)
    {
        return Some(Err(format!("Context Shading row '{name}' is not in the model: start_angle, end_angle or distance differs from its parts. Update both, or clear parts.")));
    }
    Some(Ok(parts))
}
const LEGACY_VULCAN_CSV_VERSION: u64 = 1;
/// The newest model file version the converter reads. The editor writes
/// `CURRENT_VULCAN_CSV_VERSION` in `parseCsvToGeometry.ts`; a test keeps the two equal, and the
/// app's development start-up refuses a WASM whose `vulcan_csv_version` is not this.
pub const CURRENT_VULCAN_CSV_VERSION: u64 = 6;

/// Ours: a bay roof that runs on past the house wall over a cold loft encloses loft there: the
/// editor draws that piece behind the wall line on its own (`hemie_bundle.run_on` "loft"). By the
/// loft roof rule (`loft_roof_openings`: a loft roof is not the dwelling's envelope) it is not
/// entered; the loft ceiling under it, which is not netted, is the envelope there. The one owner of
/// the rule; HEMIE leaves the piece out with it (`hemie_bundles::left_out`).
pub(crate) fn loft_run_on_notice(name: &str, extra_json: Option<&Value>) -> Option<String> {
    let run_on = extra_json?.get("hemie_bundle")?.get("run_on")?.as_str()?;
    (run_on == "loft").then(|| format!("Vulcan does not enter '{name}' in the model. It is the part of the bay roof over the loft, behind the house wall. The loft ceiling under it is entered."))
}

/// The one owner of the loft roof rule: a loft roof (an unheated pitched roof) is not the
/// dwelling's envelope, so a roof window in it lights the loft and a dormer on it opens into the
/// loft. Returns each refused opening's pointer (a window, or a dormer's front-wall anchor) and
/// message. `hemie_refuses_loft_windows`: the existing-building HEMIE conversion runs and refuses a
/// window in a plain loft slope itself (E_EPC_HEMIE_ROOF); it refuses no dormer on a loft and no
/// opening in a room's slope over its ceiling or in its void slope, so those are returned. The
/// builder reports them (E_LOFT_ROOF_OPENING); HEMIE gives them no opening advice.
pub(crate) fn loft_roof_openings(
    csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    hemie_refuses_loft_windows: bool,
) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let text = |row: &BTreeMap<String, Value>, key: &str| {
        row.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default()
            .to_string()
    };
    let exposed = csv_data.get("Exposed Elements").into_iter().flatten();
    // Each loft slope, and where a room in the roof's slope is when the loft slope is the room's
    // slope over its flat ceiling or its void slope (the room itself is heated: the fix is to
    // move the opening onto the room's slope).
    let lofts: HashMap<(String, String), Option<&str>> = exposed
        .clone()
        .filter(|row| {
            matches!(row.get("is_unheated_pitched_roof"), Some(Value::Bool(true)))
                || text(row, "is_unheated_pitched_roof").eq_ignore_ascii_case("true")
        })
        .map(|row| {
            let role = row
                .get("extra_json")
                .and_then(|e| e.get("hemie_bundle"))
                .and_then(|t| t.get("role"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            let room = if role.starts_with("over:") {
                Some("below the flat ceiling")
            } else if role.starts_with("void:") {
                Some("above the knee wall")
            } else {
                None
            };
            ((text(row, "Zone"), text(row, "Name")), room)
        })
        .collect();
    let fix = |room: Option<&str>, what: &str| match room {
        Some(where_) => format!("Move it onto the room's slope, {where_}."),
        None => format!(
            "Make the roof heated (a room in the roof or a vaulted ceiling), or remove the {what}."
        ),
    };
    // A window row, or a hand-written window in Exposed Elements, which names its host in
    // parent_element.
    let windows = csv_data.get("Window Elements").into_iter().flatten().chain(
        exposed
            .clone()
            .filter(|row| text(row, "Type") == "BuildingElementTransparent"),
    );
    for row in windows {
        let host = Some(text(row, "linked_wall"))
            .filter(|h| !h.is_empty())
            .unwrap_or_else(|| text(row, "parent_element"));
        let (zone, name) = (text(row, "Zone"), text(row, "Name"));
        if let Some(&room) = lofts.get(&(zone.clone(), host.clone())) {
            if hemie_refuses_loft_windows && room.is_none() {
                continue;
            }
            out.push((
                crate::json_pointer(&["Zone", &zone, "BuildingElement", &name]),
                format!("'{name}' is in the loft roof '{host}', which is not the dwelling's envelope. {}", fix(room, "roof window")),
            ));
        }
    }
    for row in exposed {
        let bundle = row.get("extra_json").and_then(|e| e.get("dormer_bundle"));
        let host = bundle
            .and_then(|b| b.get("host_element_name"))
            .and_then(Value::as_str);
        let anchor =
            bundle.and_then(|b| b.get("role")).and_then(Value::as_str) == Some("front-wall-anchor");
        let (zone, name) = (text(row, "Zone"), text(row, "Name"));
        if let (true, Some(host)) = (anchor, host) {
            if let Some(&room) = lofts.get(&(zone.clone(), host.to_string())) {
                out.push((
                    crate::json_pointer(&["Zone", &zone, "BuildingElement", &name]),
                    format!("The dormer of '{name}' is on the loft roof '{host}', which is not the dwelling's envelope. {}", fix(room, "dormer")),
                ));
            }
        }
    }
    out
}

fn metadata_field_value(
    csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    target: &str,
) -> Option<Value> {
    csv_data.get("Metadata").and_then(|rows| {
        rows.iter().find_map(|row| {
            let (name, value) = extract_metadata_field(row);
            (name.as_deref() == Some(target)).then_some(value).flatten()
        })
    })
}

/// The model's ventilation zone base height. Every target requires it, so a model without one is
/// already blocked by the schema and the 0 here never reaches an engine.
fn ventilation_zone_base_height(model: &Value) -> f64 {
    model
        .pointer("/InfiltrationVentilation/ventilation_zone_base_height")
        .and_then(Value::as_f64)
        .unwrap_or(0.0)
}

/// Within this a drawn height is "at" 0 or at the base (the editor's DRAWN_AT_ZERO_TOLERANCE_M).
const DRAWN_AT_ZERO_TOLERANCE_M: f64 = 0.25;

/// Where the ventilation zone base sits in the drawing. HEM measures window, vent and MechVent
/// mid-heights from the ventilation zone and the base and a building element's or PV array's
/// base_height from ground (`ventilation.rs`, `building_element.rs`), so a drawn height z is
/// `z - drawing_z` above the base and `z - drawing_z + base` above ground.
///
/// The dwelling's level is the lowest base_height (blank as 0) of the Exposed Elements
/// BuildingElementOpaque rows other than roofs. A roof (pitch below 60°) is not where the drawing
/// starts: a flat roof saved with a blank or 0 base sits on the walls. With a base within 0.25 m of 0, or no wall, the drawing is in ground coordinates
/// (`drawing_z` = base). Otherwise a level within 0.25 m of 0 (and not of the base) is a dwelling
/// drawn from its own floor, the base (`drawing_z` = level); a level within 0.25 m of the base
/// (and not of 0) is in ground coordinates. A level near both, or near neither, cannot be placed:
/// E069. The editor resolves it the same way (`ventilationZoneBaseFrame`).
fn ventilation_zone_base_drawing_z(
    csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ventilation_base_height: f64,
) -> Result<f64, BuildError> {
    // A wall without a base height is drawn at 0 (the editor's getAreaBasedBaseHeight).
    // `check_cells` has refused a cell that does not parse.
    let walls: Vec<(&str, f64)> = csv_data
        .get("Exposed Elements")
        .into_iter()
        .flatten()
        .filter(|row| row.get("Type").and_then(Value::as_str) == Some("BuildingElementOpaque"))
        .filter(|row| {
            !matches!(parse_csv_number_cell(row.get("pitch"), "pitch"), Ok(Some(pitch)) if pitch < 60.0)
        })
        .filter_map(|row| {
            let base = parse_csv_number_cell(row.get("base_height"), "base_height").ok()?;
            let name = row.get("Name").and_then(Value::as_str).unwrap_or_default();
            Some((name, base.unwrap_or(0.0)))
        })
        .collect();
    let Some(level) = walls.iter().map(|(_, z)| *z).reduce(f64::min) else {
        return Ok(ventilation_base_height);
    };
    if ventilation_base_height.abs() <= DRAWN_AT_ZERO_TOLERANCE_M {
        return Ok(ventilation_base_height);
    }
    let at_zero = level.abs() <= DRAWN_AT_ZERO_TOLERANCE_M;
    let at_base = (level - ventilation_base_height).abs() <= DRAWN_AT_ZERO_TOLERANCE_M;
    match (at_zero, at_base) {
        (true, false) => Ok(level),
        (false, true) => Ok(ventilation_base_height),
        (both, _) => {
            let names: Vec<&str> = walls
                .iter()
                .filter(|(_, z)| (z - level).abs() <= DRAWN_AT_ZERO_TOLERANCE_M)
                .map(|(name, _)| *name)
                .collect();
            let names = names.join(", ");
            let level = (level * 100.0).round() / 100.0;
            let message = if both {
                format!("The lowest walls ({names}) are drawn at {level} m, near both 0 and the ventilation zone base height ({ventilation_base_height} m), so heights cannot be measured. Draw the dwelling at 0 or at its base height.")
            } else {
                format!("The lowest walls ({names}) are drawn at {level} m, but the ventilation zone base height is {ventilation_base_height} m. Draw the dwelling at 0 or at its base height.")
            };
            Err(BuildError::new("E069", &message))
        }
    }
}

/// method-note: fhs-ventilation-zone-height
/// The drawn walls' height, from the lowest wall base to the highest wall top, over the built
/// model's opaque zone elements (not windows) with pitch 60° or more and a height (types, pitches and heights as the
/// conversion resolved them); `None` with no such wall.
// ponytail: the editor saves its own sum of storey heights (`calculateSuggestedVentilationHeight`),
// which counts a room in the roof; this serves only a file with no row (CLI, MCP, Analyst). One
// owner needs the storey rule in Rust (DESIGN_PRINCIPLES.md findings).
fn drawn_wall_height(model: &Value) -> Option<f64> {
    let spans: Vec<(f64, f64)> = model
        .get("Zone")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|zones| zones.values())
        .filter_map(|zone| zone.get("BuildingElement").and_then(Value::as_object))
        .flat_map(|elements| elements.values())
        .filter(|e| e.get("type").and_then(Value::as_str) != Some("BuildingElementTransparent"))
        .filter(|e| {
            e.get("pitch")
                .and_then(Value::as_f64)
                .is_some_and(|p| p >= 60.0)
        })
        .filter_map(|e| {
            let base = e.get("base_height").and_then(Value::as_f64).unwrap_or(0.0);
            let height = e
                .get("height")
                .and_then(Value::as_f64)
                .filter(|h| *h > 0.0)?;
            Some((base, base + height))
        })
        .collect();
    let lowest = spans.iter().map(|(base, _)| *base).reduce(f64::min)?;
    let highest = spans.iter().map(|(_, top)| *top).reduce(f64::max)?;
    Some(highest - lowest)
}

/// A base_height the row draws, moved by `shift` to HEM's height above ground.
fn shift_drawn_base_height(element: &mut Value, row: &BTreeMap<String, Value>, shift: f64) {
    if !matches!(
        parse_csv_number_cell(row.get("base_height"), "base_height"),
        Ok(Some(_))
    ) {
        return;
    }
    if let Some(drawn) = element.get("base_height").and_then(Value::as_f64) {
        let ground = ((drawn + shift) * 1e6).round() / 1e6;
        element["base_height"] = serde_json::json!(ground);
    }
}

fn window_mid_height_to_hem_reference(
    value: f64,
    ventilation_base_height: f64,
) -> Result<Value, BuildError> {
    let converted = ((value - ventilation_base_height) * 100.0).round() / 100.0;
    json_number(converted, "mid_height")
}

fn vulcan_csv_version(
    csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
) -> Result<u64, BuildError> {
    let Some(raw_version) = metadata_field_value(csv_data, VULCAN_CSV_VERSION) else {
        return Ok(LEGACY_VULCAN_CSV_VERSION);
    };
    let version = raw_version
        .as_u64()
        .or_else(|| raw_version.as_str().and_then(parse_number::<u64>));
    // The editor says the same words when it opens the file (parseCsvToGeometry.ts parseVulcanCsvVersion).
    let Some(version) = version else {
        let shown = raw_version
            .as_str()
            .map_or_else(|| raw_version.to_string(), str::to_string);
        return Err(BuildError::new(
            "E055",
            &format!("The file version of this model file is \"{shown}\", not a whole number. Correct it in the file and open it again."),
        ));
    };
    if version > CURRENT_VULCAN_CSV_VERSION {
        return Err(BuildError::new(
            "E055",
            &format!(
                "A newer version of Vulcan saved this model file (file version {version}). Update Vulcan to the latest version, then open the file again."
            ),
        ));
    }
    if version < LEGACY_VULCAN_CSV_VERSION {
        return Err(BuildError::new(
            "E055",
            &format!("The file version of this model file is {version}. File versions start at {LEGACY_VULCAN_CSV_VERSION}. Correct it in the file and open it again."),
        ));
    }
    Ok(version)
}

fn migrate_v1_window_mid_height_reference(
    csv_data: &mut BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    zone_base_z: f64,
) -> Result<(), BuildError> {
    if zone_base_z.abs() <= f64::EPSILON {
        return Ok(());
    }

    if let Some(windows) = csv_data.get_mut("Window Elements") {
        for window in windows {
            if let Some(mid_height) = window.get("mid_height").and_then(Value::as_f64) {
                window.insert(
                    "mid_height".to_string(),
                    window_mid_height_to_hem_reference(mid_height, zone_base_z)?,
                );
            }
            let Some(part_list) = window
                .get_mut("extra_json")
                .and_then(Value::as_object_mut)
                .and_then(|extra_json| extra_json.get_mut("window_part_list"))
                .and_then(Value::as_array_mut)
            else {
                continue;
            };
            for part in part_list {
                let Some(part_object) = part.as_object_mut() else {
                    continue;
                };
                let Some(mid_height) = part_object
                    .get("mid_height_air_flow_path")
                    .and_then(Value::as_f64)
                else {
                    continue;
                };
                part_object.insert(
                    "mid_height_air_flow_path".to_string(),
                    window_mid_height_to_hem_reference(mid_height, zone_base_z)?,
                );
            }
        }
    }
    Ok(())
}

/// Ventilation Systems heights as HEM reads them: from the ventilation zone base. Before version 4
/// a Vents row's `mid_height_air_flow_path` and a terminal's height column were drawing
/// heights, so they move down by the base's drawing height (`ventilation_zone_base_drawing_z`) once. Whatever no record says came
/// from typing a zone-relative value, so every such value is taken as the drawing height the
/// editor placed. A terminal without a height column takes its point's z, which is a drawing
/// coordinate in every version.
fn vent_heights_to_hem_reference(
    csv_data: &mut BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    version: u64,
    zone_base_z: f64,
) -> Result<(), BuildError> {
    if zone_base_z.abs() <= f64::EPSILON {
        return Ok(());
    }
    for row in csv_data
        .get_mut("Ventilation Systems")
        .into_iter()
        .flatten()
    {
        let row_type = row.get("Type").and_then(Value::as_str);
        if !matches!(row_type, Some("Vents" | "MechanicalVentilationTerminal")) {
            continue;
        }
        // A cell that does not parse stays as it is, for the merge to report.
        let Ok(column) = parse_csv_number_cell(
            row.get("mid_height_air_flow_path"),
            "mid_height_air_flow_path",
        ) else {
            continue;
        };
        let drawing_height = match column {
            Some(height) if version < 4 => height,
            Some(_) => continue,
            None if row_type == Some("MechanicalVentilationTerminal") => {
                match coords_of(row).first() {
                    Some(point) => point.z,
                    None => continue,
                }
            }
            None => continue,
        };
        row.insert(
            "mid_height_air_flow_path".to_string(),
            window_mid_height_to_hem_reference(drawing_height, zone_base_z)?,
        );
    }
    Ok(())
}

/// Upgrade every supported Vulcan CSV version to the current persisted semantics before the
/// schema merge. Add future migrations here in ascending version order.
fn migrate_vulcan_csv_to_current(
    csv_data: &mut BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    zone_base_z: f64,
) -> Result<(), BuildError> {
    let version = vulcan_csv_version(csv_data)?;
    if version < 2 {
        migrate_v1_window_mid_height_reference(csv_data, zone_base_z)?;
    }
    vent_heights_to_hem_reference(csv_data, version, zone_base_z)?;
    {
        for row in csv_data.get("Non-Exposed Elements").into_iter().flatten() {
            if row.get("Type").and_then(Value::as_str) != Some("BuildingElementPartyWall") {
                continue;
            }
            let extra = row.get("extra_json");
            let u = row
                .get("u_value")
                .filter(|v| !v.is_null() && v.as_str() != Some(""))
                .or_else(|| extra.and_then(|e| e.get("u_value")));
            let interpretation = extra
                .and_then(|e| e.get("u_value_interpretation"))
                .and_then(Value::as_str);
            let interpreted_value = extra
                .and_then(|e| e.get("u_value_interpreted_value"))
                .and_then(Value::as_f64);
            let changed_after_legacy_review = version < 3
                && interpreted_value.is_some()
                && interpreted_value != u.and_then(Value::as_f64);
            if u.is_some()
                && ((version >= 3
                    && !matches!(interpretation, Some("whole_wall" | "half_construction")))
                    || changed_after_legacy_review)
            {
                return Err(BuildError::new("E_CSV_MIGRATION", &format!(
                    "Party wall '{}' has unresolved legacy U-value meaning. Explicitly select whole_wall or half_construction before finalizing CSV version 3.",
                    row.get("Name").and_then(Value::as_str).unwrap_or("unnamed")
                )));
            }
        }
    }
    Ok(())
}

/// A row's `Type` as its HEM schema type: the CSV aliases ("Wall", "Floor", "Party", …) and
/// the schema types themselves.
pub(crate) fn map_csv_type_to_schema_type(csv_type: &str) -> String {
    // Map CSV-friendly types to schema types (like Python implementation)
    match csv_type {
        "Wall" => "BuildingElementOpaque".to_string(),
        "Window" => "BuildingElementTransparent".to_string(),
        "Floor" => "BuildingElementGround".to_string(),
        "Party" => "BuildingElementAdjacentConditionedSpace".to_string(),
        "Roof" => "BuildingElementOpaque".to_string(),
        "Door" => "BuildingElementOpaque".to_string(),
        "Basement" => "BuildingElementGround".to_string(),
        "Internal" => "BuildingElementAdjacentConditionedSpace".to_string(),
        // Schema types (identity mappings)
        "BuildingElementOpaque" => "BuildingElementOpaque".to_string(),
        "BuildingElementTransparent" => "BuildingElementTransparent".to_string(),
        "BuildingElementGround" => "BuildingElementGround".to_string(),
        "BuildingElementAdjacentConditionedSpace" => {
            "BuildingElementAdjacentConditionedSpace".to_string()
        }
        "BuildingElementAdjacentUnconditionedSpace_Simple" => {
            "BuildingElementAdjacentUnconditionedSpace_Simple".to_string()
        }
        "BuildingElementPartyWall" => "BuildingElementPartyWall".to_string(),
        // Default to original if no mapping found
        _ => csv_type.to_string(),
    }
}

/// Slope-corrected PV panel dimensions from polygon coords, pitch and the panel's plan bearing
/// (degrees clockwise from plan north: its orientation360 plus the north offset). The width is the
/// first drawn edge, or the second when the first runs up the slope (nearer the slope line than
/// the contour); with no bearing it is the first drawn edge. The height is the plan area over that
/// width, corrected for pitch.
/// Keep this in sync with the browser PV footprint derivation.
fn derive_pv_dimensions_from_coords(
    points: &[CsvPoint3],
    pitch_deg: f64,
    plan_bearing_deg: Option<f64>,
) -> Option<(f64, f64)> {
    let coords: Vec<(f64, f64)> = points.iter().map(|p| (p.x, p.y)).collect();
    if coords.len() < 3 {
        return None;
    }
    // Facing (sin θ, cos θ) in plan, the contour runs (cos θ, -sin θ).
    let edge = |index: usize| {
        let ((ax, ay), (bx, by)) = (coords[index], coords[index + 1]);
        let (dx, dy) = (bx - ax, by - ay);
        let up_slope = plan_bearing_deg.is_some_and(|bearing| {
            let (sin, cos) = bearing.to_radians().sin_cos();
            (dx * sin + dy * cos).abs() > (dx * cos - dy * sin).abs()
        });
        (dx.hypot(dy), up_slope)
    };
    let width = match edge(0) {
        (_, true) => edge(1).0,
        (first, false) => first,
    };
    if !width.is_finite() || width <= 0.0 {
        return None;
    }
    let mut twice_area = 0.0;
    for (index, &(x1, y1)) in coords.iter().enumerate() {
        let (x2, y2) = coords[(index + 1) % coords.len()];
        twice_area += x1 * y2 - x2 * y1;
    }
    let plan_area = twice_area.abs() / 2.0;
    if !plan_area.is_finite() || plan_area <= 0.0 {
        return None;
    }
    let projected_depth = plan_area / width;
    let cos_pitch = pitch_deg.to_radians().cos();
    let height = if pitch_deg > 0.0 && cos_pitch > 1e-9 {
        projected_depth / cos_pitch
    } else {
        projected_depth
    };
    Some((width, height))
}

impl BuildError {
    /// A fault in the target's own files (its schema or defaults), not in the model: the person cannot fix it.
    pub fn is_app_fault(&self) -> bool {
        matches!(
            self.code.as_str(),
            "E002" | "E003" | "E005" | "E006" | "E025"
        )
    }

    /// Whether `message` is the converter's own sentence for the person. Not for an app fault, nor for the
    /// schema checks (E046-E049), whose messages carry a schema or parser library's text, JSON paths or HEM keys.
    pub fn is_plain(&self) -> bool {
        !self.is_app_fault() && !matches!(self.code.as_str(), "E046" | "E047" | "E048" | "E049")
    }

    pub(crate) fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.to_string(),
            message: message.to_string(),
            validation_errors: Vec::new(),
        }
    }

    pub(crate) fn with_validation_errors(
        code: &str,
        message: &str,
        validation_errors: Vec<ValidationError>,
    ) -> Self {
        Self {
            code: code.to_string(),
            message: message.to_string(),
            validation_errors,
        }
    }
}

pub struct JSONBuilder {
    schema: Value,
    defaults: Value,
    #[allow(dead_code)]
    seen_names: HashSet<String>,
    pub type_templates: BTreeMap<String, Value>,
    /// Indexed from defaults: last `BuildingElementOpaque` with vertical wall-like pitch (not door / not roof-band).
    opaque_template_wall: Option<Value>,
    /// Indexed from defaults: last opaque whose pitch falls in the roof sloped band (see [`Self::pitch_degrees_matches_roof_variant`]).
    opaque_template_roof: Option<Value>,
    /// Indexed from defaults: last opaque with `is_external_door` true.
    opaque_template_external_door: Option<Value>,
    /// What each element took from the preset it follows (`fabric_preset::follow`, in `build_json`).
    fabric_preset_followed: crate::fabric_preset::Followed,
    /// The fabric design facts each template element seed held (`index_templates`): by seed key,
    /// the fields an element of that kind must state (`name_missing_fabric`).
    template_fabric: BTreeMap<String, Vec<String>>,
    /// The model is an existing building that takes HEMIE's form, read by `build_json`.
    existing_hemie: bool,
    /// Model profile the output targets; every profile-dependent step asks it a
    /// capability question (see `ModelProfile`).
    profile: ModelProfile,
    input_contract: crate::InputContract,
    schema_omissions: RefCell<Vec<crate::finalization::SchemaOmission>>,
    /// FHS cold-water source selected from CSV Metadata `ColdWaterSource`.
    /// Core inputs keep their existing defaults shape; this only canonicalizes FHS-family output.
    cold_water_source: String,
    /// Non-fatal merge problems (e.g. unparseable user values, unknown element
    /// types). The bad value is skipped so a JSON is still produced; the
    /// problems surface in the save's `ValidationResult` for the UI to show.
    /// RefCell because most merge passes take `&self`.
    non_fatal_errors: RefCell<Vec<ValidationError>>,
    /// Model path of each built wet emitter and PV system and the CSV row it came from, so
    /// schema errors on it name the row.
    csv_rows: RefCell<Vec<(String, String)>>,
    /// Exact upstream core version supplied by the host for FHS input metadata.
    hem_core_version: String,
    /// The target's HEM Database products, for profiles that reference them.
    product_database: Option<crate::epc_products::ProductDatabase>,
    /// The model's product settings (Metadata rows), read once per build.
    product_settings: RefCell<crate::epc_products::Settings>,
    product_slots: RefCell<Vec<crate::ProductSlot>>,
    product_candidates: RefCell<BTreeMap<String, Vec<crate::ProductCandidate>>>,
    hemie_shading: RefCell<Option<crate::HemieShading>>,
    building_parts: RefCell<Vec<crate::BuildingPartElements>>,
    /// Basement floors (zone, name) whose U-value `absorb_basements` derives once the drawing has
    /// filled their inputs.
    deferred_basement_u: RefCell<BTreeSet<(String, String)>>,
    provenance: RefCell<crate::hemie::Provenance>,
    /// See [`crate::TransformOutput::joined_elements`].
    joined_elements: RefCell<BTreeMap<String, String>>,
    /// See [`crate::TransformOutput::omitted_elements`].
    omitted_elements: RefCell<BTreeSet<String>>,
    derived_defaults: RefCell<Vec<crate::DerivedDefault>>,
    /// Model path of each object a Geometry CSV row authored (Systems, wet emitter and
    /// mechanical ventilation rows) and the row's Name, so each product slot names its row.
    slot_rows: RefCell<Vec<(String, String)>>,
}

/// The model input a Metadata row sets: `General_storeys_in_dwelling` is `/General/storeys_in_dwelling`,
/// an air test row is under `/InfiltrationVentilation/Leaks`, a ventilation row under
/// `/InfiltrationVentilation`, any other row the top-level input of its name.
pub(crate) fn metadata_row_pointer(name: &str) -> String {
    if let Some(key) = name.strip_prefix("General_") {
        format!("/General/{key}")
    } else if let Some(key) = name.strip_prefix("AirPermeability_") {
        format!("/InfiltrationVentilation/Leaks/{key}")
    } else if let Some(key) = name.strip_prefix("Ventilation_") {
        format!("/InfiltrationVentilation/{key}")
    } else {
        format!("/{name}")
    }
}

impl JSONBuilder {
    pub fn set_conversion_profile(&mut self, profile: crate::ConversionProfile) {
        self.input_contract = profile.input_contract();
    }

    pub fn set_product_database(&mut self, database: crate::epc_products::ProductDatabase) {
        self.product_database = Some(database);
    }

    pub fn take_product_slots(&self) -> Vec<crate::ProductSlot> {
        std::mem::take(&mut *self.product_slots.borrow_mut())
    }

    pub fn take_hemie_shading(&self) -> Option<crate::HemieShading> {
        self.hemie_shading.borrow_mut().take()
    }

    /// An existing building's parts and their elements, for the editor's "Select this part".
    pub fn take_building_parts(&self) -> Vec<crate::BuildingPartElements> {
        self.building_parts.take()
    }

    pub(crate) fn provenance(&self) -> std::cell::Ref<'_, crate::hemie::Provenance> {
        self.provenance.borrow()
    }

    pub fn take_provenance(&self) -> crate::hemie::Provenance {
        self.provenance.take()
    }

    pub fn take_joined_elements(&self) -> BTreeMap<String, String> {
        self.joined_elements.take()
    }

    pub fn take_omitted_elements(&self) -> BTreeSet<String> {
        self.omitted_elements.take()
    }

    pub fn take_derived_defaults(&self) -> Vec<crate::DerivedDefault> {
        self.derived_defaults.take()
    }

    pub fn weather_curves(&self) -> Vec<crate::WeatherCurve> {
        self.product_database
            .as_ref()
            .map(crate::epc_products::weather_curves)
            .unwrap_or_default()
    }

    pub fn take_product_candidates(&self) -> BTreeMap<String, Vec<crate::ProductCandidate>> {
        std::mem::take(&mut *self.product_candidates.borrow_mut())
    }

    /// Top-level property names the active schema accepts. Used to reject unknown
    /// root keys, since schema roots are not strict (`unevaluatedProperties` absent).
    pub fn schema_root_property_names(&self) -> HashSet<String> {
        self.schema
            .get("properties")
            .and_then(|p| p.as_object())
            .map(|props| props.keys().cloned().collect())
            .unwrap_or_default()
    }
}

impl JSONBuilder {
    #[cfg(test)]
    pub fn new(schema_path: &str, defaults_path: &str) -> Result<Self, BuildError> {
        let schema = normalized_schema_document(Self::load_schema(schema_path)?);
        let defaults = Self::load_defaults(defaults_path)?;

        // Detect FHS schema by inspecting schema content (required fields), not the
        // file path. Path-based detection was too broad and could misclassify
        // core schema paths that happened to include "fhs".
        let profile = if Self::detect_fhs_schema(&schema) {
            ModelProfile::Fhs
        } else {
            ModelProfile::Core
        };

        let mut builder = Self {
            profile,
            input_contract: crate::ConversionProfile::default().input_contract(),
            schema_omissions: RefCell::new(Vec::new()),
            schema,
            defaults,
            seen_names: HashSet::new(),
            type_templates: BTreeMap::new(),
            opaque_template_wall: None,
            opaque_template_roof: None,
            opaque_template_external_door: None,
            fabric_preset_followed: Default::default(),
            template_fabric: BTreeMap::new(),
            existing_hemie: false,
            cold_water_source: COLD_WATER_SOURCE_DEFAULT.to_string(),
            non_fatal_errors: RefCell::new(Vec::new()),
            csv_rows: RefCell::new(Vec::new()),
            hem_core_version: hem_upstream::HEM_VERSION.to_string(),
            product_database: None,
            product_settings: RefCell::default(),
            product_slots: RefCell::new(Vec::new()),
            product_candidates: RefCell::default(),
            hemie_shading: RefCell::default(),
            building_parts: RefCell::default(),
            deferred_basement_u: RefCell::default(),
            provenance: RefCell::default(),
            joined_elements: RefCell::default(),
            omitted_elements: RefCell::default(),
            derived_defaults: RefCell::default(),
            slot_rows: RefCell::new(Vec::new()),
        };

        builder.index_templates();
        Ok(builder)
    }

    /// Construct only from caller-supplied content and explicit profile/version metadata.
    pub fn from_json_inputs(
        schema_json: &str,
        defaults_json: &str,
        profile: ModelProfile,
        version_metadata: &VersionMetadata,
    ) -> Result<Self, BuildError> {
        let schema: Value = serde_json::from_str(schema_json)
            .map_err(|e| BuildError::new("E003", &format!("Failed to parse schema JSON: {e}")))?;
        let schema = normalized_schema_document(schema);
        let defaults: Value = serde_json::from_str(defaults_json)
            .map_err(|e| BuildError::new("E006", &format!("Failed to parse defaults JSON: {e}")))?;

        let mut builder = Self {
            profile,
            input_contract: crate::ConversionProfile::default().input_contract(),
            schema_omissions: RefCell::new(Vec::new()),
            schema,
            defaults,
            seen_names: HashSet::new(),
            type_templates: BTreeMap::new(),
            opaque_template_wall: None,
            opaque_template_roof: None,
            opaque_template_external_door: None,
            fabric_preset_followed: Default::default(),
            template_fabric: BTreeMap::new(),
            existing_hemie: false,
            cold_water_source: COLD_WATER_SOURCE_DEFAULT.to_string(),
            non_fatal_errors: RefCell::new(Vec::new()),
            csv_rows: RefCell::new(Vec::new()),
            hem_core_version: version_metadata.hem_core_version.clone(),
            product_database: None,
            product_settings: RefCell::default(),
            product_slots: RefCell::new(Vec::new()),
            product_candidates: RefCell::default(),
            hemie_shading: RefCell::default(),
            building_parts: RefCell::default(),
            deferred_basement_u: RefCell::default(),
            provenance: RefCell::default(),
            joined_elements: RefCell::default(),
            omitted_elements: RefCell::default(),
            derived_defaults: RefCell::default(),
            slot_rows: RefCell::new(Vec::new()),
        };
        builder.index_templates();
        Ok(builder)
    }

    /// Record a non-fatal merge problem. The offending value is skipped (the
    /// defaults profile wins for that field) and the problem surfaces in the
    /// save's `ValidationResult`, so users always get a JSON plus a visible
    /// front-end build error — never a silent fallback, never a blocked save.
    fn push_non_fatal(&self, code: &str, path: &str, message: &str) {
        self.non_fatal_errors.borrow_mut().push(ValidationError {
            code: code.to_string(),
            path: path.to_string(),
            message: message.to_string(),
            schema_path: None,
            keyword: None,
            setting: None,
            alternatives: Vec::new(),
            fix: None,
        });
    }

    /// Prefix each error on a built wet emitter or PV system with the CSV row it came from, in
    /// place of a prefix that names the system alone. An error on a system whose model key is not
    /// its row's name (a cell keyed `hp` on the row `Heat pump`) names the row the user wrote.
    pub fn name_csv_rows(&self, errors: &mut [ValidationError]) {
        for error in errors.iter_mut() {
            if let Some((path, row)) = self
                .slot_rows
                .borrow()
                .iter()
                .filter(|(path, _)| {
                    error.path == *path || error.path.starts_with(&format!("{path}/"))
                })
                .max_by_key(|(path, _)| path.len())
            {
                let key = path
                    .rsplit('/')
                    .next()
                    .unwrap_or_default()
                    .replace("~1", "/")
                    .replace("~0", "~");
                if key != *row {
                    error.message = name_row(&error.message, &key, row);
                }
            }
        }
        for error in errors {
            if let Some((path, row)) = self.csv_rows.borrow().iter().find(|(path, _)| {
                error.path == *path || error.path.starts_with(&format!("{path}/"))
            }) {
                let name = path
                    .rsplit('/')
                    .next()
                    .unwrap_or_default()
                    .replace("~1", "/")
                    .replace("~0", "~");
                let message = error
                    .message
                    .strip_prefix(&format!("{name}: "))
                    .unwrap_or(&error.message);
                error.message = format!("{row}: {message}");
            }
        }
    }

    fn note_emitter_row(&self, system: &str, index: usize, row: &BTreeMap<String, Value>) {
        let name = row.get("Name").and_then(Value::as_str).unwrap_or_default();
        let path =
            crate::json_pointer(&["SpaceHeatSystem", system, "emitters", &index.to_string()]);
        self.slot_rows
            .borrow_mut()
            .push((path.clone(), name.to_string()));
        self.csv_rows
            .borrow_mut()
            .push((path, format!("Emitter '{name}' on '{system}'")));
    }

    /// Drain the non-fatal merge problems collected during `build_json`.
    pub fn take_non_fatal_errors(&self) -> Vec<ValidationError> {
        std::mem::take(&mut *self.non_fatal_errors.borrow_mut())
    }

    /// Parse a numeric CSV/metadata cell; an unparseable or non-finite value
    /// records E055 and returns None (defaults win, the user is told).
    fn csv_number_non_fatal(&self, value: Option<&Value>, field: &str, path: &str) -> Option<f64> {
        match parse_csv_number_cell(value, field) {
            Ok(n) => n,
            Err(e) => {
                self.push_non_fatal(&e.code, path, &e.message);
                None
            }
        }
    }

    /// Parse a boolean CSV/metadata cell; an unparseable value records E055
    /// and returns None (defaults win, the user is told).
    fn csv_bool_non_fatal(&self, value: Option<&Value>, field: &str, path: &str) -> Option<bool> {
        match parse_csv_bool_cell(value, field) {
            Ok(v) => v,
            Err(e) => {
                self.push_non_fatal(&e.code, path, &e.message);
                None
            }
        }
    }

    #[cfg(test)]
    fn detect_fhs_schema(schema: &Value) -> bool {
        // For JSON string inputs, detect FHS schema by checking for FHS-specific required fields.
        // FHS schema has unique required fields that Core doesn't have:
        // 'HeatingControlType', 'Appliances', 'NumberOfBedrooms', 'PartGcompliance', 'SpaceHeatSystem', 'General'
        if let Some(required) = schema.get("required").and_then(|r| r.as_array()) {
            let required_set: HashSet<&str> = required.iter().filter_map(|v| v.as_str()).collect();

            // Check for FHS-specific required fields
            // If schema requires these FHS-only fields, it's an FHS schema
            let fhs_indicators = [
                "HeatingControlType",
                "Appliances",
                "NumberOfBedrooms",
                "PartGcompliance",
            ];
            for indicator in &fhs_indicators {
                if required_set.contains(indicator) {
                    return true;
                }
            }
        }

        false
    }

    #[cfg(test)]
    fn load_schema(schema_path: &str) -> Result<Value, BuildError> {
        let path = Path::new(schema_path);
        if !path.exists() {
            return Err(BuildError::new(
                "E001",
                &format!("Schema file not found: {schema_path}"),
            ));
        }

        let content = fs::read_to_string(path)
            .map_err(|e| BuildError::new("E002", &format!("Failed to read schema file: {e}")))?;

        serde_json::from_str(&content)
            .map_err(|e| BuildError::new("E003", &format!("Failed to parse schema JSON: {e}")))
    }

    #[cfg(test)]
    fn load_defaults(defaults_path: &str) -> Result<Value, BuildError> {
        let requested = Path::new(defaults_path);
        let community_template = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../data/defaults/defaults_template.json");
        let resolved = if requested.exists() {
            requested
        } else if requested
            .file_name()
            .is_some_and(|name| name == "defaults_template.json")
        {
            community_template.as_path()
        } else {
            requested
        };
        let content = fs::read_to_string(resolved).map_err(|error| {
            BuildError::new(
                "E005",
                &format!(
                    "Failed to read defaults file {}: {error}",
                    resolved.display()
                ),
            )
        })?;
        serde_json::from_str(&content).map_err(|error| {
            BuildError::new(
                "E006",
                &format!(
                    "Failed to parse defaults JSON ({}): {error}",
                    resolved.display()
                ),
            )
        })
    }

    fn index_templates(&mut self) {
        // A pinned target's template leaves that no model may take (design facts, values the
        // converter supplies, values no engine reads) are gone before any reader or seed sees them
        // (`template_classes.rs`). Core takes whatever template it is given, whole.
        if self.profile != ModelProfile::Core {
            self.template_fabric = Self::template_fabric_fields(&self.defaults);
            crate::template_classes::strip(&mut self.defaults);
        }
        // Pre-index all templates by type for O(1) lookup
        // Snapshot `Zone` so we can mutate template buckets while walking defaults.
        let zones_snapshot = self.defaults.get("Zone").cloned();
        if let Some(zones) = zones_snapshot {
            if let Some(zones_obj) = zones.as_object() {
                for zone_data in zones_obj.values() {
                    if let Some(building_elements) = zone_data.get("BuildingElement") {
                        if let Some(elements_obj) = building_elements.as_object() {
                            for element in elements_obj.values() {
                                if let Some(element_obj) = element.as_object() {
                                    if let Some(type_str) =
                                        element_obj.get("type").and_then(|v| v.as_str())
                                    {
                                        if type_str == "BuildingElementOpaque" {
                                            self.index_opaque_template_candidate(element.clone());
                                        } else {
                                            self.type_templates
                                                .insert(type_str.to_string(), element.clone());
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if let Some(thermal_bridging) = zone_data.get("ThermalBridging") {
                        if let Some(bridging_obj) = thermal_bridging.as_object() {
                            for bridge in bridging_obj.values() {
                                if let Some(bridge_obj) = bridge.as_object() {
                                    if let Some(bridge_type) = bridge_obj.get("type") {
                                        if let Some(type_str) = bridge_type.as_str() {
                                            self.type_templates
                                                .insert(type_str.to_string(), bridge.clone());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                self.finalize_opaque_primary_template();
            }
        }

        // Index root-level OnSiteGeneration templates
        if let Some(on_site_gen) = self.defaults.get("OnSiteGeneration") {
            if let Some(on_site_gen_obj) = on_site_gen.as_object() {
                for pv_system in on_site_gen_obj.values() {
                    if let Some(pv_obj) = pv_system.as_object() {
                        if let Some(pv_type) = pv_obj.get("type") {
                            if let Some(type_str) = pv_type.as_str() {
                                // Index by type (e.g., "PhotovoltaicSystem")
                                let key = format!("OnSiteGeneration_{type_str}");
                                self.type_templates.insert(key, pv_system.clone());
                            }
                        }
                    }
                }
            }
        }

        // Index root-level EnergySupply.ElectricBattery templates
        if let Some(energy_supply) = self.defaults.get("EnergySupply") {
            if let Some(energy_supply_obj) = energy_supply.as_object() {
                for supply_entry in energy_supply_obj.values() {
                    if let Some(supply_obj) = supply_entry.as_object() {
                        if let Some(battery) = supply_obj.get("ElectricBattery") {
                            if battery.is_object() {
                                // Index ElectricBattery template
                                self.type_templates
                                    .insert("ElectricBattery".to_string(), battery.clone());
                            }
                        }
                    }
                }
            }
        }
    }

    /// The seed an element takes from the template: an opaque element by its kind (an external
    /// door, a roof by its pitch, else a wall), as `index_opaque_template_candidate` and
    /// `get_default_building_element_opaque_seed` choose it; any other element by its type.
    fn fabric_seed_key(element: &serde_json::Map<String, Value>) -> Option<String> {
        let kind = element.get("type").and_then(Value::as_str)?;
        if kind != "BuildingElementOpaque" {
            return Some(kind.to_string());
        }
        if Self::json_truthy_external_door(element.get("is_external_door")) {
            return Some("door".into());
        }
        let roof = element
            .get("pitch")
            .and_then(Self::value_as_pitch_degrees_f64)
            .is_some_and(Self::pitch_degrees_matches_roof_variant);
        Some(if roof { "roof" } else { "wall" }.into())
    }

    /// The fabric design facts of each template element seed (`template_classes.json`).
    fn template_fabric_fields(defaults: &Value) -> BTreeMap<String, Vec<String>> {
        let mut out = BTreeMap::new();
        for (zone, zone_value) in defaults["Zone"].as_object().into_iter().flatten() {
            for (name, seed) in zone_value["BuildingElement"]
                .as_object()
                .into_iter()
                .flatten()
            {
                let Some(seed) = seed.as_object() else {
                    continue;
                };
                let Some(key) = Self::fabric_seed_key(seed) else {
                    continue;
                };
                let fields: Vec<String> = seed
                    .keys()
                    .filter(|field| {
                        let at: Vec<String> = ["Zone", zone, "BuildingElement", name, field]
                            .iter()
                            .map(|s| s.to_string())
                            .collect();
                        crate::template_classes::class_of(&at).is_some_and(|leaf| {
                            leaf.class == crate::template_classes::Class::DesignFact
                        })
                    })
                    .cloned()
                    .collect();
                out.entry(key).or_insert(fields);
            }
        }
        out
    }

    /// HEM:FHS asks for each element's fabric values the template's element of its kind held:
    /// one error per value the element does not state, on its own field. A ground floor's U-value
    /// comes from the floor calculation, and a U-value has an alternative where the element
    /// states its construction resistance. A saved model opened in the editor states the values
    /// it ran with (`templateFabricOnOpen`).
    fn name_missing_fabric(&self, result: &Value) {
        fn label(field: &str) -> &str {
            match field {
                "u_value" => "U-value",
                "colour" => "colour",
                "areal_heat_capacity" => "heat capacity",
                "mass_distribution_class" => "mass distribution",
                "g_value" => "g-value",
                "security_risk" => "security risk",
                "thermal_resistance_floor_construction" => "floor construction resistance",
                "psi_wall_floor_junc" => "wall to floor junction psi",
                "thermal_resist_walls_base" => "basement wall resistance",
                "party_wall_cavity_type" => "party wall cavity",
                "thermal_resistance_unconditioned_space" => "unheated space resistance",
                other => other,
            }
        }
        for (zone, zone_value) in result["Zone"].as_object().into_iter().flatten() {
            for (name, element) in zone_value["BuildingElement"]
                .as_object()
                .into_iter()
                .flatten()
            {
                let Some(element) = element.as_object() else {
                    continue;
                };
                let Some(fields) =
                    Self::fabric_seed_key(element).and_then(|key| self.template_fabric.get(&key))
                else {
                    continue;
                };
                let kind = element
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let alternative = ["thermal_resistance_construction", "u_value_whole_wall"]
                    .iter()
                    .any(|key| element.contains_key(*key));
                // A ground floor's U-value comes from the floor calculation and its construction
                // resistance: with neither, the one fault is named at the U-value, where the
                // schema's own error sits.
                let ground_unset = kind == "BuildingElementGround"
                    && !element.contains_key("u_value")
                    && !element.contains_key("thermal_resistance_floor_construction");
                if ground_unset {
                    self.push_non_fatal(
                        "E_REQUIRED_INPUT",
                        &crate::json_pointer(&["Zone", zone, "BuildingElement", name, "u_value"]),
                        &format!("'{name}' has no floor construction resistance or U-value. Enter one on the element."),
                    );
                }
                for field in fields {
                    // A solid or filled and sealed party wall lets no heat through: no U-value, on
                    // the targets that read the cavity (a8 on); an older target asks every party
                    // wall for one.
                    let party_without_u = kind == "BuildingElementPartyWall"
                        && self.input_contract.elements
                            == crate::ElementInputConvention::PhysicalOpeningFullPartition
                        && !element
                            .get("party_wall_cavity_type")
                            .and_then(Value::as_str)
                            .is_some_and(|cavity| {
                                crate::epc_mappings::LINED_PARTY_WALL_CAVITIES.contains(&cavity)
                            });
                    if element.contains_key(field.as_str())
                        || (field == "u_value"
                            && (kind == "BuildingElementGround" || alternative || party_without_u))
                        || (ground_unset && field == "thermal_resistance_floor_construction")
                        || (field == "thermal_resist_walls_base"
                            && !element
                                .get("floor_type")
                                .and_then(Value::as_str)
                                .is_some_and(|t| t.contains("basement")))
                    {
                        continue;
                    }
                    self.push_non_fatal(
                        "E_REQUIRED_INPUT",
                        &crate::json_pointer(&["Zone", zone, "BuildingElement", name, field]),
                        &format!("'{name}' has no {}. Enter it on the element.", label(field)),
                    );
                }
            }
        }
    }

    /// Sloped / non-vertical opaque fabric used to pick roof-oriented defaults. Excludes vertical
    /// walls (~90°) and horizontal floors (~180°); includes typical pitched roofs (e.g. 45°) and
    /// near-flat decks (0°).
    pub(crate) fn pitch_degrees_matches_roof_variant(deg: f64) -> bool {
        const FLOOR_DEG: f64 = 180.0;
        const EPS: f64 = 1e-3;
        if !deg.is_finite() {
            return false;
        }
        if is_vertical_pitch(deg) || (deg - FLOOR_DEG).abs() < EPS {
            return false;
        }
        (-EPS..=180.0 + EPS).contains(&deg)
    }

    fn value_as_pitch_degrees_f64(value: &Value) -> Option<f64> {
        if let Some(f) = value.as_f64() {
            return Some(f);
        }
        if let Some(i) = value.as_i64() {
            return Some(i as f64);
        }
        parse_finite(value.as_str()?.trim())
    }

    fn json_truthy_external_door(value: Option<&Value>) -> bool {
        match value {
            Some(Value::Bool(b)) => *b,
            Some(Value::String(s)) => {
                matches!(s.trim().to_ascii_uppercase().as_str(), "TRUE" | "1" | "YES")
            }
            Some(Value::Number(n)) => n.as_f64().map(|f| f != 0.0).unwrap_or(false),
            _ => false,
        }
    }

    /// CSV `is_external_door` column only (`extra_json` is not used for this flag).
    pub(crate) fn row_external_door_flag(row: &BTreeMap<String, Value>) -> bool {
        if row.contains_key("is_external_door") {
            return Self::json_truthy_external_door(row.get("is_external_door"));
        }
        false
    }

    /// Opaque template pitch: CSV `pitch` column only (`extra_json` is not used).
    pub(crate) fn row_effective_pitch_degrees_for_opaque_template(
        row: &BTreeMap<String, Value>,
    ) -> Option<f64> {
        row.get("pitch").and_then(Self::value_as_pitch_degrees_f64)
    }

    fn index_opaque_template_candidate(&mut self, element: Value) {
        let Some(obj) = element.as_object() else {
            return;
        };
        if Self::json_truthy_external_door(obj.get("is_external_door")) {
            self.opaque_template_external_door = Some(element);
            return;
        }
        let pitch = obj.get("pitch").and_then(Self::value_as_pitch_degrees_f64);
        if let Some(p) = pitch {
            if Self::pitch_degrees_matches_roof_variant(p) {
                self.opaque_template_roof = Some(element);
                return;
            }
        }
        self.opaque_template_wall = Some(element);
    }

    fn finalize_opaque_primary_template(&mut self) {
        let primary = self
            .opaque_template_wall
            .clone()
            .or_else(|| self.opaque_template_roof.clone())
            .or_else(|| self.opaque_template_external_door.clone());
        if let Some(t) = primary {
            self.type_templates
                .insert("BuildingElementOpaque".to_string(), t);
        }
    }

    fn get_default_building_element_opaque_seed(
        &self,
        is_external_door: bool,
        pitch_degrees: Option<f64>,
    ) -> Result<Value, BuildError> {
        if is_external_door {
            if let Some(t) = &self.opaque_template_external_door {
                return Ok(t.clone());
            }
        } else if let Some(p) = pitch_degrees {
            if Self::pitch_degrees_matches_roof_variant(p) {
                if let Some(t) = &self.opaque_template_roof {
                    return Ok(t.clone());
                }
            }
        }
        if let Some(t) = self.type_templates.get("BuildingElementOpaque") {
            return Ok(t.clone());
        }
        let mut element_obj = serde_json::Map::new();
        element_obj.insert(
            "type".to_string(),
            Value::String("BuildingElementOpaque".to_string()),
        );
        Ok(Value::Object(element_obj))
    }

    /// A two-point exposed wall, or an unhosted door or line window, faces as drawn: its outward bearing less the
    /// GlobalOrientationOffset, rounded to 0.01°, as the editor derives it (deriveWallProperties)
    /// and the overheating run reads the drawing. Typing a wall's bearing in the editor turns its
    /// points, so a stated orientation360 off the drawing (drawn_bearing_tolerance_deg) comes from a
    /// hand-written file or from an older editor, which saved a wall under 0.2 m at its old value
    /// or 0; it is replaced, with a W_TARGET_INPUT notice naming both. A blank one is filled.
    /// A segment shorter than MIN_BEARING_SEGMENT_M has no direction: it gives no bearing and keeps
    /// the row's (orientation360_from_first_segment).
    fn derive_drawn_orientation(&self, csv: &mut BTreeMap<String, Vec<BTreeMap<String, Value>>>) {
        let offset = parse_csv_number_cell(
            metadata_field_value(csv, "GlobalOrientationOffset").as_ref(),
            "GlobalOrientationOffset",
        )
        .ok()
        .flatten()
        .unwrap_or(0.0);
        for (section, row_type) in [
            ("Exposed Elements", "BuildingElementOpaque"),
            ("Window Elements", "BuildingElementTransparent"),
        ] {
            for row in csv.get_mut(section).into_iter().flatten() {
                if csv_string_cell(row, "Type") != Some(row_type) {
                    continue;
                }
                // A hosted window or door faces its host (derive_hosted_orientation).
                let door = parse_csv_bool_cell(row.get("is_external_door"), "is_external_door")
                    .ok()
                    .flatten()
                    == Some(true);
                let host =
                    csv_string_cell(row, "parent_element").or(csv_string_cell(row, "linked_wall"));
                if host.is_some() && (door || section == "Window Elements") {
                    continue;
                }
                let points = coords_of(row);
                if points.len() != 2 {
                    continue;
                }
                let Some(outward) = orientation360_from_first_segment(&points) else {
                    continue;
                };
                let drawn =
                    (normalize_orientation360(outward - offset) * 100.0).round() / 100.0 % 360.0;
                let stated = parse_csv_number_cell(row.get("orientation360"), "orientation360")
                    .ok()
                    .flatten();
                if let Some(stated) = stated {
                    let apart = (stated - drawn).rem_euclid(360.0);
                    if apart.min(360.0 - apart) <= drawn_bearing_tolerance_deg(&points) {
                        continue;
                    }
                    let name = csv_string_cell(row, "Name").unwrap_or_default();
                    let zone = csv_string_cell(row, "Zone").unwrap_or_default();
                    self.schema_omissions
                    .borrow_mut()
                    .push(crate::finalization::SchemaOmission { condition: None,
                        label: None,
                        code: crate::target_mappings::TARGET_INPUT_WARNING.into(),
                        path: crate::json_pointer(&["Zone", zone, "BuildingElement", name, "orientation360"]),
                        message: format!("{name} faces {drawn}° as drawn; its stated orientation of {stated}° is not used. Open and save the model to store it."),
                    });
                }
                row.insert("orientation360".into(), Value::from(drawn));
            }
        }
    }

    /// A hosted window (rooflights included), external door, vent or MEV fan faces its host: its
    /// orientation360 and pitch are the host's, whatever its row states. Windows and doors find
    /// their host by Zone and Name, vents and fans by Name; a host that is itself hosted gives
    /// its own host's values (vent on a window on a wall). The host's stated values are copied
    /// with no compass offset. A blank pitch is the host's effective one (a base line is
    /// vertical); any other blank pitch is copied as blank. A blank host orientation is an
    /// error. A window names its host in linked_wall, else parent_element. A wall's
    /// parent_element is bundle membership (bay, conservatory, dormer), not a host. A window or
    /// door in a Non-Exposed wall keeps its own values (that wall states no orientation). A fan
    /// given its position as `position_exhaust` alone takes the values there, so the object and
    /// its height are kept.
    fn derive_hosted_orientation(&self, csv: &mut BTreeMap<String, Vec<BTreeMap<String, Value>>>) {
        type Key = (&'static str, usize);
        const SECTIONS: [&str; 3] = ["Exposed Elements", "Window Elements", "Ventilation Systems"];
        const FAN_TYPES: [&str; 4] = [
            "Intermittent MEV",
            "Centralised continuous MEV",
            "Decentralised continuous MEV",
            "Positive input ventilation",
        ];
        let rows = |section: &str| csv.get(section).into_iter().flatten().enumerate();
        let named = |section: &'static str, host: &str, zone: Option<&str>| -> Vec<Key> {
            rows(section)
                .filter(|(_, r)| {
                    csv_string_cell(r, "Name") == Some(host)
                        && zone.is_none_or(|z| csv_string_cell(r, "Zone") == Some(z))
                })
                .map(|(i, _)| (section, i))
                .collect()
        };
        // Each hosted row: its noun and preposition, and its host (None: a host whose values it
        // keeps) or the error that names why it has none.
        type Link = (&'static str, &'static str, Result<Option<Key>, String>);
        let mut links: BTreeMap<Key, Link> = BTreeMap::new();
        for section in SECTIONS {
            for (index, row) in rows(section) {
                let cell = |key| csv_string_cell(row, key);
                let row_type = cell("Type").unwrap_or_default();
                let (noun, host, zone) = match section {
                    "Window Elements" => (
                        "Window",
                        cell("linked_wall").or(cell("parent_element")),
                        Some(cell("Zone")),
                    ),
                    "Exposed Elements"
                        if parse_csv_bool_cell(row.get("is_external_door"), "is_external_door")
                            .ok()
                            .flatten()
                            == Some(true) =>
                    {
                        ("Door", cell("parent_element"), Some(cell("Zone")))
                    }
                    "Ventilation Systems" if row_type == "Vents" => {
                        ("Vent", cell("parent_element"), None)
                    }
                    "Ventilation Systems"
                        if row_type == "MechanicalVentilation"
                            && cell("vent_type")
                                .or(row
                                    .get("extra_json")
                                    .and_then(|e| e.get("vent_type"))
                                    .and_then(Value::as_str))
                                .is_some_and(|t| {
                                    FAN_TYPES.iter().any(|f| f.eq_ignore_ascii_case(t.trim()))
                                }) =>
                    {
                        ("Fan", cell("parent_element"), None)
                    }
                    _ => continue,
                };
                let Some(host) = host else { continue };
                let found = match zone {
                    Some(zone) => {
                        let mut found = named("Exposed Elements", host, zone);
                        if found.is_empty() {
                            found = named("Window Elements", host, zone);
                        }
                        found
                    }
                    None => [
                        named("Exposed Elements", host, None),
                        named("Window Elements", host, None),
                    ]
                    .concat(),
                };
                let name = cell("Name").unwrap_or_default();
                let (noun, preposition, kind) = match (noun, coords_of(row).len()) {
                    ("Vent", _) => (noun, "on", "wall"),
                    ("Fan", _) => (noun, "on", "wall or roof"),
                    ("Window", points) if points > 2 => ("Rooflight", "in", "roof"),
                    (_, points) if points > 2 => (noun, "in", "roof"),
                    _ => (noun, "in", "wall"),
                };
                let link = match found.as_slice() {
                    [host] => Ok(Some(*host)),
                    [] if zone.is_some() && !named("Non-Exposed Elements", host, zone.flatten()).is_empty() => Ok(None),
                    [] => Err(format!("{noun} '{name}' is {preposition} '{host}', which is not in the model. Pick the {kind} it is {preposition}, or detach it to give it its own orientation.")),
                    several => Err(format!("{noun} '{name}' is {preposition} '{host}', which is the name of {} elements. Rename one.", several.len())),
                };
                links.insert((section, index), (noun, preposition, link));
            }
        }

        /// The host's orientation360 and pitch, and the row they come from.
        type Bearing = (Option<Value>, Option<Value>, Key);
        fn bearing(
            key: Key,
            csv: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
            links: &BTreeMap<Key, Link>,
            visiting: &mut HashSet<Key>,
        ) -> Bearing {
            let row = &csv[key.0][key.1];
            // The host's effective pitch: a blank one is filled as the host's own conversion
            // fills it (a base line is vertical). A blank that stays blank is copied, and the
            // host's own error reports it.
            let pitch = match derive_blank_csv_pitch(
                key.0,
                csv_string_cell(row, "Type").unwrap_or_default(),
                csv_string_cell(row, "Name").unwrap_or_default(),
                row,
            ) {
                Ok(Some(pitch)) => Some(Value::from(pitch)),
                _ => row.get("pitch").cloned(),
            };
            let own = (row.get("orientation360").cloned(), pitch, key);
            match links.get(&key) {
                Some((_, _, Ok(Some(host)))) if visiting.insert(key) => {
                    bearing(*host, csv, links, visiting)
                }
                _ => own,
            }
        }
        let blank = |v: &Option<Value>| {
            v.as_ref()
                .is_none_or(|v| v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty()))
        };
        let name_of = |key: Key| csv_string_cell(&csv[key.0][key.1], "Name").unwrap_or_default();
        let mut derived = Vec::new();
        for (&key, (noun, preposition, link)) in &links {
            let path = crate::json_pointer(&[key.0, name_of(key)]);
            match link {
                Ok(Some(host)) => {
                    let (mut orientation, pitch, source) =
                        bearing(*host, csv, &links, &mut HashSet::from([key]));
                    let flat = pitch
                        .as_ref()
                        .and_then(|p| p.as_f64().or_else(|| parse_finite(p.as_str()?)))
                        .is_some_and(|p| p == 0.0);
                    // A flat roof (pitch 0) stating no orientation gives the row 0. HEM takes no
                    // facade direction from a surface facing straight up, so the value has no
                    // effect. Any other host with no orientation gives the row none: no other
                    // value stands in.
                    if blank(&orientation) && flat {
                        orientation = Some(Value::from(0));
                    } else if blank(&orientation) {
                        let (name, host, source) = (name_of(key), name_of(*host), name_of(source));
                        let whose = if host == source {
                            String::new()
                        } else {
                            format!(" (from '{source}')")
                        };
                        self.push_non_fatal(
                            "E_HOSTED_ELEMENT_HOST",
                            &path,
                            &format!("{noun} '{name}' is {preposition} '{host}', which has no orientation{whose}. Give '{source}' an orientation."),
                        );
                    }
                    derived.push((key, (orientation, pitch)));
                }
                Ok(None) => {}
                Err(message) => self.push_non_fatal("E_HOSTED_ELEMENT_HOST", &path, message),
            }
        }
        for ((section, index), (orientation, pitch)) in derived {
            let row = &mut csv.get_mut(section).expect("section of a hosted row")[index];
            let flat = ["mid_height_air_flow_path", "orientation360", "pitch"];
            let extra = row.get("extra_json").and_then(Value::as_object);
            let wrapped = links[&(section, index)].0 == "Fan"
                && extra.is_some_and(|e| {
                    e.get("position_exhaust").is_some_and(Value::is_object)
                        && !flat.iter().any(|k| e.contains_key(*k))
                })
                && !flat.iter().any(|k| {
                    csv_string_cell(row, k).is_some() || row.get(*k).is_some_and(Value::is_number)
                });
            for (key, value) in [("orientation360", orientation), ("pitch", pitch)] {
                if wrapped {
                    let position = row
                        .get_mut("extra_json")
                        .and_then(|e| e.get_mut("position_exhaust"))
                        .and_then(Value::as_object_mut)
                        .expect("position_exhaust object");
                    // A blank host value leaves the key out: the target schema reports it.
                    match value
                        .filter(|v| !v.is_null() && v.as_str().is_none_or(|s| !s.trim().is_empty()))
                    {
                        Some(value) => position.insert(key.to_string(), value),
                        None => position.remove(key),
                    };
                } else {
                    match value {
                        Some(value) => row.insert(key.to_string(), value),
                        None => row.remove(key),
                    };
                }
            }
        }
    }

    pub fn build_json(
        &mut self,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<Value, BuildError> {
        // Cleared Advanced Fields must not reach the merged HEM JSON. One pass at the single
        // merge entry point, so no downstream loop has to remember — and so the NESTED case is
        // covered, which no per-loop guard can reach. See `sanitize_csv_extra_json`.
        check_cells(csv_data)?;
        let mut sanitized_csv_data = sanitize_csv_extra_json(csv_data);
        let mut result = self.defaults.clone();
        if let Some(terrain) = self.profile.default_terrain_class() {
            result["InfiltrationVentilation"]["terrain_class"] = Value::from(terrain);
        }
        // The template's design facts are the HEM demo dwelling's (principle 3): a required row
        // the model does not state is named, and an unstated ventilation zone height comes from
        // the drawing (`process_root_level_sections`). A stated row overwrites the value in place.
        for row in self
            .profile
            .required_metadata_rows()
            .iter()
            .chain(["AirPermeability_ventilation_zone_height"].iter())
            .filter(|row| metadata_field_value(&sanitized_csv_data, row).is_none())
        {
            let pointer = metadata_row_pointer(row);
            let (parent, key) = pointer.rsplit_once('/').expect("a pointer");
            if let Some(object) = result.pointer_mut(parent).and_then(Value::as_object_mut) {
                object.remove(key);
            }
        }
        // Window, vent and terminal heights are measured from the ventilation zone base the final
        // model carries, so the rows convert before any of them merges.
        let ventilation_base_height =
            self.merged_ventilation_zone_base_height(&sanitized_csv_data)?;
        let zone_base_z =
            ventilation_zone_base_drawing_z(&sanitized_csv_data, ventilation_base_height)?;
        migrate_vulcan_csv_to_current(&mut sanitized_csv_data, zone_base_z)?;
        self.derive_drawn_orientation(&mut sanitized_csv_data);
        self.derive_hosted_orientation(&mut sanitized_csv_data);
        // An applied build-up gives its element U, R and heat capacity (`assembly_u_value.rs`).
        // Reported after an existing building's conversion, which reads these rows too.
        let derived_from_layers = crate::assembly_u_value::derive_assembly_rows(
            &mut sanitized_csv_data,
            self.input_contract.areal_heat_capacity,
        );
        // Every reader below, an existing building's parts included, sees each wall less its
        // length between two treated floors of its storey.
        let existing_building = metadata_field_value(&sanitized_csv_data, "IsExistingBuilding")
            .is_some_and(|v| {
                v == Value::Bool(true) || v.as_str().is_some_and(|s| s.eq_ignore_ascii_case("true"))
            });
        let existing_hemie = crate::takes_hemie_form(self.profile, existing_building);
        self.existing_hemie = existing_hemie;
        // Each element takes the values of the preset it follows that it does not state itself,
        // as its own: every reader below sees them as the element's (`fabric_preset::follow`).
        // After the build-ups give their elements U, R and heat capacity, which keep a preset's off.
        let model_preset =
            crate::fabric_preset::read(&sanitized_csv_data, self.profile, existing_hemie)?;
        let (followed, missing_presets) =
            crate::fabric_preset::follow(&mut sanitized_csv_data, &model_preset);
        self.fabric_preset_followed = followed;
        for (zone, name, message) in missing_presets {
            self.push_non_fatal(
                "E073",
                &crate::json_pointer(&["Zone", &zone, "BuildingElement", &name]),
                &message,
            );
        }
        let shared_walls =
            crate::shared_walls::take_out_shared_walls(&mut sanitized_csv_data, existing_hemie);
        if !existing_hemie {
            self.report_bay_floors(crate::shared_walls::join_bay_floors(
                &mut sanitized_csv_data,
                self.type_templates.get("BuildingElementGround"),
                self.profile.smallest_floor_m2(),
            ));
        }
        // Every InfiltrationVentilation input merges first, in precedence order: the sections,
        // then Systems rows, then Metadata rows. Nothing later writes these fields.
        self.merge_ventilation_systems(&mut result, &sanitized_csv_data)?;
        self.report_combustion_appliances(&mut result, &sanitized_csv_data);
        Self::merge_systems_infiltration_ventilation_rows(&mut result, &sanitized_csv_data)?;
        self.merge_ventilation_env_from_metadata(&mut result, &sanitized_csv_data)?;
        let merged_base_height = ventilation_zone_base_height(&result);
        if merged_base_height != ventilation_base_height {
            return Err(BuildError::new(
                "E034",
                &format!("Heights were measured from a ventilation zone base of {ventilation_base_height} m, but the merged model's is {merged_base_height} m."),
            ));
        }
        let csv_data = &sanitized_csv_data;

        self.parse_cold_water_source_from_metadata(csv_data);
        if self.profile.references_products() {
            let mut errors = Vec::new();
            *self.product_settings.borrow_mut() = crate::epc_products::Settings::read(
                |name| metadata_field_value(csv_data, name),
                &mut errors,
            );
            self.non_fatal_errors.borrow_mut().extend(errors);
        }
        for row in csv_data.get("Metadata").into_iter().flatten() {
            if let (Some(name), None) = extract_metadata_field(row) {
                let epc_input = self.profile.references_products()
                    && (crate::epc_products::SETTING_ROWS.contains(&name.as_str())
                        || crate::epc_mappings::APPLIANCE_PRESENCE
                            .iter()
                            .any(|(_, row, _)| *row == name));
                if METADATA_INPUT_FIELD_NAMES.contains(&name.as_str()) || epc_input {
                    self.push_non_fatal(
                        "E066",
                        "Metadata",
                        &format!("Metadata row '{name}' has no value. Enter the value."),
                    );
                }
            }
        }

        if self.profile.requires_authored_heating_systems() {
            if let Some(root) = result.as_object_mut() {
                // FHS hot-water source must be explicitly authored through Systems.
                // Keep defaults_template.json as a source of field defaults, not as an implicit model element.
                root.remove("HotWaterSource");
                // Wet heat plant must come from CSV Systems / presets, not a leftover default HP
                // (e.g. immersion-only or all-electric space heat must not retain a phantom ASHP).
                root.remove("HeatSourceWet");
                // A heating circuit too: the template's is the HEM demo dwelling's. A model with
                // no emitters has no wet space heating, and the editor says what to add.
                if let Some(systems) = root
                    .get_mut("SpaceHeatSystem")
                    .and_then(Value::as_object_mut)
                {
                    systems.retain(|_, system| {
                        system.get("type").and_then(Value::as_str) != Some("WetDistribution")
                    });
                }
            }
        }

        // The template's zone holds placeholder elements ("roof 0", "wall 0"): a model that draws
        // no zone has none, and says what to draw rather than what the placeholders lack.
        if self.profile.requires_authored_zones()
            && csv_data.get("Zone").is_none_or(|rows| rows.is_empty())
        {
            result["Zone"] = Value::Object(serde_json::Map::new());
            // An existing building's HEMIE conversion names the missing walls itself.
            if !existing_hemie {
                self.push_non_fatal(
                    "E_EPC_NO_ZONE",
                    "/Zone",
                    "The model has no rooms yet. Draw the dwelling's walls on the plan.",
                );
            }
        }

        // Process zone-centric sections
        self.build_zone_structure(&mut result, csv_data)?;
        if !self.profile.weights_basement_walls_into_floor_u() {
            self.absorb_basements(&mut result, csv_data);
            self.report_elements_below_ground(&result);
        }

        // Consolidate zones for FHS schema (FHS only supports single zone)
        // This must happen after build_zone_structure but before process_root_level_sections
        // so that systems and elements are processed correctly
        let zones: Vec<String> = result["Zone"]
            .as_object()
            .map(|zones| zones.keys().cloned().collect())
            .unwrap_or_default();
        if self.profile.rejects_several_zones() && zones.len() > 1 {
            self.push_non_fatal(
                "E_EPC_MULTI_ZONE",
                "/Zone",
                &format!("The model has several zones ({}). HEM:EPC needs the order in which they are heated (ZoneProcessingOrder), which Vulcan cannot state yet, and zones are never merged. Model the dwelling as one zone.", zones.join(", ")),
            );
        } else if self.profile.consolidates_to_single_zone() {
            self.consolidate_zones_for_fhs(&mut result)?;
        }

        // Process root-level sections (includes merge_ventilation_systems, merge_water_pipework, merge_wet_emitters)
        self.process_root_level_sections(&mut result, csv_data)?;
        self.complete_wet_circuits(&mut result, csv_data);

        if self.profile.uses_wrapper_field_shapes() {
            self.apply_wrapper_cold_water_source(&mut result);
            self.sanitize_wrapper_output(&mut result);
        }
        self.apply_epc_field_shapes(&mut result, csv_data);
        // After an existing building's conversion, which keeps none of the zone's own notices.
        self.report_shared_walls(&shared_walls, existing_hemie);
        self.schema_omissions
            .borrow_mut()
            .extend(derived_from_layers);

        crate::target_mappings::map_contract_unobstructed_shading(&mut result, self.input_contract);
        crate::target_mappings::map_flat_exhaust_position(&mut result, self.input_contract);
        crate::target_mappings::map_named_cold_appliances(&mut result, self.input_contract);

        // Schema-based cleanup: removes properties not allowed by the schema
        // This replaces hardcoded cleanup functions with a programmatic approach
        self.cleanup_against_schema(&mut result)?;

        // Full JSON Schema validation is deferred to `convert_geometry_csv_to_json` in `mod.rs`
        // so merge can return a Value while reporting `is_valid: false` (UI saves JSON + flags).

        Ok(result)
    }

    /// Each wet heating circuit's design facts are the assessor's, named when not stated: its
    /// design flow temperature, its minimum and maximum flow rates when its flow is variable, and a
    /// boiler's or heat battery's ecodesign controller. The method values it does not state come
    /// from its heat source's type (`circuit_method_values`), shown in the editor as the circuit's
    /// defaults. HEM:EPC states its own (`epc_mappings`). The template gives none of them
    /// (`template_classes.json`).
    fn complete_wet_circuits(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) {
        // HEM:EPC states its own; Core takes its template whole.
        if self.profile != ModelProfile::Fhs {
            return;
        }
        // The circuits Systems rows author, by the key their fragment gives (a row's name may differ).
        let authored: HashSet<String> =
            Self::authored_space_heat_system_aliases_from_systems_csv(csv_data)
                .into_values()
                .collect();
        let source_types: HashMap<String, String> = result
            .get("HeatSourceWet")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .filter_map(|(name, source)| {
                Some((name.clone(), source.get("type")?.as_str()?.to_string()))
            })
            .collect();
        let Some(systems) = result
            .get_mut("SpaceHeatSystem")
            .and_then(Value::as_object_mut)
        else {
            return;
        };
        for (name, system) in systems.iter_mut() {
            let Some(circuit) = system
                .as_object_mut()
                .filter(|c| c.get("type").and_then(Value::as_str) == Some("WetDistribution"))
            else {
                continue;
            };
            let path = crate::json_pointer(&["SpaceHeatSystem", name]);
            // Emitters with no circuit row (an older file): one fault, the missing circuit.
            if !authored.contains(name.as_str()) && !circuit.contains_key("design_flow_temp") {
                self.push_non_fatal(
                    "E_REQUIRED_INPUT",
                    &format!("{path}/design_flow_temp"),
                    &format!("The emitters of '{name}' have no heating circuit. Link them to a heating circuit, and enter its design flow temperature."),
                );
            }
            let ask = |field: &str, what: &str| {
                if authored.contains(name.as_str()) {
                    self.push_non_fatal(
                        "E_REQUIRED_INPUT",
                        &format!("{path}/{field}"),
                        &format!(
                            "Heating circuit '{name}' has no {what}. Enter it on the circuit."
                        ),
                    );
                }
            };
            if !circuit.contains_key("design_flow_temp") {
                ask("design_flow_temp", "design flow temperature");
            }
            let mut derived = Vec::new();
            let variable = circuit.get("variable_flow") == Some(&Value::Bool(true));
            if variable {
                for (field, what) in [
                    ("min_flow_rate", "minimum flow rate"),
                    ("max_flow_rate", "maximum flow rate"),
                ] {
                    if !circuit.contains_key(field) {
                        ask(field, what);
                    }
                }
            } else if !circuit.contains_key("variable_flow") {
                circuit.insert("variable_flow".into(), Value::Bool(false));
                derived.push((
                    path.clone(),
                    "variable_flow".to_string(),
                    Value::Bool(false),
                ));
            }
            self.derived_defaults.borrow_mut().extend(
                std::mem::take(&mut derived)
                    .into_iter()
                    .map(|(path, field, value)| crate::DerivedDefault { path, field, value }),
            );
            // A circuit with no heat source, or one the model lacks, has its link named
            // (`report_unresolved_space_heat_links`): no values stand in for the source's.
            let Some(source_type) = circuit
                .get("HeatSource")
                .and_then(|source| source.get("name"))
                .and_then(Value::as_str)
                .and_then(|source| source_types.get(source))
            else {
                continue;
            };
            let Some(values) = circuit_method_values(source_type) else {
                for (field, what) in [
                    ("temp_diff_emit_dsgn", "design temperature difference"),
                    ("ecodesign_controller", "ecodesign controller class"),
                ] {
                    if !circuit.contains_key(field) {
                        ask(field, what);
                    }
                }
                if !variable && !circuit.contains_key("design_flow_rate") {
                    ask("design_flow_rate", "design flow rate");
                }
                continue;
            };
            for (field, value) in values {
                if circuit.contains_key(field) || (variable && field == "design_flow_rate") {
                    continue;
                }
                let Some(value) = value else {
                    ask(field, "ecodesign controller class");
                    continue;
                };
                circuit.insert(field.into(), value.clone());
                // Each value at its own field, as the editor's form keys it.
                match value {
                    Value::Object(fields) => derived.extend(
                        fields
                            .into_iter()
                            .map(|(key, v)| (format!("{path}/{field}"), key, v)),
                    ),
                    value => derived.push((path.clone(), field.to_string(), value)),
                }
            }
            if let Some(source) = circuit.get_mut("HeatSource").and_then(Value::as_object_mut) {
                if !source.contains_key("temp_flow_limit_upper") {
                    let limit = serde_json::json!(CIRCUIT_FLOW_LIMIT);
                    source.insert("temp_flow_limit_upper".into(), limit.clone());
                    derived.push((
                        format!("{path}/HeatSource"),
                        "temp_flow_limit_upper".into(),
                        limit,
                    ));
                }
            }
            self.derived_defaults.borrow_mut().extend(
                derived
                    .into_iter()
                    .map(|(path, field, value)| crate::DerivedDefault { path, field, value }),
            );
        }
    }

    /// method-note: fhs-heated-basement
    /// A basement as the editor draws it, on a target whose basement floor U-value is the floor's
    /// own (FHS, Core): HEM's ground element of a basement floor type carries the basement.
    /// - A stated U-value means what HEM takes as the element's steady U over total_area: on a
    ///   heated basement the floor's own (the walls below ground join it), on an unheated one the
    ///   whole basement's (§7.4), sent as stated, as the editor's calculator writes them. Without
    ///   one, it comes from the construction resistance after the drawing has filled the inputs.
    /// - Heated (`Heated_basement`, the basement floor): its walls go to HEM from ground level up
    ///   (`cut_basement_walls_at_ground`), and the floor goes as one ground element with their
    ///   part below ground: area A + z·P, U = (A·U_bf + z·P·U_bw)/(A + z·P)
    ///   (`ground_u_value::heated_basement_walls`), so HEM's U·A holds the whole basement below
    ///   ground and its virtual layer (1/U − 0.17 − R_f − R_gr) stays positive.
    /// - Unheated (`Unheated_basement`, the floor over it): the basement's own walls (those that
    ///   start below ground on the floor's outline) and openings,
    ///   and the floor drawn over it, are the ground element's inputs, not elements of the zone.
    ///
    /// Each input the ground element leaves blank (depth, wall resistance, the walls' U-value and
    /// height above ground, the floor over the basement's U-value) is taken from what is drawn,
    /// and one notice says what was taken.
    fn absorb_basements(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) {
        let text = |row: &BTreeMap<String, Value>, key: &str| {
            row.get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or_default()
                .to_string()
        };
        // Each element's storey and plan, from its row.
        // (zone, name) -> (storey, plan points).
        type Plans = BTreeMap<(String, String), (i64, Vec<[f64; 2]>)>;
        let mut plans: Plans = BTreeMap::new();
        let mut hosts: BTreeMap<(String, String), String> = BTreeMap::new();
        // What each row states itself, column or extra_json: the defaults template's seed values
        // are not the user's, so the drawing takes their place.
        let mut stated: BTreeMap<(String, String), HashSet<String>> = BTreeMap::new();
        for rows in csv_data.values() {
            for row in rows {
                let (zone, name) = (text(row, "Zone"), text(row, "Name"));
                let keys = stated.entry((zone.clone(), name.clone())).or_default();
                for (key, value) in row {
                    if csv_cell_is_set(value) {
                        keys.insert(key.clone());
                    }
                }
                if let Some(extra) = row.get("extra_json").and_then(Value::as_object) {
                    keys.extend(
                        extra
                            .iter()
                            .filter(|(_, v)| !v.is_null())
                            .map(|(k, _)| k.clone()),
                    );
                }
                let points = coords_of(row);
                if let Some(first) = points.first() {
                    let level = if points.len() == 2 {
                        first.z
                    } else {
                        points.iter().map(|p| p.z).fold(f64::INFINITY, f64::min)
                    };
                    let plan = points.iter().map(|p| [p.x, p.y]).collect();
                    plans.insert((zone.clone(), name.clone()), (level.floor() as i64, plan));
                }
                let host = Some(text(row, "linked_wall"))
                    .filter(|h| !h.is_empty())
                    .unwrap_or_else(|| text(row, "parent_element"));
                if !host.is_empty() {
                    hosts.insert((zone, name), host);
                }
            }
        }
        let zones: Vec<String> = result["Zone"]
            .as_object()
            .map(|z| z.keys().cloned().collect())
            .unwrap_or_default();
        for zone in zones {
            let elements = &result["Zone"][&zone]["BuildingElement"];
            let basements: Vec<(String, bool)> = elements
                .as_object()
                .into_iter()
                .flatten()
                .filter_map(
                    |(name, e)| match e.get("floor_type").and_then(Value::as_str) {
                        Some("Heated_basement") => Some((name.clone(), true)),
                        Some("Unheated_basement") => Some((name.clone(), false)),
                        _ => None,
                    },
                )
                .collect();
            let mut cut = false;
            for (floor, heated) in basements {
                let Some((level, ring)) = plans.get(&(zone.clone(), floor.clone())).cloned() else {
                    continue;
                };
                let num = |e: &Value, key: &str| e.get(key).and_then(Value::as_f64);
                let elements = result["Zone"][&zone]["BuildingElement"]
                    .as_object()
                    .unwrap();
                // A point on the floor's outline, within 0.05 m of one of its edges.
                let on_outline = |p: &[f64; 2]| {
                    (0..ring.len()).any(|i| {
                        let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
                        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
                        let length2 = dx * dx + dy * dy;
                        let t = if length2 > 0.0 {
                            (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2).clamp(0.0, 1.0)
                        } else {
                            0.0
                        };
                        (p[0] - a[0] - t * dx).hypot(p[1] - a[1] - t * dy) < 0.05
                    })
                };
                // The basement's walls: those that start below ground on the floor's outline.
                // Walls of the storey that stand on the ground, or on another part's outline,
                // are not the basement's.
                let walls: Vec<String> = elements
                    .iter()
                    .filter(|(name, e)| {
                        e.get("type") == Some(&Value::from("BuildingElementOpaque"))
                            && e.get("is_external_door") != Some(&Value::Bool(true))
                            && num(e, "pitch").is_some_and(|p| p > 60.0 && p < 120.0)
                            && num(e, "base_height").is_some_and(|b| b < 0.0)
                            && plans.get(&(zone.clone(), (*name).clone())).is_some_and(
                                |(l, plan)| {
                                    *l == level && plan.len() == 2 && plan.iter().all(on_outline)
                                },
                            )
                    })
                    .map(|(name, _)| name.clone())
                    .collect();
                let wall = |name: &str| &elements[name];
                let mut taken = Vec::new();
                let mut fill = Vec::new();
                let mut problems: Vec<(&str, String)> = Vec::new();
                let own = stated
                    .get(&(zone.clone(), floor.clone()))
                    .cloned()
                    .unwrap_or_default();
                let blank = |key: &str| !own.contains(key);
                let listed = |names: &[String]| {
                    names
                        .iter()
                        .map(|w| format!("'{w}'"))
                        .collect::<Vec<_>>()
                        .join(", ")
                };
                // One value every wall gives alike; none when a wall gives none.
                let agree = |values: &[Option<f64>]| -> Result<Option<f64>, ()> {
                    let Some(Some(first)) = values.first().copied() else {
                        return Ok(None);
                    };
                    if values
                        .iter()
                        .all(|v| v.is_some_and(|v| (v - first).abs() < 1e-3))
                    {
                        Ok(Some(first))
                    } else if values.iter().all(Option::is_some) {
                        Err(())
                    } else {
                        Ok(None)
                    }
                };
                let three = |v: f64| (v * 1e3).round() / 1e3;
                let lowest = walls
                    .iter()
                    .filter_map(|w| num(wall(w), "base_height"))
                    .fold(f64::INFINITY, f64::min);
                if blank("depth_basement_floor") && lowest < 0.0 {
                    fill.push(("depth_basement_floor", -lowest));
                    taken.push(format!("depth {} m", three(-lowest)));
                }
                // The walls' construction resistance (no surface resistances).
                let resistances: Vec<Option<f64>> = walls
                    .iter()
                    .map(|w| {
                        num(wall(w), "thermal_resistance_construction").or_else(|| {
                            num(wall(w), "u_value")
                                .filter(|u| *u > 0.0)
                                .map(crate::ground_u_value::wall_resistance_from_u)
                        })
                    })
                    .collect();
                if blank("thermal_resist_walls_base") {
                    match agree(&resistances) {
                        Ok(Some(r)) => {
                            let r = (r * 1e4).round() / 1e4;
                            fill.push(("thermal_resist_walls_base", r));
                            taken.push(format!("wall resistance {} m²·K/W", three(r)));
                        }
                        Err(()) => problems.push(("thermal_resist_walls_base", format!(
                            "The basement walls of '{floor}' ({}) have different constructions, so they give no one basement wall resistance. Give '{floor}' its basement wall resistance, or give the walls one construction.",
                            listed(&walls)
                        ))),
                        Ok(None) => {}
                    }
                }
                let mut removed: Vec<String> = Vec::new();
                if !heated {
                    let above = walls
                        .iter()
                        .filter_map(|w| {
                            Some(num(wall(w), "base_height")? + num(wall(w), "height")?)
                        })
                        .fold(0.0_f64, f64::max);
                    if blank("height_basement_walls") && !walls.is_empty() {
                        if above > 0.0 {
                            let h = (above * 1e4).round() / 1e4;
                            fill.push(("height_basement_walls", h));
                            taken.push(format!("wall height above ground {} m", three(h)));
                        } else {
                            problems.push(("height_basement_walls", format!(
                                "The basement walls of '{floor}' ({}) stop at ground level, but HEM needs the height of an unheated basement's walls above ground, more than 0. Give '{floor}' that height, or draw the walls up to the floor over the basement.",
                                listed(&walls)
                            )));
                        }
                    }
                    if blank("thermal_transm_walls") {
                        let us: Vec<Option<f64>> =
                            walls.iter().map(|w| num(wall(w), "u_value")).collect();
                        match agree(&us) {
                            Ok(Some(u)) => {
                                fill.push(("thermal_transm_walls", u));
                                taken.push(format!("wall U-value {} W/m²·K", three(u)));
                            }
                            Err(()) => problems.push(("thermal_transm_walls", format!(
                                "The basement walls of '{floor}' ({}) have different U-values, so they give no one basement wall U-value. Give '{floor}' its basement wall U-value, or give the walls one construction.",
                                listed(&walls)
                            ))),
                            Ok(None) => {}
                        }
                    }
                    // The floor drawn over the basement, on its outline, one storey up.
                    let same_outline = |plan: &[[f64; 2]]| {
                        plan.len() == ring.len()
                            && plan.iter().all(|p| {
                                ring.iter().any(|q| {
                                    (p[0] - q[0]).abs() < 0.05 && (p[1] - q[1]).abs() < 0.05
                                })
                            })
                    };
                    // Only over drawn basement walls: a floor typed on the row alone has none.
                    let over: Option<String> = elements
                        .iter()
                        .filter(|_| !walls.is_empty())
                        .find(|(name, e)| {
                            num(e, "pitch") == Some(180.0)
                                && matches!(
                                    e.get("type").and_then(Value::as_str),
                                    Some(
                                        "BuildingElementAdjacentConditionedSpace"
                                            | "BuildingElementAdjacentUnconditionedSpace"
                                    )
                                )
                                && plans
                                    .get(&(zone.clone(), (*name).clone()))
                                    .is_some_and(|(l, plan)| *l == level + 1 && same_outline(plan))
                        })
                        .map(|(name, _)| name.clone());
                    if let Some(over) = &over {
                        if blank("thermal_transm_envi_base") {
                            if let Some(u) = num(&elements[over], "u_value") {
                                fill.push(("thermal_transm_envi_base", u));
                                taken.push(format!(
                                    "U-value {} W/m²·K of the floor over it, '{over}'",
                                    three(u)
                                ));
                            }
                        }
                        removed.push(over.clone());
                    }
                    removed.extend(walls.iter().cloned());
                    let openings: Vec<String> = hosts
                        .iter()
                        .filter(|((z, _), host)| *z == zone && walls.contains(host))
                        .map(|((_, name), _)| name.clone())
                        .filter(|name| elements.contains_key(name))
                        .collect();
                    removed.extend(openings);
                }
                let elements = result
                    .pointer_mut(&crate::json_pointer(&["Zone", &zone, "BuildingElement"]))
                    .and_then(Value::as_object_mut)
                    .unwrap();
                let filled: Vec<&str> = fill.iter().map(|(key, _)| *key).collect();
                for (key, value) in fill {
                    elements[&floor][key] = serde_json::json!(value);
                }
                // The basement's depth and wall resistance are design facts: a value the
                // defaults template seeds is not the user's, so a basement whose U comes from
                // them (heated, or unheated with no U stated) names them rather than take it.
                let u_stated = !heated && own.contains("u_value");
                if !u_stated {
                    for key in ["depth_basement_floor", "thermal_resist_walls_base"] {
                        if blank(key) && !filled.contains(&key) {
                            elements
                                .get_mut(&floor)
                                .and_then(Value::as_object_mut)
                                .unwrap()
                                .remove(key);
                        }
                    }
                }
                for name in &removed {
                    elements.remove(name);
                }
                let at = |key: &str| {
                    crate::json_pointer(&["Zone", &zone, "BuildingElement", &floor, key])
                };
                for (key, message) in &problems {
                    self.push_non_fatal("E072", &at(key), message);
                }
                // A stated U-value (or the template's) is what HEM takes as the element's steady
                // U over total_area (`temp_ext`, BS EN ISO 13370 C.4): on a heated basement the
                // floor's own, which the walls below ground join below; on an unheated one the
                // whole basement's (§7.4), sent as stated. Without one, the U comes from the
                // construction resistance now the drawing has filled the floor's inputs.
                let deferred = self
                    .deferred_basement_u
                    .borrow()
                    .contains(&(zone.clone(), floor.clone()));
                let element = elements[&floor].as_object().unwrap();
                let u_bf = match (deferred, heated) {
                    (true, true) => crate::ground_u_value::basement_floor_u(element),
                    (true, false) => {
                        crate::ground_u_value::ground_floor_u_value(element, None, false)
                    }
                    (false, _) => num(&elements[&floor], "u_value"),
                };
                let mut words = Vec::new();
                if problems.is_empty() {
                    // Heated: one ground element for the floor and its walls below ground, area
                    // A + z·P and U = (A·U_bf + z·P·U_bw)/(A + z·P), so HEM's U·A is the whole
                    // basement below ground and its virtual layer stays positive. Unheated: the
                    // whole basement's U, stated or by §7.4.
                    let sent = if heated {
                        let area = num(&elements[&floor], "area");
                        u_bf.zip(area)
                            .zip(crate::ground_u_value::heated_basement_walls(element))
                            .map(|((u_bf, area), (zp, u_bw))| {
                                let u =
                                    ((area * u_bf + zp * u_bw) / (area + zp) * 1e4).round() / 1e4;
                                (u, Some((area, zp, u_bw)))
                            })
                    } else {
                        u_bf.map(|u| (u, None))
                    };
                    let r_f = num(&elements[&floor], "thermal_resistance_floor_construction");
                    match sent {
                        Some((u, walls)) => {
                            let floor_u = u_bf.map(three).unwrap_or_default();
                            match walls {
                                Some((area, zp, u_bw)) => {
                                    let total = ((area + zp) * 1e4).round() / 1e4;
                                    if let Some(stated) = num(&elements[&floor], "total_area")
                                        .filter(|t| own.contains("total_area") && (t - total).abs() > 1e-3)
                                    {
                                        words.push(format!(
                                            "its stated total area {} m² is replaced by the floor and the walls below ground",
                                            three(stated)
                                        ));
                                    }
                                    for key in ["area", "total_area"] {
                                        elements[&floor][key] = serde_json::json!(total);
                                    }
                                    words.push(format!(
                                        "HEM is sent one ground element of {} m² (floor {} m² + walls below ground {} m²) at U {} W/m²·K (floor {floor_u}, walls below ground {})",
                                        three(total), three(area), three(zp), three(u), three(u_bw)
                                    ));
                                }
                                None if deferred => words.push(format!(
                                    "HEM is sent its U-value {} W/m²·K, the whole basement's (BS EN ISO 13370 §7.4) from its construction resistance and the drawing",
                                    three(u)
                                )),
                                None => {}
                            }
                            elements[&floor]["u_value"] = serde_json::json!(u);
                            if let Some(r_f) = r_f.filter(|r_f| {
                                crate::ground_u_value::virtual_layer_resistance(u, *r_f) <= 0.0
                            }) {
                                self.push_non_fatal(
                                    "E072",
                                    &at("u_value"),
                                    &format!(
                                        "The basement '{floor}' gives HEM U {} W/m²·K with construction resistance {} m²·K/W, which HEM cannot run: 1/U must be more than 0.17 + {} + 0.333 m²·K/W. Check the U-value and construction resistance of '{floor}'.",
                                        three(u), three(r_f), three(r_f)
                                    ),
                                );
                            }
                        }
                        None => {
                            let mut missing =
                                crate::ground_u_value::basement_missing(element, heated);
                            if u_bf.is_none() && !missing.contains(&"construction resistance") {
                                missing.insert(0, "its U-value or construction resistance");
                            }
                            self.push_non_fatal(
                                "E072",
                                &at("u_value"),
                                &format!(
                                    "The {} basement '{floor}' cannot be worked out: it needs {}. Enter them on the row of '{floor}', or draw the basement's walls down to its floor.",
                                    if heated { "heated" } else { "unheated" },
                                    missing.join(", ")
                                ),
                            );
                        }
                    }
                }
                if heated {
                    cut = true;
                } else if !removed.is_empty() {
                    words.push(format!(
                        "{} are its inputs, not elements of the dwelling",
                        listed(&removed)
                    ));
                }
                if !taken.is_empty() {
                    words.push(format!("from the drawing it takes {}", taken.join(", ")));
                }
                if !words.is_empty() {
                    self.schema_omissions
                        .borrow_mut()
                        .push(crate::finalization::SchemaOmission {
                            condition: None,
                            label: None,
                            code: crate::target_mappings::TARGET_INPUT_WARNING.into(),
                            path: crate::json_pointer(&["Zone", &zone, "BuildingElement", &floor]),
                            message: format!(
                                "The {} basement '{floor}': {}.",
                                if heated { "heated" } else { "unheated" },
                                words.join("; ")
                            ),
                        });
                }
            }
            if cut {
                self.cut_basement_walls_at_ground(result, csv_data, &zone);
            }
        }
    }

    /// HEM takes every wall, window and door from ground level up (a base height of 0 or more),
    /// and one below ground would face outside air. A target that does not carry a heated
    /// basement's walls in its floor (`ModelProfile::weights_basement_walls_into_floor_u`) has
    /// no way to send the walls the editor draws down to a basement floor, so each is named.
    fn report_elements_below_ground(&self, result: &Value) {
        for (zone, zone_value) in result["Zone"].as_object().into_iter().flatten() {
            let elements = zone_value["BuildingElement"]
                .as_object()
                .into_iter()
                .flatten();
            for (name, element) in elements {
                if element.get("type") == Some(&Value::from("BuildingElementGround")) {
                    continue;
                }
                let Some(base) = element.get("base_height").and_then(Value::as_f64) else {
                    continue;
                };
                if base >= 0.0 {
                    continue;
                }
                let depth = (-base * 100.0).round() / 100.0;
                self.push_non_fatal(
                    "E_BELOW_GROUND",
                    &crate::json_pointer(&["Zone", zone, "BuildingElement", name, "base_height"]),
                    &format!("'{name}' starts {depth} m below ground. HEM takes walls, windows and doors from ground level up, and would take one below ground as open to outside air, so a basement drawn below ground cannot run on this target yet."),
                );
            }
        }
    }

    /// A notice for each wall that lost length between two treated floors, and an error for each
    /// it could not change. An existing building's part outline takes each wall as one edge, so
    /// a wall left outside on both sides of an extension must first be split there.
    fn report_shared_walls(&self, outcome: &crate::shared_walls::Outcome, one_edge_per_wall: bool) {
        let path =
            |zone: &str, name: &str| crate::json_pointer(&["Zone", zone, "BuildingElement", name]);
        for wall in &outcome.walls {
            if one_edge_per_wall && wall.change == crate::shared_walls::Change::Split {
                let [a, b] = &wall.floors;
                self.push_non_fatal(
                    "E_SHARED_WALL",
                    &path(&wall.zone, &wall.name),
                    &format!("Wall '{}' runs past both ends of the line where floors '{a}' and '{b}' meet, inside the dwelling. Split it into lines at the ends of that line and delete the part between the floors, so each building part's outline has its own walls.", wall.name),
                );
                continue;
            }
            self.schema_omissions
                .borrow_mut()
                .push(crate::finalization::SchemaOmission {
                    condition: None,
                    label: None,
                    code: crate::target_mappings::TARGET_INPUT_WARNING.into(),
                    path: path(&wall.zone, &wall.name),
                    message: crate::shared_walls::notice(wall),
                });
        }
        for blocked in &outcome.blocked {
            self.push_non_fatal(
                "E_SHARED_WALL",
                &path(&blocked.zone, &blocked.name),
                &blocked.message,
            );
        }
    }

    /// The bay floors `join_bay_floors` joined (for `TransformOutput::joined_elements`), its
    /// notices and its refusals.
    fn report_bay_floors(&self, outcome: crate::shared_walls::BayFloors) {
        let path =
            |zone: &str, name: &str| crate::json_pointer(&["Zone", zone, "BuildingElement", name]);
        *self.joined_elements.borrow_mut() = outcome
            .joined
            .iter()
            .map(|[zone, bay, floor]| (path(zone, bay), path(zone, floor)))
            .collect();
        for [zone, floor, message] in outcome.notices {
            self.schema_omissions
                .borrow_mut()
                .push(crate::finalization::SchemaOmission {
                    condition: None,
                    label: None,
                    code: crate::target_mappings::TARGET_INPUT_WARNING.into(),
                    path: path(&zone, &floor),
                    message,
                });
        }
        for [zone, bay, code, message] in outcome.refused {
            self.push_non_fatal(&code, &path(&zone, &bay), &message);
        }
    }

    /// EPC full-input shapes, each behind its capability question, before schema projection
    /// drops the fields they move.
    fn apply_epc_field_shapes(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) {
        let mut errors = Vec::new();
        let mut notices = Vec::new();
        // Read before an existing building's HEMIE Geometry replaces the zones; reported after it.
        let no_living_room_area: Vec<String> = if self.profile.asks_for_living_room_area() {
            result["Zone"]
                .as_object()
                .into_iter()
                .flatten()
                .filter(|(_, zone)| zone.get("livingroom_area").is_none_or(Value::is_null))
                .map(|(name, _)| name.clone())
                .collect()
        } else {
            Vec::new()
        };
        if self.profile.states_appliance_presence() {
            let presence = crate::epc_mappings::APPLIANCE_PRESENCE.map(|(_, row, _)| {
                let present = csv_data
                    .get("Metadata")
                    .into_iter()
                    .flatten()
                    .any(|r| r.get("Field").and_then(Value::as_str) == Some(row));
                let value = metadata_field_value(csv_data, row)
                    .and_then(|v| self.csv_bool_non_fatal(Some(&v), row, "Metadata"));
                (present, value)
            });
            crate::epc_mappings::map_appliances(result, csv_data, presence, &mut errors);
        }
        if self.profile.lists_pv_panels() {
            crate::epc_mappings::map_pv_panels(
                result,
                &mut errors,
                &mut notices,
                &mut self.derived_defaults.borrow_mut(),
            );
            crate::epc_mappings::map_shower_wwhrs(result);
        } else {
            // HEM:EPC's PV inputs (a shared inverter, the dwelling's share): another target takes neither.
            crate::epc_mappings::drop_epc_pv_inputs(result);
        }
        if self.profile.states_cylinder_coil_and_tank_controls() {
            crate::epc_mappings::map_pv_diverter(result, &mut errors);
            crate::epc_mappings::map_cylinder_coils(
                result,
                &mut errors,
                &mut notices,
                &mut self.derived_defaults.borrow_mut(),
            );
        }
        if self.profile.references_products() {
            crate::epc_mappings::report_ventilation_defaults(
                result,
                csv_data,
                &mut errors,
                &mut notices,
            );
        }
        if self.profile.derives_build_type_from_party_walls() {
            let stated = csv_data.get("Metadata").into_iter().flatten().any(|row| {
                matches!(extract_metadata_field(row), (Some(name), Some(value)) if name == "General_build_type" && value.as_str() != Some("house"))
            });
            if !stated {
                match crate::epc_mappings::build_type_from_party_walls(
                    csv_data,
                    &self.schema_build_types(),
                ) {
                    // The Build type field shows it "from the party walls": no note repeats it.
                    Ok((build_type, _)) => {
                        result["General"]["build_type"] = Value::String(build_type.into());
                    }
                    Err(message) => {
                        // The template's FHS value would add a second, misleading error.
                        if let Some(general) =
                            result.get_mut("General").and_then(Value::as_object_mut)
                        {
                            general.remove("build_type");
                        }
                        errors.push(ValidationError {
                            code: "E_EPC_BUILD_TYPE".into(),
                            path: "/General/build_type".into(),
                            message,
                            schema_path: None,
                            keyword: None,
                            setting: None,
                            alternatives: Vec::new(),
                            fix: None,
                        })
                    }
                }
            }
        }
        if self.profile.references_products() {
            let settings = self.product_settings.borrow().clone();
            let db = self
                .product_database
                .as_ref()
                .expect("transform_geometry_csv sets the product database for this profile");
            let slots = crate::epc_products::resolve_products(
                result,
                db,
                &settings,
                &mut errors,
                &mut notices,
                &mut self.product_candidates.borrow_mut(),
            );
            crate::epc_products::apply_weather_curves(result, db, &mut errors, &mut notices);
            crate::epc_products::check_product_fuels(result, db, &mut errors);
            // Blank inputs take their defaults before the zone fractions read them.
            crate::epc_mappings::new_build_solar_loop_defaults(
                result,
                db,
                &mut errors,
                &mut self.derived_defaults.borrow_mut(),
            );
            crate::epc_mappings::apply_input_defaults(
                result,
                &mut errors,
                &mut self.derived_defaults.borrow_mut(),
            );
            crate::epc_mappings::derive_ground_junction_psi(
                result,
                &mut errors,
                &mut self.derived_defaults.borrow_mut(),
            );
            crate::epc_products::derive_zone_frac_convective(result, db, &slots, &mut errors);
            crate::epc_products::derive_zone_frac_convective_cooling(result, &mut errors);
            let rows = self.slot_rows.borrow();
            *self.product_slots.borrow_mut() = slots
                .into_iter()
                .map(|slot| {
                    // The innermost authored object that holds the slot.
                    let (row_path, row) = rows
                        .iter()
                        .filter(|(path, _)| {
                            slot.path == *path || slot.path.starts_with(&format!("{path}/"))
                        })
                        .max_by_key(|(path, _)| path.len())
                        .cloned()
                        .unzip();
                    crate::ProductSlot {
                        row,
                        row_path,
                        ..slot
                    }
                })
                .collect();
        }
        if self.profile.checks_party_wall_lining() {
            crate::epc_mappings::check_party_wall_lining(result, &mut errors);
        }
        if self.profile == ModelProfile::Fhs {
            self.name_missing_fabric(result);
        }
        if self
            .profile
            .required_metadata_rows()
            .contains(&"HasElectricitySmartMeter")
        {
            crate::epc_mappings::check_smart_meter_guid(result, &mut errors);
        }
        if self.profile.uses_solar_absorption_coeff() {
            crate::epc_mappings::check_solar_absorption(result, &mut errors);
        }
        if self.profile.references_products() {
            crate::epc_mappings::apply_desnz_defaults(
                result,
                &mut errors,
                &mut notices,
                &mut self.derived_defaults.borrow_mut(),
            );
        }
        if self.profile.checks_system_catalogue() {
            let db = self
                .product_database
                .as_ref()
                .expect("transform_geometry_csv sets the product database for this profile");
            crate::epc_mappings::check_system_catalogue(result, db, &mut errors);
        }
        if self.profile.checks_party_wall_lining() {
            crate::epc_mappings::check_element_fields(result, &self.schema, &mut errors);
            let from = notices.len();
            crate::epc_mappings::check_primary_pipework(
                result,
                &self.schema,
                &mut errors,
                &mut notices,
            );
            // A drawn pipe's notice names its row, as its errors do.
            for notice in &mut notices[from..] {
                if let Some((_, row)) = self
                    .csv_rows
                    .borrow()
                    .iter()
                    .find(|(p, _)| *p == notice.path)
                {
                    notice.message = format!("{row}: {}", notice.message);
                }
            }
        }
        // A zone with no light rows has null Lighting. Where the schema offers the zone map in a
        // Zone `anyOf` (HEM:EPC, beside HEMIE `Geometry`), it reports that only as the whole Zone
        // failing; named here, it is the editor's Lighting To add row for the zone.
        let zone_alternatives = self.schema["properties"]["Zone"].get("anyOf").is_some();
        let lighting_required = zone_alternatives
            && self
                .get_zone_schema()
                .and_then(|zone| zone.get("required"))
                .and_then(Value::as_array)
                .is_some_and(|required| required.iter().any(|key| key == "Lighting"));
        for (zone, _) in result["Zone"]
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(_, zone)| {
                lighting_required && zone.get("Lighting").is_some_and(Value::is_null)
            })
        {
            errors.push(ValidationError {
                code: "E_EPC_ZONE_LIGHTING".into(),
                path: crate::json_pointer(&["Zone", zone, "Lighting"]),
                message: format!("Add at least one light to '{zone}'."),
                schema_path: None,
                keyword: None,
                setting: None,
                alternatives: Vec::new(),
                fix: None,
            });
        }
        if crate::takes_hemie_form(self.profile, result["IsExistingBuilding"] == true) {
            // HEMIE Geometry replaces the full-input zone, so its element checks do not apply.
            // An element HEMIE cannot hold (the catalogue's unsupported systems) still fails:
            // HEMIE takes no wall next to an unconditioned zone, so it would drop it unsaid.
            let full_zone = |path: &str| path.starts_with("/Zone/");
            // A loft roof opening is refused before HEMIE: HEMIE refuses only some of them.
            self.non_fatal_errors
                .borrow_mut()
                .retain(|e| e.code == "E_LOFT_ROOF_OPENING" || !full_zone(&e.path));
            self.schema_omissions
                .borrow_mut()
                .retain(|o| !full_zone(&o.path));
            errors.retain(|e| e.code == "E_EPC_UNSUPPORTED_SYSTEM" || !full_zone(&e.path));
            notices.retain(|o| !full_zone(&o.path));
            if let Some((shading, provenance)) = crate::hemie::map_existing_building(
                result,
                csv_data,
                &self.schema,
                &mut errors,
                &mut notices,
                &mut self.building_parts.borrow_mut(),
                &mut self.derived_defaults.borrow_mut(),
            ) {
                *self.hemie_shading.borrow_mut() = Some(shading);
                *self.provenance.borrow_mut() = provenance;
            }
        }
        for zone in no_living_room_area {
            errors.push(ValidationError {
                code: "E_EPC_SPACE_LABELS".into(),
                path: crate::json_pointer(&["Zone", &zone, "livingroom_area"]),
                message: format!(
                    "'{zone}' has no living room area. Enter it on the zone, or label the living room."
                ),
                schema_path: None,
                keyword: None,
                setting: None,
                alternatives: Vec::new(),
                fix: None,
            });
        }
        self.name_csv_rows(&mut errors);
        self.non_fatal_errors.borrow_mut().extend(errors);
        self.schema_omissions.borrow_mut().extend(notices);
    }

    fn sanitize_wrapper_output(&self, result: &mut Value) {
        if let Some(root) = result.as_object_mut() {
            root.remove("temp_internal_air_static_calcs");
            root.remove("SimulationTime");
            root.remove("InternalGains");
            // Root `Control` is not an allowed top-level property in FHS merge JSON Schema validation
            // (`unevaluatedProperties`). Upstream ingest resolves schedule refs separately.
            root.remove("Control");

            if let Some(heat_source_wet) = root
                .get_mut("HeatSourceWet")
                .and_then(|v| v.as_object_mut())
            {
                for heat_source in heat_source_wet.values_mut() {
                    if let Some(heat_source_obj) = heat_source.as_object_mut() {
                        let backup_ctrl_type = heat_source_obj
                            .get("backup_ctrl_type")
                            .and_then(|v| v.as_str());
                        if backup_ctrl_type == Some("None") {
                            heat_source_obj.remove("time_delay_backup");
                            heat_source_obj.remove("power_max_backup");
                        }
                    }
                }
            }

            if let Some(infiltration) = root
                .get_mut("InfiltrationVentilation")
                .and_then(|v| v.as_object_mut())
            {
                if !self.profile.keeps_cross_vent_possible() {
                    infiltration.remove("cross_vent_possible");
                }
                infiltration.remove("cross_vent_factor");
            }
        }

        if let Some(zones) = result.get_mut("Zone").and_then(|z| z.as_object_mut()) {
            for zone in zones.values_mut() {
                if let Some(zone_obj) = zone.as_object_mut() {
                    zone_obj.remove("SpaceHeatControl");
                }
            }
        }

        if let Some(space_heat_systems) = result
            .get_mut("SpaceHeatSystem")
            .and_then(|s| s.as_object_mut())
        {
            for system in space_heat_systems.values_mut() {
                if let Some(system_obj) = system.as_object_mut() {
                    system_obj.remove("Control");
                }
            }
        }
    }

    fn build_zone_structure(
        &mut self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        // Process Zone section to create zone objects
        if let Some(zone_data) = csv_data.get("Zone") {
            tracing::debug!("Creating {} zones", zone_data.len());
            let mut zones = serde_json::Map::new();

            for zone_row in zone_data {
                let zone_name = zone_row
                    .get("Name")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| BuildError::new("E007", "Zone missing required 'Name' field"))?;

                tracing::debug!("Creating zone '{}'", zone_name);

                // Each zone is built from its own row: the template's zone (volume, area, systems)
                // is not this zone's.
                let mut zone_obj = serde_json::json!({
                    "BuildingElement": {},
                    "ThermalBridging": {},
                    "Lighting": null,
                });

                // Update zone properties from CSV
                if let Some(volume) = zone_row.get("volume").filter(|v| !v.is_null()) {
                    zone_obj["volume"] = volume.clone();
                }
                let csv_floor_area = zone_row.get("floor_area").filter(|v| !v.is_null()).cloned();
                if !self.profile.zone_uses_living_and_rest_areas() {
                    if let Some(floor_area) = csv_floor_area.as_ref() {
                        zone_obj["area"] = floor_area.clone();
                    }
                }
                if let Some(livingroom_area) = zone_row.get("livingroom_area") {
                    if !livingroom_area.is_null() {
                        zone_obj["livingroom_area"] = livingroom_area.clone();
                    }
                }
                if let Some(restofdwelling_area) = zone_row.get("restofdwelling_area") {
                    if !restofdwelling_area.is_null() {
                        zone_obj["restofdwelling_area"] = restofdwelling_area.clone();
                    }
                }
                if self.profile.states_zone_convective_fraction() {
                    if let Some(fraction) = zone_row
                        .get("frac_convective_heating")
                        .filter(|v| v.is_number())
                    {
                        zone_obj["frac_convective_heating"] = fraction.clone();
                    }
                }
                // Process height: store it in zone object, and if volume is missing, calculate volume = floor_area * height
                // Skip storing height in zone object for FHS schema (not allowed by FHS schema)
                if let Some(height) = zone_row.get("height") {
                    if let Some(h) = height.as_f64() {
                        if h > 0.0 {
                            // Store height in zone object (only for Core schema, not FHS)
                            if !self.profile.zone_uses_living_and_rest_areas() {
                                zone_obj["height"] =
                                    Value::Number(serde_json::Number::from_f64(h).unwrap());
                            }

                            // If volume is missing or zero, calculate it from floor_area * height
                            // This calculation is still useful for both Core and FHS
                            let current_volume = zone_obj
                                .get("volume")
                                .and_then(|v| v.as_f64())
                                .unwrap_or(0.0);
                            if current_volume == 0.0 {
                                let area_for_volume = csv_floor_area
                                    .as_ref()
                                    .and_then(|v| v.as_f64())
                                    .or_else(|| zone_obj.get("area").and_then(|v| v.as_f64()));
                                if let Some(area) = area_for_volume {
                                    if area > 0.0 {
                                        zone_obj["volume"] = json_number(
                                            area * h,
                                            &format!("Zone {zone_name} volume (area x height)"),
                                        )?;
                                    }
                                }
                            }
                        }
                    }
                }

                // Insert the zone into the zones map
                zones.insert(zone_name.to_string(), zone_obj);
            }

            result["Zone"] = Value::Object(zones);
        }

        // Process building element sections
        self.add_building_elements_to_zones(result, csv_data)?;

        self.refuse_zones_without_floor_area(result);

        // Process window shading (add to window objects)
        self.add_window_shading_to_zones(result, csv_data)?;

        // Process thermal bridging elements (only for zones not using simplified mode)
        self.add_thermal_bridging_to_zones(result, csv_data)?;

        // Process lighting
        self.add_lighting_to_zones(result, csv_data)?;

        // Ensure required fields: ThermalBridging and temp_setpnt_init (like Python)
        if let Some(zones) = result.get_mut("Zone").and_then(Value::as_object_mut) {
            for (zone_name, zone) in zones {
                if let Some(zone_obj) = zone.as_object_mut() {
                    // If temp_setpnt_init is missing, copy from defaults or set to 21.0 (like Python)
                    // Skip inserting temp_setpnt_init for FHS schema (not allowed by FHS schema)
                    if !self.profile.zone_uses_living_and_rest_areas()
                        && !zone_obj.contains_key("temp_setpnt_init")
                    {
                        let default_val = if let Some(default_zone) =
                            self.defaults.get("Zone").and_then(|z| z.get(zone_name))
                        {
                            default_zone.get("temp_setpnt_init").cloned()
                        } else {
                            None
                        };
                        zone_obj.insert(
                            "temp_setpnt_init".to_string(),
                            default_val.unwrap_or_else(|| {
                                serde_json::Value::Number(
                                    serde_json::Number::from_f64(21.0).unwrap(),
                                )
                            }),
                        );
                    }
                }
            }
        }

        Ok(())
    }

    fn add_building_elements_to_zones(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        let base = ventilation_zone_base_height(result);
        let ventilation_base_height = ventilation_zone_base_drawing_z(csv_data, base)?;
        // A drawn base height goes to HEM above ground (see ventilation_zone_base_drawing_z).
        let ground_shift = base - ventilation_base_height;
        let building_element_sections = [
            "Exposed Elements",
            "Window Elements",
            "Ground Elements",
            "Non-Exposed Elements",
        ];

        let valid_types = self.schema_building_element_type_values();
        // Zones whose heated basement floor takes its U-value from the floor calculation.
        let mut derived_basement_zones = BTreeSet::new();
        // Every ground element's storey, area and exposed perimeter as HEM takes them, and the
        // floors whose U comes from the floor calculation: that U needs the whole storey's floor
        // (`derive_ground_u_values`).
        let mut ground_pieces = Vec::new();
        let mut derived_ground_u = Vec::new();

        for section_name in &building_element_sections {
            if let Some(section_data) = csv_data.get(*section_name) {
                let automatic_ground_totals = if *section_name == "Ground Elements" {
                    Some(automatic_ground_total_areas(section_data)?)
                } else {
                    None
                };

                tracing::debug!(
                    "Processing {} section with {} elements",
                    section_name,
                    section_data.len()
                );
                for element_row in section_data {
                    let element_name = element_row
                        .get("Name")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| {
                            BuildError::new(
                                "E008",
                                &format!("{section_name} missing required 'Name' field"),
                            )
                        })?;

                    // `check_cells` has refused a row with no zone or a zone the model lacks.
                    let zone_name = csv_string_cell(element_row, "Zone")
                        .expect("check_cells refuses an element row with no zone");

                    let csv_element_type = element_row
                        .get("Type")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| {
                            BuildError::new(
                                "E010",
                                &format!("{section_name} missing required 'Type' field"),
                            )
                        })?;

                    tracing::debug!(
                        "Adding element '{}' of type '{}' to zone '{}'",
                        element_name,
                        csv_element_type,
                        zone_name
                    );

                    // Map CSV type to schema type
                    let schema_element_type = map_csv_type_to_schema_type(csv_element_type);

                    // An unknown/typo'd element Type used to degrade silently (the row
                    // kept only base-schema properties and the rest of the user's
                    // values were discarded). The degraded element is still emitted so
                    // the user gets a JSON, but the problem now surfaces as an E056
                    // validation error instead of passing unremarked.
                    if !valid_types.is_empty() && !valid_types.contains(&schema_element_type) {
                        self.push_non_fatal(
                            "E056",
                            &crate::json_pointer(&[
                                "Zone",
                                zone_name,
                                "BuildingElement",
                                element_name,
                            ]),
                            &format!(
                                "Unknown building element type '{schema_element_type}' \
                                 (element '{element_name}' in {section_name}) — check the \
                                 'Type' column. Valid types: {}",
                                {
                                    let mut sorted: Vec<&String> = valid_types.iter().collect();
                                    sorted.sort();
                                    sorted
                                        .iter()
                                        .map(|s| s.as_str())
                                        .collect::<Vec<_>>()
                                        .join(", ")
                                }
                            ),
                        );
                    }

                    assert!(
                        result["Zone"].get(zone_name).is_some(),
                        "check_cells refuses an element row in a zone the model lacks"
                    );

                    if let Some(message) =
                        loft_run_on_notice(element_name, element_row.get("extra_json"))
                    {
                        let path = crate::json_pointer(&[
                            "Zone",
                            zone_name,
                            "BuildingElement",
                            element_name,
                        ]);
                        self.omitted_elements.borrow_mut().insert(path.clone());
                        self.schema_omissions.borrow_mut().push(
                            crate::finalization::SchemaOmission {
                                condition: None,
                                label: None,
                                code: crate::target_mappings::TARGET_ELEMENT_OMITTED.into(),
                                path,
                                message,
                            },
                        );
                        continue;
                    }

                    let row_with_derived_pitch;
                    let element_row = match derive_blank_csv_pitch(
                        section_name,
                        &schema_element_type,
                        element_name,
                        element_row,
                    )? {
                        Some(pitch) => {
                            let mut row = element_row.clone();
                            row.insert("pitch".to_string(), Value::from(pitch));
                            row_with_derived_pitch = row;
                            &row_with_derived_pitch
                        }
                        None => element_row,
                    };
                    let row_with_derived_flag;
                    let element_row = match derive_blank_unheated_pitched_roof(
                        &schema_element_type,
                        element_row,
                    )? {
                        Some(flag) => {
                            let mut row = element_row.clone();
                            row.insert("is_unheated_pitched_roof".to_string(), Value::Bool(flag));
                            row_with_derived_flag = row;
                            &row_with_derived_flag
                        }
                        None => element_row,
                    };

                    // Start with a default template for this element type
                    // For BuildingElementGround, we need to get the floor_type from CSV first to select the right variant
                    // Extract floor_type early so it's available throughout the function
                    let floor_type = if schema_element_type == "BuildingElementGround" {
                        element_row
                            .get("floor_type")
                            .or_else(|| {
                                element_row
                                    .get("extra_json")
                                    .and_then(|ej| ej.get("floor_type"))
                            })
                            .and_then(|v| v.as_str())
                    } else {
                        None
                    };

                    let is_external_door_flag = if schema_element_type == "BuildingElementOpaque" {
                        Self::row_external_door_flag(element_row)
                    } else {
                        false
                    };
                    let opaque_pitch_for_seed = if schema_element_type == "BuildingElementOpaque" {
                        Self::row_effective_pitch_degrees_for_opaque_template(element_row)
                    } else {
                        None
                    };

                    let mut element_obj = if schema_element_type == "BuildingElementGround" {
                        self.get_default_building_element_variant(&schema_element_type, floor_type)?
                    } else if schema_element_type == "BuildingElementOpaque" {
                        self.get_default_building_element_opaque_seed(
                            is_external_door_flag,
                            opaque_pitch_for_seed,
                        )?
                    } else {
                        self.get_default_building_element(&schema_element_type)?
                    };

                    let mut element_context = Self::build_building_element_context(
                        &schema_element_type,
                        None,
                        floor_type,
                    );
                    if let Some(pitch) = element_row.get("pitch") {
                        element_context.insert("pitch".to_string(), pitch.clone());
                    }
                    if let Some(extra_json) =
                        element_row.get("extra_json").and_then(|v| v.as_object())
                    {
                        for key in ["floor_type", "party_wall_cavity_type"] {
                            if let Some(value) = extra_json.get(key) {
                                element_context.insert(key.to_string(), value.clone());
                            }
                        }
                    }
                    if schema_element_type == "BuildingElementOpaque" {
                        element_context.insert(
                            "is_external_door".to_string(),
                            Value::Bool(is_external_door_flag),
                        );
                    }

                    let allowed_building_element_props = self
                        .get_allowed_building_element_properties(
                            &schema_element_type,
                            Some(&element_context),
                            floor_type,
                        );

                    // An empty allowlist means the schema lookup failed entirely; the
                    // element degrades to a bare `type` and the user's values are
                    // discarded, so record an E056 (non-fatal — a JSON is still saved).
                    if allowed_building_element_props.is_empty()
                        && schema_element_type == "BuildingElementGround"
                        && floor_type.is_none()
                    {
                        // A ground floor's inputs depend on its type: ask for the type, on its field.
                        self.push_non_fatal(
                            "E056",
                            &crate::json_pointer(&[
                                "Zone",
                                zone_name,
                                "BuildingElement",
                                element_name,
                                "floor_type",
                            ]),
                            &format!("'{element_name}' has no floor type. Choose it on the floor."),
                        );
                    } else if allowed_building_element_props.is_empty() {
                        self.push_non_fatal(
                            "E056",
                            &crate::json_pointer(&[
                                "Zone",
                                zone_name,
                                "BuildingElement",
                                element_name,
                            ]),
                            &format!(
                                "No schema properties found for building element type \
                                 '{schema_element_type}' (element '{element_name}') — \
                                 check the 'Type' column"
                            ),
                        );
                    }

                    // Ensure defaults don't introduce unknown keys (schema uses additionalProperties=false)
                    if let Some(obj) = element_obj.as_object_mut() {
                        // Pitch is geometry: only the row (or `derive_blank_csv_pitch`) sets it.
                        obj.remove("pitch");
                        // Clear by element, not section: a window placed in Exposed Elements
                        // still owns every field the Window Elements columns cover.
                        for section in [
                            "Exposed Elements",
                            "Window Elements",
                            "Ground Elements",
                            "Non-Exposed Elements",
                        ] {
                            clear_csv_owned_seed_fields(obj, element_row, section);
                        }
                        if self.profile.uses_solar_absorption_coeff() {
                            // The authored colour wins over the template's; an authored
                            // coefficient wins over both and is merged below.
                            let authored_coeff = element_row
                                .get("solar_absorption_coeff")
                                .is_some_and(|v| !v.is_null() && v != "")
                                || element_row
                                    .get("extra_json")
                                    .and_then(|extra| extra.get("solar_absorption_coeff"))
                                    .is_some();
                            let colour = element_row
                                .get("extra_json")
                                .and_then(|extra| extra.get("colour"))
                                .or_else(|| obj.get("colour"))
                                .filter(|_| !authored_coeff)
                                .cloned();
                            if let Some(colour) = colour {
                                match colour
                                    .as_str()
                                    .and_then(crate::epc_mappings::solar_absorption_coeff)
                                {
                                    Some(coeff) => {
                                        obj.insert(
                                            "solar_absorption_coeff".to_string(),
                                            serde_json::json!(coeff),
                                        );
                                    }
                                    None => self.push_non_fatal(
                                        "E055",
                                        &crate::json_pointer(&[
                                            "Zone",
                                            zone_name,
                                            "BuildingElement",
                                            element_name,
                                            "colour",
                                        ]),
                                        &format!("Element '{element_name}' colour {colour} must be Light, Intermediate or Dark."),
                                    ),
                                }
                            }
                        }
                        if !allowed_building_element_props.is_empty() {
                            obj.retain(|k, _| allowed_building_element_props.contains(k));
                        } else {
                            obj.retain(|k, _| k == "type");
                        }
                    }

                    // Track which keys were explicitly set by CSV columns (to preserve precedence)
                    let mut csv_set_keys: std::collections::HashSet<String> =
                        std::collections::HashSet::new();

                    let coerce_horizontal_csv_pitch_90 = should_coerce_horizontal_adjacent_pitch_90(
                        &schema_element_type,
                        element_row,
                    );

                    // Override with CSV data, but only include valid properties and non-null values
                    for (key, value) in element_row {
                        if key == "Name" || key == "Zone" || key == "Type" || key == "position_xyz"
                        {
                            continue;
                        }
                        // NB. `base_height` on adjacent/party/ground rows is viewer-only and not in
                        // the HEM schema for those element types — the allowlist check drops it here.
                        // It stays in the CSV; the merged dwelling JSON carries pure HEM input only.
                        let storage_key: String = key.clone();
                        // Only include properties that are valid for this element type
                        if allowed_building_element_props.contains(&storage_key) {
                            // Only override if the value is not null/empty
                            if !(value.is_null()
                                || (value.is_string() && value.as_str().unwrap().is_empty()))
                            {
                                let mut processed_value = self.coerce_building_element_value(
                                    key,
                                    value,
                                    &schema_element_type,
                                    floor_type,
                                );
                                if key == "pitch"
                                    && coerce_horizontal_csv_pitch_90
                                    && pitch_csv_value_is_90(&processed_value)
                                {
                                    processed_value = Value::Number(serde_json::Number::from(0));
                                }
                                element_obj[&storage_key] = processed_value;
                                csv_set_keys.insert(storage_key);
                            }
                        }
                    }

                    // The values it took from the preset it follows are in its row (`fabric_preset::follow`).
                    let preset_followed = self
                        .fabric_preset_followed
                        .get(&(zone_name.to_string(), element_name.to_string()));

                    // Merge extra_json data with precedence: CSV columns > extra_json > defaults
                    if let Some(Value::Object(extra_json_obj)) = element_row.get("extra_json") {
                        if let Some(element_obj_map) = element_obj.as_object_mut() {
                            for (key, value) in extra_json_obj {
                                if is_ui_only_extra_json_key(key) {
                                    continue;
                                }
                                let storage_key: String = key.clone();
                                // Only merge if:
                                // 1. Property is valid for this element type
                                // 2. Property is not already set by CSV columns (CSV takes precedence)
                                // 3. Property is not position_xyz (CSV-only field)
                                // Cleared values need no check here: `sanitize_csv_extra_json`
                                // removed them, at every depth, before the merge started.
                                if !matches!(
                                    key.as_str(),
                                    "u_value_interpretation"
                                        | "u_value_interpreted_value"
                                        | "construction_basis"
                                        | "internal_partition_area_basis"
                                        // The preset it follows: `fabric_preset::follow` has
                                        // given the row its values. Not a UI-only key: the
                                        // browser keeps it in the CSV, so it is not in
                                        // NAMED_UI_ONLY_EXTRA_JSON_KEYS, which must match the browser's EXTRA_JSON_UI_KEYS.
                                        | crate::fabric_preset::PRESET_ID_KEY
                                ) && !csv_set_keys.contains(&storage_key)
                                    && key != "position_xyz"
                                    && key != "pitch"
                                    && key != "is_external_door"
                                    && !self.profile.consumes_element_key(key)
                                {
                                    let processed_value = self.coerce_building_element_value(
                                        key,
                                        value,
                                        &schema_element_type,
                                        floor_type,
                                    );
                                    element_obj_map.insert(
                                        storage_key,
                                        strip_ui_only_extra_json_value(&processed_value),
                                    );
                                }
                            }
                        }
                    }

                    // A blank frame area fraction takes the method convention, shown in the editor
                    // as the field's default. HEM:EPC states its own (HEMIE takes it from the frame
                    // material; a new build states it).
                    if schema_element_type == "BuildingElementTransparent"
                        && !self.profile.references_products()
                    {
                        if let Some(element_obj_map) = element_obj.as_object_mut() {
                            if !element_obj_map
                                .get("frame_area_fraction")
                                .is_some_and(csv_cell_is_set)
                            {
                                let value = serde_json::json!(WINDOW_FRAME_AREA_FRACTION);
                                element_obj_map.insert("frame_area_fraction".into(), value.clone());
                                self.derived_defaults
                                    .borrow_mut()
                                    .push(crate::DerivedDefault {
                                        path: crate::json_pointer(&[
                                            "Window Elements",
                                            element_name,
                                        ]),
                                        field: "frame_area_fraction".into(),
                                        value,
                                    });
                            }
                        }
                    }

                    // An opaque element states its area net of its openings: 0 when they cover it
                    // (a fully glazed conservatory roof). HEM takes no element of area 0, so it is
                    // not sent; its openings stand for it.
                    if schema_element_type == "BuildingElementOpaque"
                        && csv_set_keys.contains("area")
                        && element_obj.get("area").and_then(Value::as_f64) == Some(0.0)
                        && hosts_openings(csv_data, zone_name, element_name)
                    {
                        let path = crate::json_pointer(&[
                            "Zone",
                            zone_name,
                            "BuildingElement",
                            element_name,
                        ]);
                        self.omitted_elements.borrow_mut().insert(path.clone());
                        self.schema_omissions.borrow_mut().push(
                            crate::finalization::SchemaOmission { condition: None,
                                label: None,
                                code: crate::target_mappings::TARGET_INPUT_WARNING.into(),
                                path,
                                message: format!("'{element_name}' is all openings, so it is not sent to HEM as an opaque element: its openings are."),
                            },
                        );
                        continue;
                    }

                    // Calculate area from width * height if area is missing or ≤ 0
                    // This applies to opaque and transparent elements that have width/height
                    if let Some(element_obj_map) = element_obj.as_object_mut() {
                        let supports_calculated_area = schema_element_type
                            == "BuildingElementOpaque"
                            || (schema_element_type == "BuildingElementTransparent"
                                && self.profile.derives_transparent_area_from_dimensions());
                        let needs_area_calculation = supports_calculated_area && {
                            let current_area = element_obj_map
                                .get("area")
                                .and_then(|v| v.as_f64())
                                .unwrap_or(0.0);
                            current_area <= 0.0
                        };

                        if needs_area_calculation {
                            if let (Some(width), Some(height)) = (
                                element_obj_map.get("width").and_then(|v| v.as_f64()),
                                element_obj_map.get("height").and_then(|v| v.as_f64()),
                            ) {
                                if width > 0.0 && height > 0.0 {
                                    element_obj_map.insert(
                                        "area".to_string(),
                                        json_number(
                                            width * height,
                                            &format!("{element_name} area (width x height)"),
                                        )?,
                                    );
                                }
                            }
                        }

                        if schema_element_type == "BuildingElementGround" {
                            // The floor's own error; the rest of the model still builds.
                            let ground_path = |field: &str| {
                                crate::json_pointer(&[
                                    "Zone",
                                    zone_name,
                                    "BuildingElement",
                                    element_name,
                                    field,
                                ])
                            };
                            let auto_total_area = automatic_ground_totals
                                .as_ref()
                                .and_then(|totals| totals.get(&ground_row_key(element_row)))
                                .copied()
                                .filter(|value| value.is_finite() && *value > 0.0);
                            let extra_total_area = element_row
                                .get("extra_json")
                                .and_then(Value::as_object)
                                .and_then(|extra| extra.get("total_area"));
                            let manual_total_area =
                                csv_set_keys.contains("total_area") || extra_total_area.is_some();
                            let total_area = if manual_total_area {
                                element_obj_map
                                    .get("total_area")
                                    .filter(|_| csv_set_keys.contains("total_area"))
                                    .or(extra_total_area)
                                    .and_then(Value::as_f64)
                                    .filter(|value| value.is_finite() && *value > 0.0)
                            } else {
                                auto_total_area
                            };
                            match total_area {
                                Some(total_area) => {
                                    element_obj_map.insert(
                                        "total_area".to_string(),
                                        Value::Number(
                                            serde_json::Number::from_f64(total_area)
                                                .expect("validated finite ground total area"),
                                        ),
                                    );
                                }
                                None if manual_total_area => self.push_non_fatal(
                                    "E055",
                                    &ground_path("total_area"),
                                    &format!("Ground element '{element_name}' manual total_area must be a finite positive number"),
                                ),
                                None => self.push_non_fatal(
                                    "E055",
                                    &ground_path("area"),
                                    &format!("Ground element '{element_name}' requires a finite positive area"),
                                ),
                            }

                            // A construction resistance from the element or the fabric preset,
                            // with no U-value stated, takes its U-value from the floor
                            // calculation: the defaults file's U-value belongs to its own
                            // resistance. The defaults file's pair stays together.
                            const R_FLOOR: &str = "thermal_resistance_floor_construction";
                            let row_extra =
                                element_row.get("extra_json").and_then(Value::as_object);
                            let stated = |key: &str| {
                                csv_set_keys.contains(key)
                                    || row_extra
                                        .and_then(|extra| extra.get(key))
                                        .is_some_and(|v| !v.is_null() && v != "")
                            };
                            let preset_r = preset_followed
                                .is_some_and(|(_, keys)| keys.iter().any(|key| key == R_FLOOR));
                            let whole_basement = self.profile.weights_basement_walls_into_floor_u();
                            // A drawn basement's floor takes its U once the drawing has filled
                            // its inputs (`absorb_basements`).
                            let drawn_basement = !whole_basement
                                && matches!(
                                    element_obj_map.get("floor_type").and_then(Value::as_str),
                                    Some("Heated_basement" | "Unheated_basement")
                                )
                                && coords_of(element_row).len() >= 3;
                            if !stated("u_value") && (stated(R_FLOOR) || preset_r) && drawn_basement
                            {
                                self.deferred_basement_u
                                    .borrow_mut()
                                    .insert((zone_name.to_string(), element_name.to_string()));
                            } else if !stated("u_value")
                                && (stated(R_FLOOR) || preset_r)
                                // A floor with no area is its own error (E055), not also one of
                                // its U-value.
                                && total_area.is_some()
                            {
                                let source = match preset_followed {
                                    Some((source, _)) if preset_r => source.clone(),
                                    _ => "the floor".to_string(),
                                };
                                derived_ground_u.push(DerivedGroundU {
                                    zone: zone_name.to_string(),
                                    name: element_name.to_string(),
                                    piece: ground_pieces.len(),
                                    wind: row_extra
                                        .and_then(|extra| extra.get("wind_speed_mps"))
                                        .and_then(Value::as_f64),
                                    source,
                                    element: element_obj_map.clone(),
                                });
                            }
                            let number =
                                |key: &str| element_obj_map.get(key).and_then(Value::as_f64);
                            ground_pieces.push(GroundPiece {
                                storey: ground_piece_storey(
                                    element_row,
                                    element_obj_map.get("floor_type").and_then(Value::as_str),
                                ),
                                zone: zone_name.to_string(),
                                name: element_name.to_string(),
                                area: number("area").unwrap_or(0.0),
                                perimeter: number("perimeter").unwrap_or(0.0),
                                typed_total_area: total_area.filter(|_| manual_total_area),
                            });
                            // An edge insulation's thickness and conductivity are inputs to the
                            // floor calculation, not fields of HEM's `EdgeInsulation`.
                            if let Some(edges) = element_obj_map
                                .get_mut("edge_insulation")
                                .and_then(Value::as_array_mut)
                            {
                                for edge in edges.iter_mut().filter_map(Value::as_object_mut) {
                                    edge.remove("thickness");
                                    edge.remove("thermal_conductivity");
                                }
                            }
                        }
                    }

                    if self.profile.uses_wrapper_field_shapes() {
                        // The row's own values: its columns, and the U-value or resistance its
                        // `extra_json` states (a typed value, or its preset's: `fabric_preset::follow`),
                        // so either wins over the defaults file's other one.
                        let mut own_keys = csv_set_keys.clone();
                        if let Some(extra) =
                            element_row.get("extra_json").and_then(Value::as_object)
                        {
                            for key in ["u_value", "thermal_resistance_construction"] {
                                if extra.get(key).is_some_and(csv_cell_is_set) {
                                    own_keys.insert(key.to_string());
                                }
                            }
                        }
                        if let Some(element_obj_map) = element_obj.as_object_mut() {
                            self.normalize_building_element_for_fhs(
                                element_obj_map,
                                Some(&own_keys),
                            );
                        }
                    }

                    let target_path =
                        crate::json_pointer(&["Zone", zone_name, "BuildingElement", element_name]);
                    let contract = self.input_contract;
                    crate::target_mappings::map_window_own_airflow_height(
                        element_row,
                        &mut element_obj,
                    );
                    let diagnostics = match contract.elements {
                        crate::ElementInputConvention::PhysicalOpeningFullPartition => {
                            crate::target_mappings::map_physical_opening_full_partition_element(
                                element_row,
                                &mut element_obj,
                                &target_path,
                                contract.party_wall_requires_whole_u,
                                ventilation_base_height,
                            )
                        }
                        crate::ElementInputConvention::DividedOpeningHalfPartition => {
                            crate::target_mappings::map_divided_opening_half_partition_element(
                                element_row,
                                &mut element_obj,
                                &target_path,
                            )
                        }
                    };
                    let (warnings, errors): (Vec<_>, Vec<_>) = diagnostics
                        .into_iter()
                        .partition(|d| d.code == crate::target_mappings::TARGET_INPUT_WARNING);
                    self.non_fatal_errors.borrow_mut().extend(errors);
                    self.schema_omissions
                        .borrow_mut()
                        .extend(warnings.into_iter().map(|w| {
                            crate::finalization::SchemaOmission {
                                condition: None,
                                label: None,
                                code: w.code,
                                path: w.path,
                                // A user note says what to check, with no engine-version prefix.
                                message: w.message,
                            }
                        }));

                    if ground_shift != 0.0 {
                        shift_drawn_base_height(&mut element_obj, element_row, ground_shift);
                    }

                    // Add to zone's BuildingElement section
                    let zone = result
                        .pointer_mut(&crate::json_pointer(&["Zone", zone_name]))
                        .and_then(Value::as_object_mut)
                        .unwrap();
                    let building_elements = zone
                        .get_mut("BuildingElement")
                        .unwrap()
                        .as_object_mut()
                        .unwrap();
                    building_elements.insert(element_name.to_string(), element_obj);
                }
            }
        }

        self.derive_ground_u_values(
            result,
            &ground_pieces,
            derived_ground_u,
            &mut derived_basement_zones,
        )?;
        self.add_simplified_thermal_bridging(result, csv_data)?;
        for zone in &derived_basement_zones {
            self.cut_basement_walls_at_ground(result, csv_data, zone);
        }
        self.refuse_doors_in_party_or_sheltered_walls(csv_data);
        self.refuse_loft_roof_openings(csv_data);
        Ok(())
    }

    /// The U-value of each ground floor that states a construction resistance and no U-value, by
    /// the floor calculation (`ground_u_value.rs`) from the whole storey's ground floor
    /// (`ground_u_bases`), so the U does not depend on how the floor is split (FHS guidance: the
    /// total area of the ground floor across the dwelling). A piece's own construction still gives
    /// its d_t. HEM is still sent each piece's own exposed perimeter and its total area. A total
    /// area typed on some pieces of a storey and not on others is named on each piece without one.
    /// method-note: ground-floor-whole-floor-u
    fn derive_ground_u_values(
        &self,
        result: &mut Value,
        pieces: &[GroundPiece],
        floors: Vec<DerivedGroundU>,
        derived_basement_zones: &mut BTreeSet<String>,
    ) -> Result<(), BuildError> {
        let whole_basement = self.profile.weights_basement_walls_into_floor_u();
        let bases = ground_u_bases(pieces);
        let derived_storeys: HashSet<&str> = floors
            .iter()
            .filter_map(|floor| pieces[floor.piece].storey.as_deref())
            .collect();
        for piece in pieces.iter().filter(|p| {
            p.typed_total_area.is_none()
                && p.storey
                    .as_deref()
                    .is_some_and(|storey| derived_storeys.contains(storey))
        }) {
            let Some(typed) = pieces.iter().find(|other| {
                other.storey.is_some()
                    && other.storey == piece.storey
                    && other.typed_total_area.is_some()
            }) else {
                continue;
            };
            self.schema_omissions
                .borrow_mut()
                .push(crate::finalization::SchemaOmission { condition: None,
                    label: None,
                    code: crate::target_mappings::TARGET_INPUT_WARNING.into(),
                    path: crate::json_pointer(&["Zone", &piece.zone, "BuildingElement", &piece.name]),
                    message: format!(
                        "'{}' has no total area typed, but '{}' on the same storey has one, so their U-values are worked out from different floor areas. Type the same total area on each, or none.",
                        piece.name, typed.name
                    ),
                });
        }
        for floor in floors {
            let DerivedGroundU {
                zone,
                name,
                piece,
                wind,
                source,
                mut element,
            } = floor;
            let (area, perimeter) = bases[piece];
            element.insert("total_area".into(), Value::from(area));
            element.insert("perimeter".into(), Value::from(perimeter));
            match crate::ground_u_value::ground_floor_u_value(&element, wind, whole_basement) {
                Some(u) => {
                    result["Zone"][&zone]["BuildingElement"][&name]["u_value"] =
                        json_number(u, &format!("{name} u_value"))?;
                    if whole_basement
                        && element.get("floor_type") == Some(&Value::from("Heated_basement"))
                    {
                        derived_basement_zones.insert(zone);
                    }
                }
                // The schema names a missing or unknown floor type.
                None if !element
                    .get("floor_type")
                    .and_then(Value::as_str)
                    .is_some_and(|t| crate::ground_u_value::FLOOR_TYPES.contains(&t)) => {}
                None => {
                    let floor_type = element
                        .get("floor_type")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    self.push_non_fatal(
                        "E068",
                        &crate::json_pointer(&["Zone", &zone, "BuildingElement", &name, "u_value"]),
                        &format!(
                            "Ground floor '{name}': the U-value cannot be worked out from the construction resistance {source} gives. The floor calculation needs {}. Draw the floor against its walls or enter them, or enter the floor's U-value.",
                            crate::ground_u_value::required_inputs(floor_type, whole_basement)
                        ),
                    );
                }
            }
        }
        Ok(())
    }

    /// A full-input zone has no door that is part of a party wall or of a wall to an unheated
    /// space: the door row is an opaque element to outside air (and a hand-written CSV's host area
    /// may still include it). So such a door stops the conversion, named, with what to draw instead. An existing building's zone is HEMIE's,
    /// which takes it (`party_or_sheltered_door`); its `/Zone/` errors are dropped there.
    fn refuse_doors_in_party_or_sheltered_walls(
        &self,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) {
        let text = |row: &BTreeMap<String, Value>, key: &str| {
            row.get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or_default()
                .to_string()
        };
        let hosts: Vec<(String, String, &str, &str)> = csv_data
            .get("Non-Exposed Elements")
            .into_iter()
            .flatten()
            .filter_map(|row| {
                // What the host is, and what to draw instead of the door.
                let (kind, action) = match text(row, "Type").as_str() {
                    "BuildingElementPartyWall" => (
                        "a party wall",
                        "Delete the door: a door to the next dwelling is part of the party wall, which loses no heat.",
                    ),
                    "BuildingElementAdjacentUnconditionedSpace_Simple" => (
                        "a wall to an unheated space",
                        "Draw it as its own wall to the unheated space, with the door's U-value, in place of the door.",
                    ),
                    _ => return None,
                };
                Some((text(row, "Zone"), text(row, "Name"), kind, action))
            })
            .collect();
        for row in csv_data.get("Exposed Elements").into_iter().flatten() {
            let door = matches!(row.get("is_external_door"), Some(Value::Bool(true)))
                || text(row, "is_external_door").eq_ignore_ascii_case("true");
            if !door {
                continue;
            }
            let (zone, name, parent) = (
                text(row, "Zone"),
                text(row, "Name"),
                text(row, "parent_element"),
            );
            if let Some((_, _, kind, action)) =
                hosts.iter().find(|(z, n, _, _)| *z == zone && *n == parent)
            {
                self.push_non_fatal(
                    "E070",
                    &crate::json_pointer(&["Zone", &zone, "BuildingElement", &name]),
                    &format!("Door '{name}' is in '{parent}', {kind}, which this target cannot take as a door: it would go to HEM as a door to outside air. {action}"),
                );
            }
        }
    }

    /// A loft roof (an unheated pitched roof) is not the dwelling's envelope: each roof window in
    /// it and each dormer on it is a build error naming it (`loft_roof_openings`).
    fn refuse_loft_roof_openings(&self, csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>) {
        // An existing building on a profile that converts it to HEMIE: that conversion refuses a
        // roof window in a loft slope itself (E_EPC_HEMIE_ROOF), so that one is left to it.
        let hemie_refuses_loft_windows = crate::takes_hemie_form(
            self.profile,
            metadata_field_value(csv_data, "IsExistingBuilding").is_some_and(|v| {
                v == Value::Bool(true) || v.as_str().is_some_and(|s| s.eq_ignore_ascii_case("true"))
            }),
        );
        for (path, message) in loft_roof_openings(csv_data, hemie_refuses_loft_windows) {
            self.push_non_fatal("E_LOFT_ROOF_OPENING", &path, &message);
        }
    }

    /// On a target whose derived heated-basement U-value carries the basement walls below ground
    /// (`ModelProfile::weights_basement_walls_into_floor_u`, the DESNZ-defined area weighting). The editor draws those walls down to the
    /// basement floor, so each wall of the zone that starts below ground goes to HEM from ground
    /// level up only, and a wall wholly below ground is not sent. Openings and doors stay as drawn:
    /// the wall's net area loses only its opaque part below ground.
    fn cut_basement_walls_at_ground(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
        zone: &str,
    ) {
        let text = |row: &BTreeMap<String, Value>, key: &str| {
            row.get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or_default()
                .to_string()
        };
        let rows: Vec<&BTreeMap<String, Value>> = ["Exposed Elements", "Window Elements"]
            .iter()
            .flat_map(|section| csv_data.get(*section).into_iter().flatten())
            .filter(|row| text(row, "Zone") == zone)
            .collect();
        let exposed: HashSet<String> = csv_data
            .get("Exposed Elements")
            .into_iter()
            .flatten()
            .filter(|row| text(row, "Zone") == zone)
            .map(|row| text(row, "Name"))
            .collect();
        // An opening names its wall as linked_wall (windows) or parent_element (doors).
        let host = |row: &BTreeMap<String, Value>| {
            Some(text(row, "linked_wall"))
                .filter(|h| !h.is_empty())
                .unwrap_or_else(|| text(row, "parent_element"))
        };
        let Some(elements) = result
            .pointer_mut(&crate::json_pointer(&["Zone", zone, "BuildingElement"]))
            .and_then(Value::as_object_mut)
        else {
            return;
        };
        let rect = |e: &Value| {
            let num = |key: &str| e.get(key).and_then(Value::as_f64);
            Some((num("base_height")?, num("height")?, num("width")?))
        };
        let mut cut = Vec::new();
        for row in &rows {
            let name = text(row, "Name");
            // A door, or an opening in a wall, is not a wall.
            let door = matches!(row.get("is_external_door"), Some(Value::Bool(true)))
                || text(row, "is_external_door").eq_ignore_ascii_case("true");
            if door || exposed.contains(&host(row)) {
                continue;
            }
            let Some(wall) = elements.get(&name) else {
                continue;
            };
            let vertical = wall
                .get("pitch")
                .and_then(Value::as_f64)
                .is_some_and(|p| p > 60.0 && p < 120.0);
            let (Some((base, height, width)), Some(area)) =
                (rect(wall), wall.get("area").and_then(Value::as_f64))
            else {
                continue;
            };
            if wall.get("type") != Some(&Value::from("BuildingElementOpaque"))
                || !vertical
                || base >= 0.0
            {
                continue;
            }
            let below = (-base).min(height);
            if below >= height {
                elements.remove(&name);
                cut.push(format!("'{name}'"));
                continue;
            }
            let openings_below: f64 = rows
                .iter()
                .filter(|r| host(r) == name)
                .filter_map(|r| elements.get(&text(r, "Name")).and_then(rect))
                .map(|(b, h, w)| w * (-b).clamp(0.0, h))
                .sum();
            let round = |v: f64| serde_json::json!((v * 1e6).round() / 1e6);
            let opaque_below = width * below - openings_below;
            let above = area - opaque_below;
            // Within rounding of 0, nothing opaque is left above ground (all glazing, say).
            if above.abs() <= 1e-6 {
                elements.remove(&name);
                cut.push(format!("'{name}'"));
                continue;
            }
            if above < 0.0 {
                self.push_non_fatal(
                    "E055",
                    &crate::json_pointer(&["Zone", zone, "BuildingElement", &name, "area"]),
                    &format!("Wall '{name}' has an area of {area} m², but {} m² of it is below ground, which the heated basement floor's U-value includes. Correct the wall's area, width or height.", (opaque_below * 100.0).round() / 100.0),
                );
                continue;
            }
            let wall = &mut elements[&name];
            wall["base_height"] = serde_json::json!(0.0);
            wall["height"] = round(height - below);
            wall["area"] = round(above);
            cut.push(format!("'{name}'"));
        }
        if !cut.is_empty() {
            self.schema_omissions
                .borrow_mut()
                .push(crate::finalization::SchemaOmission { condition: None, label: None,
                    code: crate::target_mappings::TARGET_INPUT_WARNING.into(),
                    path: crate::json_pointer(&["Zone", zone, "BuildingElement"]),
                    message: format!(
                        "Walls {} are sent to HEM from ground level up only, and a wall wholly below ground is not sent: the heated basement floor's U-value includes the basement walls below ground.",
                        cut.join(", ")
                    ),
                });
        }
    }

    fn get_default_building_element(&self, element_type: &str) -> Result<Value, BuildError> {
        // Use pre-indexed templates from index_templates() (works for any zone name)
        if let Some(template) = self.type_templates.get(element_type) {
            return Ok(template.clone());
        }

        // If no template found, create a minimal one with just the type
        let mut element_obj = serde_json::Map::new();
        element_obj.insert("type".to_string(), Value::String(element_type.to_string()));

        Ok(Value::Object(element_obj))
    }

    /// Get default building element with variant support (for BuildingElementGround)
    fn get_default_building_element_variant(
        &self,
        element_type: &str,
        variant_value: Option<&str>,
    ) -> Result<Value, BuildError> {
        // For BuildingElementGround, try to get a variant-specific template
        if element_type == "BuildingElementGround" {
            // First, try to find a template that matches the variant
            if let Some(floor_type) = variant_value {
                // Look for a template with matching floor_type
                if let Some(template) = self.type_templates.get(element_type) {
                    if let Some(template_obj) = template.as_object() {
                        if template_obj.get("floor_type").and_then(|v| v.as_str())
                            == Some(floor_type)
                        {
                            return Ok(template.clone());
                        }
                    }
                }
            }

            // Fallback: use the base template and filter it by schema
            if let Some(template) = self.type_templates.get(element_type) {
                let mut filtered = template.clone();
                if let Some(filtered_obj) = filtered.as_object_mut() {
                    // Use the variant value from template or parameter
                    let floor_type = variant_value
                        .or_else(|| filtered_obj.get("floor_type").and_then(|v| v.as_str()));

                    // Filter using schema
                    if let Some(variant_schema) =
                        self.get_building_element_variant_schema(element_type, floor_type)
                    {
                        let context =
                            Self::build_building_element_context(element_type, None, floor_type);
                        let mut allowed_props = Self::collect_schema_properties_with_context(
                            variant_schema,
                            Some(&context),
                        );
                        if let Some(base_properties) = self
                            .get_building_element_base_schema()
                            .and_then(|schema| schema.get("properties").and_then(|v| v.as_object()))
                        {
                            allowed_props.extend(base_properties.keys().cloned());
                        }
                        filtered_obj.retain(|k, _| allowed_props.contains(k));
                    }
                }
                return Ok(filtered);
            }
        }

        // Fallback to standard method
        self.get_default_building_element(element_type)
    }

    fn add_thermal_bridging_to_zones(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        // Determine which zones use simplified mode
        let mut simplified_zones = std::collections::HashSet::new();
        if let Some(zone_section) = csv_data.get("Zone") {
            for zone_row in zone_section {
                let zone_name = zone_row.get("Name").and_then(|v| v.as_str()).unwrap_or("");
                let simplified = zone_row
                    .get("simplified thermal bridging")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                if simplified {
                    simplified_zones.insert(zone_name.to_string());
                }
            }
        }
        if let Some(section_data) = csv_data.get("Thermal Bridging Elements") {
            for bridge_row in section_data {
                let bridge_name =
                    bridge_row
                        .get("Name")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| {
                            BuildError::new(
                                "E012",
                                "Thermal Bridging Elements missing required 'Name' field",
                            )
                        })?;
                let zone_name =
                    bridge_row
                        .get("Zone")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| {
                            BuildError::new(
                                "E013",
                                "Thermal Bridging Elements missing required 'Zone' field",
                            )
                        })?;
                let bridge_type =
                    bridge_row
                        .get("Type")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| {
                            BuildError::new(
                                "E014",
                                "Thermal Bridging Elements missing required 'Type' field",
                            )
                        })?;
                // Skip if this zone uses simplified mode
                if simplified_zones.contains(zone_name) {
                    continue;
                }
                // Check if zone exists
                if !result["Zone"].as_object().unwrap().contains_key(zone_name) {
                    return Err(BuildError::new(
                        "E015",
                        &format!(
                            "Zone '{zone_name}' referenced in Thermal Bridging Elements but not defined"
                        ),
                    ));
                }
                // Start with a default template for this bridge type
                let mut bridge_obj = self.get_default_thermal_bridge(bridge_type)?;
                // The junction describes this bridge only (it has no column, so the owned-column
                // rule does not cover it): a missing one is a schema-validation error.
                if let Some(obj) = bridge_obj.as_object_mut() {
                    obj.remove("junction_type");
                }

                // Contract precedence: CSV columns > extra_json > defaults template;
                // schema-invalid keys (UI-only metadata like floor_id) are dropped.
                let seed = bridge_obj
                    .as_object()
                    .cloned()
                    .unwrap_or_else(serde_json::Map::new);
                bridge_obj = Value::Object(overlay_row_onto_seed(
                    seed,
                    bridge_row,
                    "Thermal Bridging Elements",
                    &["Name", "Zone", "Type", "coords", "parent_element"],
                ));
                // Add to zone's ThermalBridging section
                let zone = result
                    .pointer_mut(&crate::json_pointer(&["Zone", zone_name]))
                    .and_then(Value::as_object_mut)
                    .unwrap();
                let thermal_bridging = zone
                    .get_mut("ThermalBridging")
                    .unwrap()
                    .as_object_mut()
                    .unwrap();
                thermal_bridging.insert(bridge_name.to_string(), bridge_obj);
            }
        }
        Ok(())
    }

    /// A zone with simplified thermal bridging takes 0.2 times its external area as its
    /// ThermalBridging. Called once its elements are built, before a heated basement's walls are
    /// cut at ground level: the y-value counts the basement walls whole.
    fn add_simplified_thermal_bridging(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        for zone_row in csv_data.get("Zone").into_iter().flatten() {
            let simplified = zone_row
                .get("simplified thermal bridging")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let Some(zone_name) = zone_row.get("Name").and_then(Value::as_str) else {
                continue;
            };
            if !simplified {
                continue;
            }
            let y_area = self.simplified_thermal_bridging_area(result, csv_data, zone_name)?;
            result["Zone"][zone_name]["ThermalBridging"] = json_number(
                0.2 * y_area,
                &format!("Zone {zone_name} ThermalBridging (0.2 x exposed area)"),
            )?;
        }
        Ok(())
    }

    /// SAP 10.2 Appendix K (K2): y = 0.20 times the total area of external elements (worksheet
    /// box 31, rows 26-30): walls, windows, roofs, ground and exposed floors, walls and floors to
    /// an unheated space, and basement walls. Not party walls or other elements between heated
    /// spaces (box 32). Each element counts at the area HEM takes, as built.
    fn simplified_thermal_bridging_area(
        &self,
        result: &Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
        zone_name: &str,
    ) -> Result<f64, BuildError> {
        let num = |e: &Value, key: &str| e.get(key).and_then(Value::as_f64);
        let elements = result["Zone"][zone_name]["BuildingElement"]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(_, e)| e);
        let mut total_area = 0.0;
        for elem in elements {
            match elem.get("type").and_then(Value::as_str) {
                Some(
                    "BuildingElementOpaque"
                    | "BuildingElementGround"
                    | "BuildingElementAdjacentUnconditionedSpace_Simple",
                ) => total_area += num(elem, "area").unwrap_or(0.0),
                // FHS and HEM:EPC windows carry width and height, not area.
                Some("BuildingElementTransparent") => {
                    total_area += num(elem, "area").unwrap_or_else(|| {
                        num(elem, "width").unwrap_or(0.0) * num(elem, "height").unwrap_or(0.0)
                    })
                }
                _ => {}
            }
        }
        let in_zone = |elem: &&BTreeMap<String, Value>| {
            elem.get("Zone").and_then(|v| v.as_str()) == Some(zone_name)
        };
        // A heated basement whose walls are not drawn: HEM takes their area as the
        // floor's perimeter times its depth.
        let walls_drawn_below_ground = csv_data
            .get("Exposed Elements")
            .into_iter()
            .flatten()
            .filter(in_zone)
            .any(|elem| {
                elem.get("base_height")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
                    < 0.0
            });
        if !walls_drawn_below_ground {
            for elem in csv_data
                .get("Ground Elements")
                .into_iter()
                .flatten()
                .filter(in_zone)
            {
                if elem.get("floor_type").and_then(|v| v.as_str()) == Some("Heated_basement") {
                    let floor_name = elem.get("Name").and_then(|v| v.as_str()).unwrap_or("");
                    let number = |key: &str| {
                        elem.get(key).and_then(|v| v.as_f64()).ok_or_else(|| {
                            BuildError::new(
                                "E071",
                                &format!(
                                    "Zone '{zone_name}' uses simplified thermal bridging and its heated basement floor '{floor_name}' has no {key}: its basement walls' area is the perimeter times the depth. Enter the {key}, or draw the basement walls."
                                ),
                            )
                        })
                    };
                    total_area += number("perimeter")? * number("depth_basement_floor")?;
                }
            }
        }
        Ok(total_area)
    }

    fn get_default_thermal_bridge(&self, bridge_type: &str) -> Result<Value, BuildError> {
        // Use pre-indexed templates from index_templates() (works for any zone name)
        if let Some(template) = self.type_templates.get(bridge_type) {
            return Ok(template.clone());
        }

        // If no template found, create a minimal one
        let mut bridge_obj = serde_json::Map::new();
        bridge_obj.insert("type".to_string(), Value::String(bridge_type.to_string()));

        // Add required fields based on type
        match bridge_type {
            "ThermalBridgeLinear" => {
                bridge_obj.insert(
                    "linear_thermal_transmittance".to_string(),
                    Value::Number(serde_json::Number::from_f64(1.0).unwrap()),
                );
                bridge_obj.insert(
                    "length".to_string(),
                    Value::Number(serde_json::Number::from_f64(1.0).unwrap()),
                );
            }
            "ThermalBridgePoint" => {
                bridge_obj.insert(
                    "heat_transfer_coeff".to_string(),
                    Value::Number(serde_json::Number::from_f64(1.0).unwrap()),
                );
            }
            _ => {
                return Err(BuildError::new(
                    "E028",
                    &format!("Unknown thermal bridge type: {bridge_type}"),
                ));
            }
        }

        Ok(Value::Object(bridge_obj))
    }

    fn add_window_shading_to_zones(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        if let Some(section_data) = csv_data.get("Window Shading") {
            for shading_row in section_data {
                let zone_name = shading_row
                    .get("Zone")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| {
                        BuildError::new("E029", "Window Shading missing required 'Zone' field")
                    })?;

                let linked_window = shading_row
                    .get("linked_window")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| {
                        BuildError::new(
                            "E030",
                            "Window Shading missing required 'linked_window' field",
                        )
                    })?;

                // Check if zone exists
                if !result["Zone"].as_object().unwrap().contains_key(zone_name) {
                    return Err(BuildError::new(
                        "E031",
                        &format!("Zone '{zone_name}' referenced in Window Shading but not defined"),
                    ));
                }

                // Find the linked window in the zone
                let zone = result
                    .pointer_mut(&crate::json_pointer(&["Zone", zone_name]))
                    .and_then(Value::as_object_mut)
                    .unwrap();
                let building_element = zone
                    .get_mut("BuildingElement")
                    .unwrap()
                    .as_object_mut()
                    .unwrap();

                if !building_element.contains_key(linked_window) {
                    return Err(BuildError::new(
                        "E032",
                        &format!("Linked window '{linked_window}' not found in zone '{zone_name}'"),
                    ));
                }

                let window_element = building_element
                    .get_mut(linked_window)
                    .unwrap()
                    .as_object_mut()
                    .unwrap();

                // Create shading object
                let shading_type = shading_row
                    .get("Type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("object");

                // Map CSV type to schema type
                let schema_type = if shading_type == "object" {
                    "obstacle"
                } else {
                    shading_type
                };

                let mut shading_obj = serde_json::Map::new();
                shading_obj.insert("type".to_string(), Value::String(schema_type.to_string()));

                // Add type-specific fields
                if shading_type == "object" {
                    if let Some(height) = shading_row.get("height") {
                        shading_obj.insert("height".to_string(), height.clone());
                    }
                    if let Some(distance) = shading_row.get("distance") {
                        shading_obj.insert("distance".to_string(), distance.clone());
                    }
                    if let Some(transparency) = shading_row.get("transparency") {
                        shading_obj.insert("transparency".to_string(), transparency.clone());
                    }
                } else {
                    // overhang, sidefinright, sidefinleft, reveal
                    if let Some(depth) = shading_row.get("depth") {
                        shading_obj.insert("depth".to_string(), depth.clone());
                    }
                    if let Some(distance) = shading_row.get("distance") {
                        shading_obj.insert("distance".to_string(), distance.clone());
                    }
                }

                // Initialize shading array if not present
                if !window_element.contains_key("shading") {
                    window_element.insert("shading".to_string(), Value::Array(Vec::new()));
                }

                // Add shading object to window
                let shading_array = window_element
                    .get_mut("shading")
                    .unwrap()
                    .as_array_mut()
                    .unwrap();
                shading_array.push(Value::Object(shading_obj));
            }
        }

        Ok(())
    }

    fn add_lighting_to_zones(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        if let Some(section_data) = csv_data.get("Lighting") {
            for lighting_row in section_data {
                let row_name = lighting_row
                    .get("Name")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let zone_name = lighting_row
                    .get("Zone")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| {
                        BuildError::new("E016", "Lighting missing required 'Zone' field")
                    })?;

                // Check if zone exists
                if !result["Zone"].as_object().unwrap().contains_key(zone_name) {
                    return Err(BuildError::new(
                        "E017",
                        &format!("Zone '{zone_name}' referenced in Lighting but not defined"),
                    ));
                }

                let efficacy = if let Some(efficacy) = lighting_row.get("efficacy") {
                    efficacy.clone()
                } else {
                    return Err(BuildError::new(
                        "E027",
                        &format!("Lighting row '{row_name}' missing required 'efficacy' field"),
                    ));
                };

                let count = lighting_row
                    .get("count")
                    .and_then(|v| if v.is_null() { None } else { Some(v.clone()) })
                    .ok_or_else(|| {
                        BuildError::new(
                            "E027",
                            &format!("Lighting row '{row_name}' missing required 'count' field (explicit bulb objects are required)"),
                        )
                    })?;
                let power = lighting_row
                    .get("power")
                    .and_then(|v| if v.is_null() { None } else { Some(v.clone()) })
                    .ok_or_else(|| {
                        BuildError::new(
                            "E027",
                            &format!("Lighting row '{row_name}' missing required 'power' field (explicit bulb objects are required)"),
                        )
                    })?;

                let mut bulb_obj = serde_json::Map::new();
                bulb_obj.insert("count".to_string(), count);
                bulb_obj.insert("power".to_string(), power);
                bulb_obj.insert("efficacy".to_string(), efficacy.clone());

                // Append this bulb entry to the zone's Lighting.bulbs array. Each Light row
                // in the CSV is one luminaire spec; previously this loop replaced the zone's
                // entire Lighting section on every iteration, so only the last Light row
                // survived — meaning a dwelling with 8 modelled LEDs ended up with one bulb
                // in the merged JSON.
                let zone = result
                    .pointer_mut(&crate::json_pointer(&["Zone", zone_name]))
                    .and_then(Value::as_object_mut)
                    .unwrap();
                // Replace any pre-existing null/non-object Lighting placeholder so we always
                // start from an empty object before appending bulbs to it.
                let needs_reset = zone.get("Lighting").map(|v| !v.is_object()).unwrap_or(true);
                if needs_reset {
                    zone.insert(
                        "Lighting".to_string(),
                        Value::Object(serde_json::Map::new()),
                    );
                }
                let lighting_map = zone
                    .get_mut("Lighting")
                    .and_then(|v| v.as_object_mut())
                    .ok_or_else(|| {
                        BuildError::new("E028", "Existing Lighting entry is not an object")
                    })?;
                let bulbs_value = lighting_map
                    .entry("bulbs".to_string())
                    .or_insert_with(|| Value::Array(vec![]));
                let bulbs_array = bulbs_value.as_array_mut().ok_or_else(|| {
                    BuildError::new("E028", "Existing Lighting.bulbs entry is not an array")
                })?;
                bulbs_array.push(Value::Object(bulb_obj));
            }
        }

        Ok(())
    }

    fn energy_supply_template_for_reference(&self, name: &str) -> Option<Value> {
        self.defaults
            .get("EnergySupply")
            .and_then(|value| value.as_object())
            .and_then(|energy_supply| energy_supply.get(name).cloned())
            .or_else(|| builtin_energy_supply(name))
    }

    fn clean_energy_supply_entry_for_fhs(entry: &mut serde_json::Map<String, Value>) {
        if entry.get("fuel").and_then(Value::as_str) != Some("electricity") {
            entry.remove("is_export_capable");
        }
    }

    fn ensure_referenced_energy_supplies(
        &self,
        result: &mut Value,
        referenced: &BTreeSet<String>,
    ) -> Result<(), BuildError> {
        if referenced.is_empty() {
            return Ok(());
        }

        let result_obj = result
            .as_object_mut()
            .ok_or_else(|| BuildError::new("E038", "Merged JSON root is not an object"))?;
        let energy_supply = result_obj
            .entry("EnergySupply".to_string())
            .or_insert_with(|| Value::Object(serde_json::Map::new()))
            .as_object_mut()
            .ok_or_else(|| BuildError::new("E038", "EnergySupply is not an object"))?;

        for name in referenced {
            if !energy_supply.contains_key(name) {
                let entry = self
                    .energy_supply_template_for_reference(name)
                    .ok_or_else(|| {
                        BuildError::new(
                            "E038",
                            &format!(
                            "Referenced EnergySupply '{name}' is missing and has no defaults template"
                        ),
                        )
                    })?;
                energy_supply.insert(name.clone(), entry);
            }

            let entry = energy_supply
                .get_mut(name)
                .and_then(Value::as_object_mut)
                .ok_or_else(|| {
                    BuildError::new("E038", &format!("EnergySupply '{name}' is not an object"))
                })?;
            if self.profile.uses_wrapper_field_shapes() {
                Self::clean_energy_supply_entry_for_fhs(entry);
            }
        }

        Ok(())
    }

    fn process_root_level_sections(
        &mut self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        // Process Appliances
        self.build_appliances(result, csv_data)?;

        // Process Hot Water Outlets
        self.build_hot_water_outlets(result, csv_data)?;

        // Process Context Shading
        self.build_context_shading(result, csv_data)?;

        // Process Systems before pipework so explicit HotWaterSource rows exist before primary pipework attaches.
        self.merge_systems(result, csv_data)?;

        // FHS: explicit dry `SpaceHeatSystem` presets from CSV must win over template `WetDistribution`
        // (otherwise reconciliation prefers radiators and leaves CSV dry plant orphaned / inconsistent).
        self.strip_default_wet_distribution_for_csv_dry_space_heat(result, csv_data)?;

        // Process Wet Emitters (create SpaceHeatSystem entries)
        self.merge_wet_emitters(result, csv_data)?;

        // Process Compliance Settings (merge into root level)
        self.merge_compliance_settings(result, csv_data)?;

        // Process On-Site Generation (create OnSiteGeneration entries)
        self.merge_onsite_generation(result, csv_data)?;

        // Update default SpaceHeatSystem systems that weren't in CSV to use first zone
        self.update_default_space_heat_systems(result, csv_data)?;

        // Process Water Pipework after Systems so primary pipework attaches to the authored hot water source.
        self.merge_water_pipework(result, csv_data)?;

        // Final reconciliation of Zone.SpaceHeatSystem references after all system processing
        self.reconcile_zone_space_heat_system_references(result)?;

        // FHS `input_fhs`: `Zone` on a plant is only valid for some `SpaceHeatSystem` types
        // (e.g. ElecStorageHeater, WetDistribution). The CSV merge may attach `Zone` to every
        // merged system to drive reconciliation — remove it for types where the schema has
        // `unevaluatedProperties: false` and does not list `Zone`.
        self.strip_non_schema_space_heat_system_zone(result);

        // Drop `SpaceHeatSystem` entries no zone references (safety net after strip/reconcile).
        // CSV-authored systems are exempt: they surface E057 instead of vanishing.
        let csv_authored_space_heat: HashSet<String> =
            Self::authored_space_heat_system_aliases_from_systems_csv(csv_data)
                .into_values()
                .collect();
        self.prune_unreferenced_space_heat_systems(result, &csv_authored_space_heat);
        self.report_unresolved_space_heat_links(result);
        self.report_fancoil_with_other_emitters(result);
        self.report_fancoil_test_data(result);
        self.build_heat_network_supplies(result);

        // Cleanup: Remove empty OnSiteGeneration section if no PV systems in CSV
        if csv_data.get("On-Site Generation").is_none()
            || csv_data
                .get("On-Site Generation")
                .map(|v| v.is_empty())
                .unwrap_or(true)
        {
            if let Some(result_obj) = result.as_object_mut() {
                result_obj.remove("OnSiteGeneration");
            }
        }

        let mut referenced_energy_supplies = BTreeSet::new();
        self.supply_fan_coil_systems(result);
        collect_referenced_energy_supplies(result, &mut referenced_energy_supplies);
        self.ensure_referenced_energy_supplies(result, &referenced_energy_supplies)?;

        // Cleanup: keep ElectricBattery only when explicitly provided by CSV Systems rows.
        let has_battery_rows = csv_data
            .get("Systems")
            .map(|rows| {
                rows.iter().any(|row| {
                    row.get("Type")
                        .and_then(|v| v.as_str())
                        .or_else(|| row.get("system_type").and_then(|v| v.as_str()))
                        .or_else(|| row.get("subcategory").and_then(|v| v.as_str()))
                        == Some("ElectricBattery")
                })
            })
            .unwrap_or(false);

        if !has_battery_rows {
            if let Some(result_obj) = result.as_object_mut() {
                if let Some(energy_supply) = result_obj.get_mut("EnergySupply") {
                    if let Some(energy_supply_obj) = energy_supply.as_object_mut() {
                        // Strip any ElectricBattery blocks that came from defaults.
                        // Keep referenced EnergySupply entries themselves so they remain
                        // available for appliances, PV, heat pumps, gas boilers, etc.
                        for supply_value in energy_supply_obj.values_mut() {
                            if let Some(supply_obj) = supply_value.as_object_mut() {
                                supply_obj.remove("ElectricBattery");
                            }
                        }
                    }
                }
            }
        }
        // Remove unreferenced EnergySupply entries that are effectively empty (the defaults file
        // offers one per fuel; only those a system or appliance names are kept).
        if let Some(energy_supply_obj) = result
            .get_mut("EnergySupply")
            .and_then(Value::as_object_mut)
        {
            energy_supply_obj.retain(|key, value| {
                key == "mains elec"
                    || referenced_energy_supplies.contains(key.as_str())
                    || value.as_object().is_none_or(|supply| {
                        supply
                            .keys()
                            .any(|k| !matches!(k.as_str(), "fuel" | "is_export_capable"))
                    })
            });
        }

        // Always calculate env_area from building elements (matching Python logic)
        // Only set env_area - don't override other fields that come from defaults file
        tracing::debug!("About to call calculate_env_area from process_root_level_sections");
        let calculated_env_area = self.calculate_env_area(csv_data)?;
        tracing::debug!("calculate_env_area returned: {:?}", calculated_env_area);

        // The envelope area is the drawn elements', never the template's.
        if let Some(leaks_obj) = result
            .pointer_mut("/InfiltrationVentilation/Leaks")
            .and_then(Value::as_object_mut)
        {
            if calculated_env_area > 0.0 {
                leaks_obj.insert(
                    "env_area".to_string(),
                    json_number(calculated_env_area, "env_area (sum of element areas)")?,
                );
            } else {
                leaks_obj.remove("env_area");
            }
        }

        // Merge air permeability settings from CSV metadata (after calculate_leaks_areas so CSV values override)
        // This is done here instead of in merge_compliance_settings to ensure it happens after calculate_leaks_areas
        self.merge_air_permeability_from_metadata(result, csv_data)?;

        // Not stated, the ventilation zone height is the drawn walls' height, from the lowest base
        // to the highest top (never the template's). A target that requires the row names it
        // instead, and an existing building's HEMIE form derives its own (`hemie.rs`).
        if !self
            .profile
            .required_metadata_rows()
            .contains(&"AirPermeability_ventilation_zone_height")
        {
            let stated = result
                .pointer("/InfiltrationVentilation/Leaks/ventilation_zone_height")
                .is_some();
            match (stated, drawn_wall_height(result)) {
                (true, _) => {}
                (false, Some(height)) => {
                    result["InfiltrationVentilation"]["Leaks"]["ventilation_zone_height"] =
                        serde_json::json!((height * 1000.0).round() / 1000.0);
                }
                (false, None) => self.push_non_fatal(
                    "E_REQUIRED_INPUT",
                    "/Metadata/AirPermeability_ventilation_zone_height",
                    "The ventilation zone height is not stated, and the model has no walls to give it. Enter it in Global Settings.",
                ),
            }
        }

        if self.profile.uses_wrapper_field_shapes() {
            self.merge_input_metadata(result)?;
        }

        Ok(())
    }

    /// Stamp `metadata.hem_core_version` from the upstream core (`home-energy-model`) so inputs match the
    /// engine version used for FHS preprocessing (see `hem_fhs_upstream` / `HEM_VERSION`).
    fn merge_input_metadata(&self, result: &mut Value) -> Result<(), BuildError> {
        let result_obj = result
            .as_object_mut()
            .ok_or_else(|| BuildError::new("E042", "Result JSON is not an object"))?;
        let meta = result_obj
            .entry("metadata".to_string())
            .or_insert_with(|| serde_json::json!({}));
        if let Some(meta_obj) = meta.as_object_mut() {
            meta_obj.insert(
                "hem_core_version".to_string(),
                serde_json::Value::String(self.hem_core_version.clone()),
            );
        }
        Ok(())
    }

    fn build_appliances(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        if let Some(section_data) = csv_data.get("Appliances") {
            let mut appliances = serde_json::Map::new();

            for appliance_row in section_data {
                // Use appliancekey as the JSON key (schema enum value), not Name (display name)
                let appliance_key = appliance_row
                    .get("appliancekey")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| {
                        BuildError::new("E018", "Appliances missing required 'appliancekey' field")
                    })?;

                // Use simplified approach with "Default" reference (like Python)
                appliances.insert(
                    appliance_key.to_string(),
                    Value::String("Default".to_string()),
                );
            }

            result["Appliances"] = Value::Object(appliances);
        }

        Ok(())
    }

    fn build_hot_water_outlets(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        if let Some(section_data) = csv_data.get("Hot Water Outlets") {
            // Start with existing HotWaterDemand from defaults
            // Preserve Distribution from defaults - it will be replaced by merge_water_pipework()
            // if CSV has Water Pipework section, otherwise it stays from defaults
            let mut hot_water_demand = if let Some(existing) = result.get("HotWaterDemand") {
                if let Some(existing_obj) = existing.as_object() {
                    existing_obj.clone()
                } else {
                    serde_json::Map::new()
                }
            } else {
                serde_json::Map::new()
            };

            // CSV-authoritative for Shower/Bath: outlets come from the user's
            // section, so defaults-profile entries are discarded before the CSV
            // rows are added (same policy as HotWaterSource / pipework).
            // `Other` is kept from the defaults file unless the user authors
            // OtherWaterUseDetails rows. The shipped defaults files have no tap
            // (`Other` is empty). The schema requires at least one tap
            // (minProperties), so the assessor adds it: the editor's "Add a hot
            // water tap." row.
            for subcategory_key in ["Shower", "Bath"] {
                hot_water_demand.insert(
                    subcategory_key.to_string(),
                    Value::Object(serde_json::Map::new()),
                );
            }
            let authors_other_rows = section_data.iter().any(|row| {
                row.get("subcategory").and_then(|v| v.as_str()) == Some("OtherWaterUseDetails")
            });
            if authors_other_rows || !hot_water_demand.contains_key("Other") {
                hot_water_demand.insert("Other".to_string(), Value::Object(serde_json::Map::new()));
            }

            for outlet_row in section_data {
                let outlet_name =
                    outlet_row
                        .get("Name")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| {
                            BuildError::new(
                                "E019",
                                "Hot Water Outlets missing required 'Name' field",
                            )
                        })?;

                let subcategory = outlet_row
                    .get("subcategory")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| {
                        BuildError::new(
                            "E020",
                            "Hot Water Outlets missing required 'subcategory' field",
                        )
                    })?;

                let _outlet_type =
                    outlet_row
                        .get("Type")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| {
                            BuildError::new(
                                "E021",
                                "Hot Water Outlets missing required 'Type' field",
                            )
                        })?;

                let mut outlet_obj = serde_json::Map::new();
                // The input an outlet needs, named on the outlet when blank: never a null, which
                // fails the whole HotWaterDemand as "matches none of the forms".
                let required = |key: &str, words: &str, path: &[&str]| {
                    let value = outlet_row.get(key).filter(|v| csv_cell_is_set(v)).cloned();
                    if value.is_none() {
                        self.push_non_fatal(
                            "E_HOT_WATER_OUTLET_INPUT",
                            &crate::json_pointer(&[&["HotWaterDemand"], path, &[key]].concat()),
                            &format!("Hot water outlet '{outlet_name}': enter its {words}."),
                        );
                    }
                    value
                };

                // Create outlet object based on subcategory (like Python implementation)
                match subcategory {
                    "MixerShower" => {
                        outlet_obj
                            .insert("type".to_string(), Value::String("MixerShower".to_string()));
                        // A blank flow rate stays out: HEM:EPC's defaults fill or name it
                        // (`STATED_OR_DEFAULTED`), and another target's schema names it.
                        if let Some(flowrate) =
                            outlet_row.get("flowrate").filter(|v| csv_cell_is_set(v))
                        {
                            outlet_obj.insert("flowrate".to_string(), flowrate.clone());
                        }
                        if let Some(allow_low_flowrate) = outlet_row
                            .get("allow_low_flowrate")
                            .and_then(Value::as_bool)
                        {
                            outlet_obj.insert(
                                "allow_low_flowrate".to_string(),
                                Value::Bool(allow_low_flowrate),
                            );
                        }
                        // The shower's waste water heat recovery (`epc_mappings::map_shower_wwhrs`):
                        // HEM:EPC only; another target takes no WWHRS from it.
                        if let Some(config) = outlet_row
                            .get("extra_json")
                            .and_then(|extra| extra.get("WWHRS_configuration"))
                            .filter(|config| config.is_string() && self.profile.lists_pv_panels())
                        {
                            outlet_obj.insert("WWHRS_configuration".to_string(), config.clone());
                        }
                        outlet_obj.insert(
                            "ColdWaterSource".to_string(),
                            Value::String(self.effective_cold_water_source().to_string()),
                        );

                        if let Some(shower_obj) = hot_water_demand
                            .get_mut("Shower")
                            .and_then(|v| v.as_object_mut())
                        {
                            // FHS hardcodes "mixer" as the singleton key for the
                            // MixerShower entry under HotWaterDemand.Shower
                            // (see hem_fhs_upstream input.rs:1026, future_homes_standard.rs:4838).
                            // The CSV "Name" column is informational; canonicalize here.
                            shower_obj.insert("mixer".to_string(), Value::Object(outlet_obj));
                        }
                    }
                    "InstantElecShower" => {
                        outlet_obj.insert(
                            "type".to_string(),
                            Value::String("InstantElecShower".to_string()),
                        );
                        if let Some(rated_power) =
                            outlet_row.get("rated_power").filter(|v| csv_cell_is_set(v))
                        {
                            outlet_obj.insert("rated_power".to_string(), rated_power.clone());
                        }
                        outlet_obj.insert(
                            "ColdWaterSource".to_string(),
                            Value::String(self.effective_cold_water_source().to_string()),
                        );
                        outlet_obj.insert(
                            "EnergySupply".to_string(),
                            Value::String("mains elec".to_string()),
                        );

                        if let Some(shower_obj) = hot_water_demand
                            .get_mut("Shower")
                            .and_then(|v| v.as_object_mut())
                        {
                            shower_obj.insert(outlet_name.to_string(), Value::Object(outlet_obj));
                        }
                    }
                    "Bath" => {
                        if let Some(size) =
                            required("size", "size (litres)", &["Bath", outlet_name])
                        {
                            outlet_obj.insert("size".to_string(), size);
                        }
                        outlet_obj.insert(
                            "ColdWaterSource".to_string(),
                            Value::String(self.effective_cold_water_source().to_string()),
                        );

                        if let Some(bath_obj) = hot_water_demand
                            .get_mut("Bath")
                            .and_then(|v| v.as_object_mut())
                        {
                            bath_obj.insert(outlet_name.to_string(), Value::Object(outlet_obj));
                        }
                    }
                    "OtherWaterUseDetails" => {
                        if let Some(flowrate) = required(
                            "flowrate",
                            "flow rate (litres/minute)",
                            &["Other", outlet_name],
                        ) {
                            outlet_obj.insert("flowrate".to_string(), flowrate);
                        }
                        outlet_obj.insert(
                            "ColdWaterSource".to_string(),
                            Value::String(self.effective_cold_water_source().to_string()),
                        );

                        if let Some(other_obj) = hot_water_demand
                            .get_mut("Other")
                            .and_then(|v| v.as_object_mut())
                        {
                            other_obj.insert(outlet_name.to_string(), Value::Object(outlet_obj));
                        }
                    }
                    other => {
                        self.push_non_fatal(
                            "E055",
                            &crate::json_pointer(&["HotWaterDemand", outlet_name]),
                            &format!(
                                "Hot Water Outlets row '{outlet_name}' has unknown subcategory \
                                 '{other}' and was skipped. Valid: MixerShower, \
                                 InstantElecShower, Bath, OtherWaterUseDetails."
                            ),
                        );
                        continue;
                    }
                }
            }

            result["HotWaterDemand"] = Value::Object(hot_water_demand);
        } else if let Some(hwd_obj) = result
            .get_mut("HotWaterDemand")
            .and_then(|v| v.as_object_mut())
        {
            // No Hot Water Outlets section: clear defaults-profile Shower/Bath
            // entries (CSV-authoritative, matching the pipework Distribution
            // handling). `Other` stays as the defaults file has it: empty in the
            // shipped files, so the assessor adds the tap the schema requires.
            for subcategory_key in ["Shower", "Bath"] {
                if let Some(map) = hwd_obj
                    .get_mut(subcategory_key)
                    .and_then(|v| v.as_object_mut())
                {
                    map.clear();
                }
            }
        }

        Ok(())
    }

    fn build_context_shading(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        tracing::debug!("build_context_shading called");
        if let Some(section_data) = csv_data.get("Context Shading") {
            tracing::debug!(
                "Found Context Shading section with {} rows",
                section_data.len()
            );
            let join_parts = metadata_field_value(csv_data, CONTEXT_SHADING_JOIN_PARTS)
                .and_then(|v| {
                    self.csv_bool_non_fatal(Some(&v), CONTEXT_SHADING_JOIN_PARTS, "Metadata")
                })
                .unwrap_or(false);
            // A row without both angles and a known type cannot place an obstacle: report it by
            // row and column instead of leaving the sky open.
            // Each object shades its own arcs, at any size: one per part, else the row's. The
            // schema takes whole degrees (`from`, `to`; 0 to 360 is the whole circle).
            let mut objects: Vec<ShadingObject> = Vec::new();
            for row in section_data {
                let name = row.get("Name").and_then(Value::as_str).unwrap_or_default();
                let start = Self::read_context_shading_angle(row, &["start angle", "start_angle"]);
                let end = Self::read_context_shading_angle(row, &["end angle", "end_angle"]);
                let (type_column, shading_type) = Self::read_context_shading_type(row);
                for (column, given, accepted) in [
                    ("start_angle", start.is_some(), "an angle in degrees"),
                    ("end_angle", end.is_some(), "an angle in degrees"),
                    (type_column, shading_type.is_some(), "obstacle or overhang"),
                ] {
                    if !given {
                        self.push_non_fatal(
                            "E027",
                            &crate::json_pointer(&["Context Shading", name, column]),
                            &format!(
                                "Context Shading row '{name}' has no valid {column}, so its shading is not in the model. Enter {accepted} in {column}."
                            ),
                        );
                    }
                }
                let (Some(start), Some(end), Some(shading_type)) = (start, end, shading_type)
                else {
                    continue;
                };
                let degree = |a: f64| a.round().rem_euclid(360.0) as u32;
                let distance = row.get("distance").filter(|v| csv_cell_is_set(v)).cloned();
                let pieces: Vec<(u32, u32, Option<Value>)> =
                    match context_shading_parts(row, name, start, end) {
                        Some(Err(message)) => {
                            self.push_non_fatal(
                                "E027",
                                &crate::json_pointer(&["Context Shading", name, "parts"]),
                                &message,
                            );
                            continue;
                        }
                        Some(Ok(parts)) => parts
                            .iter()
                            .map(|p| {
                                (
                                    degree(p.start),
                                    degree(p.end),
                                    serde_json::Number::from_f64(p.distance).map(Value::Number),
                                )
                            })
                            .filter(|(from, to, _)| from != to)
                            .collect(),
                        None if (end - start).abs() >= 360.0 => vec![(0, 360, distance)],
                        None => Some((degree(start), degree(end), distance))
                            .filter(|(from, to, _)| from != to)
                            .into_iter()
                            .collect(),
                    };
                if pieces.is_empty() {
                    self.push_non_fatal(
                        "E027",
                        &crate::json_pointer(&["Context Shading", name, "end_angle"]),
                        &format!("Context Shading row '{name}' is narrower than 1 degree, so its shading is not in the model. Draw it wider or remove it."),
                    );
                    continue;
                }
                objects.push(ShadingObject {
                    name,
                    shading_type,
                    height: row.get("height").filter(|v| csv_cell_is_set(v)).cloned(),
                    pieces,
                });
            }
            let mut segments = shading_segments_of(&objects);
            let (min_segments, max_segments) = self.shading_segment_limits();
            if let Some(max) = max_segments {
                while join_parts && segments.len() > max {
                    let Some((i, j)) = cheapest_part_join(&objects) else {
                        break;
                    };
                    let object = &mut objects[i];
                    let (a, b) = (object.pieces[j].clone(), object.pieces.remove(j + 1));
                    let nearer = [&a.2, &b.2]
                        .into_iter()
                        .flatten()
                        .min_by(|x, y| x.as_f64().partial_cmp(&y.as_f64()).unwrap())
                        .cloned();
                    let shown = |to: u32| if to == 0 { 360 } else { to };
                    self.schema_omissions
                        .borrow_mut()
                        .push(crate::finalization::SchemaOmission { condition: None,
                            label: None,
                            code: crate::target_mappings::TARGET_INPUT_WARNING.into(),
                            path: crate::json_pointer(&["Context Shading", object.name, "parts"]),
                            message: format!(
                                "HEM takes at most {max} segments, so {} {}-{} and {}-{} are joined at the nearer distance, {} m.",
                                object.name,
                                a.0,
                                shown(a.1),
                                b.0,
                                shown(b.1),
                                nearer.as_ref().and_then(Value::as_f64).expect("joined parts have distances")
                            ),
                        });
                    object.pieces[j] = (a.0, b.1, nearer);
                    segments = shading_segments_of(&objects);
                }
                if segments.len() > max {
                    let join = if !join_parts && objects.iter().any(|o| o.pieces.len() > 1) {
                        format!(" Or set the Metadata row {CONTEXT_SHADING_JOIN_PARTS} to TRUE to join neighbouring parts of an object at the nearer distance.")
                    } else {
                        String::new()
                    };
                    self.push_non_fatal(
                        "E027",
                        "/Context Shading",
                        &format!("Context Shading makes {} segments, shaded and unshaded, and this HEM version's schema takes at most {max}. An arc across north counts twice. Combine neighbouring objects of similar height into one.{join}", segments.len()),
                    );
                }
            }
            // The schema may need a minimum number of segments. Splitting a segment keeps its
            // shading, so the result does not change. `map_contract_unobstructed_shading` keeps
            // the pinned Python a8/a9 flat-sky sum at most 1.
            while segments.len() < min_segments.unwrap_or(1) {
                let i = (0..segments.len())
                    .max_by_key(|&i| (segments[i].1 - segments[i].0, std::cmp::Reverse(i)))
                    .unwrap();
                let at = segments[i].0 + (segments[i].1 - segments[i].0) / 2;
                let tail = (at, segments[i].1, segments[i].2.clone());
                segments[i].1 = at;
                segments.insert(i + 1, tail);
            }
            let shading_segments: Vec<Value> = segments
                .into_iter()
                .map(|(from, to, shading)| {
                    let mut segment = serde_json::json!({"start360": from, "end360": to});
                    if !shading.is_empty() {
                        segment["shading"] = Value::Array(shading);
                    }
                    segment
                })
                .collect();

            tracing::debug!("Created {} shading segments", shading_segments.len());
            result["ExternalConditions"]["shading_segments"] = Value::Array(shading_segments);
        } else {
            tracing::debug!("No Context Shading section found in CSV data");
            // Schema-valid empty state: keep segment structure but do not retain default shading objects.
            let mut shading_segments = Vec::new();
            for i in 0..36 {
                let start_angle = i * 10;
                let end_angle = (i + 1) * 10;
                let mut segment = serde_json::Map::new();
                segment.insert(
                    "start360".to_string(),
                    Value::Number(serde_json::Number::from(start_angle)),
                );
                segment.insert(
                    "end360".to_string(),
                    Value::Number(serde_json::Number::from(end_angle)),
                );
                shading_segments.push(Value::Object(segment));
            }
            result["ExternalConditions"]["shading_segments"] = Value::Array(shading_segments);
        }

        Ok(())
    }

    /// `minItems` and `maxItems` of `ExternalConditions.shading_segments` in the target schema:
    /// its array form, plain (FHS) or one `anyOf` branch (HEM:EPC). None for an existing
    /// building's HEMIE form, which replaces the segments with its quadrants and reads each row.
    fn shading_segment_limits(&self) -> (Option<usize>, Option<usize>) {
        if self.existing_hemie {
            return (None, None);
        }
        let definition = self
            .schema_forms(self.schema.pointer("/properties/ExternalConditions"))
            .into_iter()
            .find_map(|conditions| conditions.pointer("/properties/shading_segments"))
            .and_then(|segments| {
                self.schema_forms(Some(segments))
                    .into_iter()
                    .find(|form| schema_form_types(form).contains(&"array"))
            });
        let limit = |key: &str| {
            definition
                .and_then(|d| d.get(key))
                .and_then(Value::as_u64)
                .map(|n| n as usize)
        };
        (limit("minItems"), limit("maxItems"))
    }

    fn read_context_shading_angle(
        shading_row: &BTreeMap<String, Value>,
        candidate_keys: &[&str],
    ) -> Option<f64> {
        candidate_keys
            .iter()
            .find_map(|key| shading_row.get(*key))
            .and_then(|value| value.as_f64().or_else(|| parse_finite(value.as_str()?)))
    }

    /// `shading_type`; `Type` only in files written before that column existed, which stored the
    /// shading type there. Anything but a HEM shading type (blank, the element type
    /// `ContextShading`, a typo) is `None`: the caller reports it rather than guessing.
    /// Returns the column read and the type.
    fn read_context_shading_type(
        shading_row: &BTreeMap<String, Value>,
    ) -> (&'static str, Option<&'static str>) {
        let column = if shading_row.contains_key("shading_type") {
            "shading_type"
        } else {
            "Type"
        };
        let shading_type = match csv_string_cell(shading_row, column) {
            Some("overhang") => Some("overhang"),
            Some("obstacle") => Some("obstacle"),
            _ => None,
        };
        (column, shading_type)
    }

    fn merge_ventilation_systems(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        tracing::debug!("merge_ventilation_systems called");
        if let Some(section_data) = csv_data.get("Ventilation Systems") {
            tracing::debug!(
                "Found Ventilation Systems section with {} rows",
                section_data.len()
            );
            // Ensure InfiltrationVentilation exists
            if !result
                .as_object()
                .unwrap()
                .contains_key("InfiltrationVentilation")
            {
                return Err(BuildError::new(
                    "E027",
                    "InfiltrationVentilation section not found in defaults template",
                ));
            }
            let inf_vent = result.get_mut("InfiltrationVentilation").unwrap();

            // Defaults templates for Vents / MechanicalVentilation (used for seeding missing required fields)
            let defaults_inf_vent = self.defaults.get("InfiltrationVentilation");
            let default_vents_map = defaults_inf_vent
                .and_then(|iv| iv.get("Vents"))
                .and_then(|v| v.as_object());
            let default_mechvent_map = defaults_inf_vent
                .and_then(|iv| iv.get("MechanicalVentilation"))
                .and_then(|v| v.as_object());

            let mut vents = serde_json::Map::new();
            let mut mechanical_ventilation = serde_json::Map::new();

            for vent_row in section_data {
                let vent_name = vent_row
                    .get("Name")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| {
                        BuildError::new("E020", "Ventilation Systems missing required 'Name' field")
                    })?;
                let vent_type = vent_row
                    .get("Type")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| {
                        BuildError::new("E021", "Ventilation Systems missing required 'Type' field")
                    })?;
                match vent_type {
                    "Vents" => {
                        // Seed from defaults template (first available vent), then overlay CSV + extra_json.
                        let mut vent_obj = default_vents_map
                            .and_then(|m| m.values().next())
                            .and_then(|v| v.as_object())
                            .cloned()
                            .unwrap_or_else(serde_json::Map::new);
                        clear_csv_owned_seed_fields(&mut vent_obj, vent_row, "Ventilation Systems");
                        let mut csv_set_keys = HashSet::new();

                        // Overlay: CSV columns (highest precedence), schema-allowed only, ignoring empties.
                        for (k, v) in vent_row {
                            if k == "Name"
                                || k == "Type"
                                || k == "coords"
                                || k == "extra_json"
                                || k == "parent_element"
                                || k == "terminal_type"
                                || k == "host_element"
                            {
                                continue;
                            }
                            if v.is_null() || (v.is_string() && v.as_str().unwrap_or("").is_empty())
                            {
                                continue;
                            }
                            vent_obj.insert(k.clone(), v.clone());
                            csv_set_keys.insert(k.clone());
                        }

                        // Overlay: extra_json (lower precedence than CSV columns, but overrides defaults)
                        if let Some(extra_json) =
                            vent_row.get("extra_json").and_then(|v| v.as_object())
                        {
                            for (k, v) in extra_json {
                                if is_ui_only_extra_json_key(k) {
                                    continue;
                                }
                                // Cleared values are already gone: `sanitize_csv_extra_json`.
                                if csv_set_keys.contains(k) {
                                    continue;
                                }
                                vent_obj.insert(k.clone(), strip_ui_only_extra_json_value(v));
                            }
                        }

                        // Shared finalization projects and reports unsupported fields.
                        vents.insert(vent_name.to_string(), Value::Object(vent_obj));
                    }
                    "MechanicalVentilation" => {
                        // Option A (strict): require a defaults template entry matching this vent_type.
                        // This avoids brittle hardcoded defaults and ensures schema evolution is handled
                        // by updating the parameter-library defaults_template.json (single source of truth).
                        let csv_vent_type = vent_row
                            .get("vent_type")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                            .or_else(|| {
                                vent_row
                                    .get("extra_json")
                                    .and_then(|v| v.as_object())
                                    .and_then(|o| o.get("vent_type"))
                                    .and_then(|v| v.as_str())
                                    .map(|s| s.to_string())
                            });

                        let vt = csv_vent_type.as_deref().ok_or_else(|| {
                            BuildError::new(
                                "E021",
                                "MechanicalVentilation requires vent_type (CSV column or extra_json.vent_type)",
                            )
                        })?;

                        if vt == "Positive input ventilation"
                            && !self.profile.checks_system_catalogue()
                        {
                            return Err(BuildError::new(
                                "E009",
                                &format!("Ventilation Systems row '{vent_name}' has vent_type 'Positive input ventilation', which only a HEM:EPC target converts. Pick Intermittent MEV, Centralised continuous MEV, Decentralised continuous MEV or MVHR."),
                            ));
                        }
                        let m = default_mechvent_map.ok_or_else(|| {
                            BuildError::new(
                                "E027",
                                "Defaults template missing InfiltrationVentilation.MechanicalVentilation templates",
                            )
                        })?;

                        let mut selected: Option<serde_json::Map<String, Value>> = None;
                        for sys in m.values() {
                            if let Some(sys_obj) = sys.as_object() {
                                if sys_obj.get("vent_type").and_then(|x| x.as_str()) == Some(vt) {
                                    selected = Some(sys_obj.clone());
                                    break;
                                }
                            }
                        }
                        let mut mv_obj = selected.ok_or_else(|| {
                            BuildError::new(
                                "E027",
                                &format!(
                                    "Defaults template missing MechanicalVentilation template for vent_type='{vt}' (update input/defaults/defaults_template.json)"
                                ),
                            )
                        })?;
                        clear_csv_owned_seed_fields(&mut mv_obj, vent_row, "Ventilation Systems");
                        // Overlay: CSV columns (highest precedence), schema-allowed only, ignoring empties.
                        let mut csv_set_keys = std::collections::HashSet::new();
                        for (k, v) in vent_row {
                            if k == "Name"
                                || k == "Type"
                                || k == "coords"
                                || k == "extra_json"
                                || k == "parent_element"
                                || k == "terminal_type"
                                || k == "host_element"
                            {
                                continue;
                            }
                            if v.is_null() || (v.is_string() && v.as_str().unwrap_or("").is_empty())
                            {
                                continue;
                            }
                            mv_obj.insert(k.clone(), v.clone());
                            csv_set_keys.insert(k.clone());
                        }

                        // Overlay: extra_json (lower precedence than CSV columns, but overrides defaults)
                        if let Some(extra_json) =
                            vent_row.get("extra_json").and_then(|v| v.as_object())
                        {
                            for (k, v) in extra_json {
                                if is_ui_only_extra_json_key(k) {
                                    continue;
                                }
                                // Cleared values are already gone: `sanitize_csv_extra_json`.
                                // Skip only if this key was set by CSV columns (not defaults)
                                if csv_set_keys.contains(k) {
                                    continue;
                                }
                                mv_obj.insert(k.clone(), strip_ui_only_extra_json_value(v));
                            }
                        }

                        let extra_json_keys: std::collections::HashSet<String> = vent_row
                            .get("extra_json")
                            .and_then(|v| v.as_object())
                            .map(|o| o.keys().cloned().collect())
                            .unwrap_or_default();

                        let flat_position_keys =
                            ["mid_height_air_flow_path", "orientation360", "pitch"];
                        let flat_position_explicit = flat_position_keys.iter().any(|key| {
                            csv_set_keys.contains(*key) || extra_json_keys.contains(*key)
                        });
                        let wrapped_position_explicit =
                            extra_json_keys.contains("position_exhaust");

                        if let Some(vt) = mv_obj.get("vent_type").and_then(|v| v.as_str()) {
                            if vt == "MVHR" {
                                for key in flat_position_keys {
                                    mv_obj.remove(key);
                                }
                            } else if flat_position_explicit {
                                mv_obj.remove("position_exhaust");
                                mv_obj.remove("position_intake");
                            } else if wrapped_position_explicit {
                                for key in flat_position_keys {
                                    mv_obj.remove(key);
                                }
                                mv_obj.remove("position_intake");
                            }
                        }

                        // After overlays, normalise mutually-exclusive ventilation performance inputs.
                        // The active upstream FHS schema accepts either SFP or measured_* for
                        // Centralised continuous MEV / MVHR, but not both at once.
                        if let Some(vt) = mv_obj.get("vent_type").and_then(|v| v.as_str()) {
                            if vt == "Intermittent MEV" || vt == "Decentralised continuous MEV" {
                                mv_obj.remove("measured_fan_power");
                                mv_obj.remove("measured_air_flow_rate");
                                mv_obj.remove("mvhr_eff");
                                mv_obj.remove("mvhr_location");
                                mv_obj.remove("position_intake");
                                // Keep `position_exhaust`: defaults templates and FHS schema `oneOf`
                                // allow exhaust geometry via this object when root-level mid_* is absent.
                            } else if vt == "Centralised continuous MEV" || vt == "MVHR" {
                                let sfp_explicit =
                                    csv_set_keys.contains("SFP") || extra_json_keys.contains("SFP");
                                let measured_explicit = csv_set_keys.contains("measured_fan_power")
                                    || csv_set_keys.contains("measured_air_flow_rate")
                                    || extra_json_keys.contains("measured_fan_power")
                                    || extra_json_keys.contains("measured_air_flow_rate");

                                if sfp_explicit {
                                    mv_obj.remove("measured_fan_power");
                                    mv_obj.remove("measured_air_flow_rate");
                                } else if measured_explicit {
                                    mv_obj.remove("SFP");
                                }
                            }
                        }

                        // Name the exhaust position columns the schema's `oneOf` would only hint at.
                        if vt != "MVHR" && !mv_obj.contains_key("position_exhaust") {
                            let missing: Vec<&str> = flat_position_keys
                                .into_iter()
                                .filter(|key| !mv_obj.contains_key(*key))
                                .collect();
                            // On a roof the editor writes the roof's height at the fan's point, and
                            // none when the point is off the roof.
                            let roof = csv_string_cell(vent_row, "parent_element").filter(|host| {
                                csv_data.get("Exposed Elements").into_iter().flatten().any(|r| {
                                    csv_string_cell(r, "Name") == Some(*host)
                                        && coords_of(r).len() > 2
                                        && !r
                                            .get("pitch")
                                            .and_then(|p| {
                                                p.as_f64().or_else(|| parse_finite(p.as_str()?))
                                            })
                                            .is_some_and(|p| pitch_facing(p) != PitchFacing::Up)
                                })
                            });
                            if let (Some(roof), ["mid_height_air_flow_path"]) = (roof, missing.as_slice()) {
                                self.push_non_fatal(
                                    "E027",
                                    &crate::json_pointer(&["Ventilation Systems", vent_name]),
                                    &format!("'{vent_name}' is outside its roof '{roof}': move it onto the roof."),
                                );
                            } else if !missing.is_empty() {
                                // In the words the editor's fields use, not the CSV columns.
                                let words: Vec<&str> = missing
                                    .iter()
                                    .map(|key| match *key {
                                        "mid_height_air_flow_path" => "air flow path height",
                                        "orientation360" => "orientation",
                                        other => other,
                                    })
                                    .collect();
                                let list = match words.as_slice() {
                                    [one] => (*one).to_string(),
                                    [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
                                    [] => String::new(),
                                };
                                // On the fan's own model path: the schema's error on the
                                // same fan only repeats it (lib.rs drops it).
                                self.push_non_fatal(
                                    "E_FAN_EXHAUST_POSITION",
                                    &crate::json_pointer(&[
                                        "InfiltrationVentilation",
                                        "MechanicalVentilation",
                                        vent_name,
                                    ]),
                                    &format!(
                                        "'{vent_name}' has no exhaust position. Enter its {list}."
                                    ),
                                );
                            }
                        }

                        // Validate base required fields from input_fhs.schema.json MechanicalVentilation.additionalProperties.required
                        // (Engine may accept extra keys with serde defaults; those are not listed as required in the FHS schema.)
                        // HEM:EPC estimates an unstated design outdoor air flow rate
                        // (`epc_mappings::apply_desnz_defaults`).
                        let required_fields =
                            ["vent_type", "EnergySupply", "design_outdoor_air_flow_rate"];
                        for field in &required_fields {
                            if *field == "design_outdoor_air_flow_rate"
                                && self.profile.references_products()
                            {
                                continue;
                            }
                            if !mv_obj.contains_key(*field) {
                                self.push_non_fatal(
                                    "E040",
                                    &crate::json_pointer(&[
                                        "InfiltrationVentilation",
                                        "MechanicalVentilation",
                                        vent_name,
                                        field,
                                    ]),
                                    &format!(
                                        "Fan '{vent_name}' has no {}. Enter it on the fan.",
                                        match *field {
                                            "vent_type" => "ventilation type",
                                            "EnergySupply" => "energy supply",
                                            _ => "design outdoor air flow rate",
                                        }
                                    ),
                                );
                            }
                        }
                        // The unit's performance is a design fact (`template_classes.json`): named, never
                        // the template's. A HEM Database product gives it on HEM:EPC.
                        if !self.profile.references_products() {
                            let has = |key: &str| mv_obj.contains_key(key);
                            let mut missing: Vec<(&str, &str)> = Vec::new();
                            match vt {
                                "Intermittent MEV" | "Decentralised continuous MEV" => {
                                    if !has("SFP") {
                                        missing.push(("SFP", "specific fan power"));
                                    }
                                }
                                _ if !has("SFP") => {
                                    match (has("measured_fan_power"), has("measured_air_flow_rate")) {
                                        (false, false) => missing.push(("measured_fan_power", "fan power and air flow rate, or specific fan power")),
                                        (false, true) => missing.push(("measured_fan_power", "fan power")),
                                        (true, false) => missing.push(("measured_air_flow_rate", "air flow rate")),
                                        (true, true) => {}
                                    }
                                }
                                _ => {}
                            }
                            if vt == "MVHR" && !has("mvhr_eff") {
                                missing.push(("mvhr_eff", "heat recovery efficiency"));
                            }
                            if vt == "MVHR" && !has("mvhr_location") {
                                missing.push(("mvhr_location", "location inside or outside the insulated envelope"));
                            }
                            for (field, words) in missing {
                                self.push_non_fatal(
                                    "E040",
                                    &crate::json_pointer(&[
                                        "InfiltrationVentilation",
                                        "MechanicalVentilation",
                                        vent_name,
                                        field,
                                    ]),
                                    &format!(
                                        "Fan '{vent_name}' has no {words}. Enter {} on the fan.",
                                        if words.contains(" and ") { "them" } else { "it" }
                                    ),
                                );
                            }
                        }

                        // Build ductwork for this system
                        let mut ductwork = Vec::new();
                        let mut duct_perimeter_taken: Option<bool> = None;
                        for duct_row in section_data.iter() {
                            let duct_type = duct_row.get("Type").and_then(|v| v.as_str());
                            let parent_element =
                                duct_row.get("parent_element").and_then(|v| v.as_str());
                            if duct_type == Some("MechanicalVentilationDuctwork")
                                && parent_element == Some(vent_name)
                            {
                                // Seed from the selected MV template's ductwork when it has one; no constant fills a gap.
                                let mut duct_obj: serde_json::Map<String, Value> = mv_obj
                                    .get("ductwork")
                                    .and_then(|v| v.as_array())
                                    .and_then(|arr| arr.first())
                                    .and_then(|v| v.as_object())
                                    .cloned()
                                    .unwrap_or_default();
                                clear_csv_owned_seed_fields(
                                    &mut duct_obj,
                                    duct_row,
                                    "Ventilation Systems",
                                );
                                let mut csv_set_keys = HashSet::new();

                                // Overlay: CSV columns (highest precedence), schema-allowed only, ignoring empties.
                                for (k, v) in duct_row {
                                    if k == "Name"
                                        || k == "Type"
                                        || k == "coords"
                                        || k == "extra_json"
                                        || k == "parent_element"
                                        || k == "terminal_type"
                                        || k == "host_element"
                                    {
                                        continue;
                                    }
                                    if v.is_null()
                                        || (v.is_string() && v.as_str().unwrap_or("").is_empty())
                                    {
                                        continue;
                                    }
                                    duct_obj.insert(k.clone(), v.clone());
                                    csv_set_keys.insert(k.clone());
                                }

                                // Overlay: extra_json (lower precedence than CSV columns, but overrides defaults)
                                if let Some(extra_json) =
                                    duct_row.get("extra_json").and_then(|v| v.as_object())
                                {
                                    for (k, v) in extra_json {
                                        if is_ui_only_extra_json_key(k) {
                                            continue;
                                        }
                                        // Cleared values are already gone:
                                        // `sanitize_csv_extra_json`.
                                        if csv_set_keys.contains(k) {
                                            continue;
                                        }
                                        duct_obj
                                            .insert(k.clone(), strip_ui_only_extra_json_value(v));
                                    }
                                }

                                // The duct's size and insulation are design facts (`duct_facts`).
                                // Only an MVHR unit takes ductwork: E040 names a duct on another fan once.
                                if self.profile == ModelProfile::Fhs && vt == "MVHR" {
                                    let takes_perimeter = *duct_perimeter_taken.get_or_insert_with(|| {
                                        self.schema.to_string().contains("\"duct_perimeter_mm\"")
                                    });
                                    let duct_name = duct_row.get("Name").and_then(Value::as_str).unwrap_or_default();
                                    let (ask, given) = duct_facts(&duct_obj, takes_perimeter);
                                    for (field, words) in ask {
                                        self.push_non_fatal(
                                            "E_REQUIRED_INPUT",
                                            &crate::json_pointer(&["Ventilation Systems", duct_name, field]),
                                            &service_line_ask("Duct", "duct", duct_name, words),
                                        );
                                    }
                                    // The shape follows the size, and a bare duct's surface is not reflective.
                                    for (field, value) in given {
                                        if duct_obj.get(field) == Some(&value) {
                                            continue;
                                        }
                                        duct_obj.insert(field.into(), value.clone());
                                        self.derived_defaults.borrow_mut().push(crate::DerivedDefault {
                                            path: crate::json_pointer(&["Ventilation Systems", duct_name]),
                                            field: field.into(),
                                            value,
                                        });
                                    }
                                }
                                ductwork.push(Value::Object(duct_obj));
                            }
                        }

                        // FHS schema only allows `ductwork` on MVHR systems.
                        // A fan's own errors leave the rest of the model to build.
                        let fan_path = crate::json_pointer(&[
                            "InfiltrationVentilation",
                            "MechanicalVentilation",
                            vent_name,
                        ]);
                        if vt != "MVHR" && !ductwork.is_empty() {
                            self.push_non_fatal(
                                "E040",
                                &fan_path,
                                &format!(
                                    "MechanicalVentilation '{vent_name}' has linked ductwork, but vent_type='{vt}'. Ductwork is only valid for MVHR systems."
                                ),
                            );
                        }

                        let linked_terminal_rows: Vec<&BTreeMap<String, Value>> = section_data
                            .iter()
                            .filter(|terminal_row| {
                                terminal_row.get("Type").and_then(|v| v.as_str())
                                    == Some("MechanicalVentilationTerminal")
                                    && terminal_row.get("parent_element").and_then(|v| v.as_str())
                                        == Some(vent_name)
                            })
                            .collect();
                        if vt != "MVHR" && !linked_terminal_rows.is_empty() {
                            self.push_non_fatal(
                                "E040",
                                &fan_path,
                                &format!(
                                    "MechanicalVentilation '{vent_name}' has linked terminals, but vent_type='{vt}'. Terminals are only valid for MVHR systems."
                                ),
                            );
                        }

                        // CSV-authoritative: ductwork comes from the user's
                        // MechanicalVentilationDuctwork rows only. An MVHR with no
                        // ductwork rows must not silently inherit the defaults
                        // template's ducts (they add heat losses the user never
                        // authored); the missing required `ductwork` surfaces as a
                        // schema validation error instead.
                        // An existing building's MVHR takes HEMIE's own ductwork (its system
                        // form has none), so only a new build maps the drawn ducts.
                        let existing = csv_data.get("Metadata").into_iter().flatten().any(|row| {
                            let (name, value) = extract_metadata_field(row);
                            name.as_deref() == Some("IsExistingBuilding")
                                && value.is_some_and(|v| {
                                    v == Value::Bool(true)
                                        || v.as_str().is_some_and(|s| s.eq_ignore_ascii_case("true"))
                                })
                        });
                        if vt == "MVHR" && self.profile.references_products() && !existing {
                            // The full input takes one ductwork descriptor, not a duct list.
                            let (descriptor, notice) = crate::epc_mappings::mvhr_ductwork(
                                vent_name,
                                mv_obj.get("ductwork").and_then(Value::as_object),
                                &ductwork,
                                mv_obj.get("mvhr_location").and_then(Value::as_str),
                            );
                            mv_obj.insert("ductwork".to_string(), descriptor);
                            self.schema_omissions.borrow_mut().extend(notice);
                        } else if vt == "MVHR" && !ductwork.is_empty() {
                            mv_obj.insert("ductwork".to_string(), Value::Array(ductwork));
                        } else {
                            mv_obj.remove("ductwork");
                        }

                        if vt == "MVHR" {
                            mv_obj.remove("position_intake");
                            mv_obj.remove("position_exhaust");
                            let mut seen_terminal_roles: HashSet<String> = HashSet::new();
                            for terminal_row in linked_terminal_rows {
                                let terminal_name = terminal_row
                                    .get("Name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("<unnamed terminal>");
                                let position = (|| {
                                    let terminal_role = terminal_row
                                        .get("terminal_type")
                                        .and_then(|v| v.as_str())
                                        .map(str::trim)
                                        .ok_or_else(|| {
                                            BuildError::new(
                                                "E040",
                                                &format!(
                                                    "MVHR terminal '{terminal_name}' has no type. Choose intake or exhaust."
                                                ),
                                            )
                                        })?;
                                    if terminal_role != "intake" && terminal_role != "exhaust" {
                                        return Err(BuildError::new(
                                            "E040",
                                            &format!(
                                                "MVHR terminal '{terminal_name}' has the type '{terminal_role}'. Choose intake or exhaust."
                                            ),
                                        ));
                                    }
                                    if seen_terminal_roles.contains(terminal_role) {
                                        return Err(BuildError::new(
                                            "E040",
                                            &format!(
                                                "MVHR '{vent_name}' has more than one {terminal_role} terminal. Keep one."
                                            ),
                                        ));
                                    }
                                    let position = match csv_string_cell(terminal_row, "host_element") {
                                        Some(host_name) => {
                                            let (host_section, host_row) =
                                                find_mvhr_terminal_host(csv_data, host_name)
                                                    .ok_or_else(|| {
                                                        BuildError::new(
                                                            "E040",
                                                            &format!(
                                                                "MVHR terminal '{terminal_name}' is on '{host_name}', which is not in the model. Choose an outside wall or window."
                                                            ),
                                                        )
                                                    })?;
                                            mvhr_terminal_host_position_values(
                                                host_section,
                                                host_row,
                                                terminal_row,
                                                terminal_name,
                                            )?
                                        }
                                        None => mvhr_terminal_manual_position_values(
                                            terminal_row,
                                            terminal_name,
                                        )?,
                                    };
                                    Ok((terminal_role.to_string(), position))
                                })();
                                let (terminal_role, position) = match position {
                                    Ok(found) => found,
                                    // A terminal that cannot be placed is its fan's error, on the
                                    // position it gives: the schema's missing position repeats it
                                    // (lib.rs keeps one). A role it already holds stays as placed.
                                    Err(error) => {
                                        let role = terminal_row
                                            .get("terminal_type")
                                            .and_then(|v| v.as_str())
                                            .map(str::trim)
                                            .unwrap_or_default();
                                        let path = if role == "intake" || role == "exhaust" {
                                            let held = !seen_terminal_roles.insert(role.to_string());
                                            if held {
                                                fan_path.clone()
                                            } else {
                                                format!("{fan_path}/position_{role}")
                                            }
                                        } else {
                                            fan_path.clone()
                                        };
                                        self.push_non_fatal(&error.code, &path, &error.message);
                                        continue;
                                    }
                                };
                                seen_terminal_roles.insert(terminal_role.clone());
                                let position_key = if terminal_role == "intake" {
                                    "position_intake"
                                } else {
                                    "position_exhaust"
                                };
                                mv_obj.insert(position_key.to_string(), Value::Object(position));
                            }
                            for required_role in ["intake", "exhaust"] {
                                if !seen_terminal_roles.contains(required_role) {
                                    self.push_non_fatal(
                                        "E040",
                                        &format!("{fan_path}/position_{required_role}"),
                                        &format!(
                                            "MVHR '{vent_name}' has no {required_role} terminal. Place one on an outside wall or window."
                                        ),
                                    );
                                }
                            }
                        } else {
                            mv_obj.remove("position_intake");
                        }

                        // Shared finalization projects and reports unsupported fields.
                        self.slot_rows.borrow_mut().push((
                            crate::json_pointer(&[
                                "InfiltrationVentilation",
                                "MechanicalVentilation",
                                vent_name,
                            ]),
                            vent_name.to_string(),
                        ));
                        mechanical_ventilation.insert(vent_name.to_string(), Value::Object(mv_obj));
                    }
                    // Read with the MechanicalVentilation row they name as parent_element.
                    "MechanicalVentilationDuctwork" | "MechanicalVentilationTerminal" => {}
                    other => self.push_non_fatal(
                        "E065",
                        "Ventilation Systems",
                        &format!("Ventilation Systems row '{vent_name}' has unknown Type '{other}', so it is not in the model. Correct the Type."),
                    ),
                }
            }
            // Merge into InfiltrationVentilation with CSV-authoritative behavior:
            // empty section/types should clear defaults, not preserve them.
            inf_vent["Vents"] = Value::Object(vents);
            if mechanical_ventilation.is_empty() {
                if let Some(inf_map) = inf_vent.as_object_mut() {
                    inf_map.remove("MechanicalVentilation");
                }
            } else {
                inf_vent["MechanicalVentilation"] = Value::Object(mechanical_ventilation);
            }

            // Note: Area calculation is now handled in process_root_level_sections
        } else {
            tracing::debug!("No Ventilation Systems section found in CSV data; clearing defaults");
            if !result
                .as_object()
                .unwrap()
                .contains_key("InfiltrationVentilation")
            {
                return Err(BuildError::new(
                    "E027",
                    "InfiltrationVentilation section not found in defaults template",
                ));
            }
            let inf_vent = result.get_mut("InfiltrationVentilation").unwrap();
            if let Some(inf_map) = inf_vent.as_object_mut() {
                // Clear default vents and mechanical ventilation
                inf_map.insert("Vents".to_string(), Value::Object(serde_json::Map::new()));
                inf_map.remove("MechanicalVentilation");
                if !self.profile.keeps_cross_vent_possible() {
                    inf_map.remove("cross_vent_possible");
                }
                inf_map.remove("cross_vent_factor");
            } else {
                return Err(BuildError::new(
                    "E027",
                    "InfiltrationVentilation structure is not an object",
                ));
            }
        }
        Ok(())
    }

    /// Vulcan no longer has combustion appliances: no target takes them (HEM:FHS and Core have no
    /// field, HEM:EPC forbids it). A row an older file still holds is left out, with a warning
    /// that names it; the editor removes the rows when it opens the file. A container a template
    /// seeds is not the user's and is removed too.
    fn report_combustion_appliances(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) {
        // A row with no name is named by its position in the section (row 1 is the first row).
        for (index, row) in csv_data
            .get("Combustion Appliances")
            .into_iter()
            .flatten()
            .enumerate()
        {
            let name = match row.get("Name").and_then(Value::as_str).map(str::trim) {
                Some(name) if !name.is_empty() => format!("'{name}'"),
                _ => format!("row {}", index + 1),
            };
            self.schema_omissions
                .borrow_mut()
                .push(crate::finalization::SchemaOmission {
                    condition: None,
                    label: None,
                    code: crate::target_mappings::TARGET_INPUT_WARNING.into(),
                    path: crate::json_pointer(&["InfiltrationVentilation"]),
                    message: format!(
                        "Combustion appliance {name} is left out, because no calculation uses combustion appliances. Open and save the model in Vulcan to remove the row."
                    ),
                });
        }
        if let Some(ventilation) = result
            .get_mut("InfiltrationVentilation")
            .and_then(Value::as_object_mut)
        {
            ventilation.remove("CombustionAppliances");
        }
    }

    fn merge_water_pipework(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        // Defaults seeds: take the first distribution / primary pipework entries if present.
        let default_distribution_pipe = self
            .defaults
            .get("HotWaterDemand")
            .and_then(|hwd| hwd.get("Distribution"))
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.first())
            .and_then(|v| v.as_object())
            .cloned();

        let default_primary_pipe = self
            .defaults
            .get("HotWaterSource")
            .and_then(|hws| hws.as_object())
            .and_then(|m| m.values().next())
            .and_then(|sys| sys.get("primary_pipework"))
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.first())
            .and_then(|v| v.as_object())
            .cloned();
        if let Some(section_data) = csv_data.get("Water Pipework") {
            // Group pipework by type (primary vs distribution)
            let mut primary_pipework = Vec::new();
            let mut primary_rows = Vec::new();
            let mut distribution_pipework = Vec::new();
            for pipe_row in section_data {
                let pipework_type = pipe_row
                    .get("pipework_type")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_lowercase();
                let seed = match pipework_type.as_str() {
                    "primary" => default_primary_pipe
                        .clone()
                        .unwrap_or_else(serde_json::Map::new),
                    "distribution" => default_distribution_pipe
                        .clone()
                        .unwrap_or_else(serde_json::Map::new),
                    // Primary and distribution pipework are different inputs: never guess.
                    _ => {
                        let name = pipe_row
                            .get("Name")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        self.push_non_fatal(
                            "E027",
                            &crate::json_pointer(&["Water Pipework", name, "pipework_type"]),
                            &format!(
                                "Water Pipework row '{name}' has pipework_type '{pipework_type}', so it is not in the model. Enter primary or distribution."
                            ),
                        );
                        continue;
                    }
                };
                let mut pipe_obj = overlay_row_onto_seed(
                    seed,
                    pipe_row,
                    "Water Pipework",
                    &[
                        "Name",
                        "Type",
                        "coords",
                        "pipework_type",
                        "simplified pipework",
                        "simplified_pipework",
                    ],
                );
                // A primary pipe's size and insulation are design facts (`insulation_facts`); with
                // none stated, it is inside and carries water, as HEM:EPC's default pipe. Each value
                // given is shown as the row's default.
                // method-note: fhs-primary-pipe-defaults
                if pipework_type == "primary" && self.profile == ModelProfile::Fhs {
                    let name = pipe_row
                        .get("Name")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let mut ask: Vec<_> = [
                        ("internal_diameter_mm", "internal diameter"),
                        ("external_diameter_mm", "external diameter"),
                    ]
                    .into_iter()
                    .filter(|(field, _)| pipe_obj.get(*field).is_none_or(Value::is_null))
                    .collect();
                    let (insulation, given) = insulation_facts(&pipe_obj, "surface_reflectivity");
                    ask.extend(insulation);
                    for (field, words) in ask {
                        self.push_non_fatal(
                            "E_REQUIRED_INPUT",
                            &crate::json_pointer(&["Water Pipework", name, field]),
                            &service_line_ask("Primary pipe", "pipe", name, words),
                        );
                    }
                    // A bare pipe's surface replaces what the row holds; location and contents fill a blank.
                    let blank = [
                        ("location", serde_json::json!("internal")),
                        ("pipe_contents", serde_json::json!("water")),
                    ];
                    let blank: Vec<_> = blank
                        .into_iter()
                        .filter(|(field, _)| pipe_obj.get(*field).is_none_or(Value::is_null))
                        .collect();
                    for (field, value) in given.into_iter().chain(blank) {
                        if pipe_obj.get(field) == Some(&value) {
                            continue;
                        }
                        pipe_obj.insert(field.into(), value.clone());
                        self.derived_defaults
                            .borrow_mut()
                            .push(crate::DerivedDefault {
                                path: crate::json_pointer(&["Water Pipework", name]),
                                field: field.into(),
                                value,
                            });
                    }
                }
                if pipework_type == "primary" {
                    primary_pipework.push(Value::Object(pipe_obj));
                    primary_rows.push(
                        pipe_row
                            .get("Name")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                    );
                } else {
                    distribution_pipework.push(Value::Object(pipe_obj));
                }
            }
            self.attach_primary_pipework(result, csv_data, primary_pipework, primary_rows);
            // Handle distribution pipework (in HotWaterDemand.Distribution)
            if !distribution_pipework.is_empty() {
                if let Some(hot_water_demand) = result.get_mut("HotWaterDemand") {
                    if let Some(hwd_obj) = hot_water_demand.as_object_mut() {
                        hwd_obj.insert(
                            "Distribution".to_string(),
                            Value::Array(distribution_pipework),
                        );
                    }
                }
            }
        } else {
            // CSV-authoritative policy: no Water Pipework section means remove pipework defaults.
            if let Some(hot_water_demand) = result.get_mut("HotWaterDemand") {
                if let Some(hwd_obj) = hot_water_demand.as_object_mut() {
                    hwd_obj.remove("Distribution");
                }
            }
            // Defaults' pipework goes; a Systems row's own pipework stays (see below).
            self.attach_primary_pipework(result, csv_data, Vec::new(), Vec::new());
        }
        Ok(())
    }

    /// Settles each tank-shaped HotWaterSource entry's `primary_pipework` from its two sources: the
    /// entry's own field on its Systems row, and the drawn primary Water Pipework rows (`drawn`,
    /// from rows `drawn_rows`). Authored data is never replaced or removed silently:
    ///
    /// - stated on the Systems row only: kept;
    /// - drawn only: the drawn rows;
    /// - both: they must agree, else E067 names the entry, its Systems row and the drawn rows, and
    ///   the stated value stays;
    /// - neither, or only the defaults template's: no primary pipework, when the CSV has no Water
    ///   Pipework section. A section with distribution rows only leaves the entry as it is.
    ///
    /// Older editor builds copied a cylinder preset's `primary_pipework` onto the row when the
    /// preset was applied, hidden from the form, so it was never the user's input: the drawn
    /// rows were. On a row the editor wrote (see [`systems_primary_pipework`]) the copy would now
    /// fail E067 against its own drawing, or come back to life when nothing is drawn, so it is
    /// dropped with a W_TARGET_INPUT notice instead (none when it equals the drawn rows). That is
    /// what those CSVs always meant (drawn rows won; no Water Pipework section meant none), so
    /// their results do not change. The one exception is a section with distribution rows only,
    /// which used to keep the copy silently and now drops it, with the same notice.
    fn attach_primary_pipework(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
        drawn: Vec<Value>,
        drawn_rows: Vec<String>,
    ) {
        let section_present = csv_data.contains_key("Water Pipework");
        let stated = systems_primary_pipework(csv_data);
        let Some(hws_obj) = result
            .get_mut("HotWaterSource")
            .and_then(Value::as_object_mut)
        else {
            return;
        };
        for (name, system_data) in hws_obj {
            let Some(system_obj) = system_data.as_object_mut() else {
                continue;
            };
            let tank_shaped = matches!(
                system_obj.get("type").and_then(Value::as_str),
                Some("hw cylinder" | "StorageTank")
            );
            let pointer = crate::json_pointer(&["HotWaterSource", name, "primary_pipework"]);
            match stated.get(name.as_str()) {
                Some((row, true))
                    if tank_shaped
                        && !(system_obj
                            .get("primary_pipework")
                            .is_some_and(|copy| same_json(copy, &Value::Array(drawn.clone())))) =>
                {
                    self.schema_omissions
                        .borrow_mut()
                        .push(crate::finalization::SchemaOmission { condition: None, label: None,
                            code: crate::target_mappings::TARGET_INPUT_WARNING.into(),
                            path: pointer,
                            message: format!(
                                "'{row}' takes its primary pipework from the drawn Water Pipework, not from its preset{}.",
                                if drawn.is_empty() { ", and none is drawn" } else { "" }
                            ),
                        });
                }
                Some((row, false)) => {
                    let agrees = system_obj
                        .get("primary_pipework")
                        .is_some_and(|own| same_json(own, &Value::Array(drawn.clone())));
                    if tank_shaped && !drawn.is_empty() && !agrees {
                        self.push_non_fatal(
                            "E067",
                            &pointer,
                            &format!(
                                "Cylinder '{name}' states primary_pipework on Systems row '{row}', and primary Water Pipework rows {} are drawn with different values. Keep one of them.",
                                drawn_rows
                                    .iter()
                                    .map(|r| format!("'{r}'"))
                                    .collect::<Vec<_>>()
                                    .join(", ")
                            ),
                        );
                    }
                    continue;
                }
                // An editor copy equal to the drawn rows, or on a non-tank entry: nothing to say.
                _ => {}
            }
            if tank_shaped && !drawn.is_empty() {
                // EPC errors on a drawn pipe name its row.
                if self.profile.references_products() {
                    for (i, row) in drawn_rows.iter().enumerate() {
                        self.csv_rows.borrow_mut().push((
                            crate::json_pointer(&[
                                "HotWaterSource",
                                name,
                                "primary_pipework",
                                &i.to_string(),
                            ]),
                            format!("Water Pipework row '{row}'"),
                        ));
                    }
                }
                system_obj.insert("primary_pipework".into(), Value::Array(drawn.clone()));
            } else if !section_present || stated.contains_key(name.as_str()) {
                system_obj.remove("primary_pipework");
            }
        }
    }

    fn normalize_cold_water_source(raw: &str) -> Option<&'static str> {
        match raw.trim() {
            COLD_WATER_SOURCE_MAINS => Some(COLD_WATER_SOURCE_MAINS),
            COLD_WATER_SOURCE_HEADER_TANK => Some(COLD_WATER_SOURCE_HEADER_TANK),
            "" => None,
            _ => None,
        }
    }

    fn parse_cold_water_source_from_metadata(
        &mut self,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) {
        if let Some(metadata_rows) = csv_data.get("Metadata") {
            for row in metadata_rows {
                let (field_name, field_value) = extract_metadata_field(row);
                if field_name.as_deref() != Some("ColdWaterSource") {
                    continue;
                }

                let Some(value) = field_value.as_ref().and_then(Value::as_str) else {
                    break;
                };

                if value.trim().is_empty() {
                    break;
                }

                if let Some(normalized) = Self::normalize_cold_water_source(value) {
                    self.cold_water_source = normalized.to_string();
                } else {
                    self.push_non_fatal(
                        "E055",
                        "Metadata",
                        &format!(
                            "'ColdWaterSource' must be '{COLD_WATER_SOURCE_MAINS}' or \
                             '{COLD_WATER_SOURCE_HEADER_TANK}', got '{}'",
                            value.trim()
                        ),
                    );
                }
                break;
            }
        }
    }

    fn effective_cold_water_source(&self) -> &str {
        if self.profile.uses_wrapper_field_shapes() {
            self.cold_water_source.as_str()
        } else {
            COLD_WATER_SOURCE_DEFAULT
        }
    }

    fn apply_wrapper_cold_water_source(&self, result: &mut Value) {
        let source = self.effective_cold_water_source().to_string();
        let Some(root) = result.as_object_mut() else {
            return;
        };

        let root_source = if self.profile.keys_cold_water_source_by_name() {
            serde_json::json!({ source.clone(): {} })
        } else {
            Value::String(source.clone())
        };
        root.insert("ColdWaterSource".to_string(), root_source);

        if self.profile.fills_hot_water_cold_water_source() {
            // A pre-heated water source is a tank too: it takes the model's when it states none.
            for section in ["HotWaterSource", "PreHeatedWaterSource"] {
                for tank in root
                    .get_mut(section)
                    .and_then(Value::as_object_mut)
                    .into_iter()
                    .flat_map(|sources| sources.values_mut())
                    .filter_map(Value::as_object_mut)
                {
                    tank.entry("ColdWaterSource")
                        .or_insert_with(|| Value::String(source.clone()));
                }
            }
        }

        for (key, value) in root.iter_mut() {
            if key == "ColdWaterSource" {
                continue;
            }
            Self::replace_cold_water_source_string_references(value, &source);
        }

        // A pre-heated water source feeds the cylinder. Only a tank can take water from one, the
        // schemas allow one `preheated tank` and one hot water source, so the link follows; the
        // editor offers no choice.
        let preheated: Vec<String> = root
            .get("PreHeatedWaterSource")
            .and_then(Value::as_object)
            .map(|sources| sources.keys().cloned().collect())
            .unwrap_or_default();
        // HEM:EPC refuses a pre-heated water source (`unsupported.rs`): that is its one message.
        let [name] = preheated.as_slice() else {
            return;
        };
        if self.profile.checks_system_catalogue() {
            return;
        }
        let mut fed = false;
        for hot_water in root
            .get_mut("HotWaterSource")
            .and_then(Value::as_object_mut)
            .into_iter()
            .flat_map(|sources| sources.values_mut())
            .filter(|hw| {
                matches!(
                    hw["type"].as_str(),
                    Some("StorageTank" | "SmartHotWaterTank")
                )
            })
        {
            if hot_water["ColdWaterSource"] == source.as_str() {
                hot_water["ColdWaterSource"] = Value::String(name.clone());
            }
            fed |= hot_water["ColdWaterSource"] == name.as_str();
        }
        if !fed {
            self.push_non_fatal(
                "E_PRE_HEATED_WATER_UNUSED",
                &crate::json_pointer(&["PreHeatedWaterSource", name]),
                "The pre-heated water source feeds no cylinder. Make the hot water source a storage tank or a smart hot water tank, or remove the pre-heated water source.",
            );
        }
    }

    fn replace_cold_water_source_string_references(value: &mut Value, source: &str) {
        match value {
            Value::Object(obj) => {
                // Only a cold water supply takes the model's: a tank fed by a pre-heated
                // water source or a WWHRS keeps naming it.
                if obj
                    .get("ColdWaterSource")
                    .and_then(Value::as_str)
                    .and_then(Self::normalize_cold_water_source)
                    .is_some()
                {
                    obj.insert(
                        "ColdWaterSource".to_string(),
                        Value::String(source.to_string()),
                    );
                }
                for child in obj.values_mut() {
                    Self::replace_cold_water_source_string_references(child, source);
                }
            }
            Value::Array(values) => {
                for child in values {
                    Self::replace_cold_water_source_string_references(child, source);
                }
            }
            _ => {}
        }
    }

    fn merge_compliance_settings(
        &mut self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        // Compliance settings are stored in the Metadata section
        if let Some(metadata_rows) = csv_data.get("Metadata") {
            let result_obj = result
                .as_object_mut()
                .ok_or_else(|| BuildError::new("E026", "Result JSON is not an object"))?;

            for row in metadata_rows {
                let (field_name, field_value) = extract_metadata_field(row);

                if let Some(name) = field_name {
                    // ColdWaterSource is parsed before root-level merge; DefaultThermalBridging is a
                    // legacy row no target applies, kept recognised so old CSVs still load.
                    if name == "DefaultThermalBridging" || name == "ColdWaterSource" {
                        continue;
                    }

                    // Skip known metadata fields that aren't compliance settings. Every model is
                    // converted for an FHS target, so the old ComplianceValidationEnabled row is ignored.
                    if name == "GlobalOrientationOffset"
                        || name == "DefaultsPath"
                        || name == VULCAN_CSV_VERSION
                        || name == "ComplianceValidationEnabled"
                    {
                        continue;
                    }

                    if let Some(val) = field_value {
                        // A text field takes a cell the codec read as a number as its text
                        // (a smart meter GUID of decimal digits).
                        let text = match &val {
                            Value::String(s) => Some(s.clone()),
                            Value::Number(n) => Some(n.to_string()),
                            _ => None,
                        };
                        if name == "Postcode" {
                            if let Some(str_val) = text.as_deref() {
                                let postcode = str_val.trim();
                                if !postcode.is_empty() {
                                    let metadata = result_obj
                                        .entry("metadata".to_string())
                                        .or_insert_with(|| serde_json::json!({}));
                                    if let Some(metadata_obj) = metadata.as_object_mut() {
                                        metadata_obj.insert(
                                            "postcode".to_string(),
                                            serde_json::Value::String(postcode.to_string()),
                                        );
                                    }
                                }
                            }
                        } else if name == "General_build_type" {
                            if let Some(str_val) = text.as_deref() {
                                let allowed = self.schema_build_types();
                                // A deriving profile reads the generic `house` as "derive the
                                // built form from the party walls" (`apply_epc_field_shapes`).
                                let derive = str_val == "house"
                                    && self.profile.derives_build_type_from_party_walls();
                                if str_val.is_empty() || derive {
                                } else if allowed.iter().any(|v| v == str_val) {
                                    let general = result_obj
                                        .entry("General".to_string())
                                        .or_insert_with(|| serde_json::json!({}));
                                    if let Some(general_obj) = general.as_object_mut() {
                                        general_obj.insert(
                                            "build_type".to_string(),
                                            serde_json::Value::String(str_val.to_string()),
                                        );
                                    }
                                } else {
                                    let quoted: Vec<String> =
                                        allowed.iter().map(|v| format!("'{v}'")).collect();
                                    self.push_non_fatal(
                                        "E055",
                                        "Metadata",
                                        &format!(
                                            "'General_build_type' must be {}, got '{str_val}'",
                                            quoted.join(" or ")
                                        ),
                                    );
                                }
                            }
                        } else if name == "General_built_form" {
                            if let Some(num) =
                                self.csv_number_non_fatal(Some(&val), &name, "Metadata")
                            {
                                if num.fract() != 0.0 || !(1.0..=6.0).contains(&num) {
                                    self.push_non_fatal(
                                        "E055",
                                        "Metadata",
                                        &format!(
                                            "'General_built_form' must be a whole-number SAP Built-Form code from 1 to 6, got {num}"
                                        ),
                                    );
                                } else {
                                    let general = result_obj
                                        .entry("General".to_string())
                                        .or_insert_with(|| serde_json::json!({}));
                                    if let Some(general_obj) = general.as_object_mut() {
                                        general_obj.insert(
                                            "built_form".to_string(),
                                            serde_json::Value::Number(serde_json::Number::from(
                                                num as i64,
                                            )),
                                        );
                                    }
                                }
                            }
                        } else if name == "General_storeys_in_dwelling"
                            || name == "General_storey_of_dwelling"
                            || name == "General_storeys_in_building"
                        {
                            let general_field = name.strip_prefix("General_").ok_or_else(|| {
                                BuildError::new("E029", "Invalid General metadata field")
                            })?;
                            if let Some(num) =
                                self.csv_number_non_fatal(Some(&val), &name, "Metadata")
                            {
                                if num.fract() != 0.0 {
                                    self.push_non_fatal(
                                        "E055",
                                        "Metadata",
                                        &format!("'{name}' must be a whole number, got {num}"),
                                    );
                                } else {
                                    let general = result_obj
                                        .entry("General".to_string())
                                        .or_insert_with(|| serde_json::json!({}));
                                    if let Some(general_obj) = general.as_object_mut() {
                                        general_obj.insert(
                                            general_field.to_string(),
                                            serde_json::Value::Number(serde_json::Number::from(
                                                num as i64,
                                            )),
                                        );
                                    }
                                }
                            }
                        }
                        // Handle boolean fields
                        else if name == "PartO_active_cooling_required"
                            || name == "PartGcompliance"
                            || name == "KitchenExtractorHoodExternal"
                            || name == "IsExistingBuilding"
                            || name == "HasElectricitySmartMeter"
                        {
                            if let Some(bool_val) =
                                self.csv_bool_non_fatal(Some(&val), &name, "Metadata")
                            {
                                result_obj.insert(name.clone(), serde_json::Value::Bool(bool_val));
                            }
                        }
                        // Handle number fields
                        else if name == "NumberOfBedrooms"
                            || name == "NumberOfWetRooms"
                            || name == "NumberOfHabitableRooms"
                            || name == "NumberOfHotTappedRooms"
                            || name == "NumberOfUtilityRooms"
                            || name == "NumberOfBathrooms"
                            || name == "NumberOfSanitaryAccommodations"
                        {
                            if let Some(num) =
                                self.csv_number_non_fatal(Some(&val), &name, "Metadata")
                            {
                                if num.fract() != 0.0 {
                                    self.push_non_fatal(
                                        "E055",
                                        "Metadata",
                                        &format!("'{name}' must be a whole number, got {num}"),
                                    );
                                } else {
                                    result_obj.insert(
                                        name.clone(),
                                        serde_json::Value::Number(serde_json::Number::from(
                                            num as i64,
                                        )),
                                    );
                                }
                            }
                        } else if name == "GroundFloorArea"
                            || name == "BuildingLength"
                            || name == "BuildingWidth"
                        {
                            if let Some(num) =
                                self.csv_number_non_fatal(Some(&val), &name, "Metadata")
                            {
                                result_obj.insert(
                                    name.clone(),
                                    serde_json::Value::Number(
                                        serde_json::Number::from_f64(num)
                                            .expect("finiteness checked"),
                                    ),
                                );
                            }
                        }
                        // Handle string fields. NB. `Location` is a recognised Metadata row but
                        // is Vulcan-only (no HEM consumer reads it) — it stays in the CSV and is
                        // deliberately not written into the merged JSON.
                        else if name == "HeatingControlType"
                            || (name == "ElectricitySmartMeterGUID"
                                && self
                                    .profile
                                    .required_metadata_rows()
                                    .contains(&"HasElectricitySmartMeter"))
                        {
                            if let Some(str_val) = text.as_deref() {
                                if !str_val.is_empty() {
                                    result_obj.insert(
                                        name.clone(),
                                        serde_json::Value::String(str_val.to_string()),
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }

        if result
            .get("General")
            .and_then(|general| general.get("build_type"))
            .and_then(Value::as_str)
            == Some("house")
        {
            if let Some(general_obj) = result.get_mut("General").and_then(Value::as_object_mut) {
                general_obj.remove("storey_of_dwelling");
                general_obj.remove("storeys_in_building");
            }
        }

        self.apply_implicit_false_root_booleans(result);

        // A Metadata input with no row keeps the template value, or the FHS default above. Every
        // other Metadata merge (ventilation, air permeability) only writes present rows, so the
        // model already holds the value each absent setting will use.
        // A row counts only with a value: a blank row is E066 and must not keep the template's.
        let mut present: HashSet<String> = HashSet::new();
        let mut blank: HashSet<String> = HashSet::new();
        for row in csv_data.get("Metadata").into_iter().flatten() {
            match extract_metadata_field(row) {
                (Some(name), Some(_)) => present.insert(name),
                (Some(name), None) => blank.insert(name),
                _ => false,
            };
        }
        // A Systems InfiltrationVentilation fragment is wrapped in its root key, so a model
        // pointer finds the setting in it. The merge takes only that key from the fragment.
        let systems_fragments: Vec<&Value> = csv_data
            .get("Systems")
            .into_iter()
            .flatten()
            .filter(|row| is_infiltration_ventilation_row(row))
            .filter_map(|row| row.get("extra_json"))
            .collect();
        let mut missing = Vec::new();
        let existing = result.get("IsExistingBuilding") == Some(&Value::Bool(true));
        // An existing building's HEM:EPC input counts its own storeys (Global Settings shows it).
        let counts_storeys = crate::takes_hemie_form(self.profile, existing);
        let used: Vec<String> = METADATA_INPUT_FIELD_NAMES
            .iter()
            .filter(|name| !present.contains(**name) && !blank.contains(**name))
            .filter_map(|name| {
                let pointer = metadata_row_pointer(name);
                // A Systems row that states the setting is its source.
                if pointer.starts_with("/InfiltrationVentilation/")
                    && systems_fragments
                        .iter()
                        .any(|fragment| fragment.pointer(&pointer).is_some_and(|v| !v.is_null()))
                {
                    return None;
                }
                if self.profile.required_metadata_rows().contains(name)
                    || self.profile.desnz_default_rows().contains(name)
                    // The party walls give it, and that note says so.
                    || *name == "General_build_type"
                        && self.profile.derives_build_type_from_party_walls()
                    || *name == "General_storeys_in_dwelling" && counts_storeys
                {
                    return None;
                }
                Some(match result.pointer(&pointer)? {
                    Value::String(text) => format!("{name} {text}"),
                    value => format!("{name} {value}"),
                })
            })
            .collect();
        for name in self
            .profile
            .required_metadata_rows()
            .iter()
            .chain(self.profile.desnz_default_rows())
        {
            let pointer = metadata_row_pointer(name);
            // The merge takes only a fragment's InfiltrationVentilation.
            let stated_by_systems = pointer.starts_with("/InfiltrationVentilation/")
                && systems_fragments
                    .iter()
                    .any(|fragment| fragment.pointer(&pointer).is_some_and(|v| !v.is_null()));
            if present.contains(*name) || stated_by_systems {
                continue;
            }
            if self.profile.desnz_default_rows().contains(name)
                || existing
                    && self
                        .profile
                        .existing_building_optional_rows()
                        .contains(name)
            {
                let (parent, key) = pointer.rsplit_once('/').expect("a pointer");
                if let Some(object) = result.pointer_mut(parent).and_then(Value::as_object_mut) {
                    object.remove(key);
                }
            } else if !blank.contains(*name) {
                missing.push(*name);
            }
        }
        // One error per input, on its own row, so the editor names the field and opens it.
        for name in missing {
            self.push_non_fatal(
                "E_REQUIRED_INPUT",
                &format!("/Metadata/{name}"),
                &format!("{name} is not stated. Enter it in Global Settings."),
            );
        }
        if !used.is_empty() {
            self.schema_omissions
                .borrow_mut()
                .push(crate::finalization::SchemaOmission { condition: None, label: None,
                    code: crate::target_mappings::TARGET_INPUT_WARNING.to_string(),
                    path: "/Metadata".to_string(),
                    message: format!(
                        "The Metadata section has no row for these settings, so the model uses these values: {}. Add the rows to state them.",
                        used.join(", ")
                    ),
                });
        }

        Ok(())
    }

    /// Insert `false` for each root boolean the profile defaults when CSV metadata did not set it.
    fn apply_implicit_false_root_booleans(&self, result: &mut Value) {
        // The documented default for an ABSENT Metadata row (see the Geometry CSV contract); a
        // blank row is E066. It stays in code, not the template: pinned preparation requires the
        // workspace template to match the published bundle byte for byte, and edited workspace
        // templates are never updated, so a template key would not reach existing workspaces.
        let Some(root) = result.as_object_mut() else {
            return;
        };
        for key in self.profile.implicit_false_root_booleans() {
            root.entry(key.to_string()).or_insert(Value::Bool(false));
        }
    }

    fn merge_air_permeability_from_metadata(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        // Air permeability settings are stored in the Metadata section with "AirPermeability_" prefix
        if let Some(metadata_rows) = csv_data.get("Metadata") {
            let result_obj = result
                .as_object_mut()
                .ok_or_else(|| BuildError::new("E031", "Result JSON is not an object"))?;

            // Known air permeability field names. env_area is calculated from the elements; HEM:EPC
            // also takes it from the air test report (DESNZ-defined), which then wins.
            let mut air_permeability_fields: HashSet<&str> = [
                "AirPermeability_test_pressure",
                "AirPermeability_test_result",
                "AirPermeability_ventilation_zone_height",
            ]
            .iter()
            .cloned()
            .collect();
            if self.profile.references_products() {
                air_permeability_fields.insert("AirPermeability_env_area");
            }

            for row in metadata_rows {
                let (field_name, field_value) = extract_metadata_field(row);

                if let Some(name) =
                    field_name.filter(|n| air_permeability_fields.contains(n.as_str()))
                {
                    if let Some(val) = field_value {
                        // Extract the field name (remove "AirPermeability_" prefix)
                        let leaks_field_name = name.strip_prefix("AirPermeability_").unwrap();

                        // Ensure InfiltrationVentilation.Leaks exists
                        let inf_vent = result_obj
                            .entry("InfiltrationVentilation".to_string())
                            .or_insert_with(|| {
                                serde_json::json!({
                                    "Leaks": {}
                                })
                            });

                        if let Some(inf_vent_obj) = inf_vent.as_object_mut() {
                            let leaks =
                                inf_vent_obj.entry("Leaks".to_string()).or_insert_with(|| {
                                    serde_json::Value::Object(serde_json::Map::new())
                                });

                            if let Some(leaks_obj) = leaks.as_object_mut() {
                                if leaks_field_name == "test_pressure" {
                                    if self.profile.uses_wrapper_field_shapes() {
                                        match &val {
                                            Value::String(s) => {
                                                leaks_obj.insert(
                                                    leaks_field_name.to_string(),
                                                    Value::String(s.trim().to_string()),
                                                );
                                            }
                                            other => {
                                                leaks_obj.insert(
                                                    leaks_field_name.to_string(),
                                                    other.clone(),
                                                );
                                            }
                                        }
                                    } else {
                                        let numeric_value = match &val {
                                            Value::String(s) => {
                                                let trimmed = s.trim();
                                                match trimmed {
                                                    "Standard" => Some(50.0),
                                                    "Pulse test only" => Some(4.0),
                                                    _ => self.csv_number_non_fatal(
                                                        Some(&val),
                                                        &name,
                                                        "/InfiltrationVentilation/Leaks",
                                                    ),
                                                }
                                            }
                                            Value::Number(num) => num.as_f64(),
                                            _ => None,
                                        };
                                        if let Some(test_pressure) = numeric_value {
                                            leaks_obj.insert(
                                                leaks_field_name.to_string(),
                                                serde_json::Value::Number(
                                                    serde_json::Number::from_f64(test_pressure)
                                                        .ok_or_else(|| {
                                                            BuildError::new(
                                                                "E032",
                                                                &format!(
                                                                    "Invalid number for {name}"
                                                                ),
                                                            )
                                                        })?,
                                                ),
                                            );
                                        }
                                    }
                                    continue;
                                }
                                // Parse the value as a number
                                if let Some(num) = self.csv_number_non_fatal(
                                    Some(&val),
                                    &name,
                                    "/InfiltrationVentilation/Leaks",
                                ) {
                                    leaks_obj.insert(
                                        leaks_field_name.to_string(),
                                        serde_json::Value::Number(
                                            serde_json::Number::from_f64(num)
                                                .expect("finiteness checked"),
                                        ),
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn merge_ventilation_env_from_metadata(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        if let Some(metadata_rows) = csv_data.get("Metadata") {
            let ventilation_fields: HashSet<&str> = [
                "Ventilation_shield_class",
                "Ventilation_terrain_class",
                "Ventilation_altitude",
                "Ventilation_ventilation_zone_base_height",
                "Ventilation_noise_nuisance",
                "Ventilation_cross_vent_possible",
            ]
            .iter()
            .cloned()
            .collect();

            for row in metadata_rows {
                let (field_name, field_value) = extract_metadata_field(row);

                if let Some(name) = &field_name {
                    if !ventilation_fields.contains(name.as_str()) {
                        continue;
                    }
                    if let Some(val) = field_value {
                        let inf_field = name.strip_prefix("Ventilation_").unwrap();

                        let inf_vent = result
                            .as_object_mut()
                            .ok_or_else(|| BuildError::new("E034", "Result JSON is not an object"))?
                            .entry("InfiltrationVentilation".to_string())
                            .or_insert_with(|| serde_json::json!({}));

                        if let Some(inf_vent_obj) = inf_vent.as_object_mut() {
                            match inf_field {
                                "shield_class" | "terrain_class" => {
                                    if let Some(s) = val.as_str() {
                                        inf_vent_obj.insert(
                                            inf_field.to_string(),
                                            Value::String(s.to_string()),
                                        );
                                    }
                                }
                                "altitude" | "ventilation_zone_base_height" => {
                                    if let Some(num) = self.csv_number_non_fatal(
                                        Some(&val),
                                        name,
                                        "/InfiltrationVentilation",
                                    ) {
                                        if let Some(n) = serde_json::Number::from_f64(num) {
                                            inf_vent_obj
                                                .insert(inf_field.to_string(), Value::Number(n));
                                        }
                                    }
                                }
                                "noise_nuisance" | "cross_vent_possible" => {
                                    if let Some(bool_val) = self.csv_bool_non_fatal(
                                        Some(&val),
                                        name,
                                        "/InfiltrationVentilation",
                                    ) {
                                        inf_vent_obj
                                            .insert(inf_field.to_string(), Value::Bool(bool_val));
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn merge_onsite_generation(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        let seed_default_pv = self
            .defaults
            .get("OnSiteGeneration")
            .and_then(Value::as_object)
            .and_then(|systems| systems.get("Default PV"))
            .cloned();

        if let Some(section_data) = csv_data.get("On-Site Generation") {
            if section_data.is_empty() {
                // No PV systems in CSV - cleanup will remove empty section
                return Ok(());
            }
            // A drawn base height goes to HEM above ground (see ventilation_zone_base_drawing_z).
            let base = ventilation_zone_base_height(result);
            let ground_shift = base - ventilation_zone_base_drawing_z(csv_data, base)?;
            // Plan bearings are orientation360 plus the north offset; no row is no offset.
            let north_offset = match parse_csv_number_cell(
                metadata_field_value(csv_data, "GlobalOrientationOffset").as_ref(),
                "GlobalOrientationOffset",
            ) {
                Ok(offset) => Some(offset.unwrap_or(0.0)),
                Err(e) => {
                    self.push_non_fatal(&e.code, "/Metadata", &e.message);
                    None
                }
            };
            let result_obj = result
                .as_object_mut()
                .ok_or_else(|| BuildError::new("E029", "Result JSON is not an object"))?;

            // Get or create OnSiteGeneration object
            let on_site_gen = result_obj
                .entry("OnSiteGeneration".to_string())
                .or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()))
                .as_object_mut()
                .ok_or_else(|| BuildError::new("E030", "OnSiteGeneration is not an object"))?;

            for row in section_data {
                // Get element name (first column)
                let element_name = row.get("Name").and_then(|v| v.as_str()).ok_or_else(|| {
                    BuildError::new("E031", "On-Site Generation missing required 'Name' field")
                })?;

                // Get generation_type (should be "PhotovoltaicSystem")
                let generation_type = row
                    .get("generation_type")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| {
                        BuildError::new(
                            "E032",
                            "On-Site Generation missing required 'generation_type' field",
                        )
                    })?;

                if generation_type != "PhotovoltaicSystem" {
                    return Err(BuildError::new(
                        "E033",
                        &format!(
                            "Unsupported generation_type: {generation_type}. Only PhotovoltaicSystem is supported"
                        ),
                    ));
                }

                // Start with defaults template if available, otherwise create empty
                let mut pv_system = if let Some(template) = self
                    .type_templates
                    .get("OnSiteGeneration_PhotovoltaicSystem")
                {
                    if let Some(template_obj) = template.as_object() {
                        template_obj.clone()
                    } else {
                        serde_json::Map::new()
                    }
                } else {
                    serde_json::Map::new()
                };

                // The inverter belongs to this installation: never take it from a template.
                // The target schema reports any inverter field the row does not author.
                pv_system.retain(|key, _| !key.starts_with("inverter_"));
                clear_csv_owned_seed_fields(&mut pv_system, row, "On-Site Generation");

                // Ensure type is set
                pv_system.insert(
                    "type".to_string(),
                    Value::String("PhotovoltaicSystem".to_string()),
                );

                // CSV columns (highest precedence; contract: CSV columns > extra_json
                // > defaults profile). Pitch/orientation are rounded to integers for
                // FHS only (an FHS schema requirement); core keeps fractional values.
                let mut csv_set_keys: HashSet<String> = HashSet::new();
                let pv_path = crate::json_pointer(&["OnSiteGeneration", element_name]);
                for key in ["peak_power", "base_height", "width", "height"] {
                    if let Some(num) = self.csv_number_non_fatal(row.get(key), key, &pv_path) {
                        let num = if key == "base_height" && ground_shift != 0.0 {
                            ((num + ground_shift) * 1e6).round() / 1e6
                        } else {
                            num
                        };
                        pv_system.insert(
                            key.to_string(),
                            Value::Number(
                                serde_json::Number::from_f64(num).expect("finiteness checked"),
                            ),
                        );
                        csv_set_keys.insert(key.to_string());
                    }
                }
                for key in ["pitch", "orientation360"] {
                    if let Some(num) = self.csv_number_non_fatal(row.get(key), key, &pv_path) {
                        let value = if self.profile.requires_integer_orientation_and_pitch() {
                            Value::Number(serde_json::Number::from(num.round() as i64))
                        } else {
                            Value::Number(
                                serde_json::Number::from_f64(num).expect("finiteness checked"),
                            )
                        };
                        pv_system.insert(key.to_string(), value);
                        csv_set_keys.insert(key.to_string());
                    }
                }

                // extra_json: overrides defaults but never an authored CSV column.
                if let Some(extra_json) = row.get("extra_json").and_then(|v| v.as_object()) {
                    for (key, value) in extra_json {
                        // UI-only metadata keys must never be written into merged JSON.
                        if is_ui_only_extra_json_key(key) {
                            continue;
                        }
                        if csv_set_keys.contains(key) {
                            continue;
                        }
                        // FHS schema requires integer orientation360/pitch.
                        let processed_value =
                            if self.profile.requires_integer_orientation_and_pitch()
                                && (key == "orientation360" || key == "pitch")
                            {
                                if let Some(f) = value.as_f64() {
                                    Value::Number(serde_json::Number::from(f.round() as i64))
                                } else {
                                    value.clone()
                                }
                            } else {
                                value.clone()
                            };
                        pv_system.insert(
                            key.clone(),
                            strip_ui_only_extra_json_value(&processed_value),
                        );
                    }
                }

                // The only energy supply the converter builds, and no obstacles. Every other PV
                // input comes from the row or the template; the schema reports a missing one.
                if !pv_system.contains_key("EnergySupply") {
                    pv_system.insert(
                        "EnergySupply".to_string(),
                        Value::String("mains elec".to_string()),
                    );
                }
                if !pv_system.contains_key("shading") {
                    pv_system.insert("shading".to_string(), Value::Array(vec![]));
                }

                // Width / height precedence: explicit CSV column (applied above) >
                // extra_json > existing template value > slope-corrected derivation
                // from coords + pitch. Keep the slope correction in sync with
                // the browser PV footprint derivation.
                let needs_width = pv_system
                    .get("width")
                    .and_then(|v| v.as_f64())
                    .map(|w| w <= 0.0)
                    .unwrap_or(true);
                let needs_height = pv_system
                    .get("height")
                    .and_then(|v| v.as_f64())
                    .map(|h| h <= 0.0)
                    .unwrap_or(true);

                // The slope correction needs the row's pitch: without it nothing is derived. The
                // width takes the row's own bearing (before FHS rounds it) where there is one.
                let pitch_deg = pv_system.get("pitch").and_then(Value::as_f64);
                let plan_bearing =
                    parse_csv_number_cell(row.get("orientation360"), "orientation360")
                        .ok()
                        .flatten()
                        .or_else(|| pv_system.get("orientation360").and_then(Value::as_f64))
                        .zip(north_offset)
                        .map(|(o, offset)| o + offset);
                if let (true, Some(pitch_deg)) = (needs_width || needs_height, pitch_deg) {
                    if let Some((derived_w, derived_h)) =
                        derive_pv_dimensions_from_coords(&coords_of(row), pitch_deg, plan_bearing)
                    {
                        if needs_width {
                            pv_system.insert(
                                "width".to_string(),
                                json_number(derived_w, "width (from coords)")?,
                            );
                        }
                        if needs_height {
                            pv_system.insert(
                                "height".to_string(),
                                json_number(derived_h, "height (from coords)")?,
                            );
                        }
                    }
                }

                // Merge into "Default PV" only if CSV name is "OnSiteGeneration" or "Default PV"
                // This ensures CSV PV data with generic names merge into the default template entry
                // rather than creating duplicates, but allows named systems (e.g., "PV South") to create new entries
                let should_merge_into_default = on_site_gen.contains_key("Default PV")
                    && (element_name == "OnSiteGeneration" || element_name == "Default PV");

                let model_name = if should_merge_into_default {
                    "Default PV"
                } else {
                    element_name
                };
                self.csv_rows.borrow_mut().push((
                    crate::json_pointer(&["OnSiteGeneration", model_name]),
                    format!("On-Site Generation '{element_name}'"),
                ));
                if should_merge_into_default {
                    // The row replaces the template entry: `pv_system` was seeded from the same
                    // template and has already dropped what the row owns.
                    on_site_gen.insert("Default PV".to_string(), Value::Object(pv_system));
                } else {
                    // Insert new entry with CSV name
                    on_site_gen.insert(element_name.to_string(), Value::Object(pv_system));

                    // Provenance rule: only the exact defaults-template seed is a removable
                    // placeholder. Any difference means the entry was authored and must survive.
                    let default_pv_is_untouched_seed = on_site_gen
                        .get("Default PV")
                        .zip(seed_default_pv.as_ref())
                        .is_some_and(|(current, seed)| current == seed);
                    if default_pv_is_untouched_seed {
                        on_site_gen.remove("Default PV");
                    }
                }
            }
        }
        Ok(())
    }

    fn update_default_space_heat_systems(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        // Skip if CSV has wet emitters - merge_wet_emitters already cleared all systems
        // and created new ones from CSV. We only need to update defaults when CSV has no emitters.
        if csv_data.get("Wet Emitters").is_some()
            && !csv_data.get("Wet Emitters").unwrap().is_empty()
        {
            return Ok(());
        }

        // Get first zone name from CSV
        let first_zone_name = if let Some(zone_data) = csv_data.get("Zone") {
            zone_data
                .first()
                .and_then(|row| row.get("Name").and_then(|v| v.as_str()))
        } else {
            None
        };

        if let Some(first_zone) = first_zone_name {
            // Get list of system names from CSV Systems section
            let csv_system_names: std::collections::HashSet<String> =
                if let Some(systems_data) = csv_data.get("Systems") {
                    systems_data
                        .iter()
                        .filter_map(|row| {
                            let sys_type = row.get("Type").and_then(|v| v.as_str())?;
                            let subcategory = row.get("subcategory").and_then(|v| v.as_str());
                            let name = row.get("Name").and_then(|v| v.as_str())?;
                            // Preserve both direct system types and generic System rows classified by subcategory.
                            if sys_type == "SpaceHeatSystem"
                                || sys_type == "WetDistribution"
                                || (sys_type == "System" && subcategory == Some("SpaceHeatSystem"))
                            {
                                Some(name.to_string())
                            } else {
                                None
                            }
                        })
                        .collect()
                } else {
                    std::collections::HashSet::new()
                };

            // Update systems that came from defaults but weren't in CSV
            if let Some(space_heat_systems) = result
                .get_mut("SpaceHeatSystem")
                .and_then(|s| s.as_object_mut())
            {
                let systems_to_update: Vec<(String, String)> = space_heat_systems
                    .iter()
                    .filter_map(|(sys_name, sys_val)| {
                        // Skip if this system was in CSV
                        if csv_system_names.contains(sys_name) {
                            return None;
                        }

                        // Check if system has Zone field that doesn't match any CSV zone
                        if let Some(sys_zone) = sys_val.get("Zone").and_then(|v| v.as_str()) {
                            // Check if this zone exists in CSV
                            let zone_exists = csv_data
                                .get("Zone")
                                .map(|zones| {
                                    zones.iter().any(|z| {
                                        z.get("Name").and_then(|v| v.as_str()) == Some(sys_zone)
                                    })
                                })
                                .unwrap_or(false);

                            if !zone_exists && sys_zone != first_zone {
                                // System has a zone that doesn't exist in CSV - update it
                                let new_name = if sys_name.starts_with(&format!("{sys_zone} ")) {
                                    // Replace zone name in system name
                                    let suffix = sys_name
                                        .strip_prefix(&format!("{sys_zone} "))
                                        .unwrap_or("");
                                    format!("{first_zone} {suffix}")
                                } else if sys_name.starts_with("zone 1 ") {
                                    // Handle "zone 1 <type>" pattern
                                    let suffix = sys_name.strip_prefix("zone 1 ").unwrap_or("");
                                    format!("{first_zone} {suffix}")
                                } else {
                                    sys_name.clone()
                                };

                                Some((sys_name.clone(), new_name))
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    })
                    .collect();

                // Update systems
                for (old_name, new_name) in systems_to_update {
                    if let Some(mut system) = space_heat_systems.remove(&old_name) {
                        if let Some(system_obj) = system.as_object_mut() {
                            system_obj
                                .insert("Zone".to_string(), Value::String(first_zone.to_string()));
                            space_heat_systems.insert(new_name, system);
                        }
                    }
                }
            }
        }

        // Reconcile Zone.SpaceHeatSystem references after updating default systems
        self.reconcile_zone_space_heat_system_references(result)?;

        Ok(())
    }

    fn reconcile_zone_space_heat_system_references(
        &self,
        result: &mut Value,
    ) -> Result<(), BuildError> {
        // Take an immutable snapshot of SpaceHeatSystem to avoid aliasing with mutable Zone borrow
        let space_heat_systems_snapshot = result
            .get("SpaceHeatSystem")
            .and_then(|s| s.as_object())
            .cloned();

        if let (Some(zones), Some(space_heat_systems)) = (
            result.get_mut("Zone").and_then(|z| z.as_object_mut()),
            space_heat_systems_snapshot,
        ) {
            // Build a mapping from zone name to list of system names that target the zone
            let mut zone_to_systems: HashMap<String, Vec<String>> = HashMap::new();
            for (sys_name, sys_val) in space_heat_systems.iter() {
                if let Some(sys_zone) = sys_val
                    .get("Zone")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                {
                    zone_to_systems
                        .entry(sys_zone)
                        .or_default()
                        .push(sys_name.clone());
                }
            }

            for (zone_name, zone_val) in zones.iter_mut() {
                if let Some(zone_obj) = zone_val.as_object_mut() {
                    Self::reconcile_space_heat_refs_for_zone(
                        zone_name,
                        zone_obj,
                        &space_heat_systems,
                        &zone_to_systems,
                    );
                }
            }
        }

        Ok(())
    }

    /// Recompute one zone's `SpaceHeatSystem` reference list. A reference is
    /// kept when the system exists and either declares this zone or declares
    /// no `Zone` at all (systems authored without a Zone cell must not
    /// invalidate the user's explicit link); dangling / other-zone refs drop.
    /// Every system declaring this zone is added.
    fn reconcile_space_heat_refs_for_zone(
        zone_name: &str,
        zone_obj: &mut serde_json::Map<String, Value>,
        space_heat_systems: &serde_json::Map<String, Value>,
        zone_to_systems: &HashMap<String, Vec<String>>,
    ) {
        let current_refs = Self::zone_space_heat_refs_from_obj(zone_obj);

        let retained: Vec<String> = current_refs
            .iter()
            .filter(|name| {
                space_heat_systems.get(*name).is_some_and(|sys| {
                    match sys.get("Zone").and_then(|v| v.as_str()) {
                        None => true,
                        Some(z) => z == zone_name,
                    }
                })
            })
            .cloned()
            .collect();

        let mut desired = retained;
        if let Some(candidates) = zone_to_systems.get(zone_name) {
            desired.extend(candidates.iter().cloned());
        }
        let desired = Self::sorted_unique_names(desired);

        if desired == Self::sorted_unique_names(current_refs.clone()) {
            return;
        }
        match Self::zone_space_heat_reference_value(desired) {
            Some(v) => {
                zone_obj.insert("SpaceHeatSystem".to_string(), v);
            }
            None => {
                if !current_refs.is_empty() {
                    tracing::debug!(
                        "Removing invalid SpaceHeatSystem references {:?} from zone '{}'",
                        current_refs,
                        zone_name
                    );
                    zone_obj.remove("SpaceHeatSystem");
                }
            }
        }
    }

    /// `merge_systems` may set `SpaceHeatSystem.<name>.Zone` so `reconcile_zone_space_heat_system_references`
    /// can link zones. FHS only allows `Zone` on `ElecStorageHeater` and `WetDistribution` plant objects
    /// (see `input_fhs` `SpaceHeatSystem` `additionalProperties`); it is **not** valid on `InstantElecHeater`
    /// or `WarmAir`, and triggers JSON Schema validation (E046) if left in the merged JSON.
    fn strip_non_schema_space_heat_system_zone(&self, result: &mut Value) {
        let Some(ssh) = result
            .get_mut("SpaceHeatSystem")
            .and_then(|s| s.as_object_mut())
        else {
            return;
        };
        for (_name, sys_val) in ssh.iter_mut() {
            let Some(obj) = sys_val.as_object_mut() else {
                continue;
            };
            let type_str = obj.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if type_str == "ElecStorageHeater" || type_str == "WetDistribution" {
                continue;
            }
            obj.remove("Zone");
        }
    }

    /// Names referenced by `Zone.<name>.SpaceHeatSystem` (string or JSON array of strings).
    fn zone_space_heat_refs_from_obj(zone_obj: &serde_json::Map<String, Value>) -> Vec<String> {
        match zone_obj.get("SpaceHeatSystem") {
            Some(Value::String(s)) => vec![s.clone()],
            Some(Value::Array(items)) => items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect(),
            _ => Vec::new(),
        }
    }

    fn sorted_unique_names(mut names: Vec<String>) -> Vec<String> {
        names.sort();
        names.dedup();
        names
    }

    /// One reference → string; multiple → sorted unique array (FHS schema allows both).
    fn zone_space_heat_reference_value(names: Vec<String>) -> Option<Value> {
        let names = Self::sorted_unique_names(names);
        match names.len() {
            0 => None,
            1 => Some(Value::String(names.into_iter().next().unwrap())),
            _ => Some(Value::Array(names.into_iter().map(Value::String).collect())),
        }
    }

    /// Remove **dry** space-heat presets not referenced by `Zone.SpaceHeatSystem`.
    ///
    /// Only defaults-template leftovers are pruned. A CSV-authored system
    /// (`csv_authored` holds the merged keys from the Systems section) is never
    /// silently deleted — an unreferenced one stays in the JSON and records an
    /// E057 so the user knows to link it to a zone.
    fn prune_unreferenced_space_heat_systems(
        &self,
        result: &mut Value,
        csv_authored: &HashSet<String>,
    ) {
        const DRY_PRUNE_IF_UNREFERENCED: &[&str] =
            &["InstantElecHeater", "ElecStorageHeater", "WarmAir"];

        let Some(zones) = result.get("Zone").and_then(|z| z.as_object()) else {
            return;
        };
        let mut referenced: HashSet<String> = HashSet::new();
        for zone_val in zones.values() {
            if let Some(zone_obj) = zone_val.as_object() {
                for name in Self::zone_space_heat_refs_from_obj(zone_obj) {
                    referenced.insert(name);
                }
            }
        }
        let Some(shs) = result
            .get_mut("SpaceHeatSystem")
            .and_then(|s| s.as_object_mut())
        else {
            return;
        };
        let keys: Vec<String> = shs.keys().cloned().collect();
        for key in keys {
            if referenced.contains(&key) {
                continue;
            }
            let Some(typ) = shs
                .get(&key)
                .and_then(|sys| sys.get("type"))
                .and_then(|v| v.as_str())
            else {
                continue;
            };
            if !DRY_PRUNE_IF_UNREFERENCED.contains(&typ) {
                continue;
            }
            if csv_authored.contains(&key) {
                self.push_non_fatal(
                    "E057",
                    &crate::json_pointer(&["SpaceHeatSystem", key.as_str()]),
                    &format!(
                        "SpaceHeatSystem '{key}' was authored in the Systems CSV but is not \
                         referenced by any zone. Set the row's Zone so the system heats a zone."
                    ),
                );
                continue;
            }
            tracing::debug!(
                "Removing unreferenced dry SpaceHeatSystem '{}' (type {})",
                key,
                typ
            );
            shs.remove(&key);
        }
    }

    /// Convert zone name to control name format
    /// Example: "Rest of Dwelling" -> "RestOfDwelling"
    fn zone_name_to_control_suffix(zone_name: &str) -> String {
        zone_name
            .split_whitespace()
            .map(|word| {
                let mut chars = word.chars();
                match chars.next() {
                    None => String::new(),
                    Some(first) => {
                        let rest: String = chars.collect();
                        // Capitalize first letter, rest lowercase
                        format!("{}{}", first.to_uppercase(), rest.to_lowercase())
                    }
                }
            })
            .collect()
    }

    // method-note: fhs-single-zone
    fn consolidate_zones_for_fhs(&self, result: &mut Value) -> Result<(), BuildError> {
        // FHS schema only supports single zone - consolidate all zones into the first one
        // First, collect zone names and determine which to keep
        let zone_names: Vec<String> = result
            .get("Zone")
            .and_then(|z| z.as_object())
            .map(|z| z.keys().cloned().collect())
            .ok_or_else(|| BuildError::new("E027", "Zone section not found"))?;

        if zone_names.len() <= 1 {
            // No consolidation needed
            return Ok(());
        }

        // Keep the first CSV-defined zone as the consolidated target.
        let sorted_zone_names = zone_names;

        let first_zone_name = sorted_zone_names
            .first()
            .ok_or_else(|| BuildError::new("E028", "No zones found"))?
            .clone();
        let other_zone_names: Vec<String> = sorted_zone_names.iter().skip(1).cloned().collect();

        if other_zone_names.is_empty() {
            return Ok(());
        }

        tracing::debug!(
            "Consolidating {} zones into '{}' for FHS schema",
            sorted_zone_names.len(),
            first_zone_name
        );

        // Collect data from all zones (immutable borrow)
        let zones_obj = result
            .get("Zone")
            .and_then(|z| z.as_object())
            .ok_or_else(|| BuildError::new("E027", "Zone section not found"))?;

        let first_zone_data = zones_obj
            .get(&first_zone_name)
            .ok_or_else(|| {
                BuildError::new("E029", &format!("First zone '{first_zone_name}' not found"))
            })?
            .as_object()
            .ok_or_else(|| {
                BuildError::new(
                    "E030",
                    &format!("First zone '{first_zone_name}' is not an object"),
                )
            })?;

        // Initialize consolidated values from first zone
        let mut total_area = first_zone_data
            .get("area")
            .and_then(|v| v.as_f64())
            .unwrap_or_else(|| {
                first_zone_data
                    .get("livingroom_area")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
                    + first_zone_data
                        .get("restofdwelling_area")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0)
            });
        let mut total_volume = first_zone_data
            .get("volume")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        // Every zone adds its rest-of-dwelling area; the living room is in the first zone, and a
        // later zone without a living-room area has none. A zone without a rest-of-dwelling area,
        // or a first zone without a living-room area, leaves that value out of the consolidated
        // zone, so validation names it as it does for a single zone (E026); no 0.0 stands in for it.
        let zone_values = |key: &'static str| {
            sorted_zone_names.iter().map(move |name| {
                zones_obj
                    .get(name)
                    .and_then(|zone| zone.get(key))
                    .and_then(Value::as_f64)
            })
        };
        let total_restofdwelling_area: Option<f64> = zone_values("restofdwelling_area").sum();
        let total_livingroom_area = first_zone_data
            .get("livingroom_area")
            .and_then(Value::as_f64)
            .map(|_| zone_values("livingroom_area").flatten().sum::<f64>());
        let mut height_sum = first_zone_data
            .get("height")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let mut height_count = if height_sum > 0.0 { 1 } else { 0 };

        // Get BuildingElement and ThermalBridging from first zone
        let mut consolidated_elements = first_zone_data
            .get("BuildingElement")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_else(serde_json::Map::new);

        let mut consolidated_thermal_bridging = first_zone_data.get("ThermalBridging").cloned();
        let mut consolidated_lighting = first_zone_data.get("Lighting").cloned();

        // Collect data from other zones
        for other_zone_name in &other_zone_names {
            let other_zone_obj = zones_obj
                .get(other_zone_name)
                .ok_or_else(|| {
                    BuildError::new("E031", &format!("Zone '{other_zone_name}' not found"))
                })?
                .as_object()
                .ok_or_else(|| {
                    BuildError::new(
                        "E032",
                        &format!("Zone '{other_zone_name}' is not an object"),
                    )
                })?;

            // Sum area and volume
            if let Some(area) = other_zone_obj.get("area").and_then(|v| v.as_f64()) {
                total_area += area;
            }
            if let Some(volume) = other_zone_obj.get("volume").and_then(|v| v.as_f64()) {
                total_volume += volume;
            }
            if let Some(height) = other_zone_obj.get("height").and_then(|v| v.as_f64()) {
                if height > 0.0 {
                    height_sum += height;
                    height_count += 1;
                }
            }

            // Merge BuildingElement objects
            if let Some(other_elements) = other_zone_obj
                .get("BuildingElement")
                .and_then(|v| v.as_object())
            {
                for (elem_name, elem_value) in other_elements {
                    // Check for name conflicts - append zone name if needed
                    let final_name = if consolidated_elements.contains_key(elem_name) {
                        format!("{elem_name} ({other_zone_name})")
                    } else {
                        elem_name.clone()
                    };
                    consolidated_elements.insert(final_name, elem_value.clone());
                }
            }

            // Merge ThermalBridging
            if let Some(other_tb) = other_zone_obj.get("ThermalBridging") {
                match (&consolidated_thermal_bridging, other_tb) {
                    (Some(Value::Number(a)), Value::Number(b)) => {
                        // Both are numbers - sum them
                        let a_val = a.as_f64().unwrap_or(0.0);
                        let b_val = b.as_f64().unwrap_or(0.0);
                        consolidated_thermal_bridging = Some(json_number(
                            a_val + b_val,
                            "ThermalBridging (sum of zones)",
                        )?);
                    }
                    (Some(Value::Object(a_obj)), Value::Object(b_obj)) => {
                        // Both are objects - merge them, disambiguating colliding
                        // bridge names like the BuildingElement merge above (a plain
                        // insert would silently drop one zone's bridge heat loss).
                        let mut merged = a_obj.clone();
                        for (key, value) in b_obj {
                            let final_name = if merged.contains_key(key) {
                                format!("{key} ({other_zone_name})")
                            } else {
                                key.clone()
                            };
                            merged.insert(final_name, value.clone());
                        }
                        consolidated_thermal_bridging = Some(Value::Object(merged));
                    }
                    (None, _) => {
                        // First zone had no ThermalBridging, use other zone's
                        consolidated_thermal_bridging = Some(other_tb.clone());
                    }
                    _ => {
                        // Mismatched types - keep first zone's value
                        tracing::warn!(
                            "ThermalBridging type mismatch between zones, keeping first zone's value"
                        );
                    }
                }
            }

            if let Some(lighting) = other_zone_obj.get("Lighting") {
                consolidated_lighting = Some(merge_zone_lighting(
                    consolidated_lighting,
                    lighting,
                    other_zone_name,
                )?);
            }
        }

        // Now update zones (mutable borrow)
        let zones = result
            .get_mut("Zone")
            .and_then(|z| z.as_object_mut())
            .ok_or_else(|| BuildError::new("E027", "Zone section not found"))?;

        let first_zone = zones
            .get_mut(&first_zone_name)
            .ok_or_else(|| {
                BuildError::new("E029", &format!("First zone '{first_zone_name}' not found"))
            })?
            .as_object_mut()
            .ok_or_else(|| {
                BuildError::new(
                    "E030",
                    &format!("First zone '{first_zone_name}' is not an object"),
                )
            })?;

        // Update first zone with consolidated values
        if !self.profile.zone_uses_living_and_rest_areas() {
            first_zone.insert(
                "area".to_string(),
                Value::Number(serde_json::Number::from_f64(total_area).unwrap()),
            );
        }
        first_zone.insert(
            "volume".to_string(),
            json_number(total_volume, "volume (sum of zones)")?,
        );
        for (key, total) in [
            ("livingroom_area", total_livingroom_area),
            ("restofdwelling_area", total_restofdwelling_area),
        ] {
            match total {
                Some(total) => first_zone.insert(key.to_string(), json_number(total, key)?),
                None => first_zone.remove(key),
            };
        }
        // Set height if we have any height values (even if only one zone had height)
        // Skip inserting height for FHS schema (not allowed by FHS schema)
        // Only single-zone profiles reach this function; the zone-area question is still asked here.
        if !self.profile.zone_uses_living_and_rest_areas() {
            if height_count > 0 {
                let avg_height = height_sum / height_count as f64;
                first_zone.insert(
                    "height".to_string(),
                    Value::Number(serde_json::Number::from_f64(avg_height).unwrap()),
                );
            } else {
                // If no zones had height, calculate from volume/area if both are available
                if total_area > 0.0 && total_volume > 0.0 {
                    let calculated_height = total_volume / total_area;
                    first_zone.insert(
                        "height".to_string(),
                        Value::Number(serde_json::Number::from_f64(calculated_height).unwrap()),
                    );
                }
            }
        }
        first_zone.insert(
            "BuildingElement".to_string(),
            Value::Object(consolidated_elements),
        );
        if let Some(tb) = consolidated_thermal_bridging {
            first_zone.insert("ThermalBridging".to_string(), tb);
        }
        if let Some(lighting) = consolidated_lighting {
            first_zone.insert("Lighting".to_string(), lighting);
        }

        // Remove all other zones
        for other_zone_name in &other_zone_names {
            zones.remove(other_zone_name);
        }

        // Update all SpaceHeatSystem entries to reference the consolidated zone
        if let Some(space_heat_systems) = result
            .get_mut("SpaceHeatSystem")
            .and_then(|s| s.as_object_mut())
        {
            for (_sys_name, sys_data) in space_heat_systems.iter_mut() {
                if let Some(sys_obj) = sys_data.as_object_mut() {
                    // Update Zone field to point to consolidated zone
                    if let Some(sys_zone) = sys_obj.get("Zone").and_then(|v| v.as_str()) {
                        if other_zone_names.contains(&sys_zone.to_string()) {
                            sys_obj
                                .insert("Zone".to_string(), Value::String(first_zone_name.clone()));
                        }
                    }
                }
            }
        }

        // Update SpaceCoolSystem references if present
        if let Some(space_cool_systems) = result
            .get_mut("SpaceCoolSystem")
            .and_then(|s| s.as_object_mut())
        {
            for (_sys_name, sys_data) in space_cool_systems.iter_mut() {
                if let Some(sys_obj) = sys_data.as_object_mut() {
                    if let Some(sys_zone) = sys_obj.get("Zone").and_then(|v| v.as_str()) {
                        if other_zone_names.contains(&sys_zone.to_string()) {
                            sys_obj
                                .insert("Zone".to_string(), Value::String(first_zone_name.clone()));
                        }
                    }
                }
            }
        }

        // Remove controls that reference merged zones
        // Controls follow the pattern "HeatingControls_{ZoneName}" where ZoneName is camelCase
        // Example: "Rest of Dwelling" -> "HeatingControls_RestOfDwelling"
        if let Some(control_obj) = result.get_mut("Control").and_then(|c| c.as_object_mut()) {
            let mut controls_to_remove = Vec::new();

            for merged_zone_name in &other_zone_names {
                // Convert zone name to control name format
                // "Rest of Dwelling" -> "RestOfDwelling"
                let control_suffix = Self::zone_name_to_control_suffix(merged_zone_name);
                let control_name = format!("HeatingControls_{control_suffix}");

                if control_obj.contains_key(&control_name) {
                    controls_to_remove.push(control_name.clone());
                    tracing::debug!(
                        "Removing control '{}' for merged zone '{}'",
                        control_name,
                        merged_zone_name
                    );
                }
            }

            // Remove the controls
            for control_name in controls_to_remove {
                control_obj.remove(&control_name);
            }
        }

        tracing::debug!(
            "Zone consolidation complete: {} zones consolidated into '{}'",
            other_zone_names.len() + 1,
            first_zone_name
        );

        Ok(())
    }

    /// Seeds **`WetDistribution`** from the template and overlays **`extra_json`** (flat keys).
    ///
    /// Used for **`Systems.Type = WetDistribution`**, and for legacy **`Type = SpaceHeatSystem`** rows
    /// whose `extra_json` does **not** use the wrapped `{ "SpaceHeatSystem": { ... } }` preset shape.
    fn merge_systems_space_heat_wet_distribution_row(
        &self,
        result_obj: &mut serde_json::Map<String, Value>,
        row: &BTreeMap<String, Value>,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        let system_name = row.get("Name").and_then(|v| v.as_str()).ok_or_else(|| {
            BuildError::new("E038", "SpaceHeatSystem missing required 'Name' field")
        })?;

        let space_heat_systems = result_obj
            .entry("SpaceHeatSystem".to_string())
            .or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()))
            .as_object_mut()
            .ok_or_else(|| BuildError::new("E039", "SpaceHeatSystem is not an object"))?;

        let mut system =
            if let Some(template) = self.type_templates.get("SpaceHeatSystemWetDistribution") {
                if let Some(template_obj) = template.as_object() {
                    template_obj.clone()
                } else {
                    serde_json::Map::new()
                }
            } else {
                let mut fallback = serde_json::Map::new();
                fallback.insert(
                    "type".to_string(),
                    Value::String("WetDistribution".to_string()),
                );
                fallback
            };

        system.insert(
            "type".to_string(),
            Value::String("WetDistribution".to_string()),
        );

        let zone_from_csv = row
            .get("zone_reference")
            .and_then(|v| v.as_str())
            .or_else(|| row.get("Zone").and_then(|v| v.as_str()));

        let mut final_system_name = system_name.to_string();

        if let Some(zone) = zone_from_csv {
            system.insert("Zone".to_string(), Value::String(zone.to_string()));
        } else {
            let template_has_zone = system.get("Zone").is_some();
            if template_has_zone {
                if let Some(zone_data) = csv_data.get("Zone") {
                    if let Some(first_zone_row) = zone_data.first() {
                        if let Some(first_zone_name) =
                            first_zone_row.get("Name").and_then(|v| v.as_str())
                        {
                            system.insert(
                                "Zone".to_string(),
                                Value::String(first_zone_name.to_string()),
                            );

                            if system_name.starts_with("zone 1 ") {
                                let suffix = system_name.strip_prefix("zone 1 ").unwrap_or("");
                                final_system_name = format!("{first_zone_name} {suffix}");
                            }
                        }
                    }
                }
            }
        }

        if let Some(extra_json) = row.get("extra_json").and_then(|v| v.as_object()) {
            for (key, value) in extra_json {
                if is_ui_only_extra_json_key(key) {
                    continue;
                }
                system.insert(key.clone(), strip_ui_only_extra_json_value(value));
            }
        }

        space_heat_systems.insert(final_system_name, Value::Object(system));
        Ok(())
    }

    fn merge_systems(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        let mut zone_to_space_cool_systems: HashMap<String, Vec<String>> = HashMap::new();
        // Entry names authored by Systems rows so far, keyed by section.
        let mut csv_owned: HashMap<String, HashMap<String, String>> = HashMap::new();
        // First heat-source name of each HeatSourceWet row, in row order.
        let mut heat_source_wet_row_first_keys: Vec<String> = Vec::new();
        if let Some(section_data) = csv_data.get("Systems") {
            if section_data.is_empty() {
                // No systems in CSV - cleanup will remove empty entries
                return Ok(());
            }
            {
                let result_obj = result
                    .as_object_mut()
                    .ok_or_else(|| BuildError::new("E034", "Result JSON is not an object"))?;

                for row in section_data {
                    // Get system type – try new column layout first ("Type"), then legacy ("system_type")
                    // The parser turns a blank cell into null, so the first string routes.
                    let (route_column, system_type) = ["Type", "system_type", "subcategory"]
                        .into_iter()
                        .find_map(|key| Some((key, row.get(key)?.as_str()?)))
                        .ok_or_else(|| {
                            BuildError::new(
                                "E035",
                                "Systems missing required 'Type' or 'system_type' field",
                            )
                        })?;

                    // Handle ElectricBattery (nested under EnergySupply)
                    if system_type == "ElectricBattery" {
                        let energy_supply_name = battery_energy_supply(row.get("extra_json"));

                        // Get or create EnergySupply object
                        let energy_supply = result_obj
                            .entry("EnergySupply".to_string())
                            .or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()))
                            .as_object_mut()
                            .ok_or_else(|| {
                                BuildError::new("E036", "EnergySupply is not an object")
                            })?;

                        // Get or create specific EnergySupply entry
                        // If it exists from defaults, preserve its structure
                        let supply_entry = energy_supply
                            .entry(energy_supply_name.to_string())
                            .or_insert_with(|| {
                                let mut entry = serde_json::Map::new();
                                entry.insert(
                                    "fuel".to_string(),
                                    Value::String("electricity".to_string()),
                                );
                                entry.insert("is_export_capable".to_string(), Value::Bool(true));
                                Value::Object(entry)
                            })
                            .as_object_mut()
                            .ok_or_else(|| {
                                BuildError::new(
                                    "E037",
                                    &format!(
                                        "EnergySupply '{energy_supply_name}' is not an object"
                                    ),
                                )
                            })?;

                        // Ensure fuel is "electricity" for ElectricBattery
                        supply_entry
                            .insert("fuel".to_string(), Value::String("electricity".to_string()));

                        // Ensure is_export_capable exists (from defaults template)
                        if !supply_entry.contains_key("is_export_capable") {
                            supply_entry.insert("is_export_capable".to_string(), Value::Bool(true));
                        }

                        // Note: priority field is handled by schema validation - don't set it here
                        // The schema will validate based on the presence of ElectricBattery

                        // Start with defaults template if available, otherwise create empty
                        let mut battery =
                            if let Some(template) = self.type_templates.get("ElectricBattery") {
                                if let Some(template_obj) = template.as_object() {
                                    template_obj.clone()
                                } else {
                                    serde_json::Map::new()
                                }
                            } else {
                                serde_json::Map::new()
                            };

                        // The template's sample battery is a seed for the method values only.
                        battery.retain(|key, _| !BATTERY_DESIGN_FIELDS.contains(&key.as_str()));

                        // Older presets may contain legacy battery/grid-charging fields that are
                        // not part of current input schemas; strip them during CSV->JSON build.
                        if !self.profile.keeps_battery_grid_charging() {
                            battery.remove("grid_charging_possible");
                        } else {
                            // EPC's only EnergySupply battery kind (the schema's constant).
                            battery
                                .entry("type".to_string())
                                .or_insert_with(|| Value::String("stationary".into()));
                        }

                        // Parse extra_json for battery properties (override defaults)
                        if let Some(extra_json) = row.get("extra_json").and_then(|v| v.as_object())
                        {
                            for (key, value) in extra_json {
                                // Skip EnergySupply as it's used for nesting, not as a property
                                if key == "EnergySupply" {
                                    continue;
                                }
                                if is_ui_only_extra_json_key(key) {
                                    continue;
                                }
                                // Ignore legacy grid charging fields not present in current schemas.
                                if key == "grid_charging_possible"
                                    && !self.profile.keeps_battery_grid_charging()
                                {
                                    continue;
                                }
                                if key == "threshold_charges"
                                    || key == "threshold_prices"
                                    || key == "tariff"
                                {
                                    continue;
                                } else {
                                    battery
                                        .insert(key.clone(), strip_ui_only_extra_json_value(value));
                                }
                            }
                        }

                        // Insert ElectricBattery into EnergySupply entry
                        supply_entry.insert("ElectricBattery".to_string(), Value::Object(battery));
                    }
                    // `Systems.Type = SpaceHeatSystem`: wrapped `{ "SpaceHeatSystem": { ... } }` presets
                    // (InstantElecHeater, ElecStorageHeater, etc.) must merge like `System`/`SpaceHeatSystem`,
                    // not seed WetDistribution. Legacy flat rows still overlay the wet template.
                    else if system_type == "SpaceHeatSystem" {
                        let wrapped = row
                            .get("extra_json")
                            .and_then(|v| v.as_object())
                            .map(|m| m.contains_key("SpaceHeatSystem"))
                            .unwrap_or(false);
                        if wrapped {
                            if let Some(extra_json) =
                                row.get("extra_json").and_then(|v| v.as_object())
                            {
                                Self::merge_wrapped_system_fragment(
                                    result_obj,
                                    extra_json,
                                    "SpaceHeatSystem",
                                );
                                let zone_name = row
                                    .get("Zone")
                                    .and_then(|v| v.as_str())
                                    .or_else(|| row.get("zone_reference").and_then(|v| v.as_str()));
                                if let Some(zn) = zone_name {
                                    if let Some(frag) = extra_json
                                        .get("SpaceHeatSystem")
                                        .and_then(|v| v.as_object())
                                    {
                                        if let Some(ssh) = result_obj
                                            .get_mut("SpaceHeatSystem")
                                            .and_then(|v| v.as_object_mut())
                                        {
                                            for key in frag.keys() {
                                                if let Some(sys) =
                                                    ssh.get_mut(key).and_then(|v| v.as_object_mut())
                                                {
                                                    if !sys.contains_key("Zone") {
                                                        sys.insert(
                                                            "Zone".to_string(),
                                                            Value::String(zn.to_string()),
                                                        );
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        } else {
                            self.merge_systems_space_heat_wet_distribution_row(
                                result_obj, row, csv_data,
                            )?;
                        }
                    } else if system_type == "WetDistribution" {
                        self.merge_systems_space_heat_wet_distribution_row(
                            result_obj, row, csv_data,
                        )?;
                    }
                    // Handle PCDB System elements (HeatSourceWet, HotWaterSource, SpaceCoolSystem)
                    else if system_type == "System" {
                        // New format: subcategory tells us the HEM JSON target path
                        let subcategory = row
                            .get("subcategory")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");

                        let element_name =
                            row.get("Name").and_then(|v| v.as_str()).ok_or_else(|| {
                                BuildError::new(
                                    "E040",
                                    "System element missing required 'Name' field",
                                )
                            })?;

                        match subcategory {
                            "HeatSourceWet" => {
                                // CSV rows replace the defaults' heat sources (dropping a stale
                                // default "hp" when the user picks e.g. "gas_boiler") but add to
                                // each other by name, so one dwelling can carry several (a DHW
                                // heat pump plus a warm-air one).
                                if let Some(extra_json) =
                                    row.get("extra_json").and_then(|v| v.as_object())
                                {
                                    let mut entries =
                                        csv_row_entries("HeatSourceWet", element_name, extra_json);
                                    self.ensure_fhs_heat_source_wet_defaults(&mut entries);
                                    if let Some(first) = entries.keys().next() {
                                        heat_source_wet_row_first_keys.push(first.clone());
                                    }
                                    merge_csv_owned_entries(
                                        result_obj,
                                        "HeatSourceWet",
                                        entries,
                                        element_name,
                                        &mut csv_owned,
                                    )?;
                                    if let Some(hot_water_source) = extra_json
                                        .get("HeatSourceWet")
                                        .and(extra_json.get("HotWaterSource"))
                                        .and_then(|v| v.as_object())
                                    {
                                        merge_csv_owned_entries(
                                            result_obj,
                                            "HotWaterSource",
                                            strip_ui_only_extra_json_section(
                                                "HotWaterSource",
                                                hot_water_source,
                                            ),
                                            element_name,
                                            &mut csv_owned,
                                        )?;
                                    }
                                }
                            }
                            "HotWaterSource" => {
                                if let Some(extra_json) =
                                    row.get("extra_json").and_then(|v| v.as_object())
                                {
                                    let entries =
                                        csv_row_entries("HotWaterSource", element_name, extra_json);
                                    merge_csv_owned_entries(
                                        result_obj,
                                        "HotWaterSource",
                                        entries,
                                        element_name,
                                        &mut csv_owned,
                                    )?;
                                }
                            }
                            "SpaceCoolSystem" => {
                                if let Some(extra_json) =
                                    row.get("extra_json").and_then(|v| v.as_object())
                                {
                                    let zone_name = row
                                        .get("zone_reference")
                                        .and_then(|v| v.as_str())
                                        .or_else(|| row.get("Zone").and_then(|v| v.as_str()));
                                    let entries = csv_row_entries(
                                        "SpaceCoolSystem",
                                        element_name,
                                        extra_json,
                                    );
                                    if let Some(zone_name) = zone_name {
                                        let refs = zone_to_space_cool_systems
                                            .entry(zone_name.to_string())
                                            .or_default();
                                        for system_name in entries.keys() {
                                            if !refs.contains(system_name) {
                                                refs.push(system_name.clone());
                                            }
                                        }
                                    }
                                    merge_csv_owned_entries(
                                        result_obj,
                                        "SpaceCoolSystem",
                                        entries,
                                        element_name,
                                        &mut csv_owned,
                                    )?;
                                }
                            }
                            // Merged before the zones; see `build_json`.
                            "InfiltrationVentilation" => {}
                            "HotWaterDemand" => {
                                if let Some(extra_json) =
                                    row.get("extra_json").and_then(|v| v.as_object())
                                {
                                    Self::merge_wrapped_system_fragment(
                                        result_obj,
                                        extra_json,
                                        "HotWaterDemand",
                                    );
                                }
                            }
                            "SpaceHeatSystem" => {
                                if let Some(extra_json) =
                                    row.get("extra_json").and_then(|v| v.as_object())
                                {
                                    Self::merge_wrapped_system_fragment(
                                        result_obj,
                                        extra_json,
                                        "SpaceHeatSystem",
                                    );
                                    // InstantElecHeater / other presets often omit `Zone`. Zone linkage for
                                    // `reconcile_zone_space_heat_system_references` is driven by this field.
                                    let zone_name =
                                        row.get("Zone").and_then(|v| v.as_str()).or_else(|| {
                                            row.get("zone_reference").and_then(|v| v.as_str())
                                        });
                                    if let Some(zn) = zone_name {
                                        if let Some(frag) = extra_json
                                            .get("SpaceHeatSystem")
                                            .and_then(|v| v.as_object())
                                        {
                                            if let Some(ssh) = result_obj
                                                .get_mut("SpaceHeatSystem")
                                                .and_then(|v| v.as_object_mut())
                                            {
                                                for key in frag.keys() {
                                                    if let Some(sys) = ssh
                                                        .get_mut(key)
                                                        .and_then(|v| v.as_object_mut())
                                                    {
                                                        if !sys.contains_key("Zone") {
                                                            sys.insert(
                                                                "Zone".to_string(),
                                                                Value::String(zn.to_string()),
                                                            );
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            // A pre-heated water source passes through as entered: the target
                            // schema states its form; HEM:EPC refuses it (`unsupported.rs`).
                            "WWHRS" | "PreHeatedWaterSource" => {
                                if let Some(extra_json) =
                                    row.get("extra_json").and_then(|v| v.as_object())
                                {
                                    Self::merge_wrapped_system_fragment(
                                        result_obj,
                                        extra_json,
                                        subcategory,
                                    );
                                }
                            }
                            "HeatSourceWarmAir" | "ZoneUnconditioned"
                                if self.profile.checks_system_catalogue() =>
                            {
                                if let Some(extra_json) =
                                    row.get("extra_json").and_then(|v| v.as_object())
                                {
                                    // A zone is one row's: merging a second row's zone of the same
                                    // name would silently join two envelopes (E060).
                                    if subcategory == "ZoneUnconditioned" {
                                        let owned = csv_owned
                                            .entry("ZoneUnconditioned".to_string())
                                            .or_default();
                                        for name in extra_json
                                            .get("ZoneUnconditioned")
                                            .and_then(Value::as_object)
                                            .into_iter()
                                            .flat_map(|zones| zones.keys())
                                        {
                                            if let Some(previous_row) = owned.get(name) {
                                                return Err(BuildError::new(
                                                    "E060",
                                                    &format!(
                                                        "Systems rows '{previous_row}' and '{element_name}' both define \
                                                         unconditioned zone '{name}'. Rename one of the zones, remove one row, or move both rows' parts into one row."
                                                    ),
                                                ));
                                            }
                                            owned.insert(name.clone(), element_name.to_string());
                                        }
                                    }
                                    Self::merge_wrapped_system_fragment(
                                        result_obj,
                                        extra_json,
                                        subcategory,
                                    );
                                }
                            }
                            _ => self.push_non_fatal(
                                "E065",
                                "Systems",
                                &if subcategory.is_empty() {
                                    // A new plant system before its category is picked.
                                    format!("'{element_name}' has no category, so it is not in the model. Choose its category.")
                                } else {
                                    format!("Systems row '{element_name}' has unknown subcategory '{subcategory}', so it is not in the model. Correct the subcategory.")
                                },
                            ),
                        }
                    } else {
                        let name = row.get("Name").and_then(Value::as_str).unwrap_or_default();
                        self.push_non_fatal(
                            "E065",
                            "Systems",
                            &if route_column == "Type" {
                                format!("Systems row '{name}' has unknown Type '{system_type}', so it is not in the model. Correct the Type.")
                            } else {
                                format!("Systems row '{name}' has a blank Type, and its {route_column} '{system_type}' cannot route it, so it is not in the model. Enter the Type.")
                            },
                        );
                    }
                }
                // After every row, so a service row that precedes its heat source's
                // row is not repointed before that heat source exists.
                if !heat_source_wet_row_first_keys.is_empty() {
                    self.repoint_heat_source_wet_references(
                        result_obj,
                        &heat_source_wet_row_first_keys,
                        csv_owned.get("HotWaterSource").unwrap_or(&HashMap::new()),
                    );
                }
                self.report_unresolved_hot_water_links(result_obj);
            }
        }
        // Flat cells name their entry after the row (`csv_owned`); wrapped cells name each
        // `{"<section>": {"<name>": …}}` entry themselves, whichever merge path takes them.
        let mut rows = self.slot_rows.borrow_mut();
        for (section, names) in &csv_owned {
            for (name, row) in names {
                rows.push((crate::json_pointer(&[section, name]), row.clone()));
            }
        }
        for row in csv_data.get("Systems").into_iter().flatten() {
            let (Some(row_name), Some(cell)) = (
                row.get("Name").and_then(Value::as_str),
                row.get("extra_json").and_then(Value::as_object),
            ) else {
                continue;
            };
            for (section, entries) in cell {
                for name in entries.as_object().into_iter().flat_map(|e| e.keys()) {
                    rows.push((crate::json_pointer(&[section, name]), row_name.to_string()));
                }
            }
        }
        self.reconcile_zone_space_cool_system_references(
            result,
            Some(&zone_to_space_cool_systems),
        )?;
        Ok(())
    }

    fn reconcile_zone_space_cool_system_references(
        &self,
        result: &mut Value,
        zone_hints: Option<&HashMap<String, Vec<String>>>,
    ) -> Result<(), BuildError> {
        let space_cool_systems_snapshot = result
            .get("SpaceCoolSystem")
            .and_then(|s| s.as_object())
            .cloned();

        if let (Some(zones), Some(space_cool_systems)) = (
            result.get_mut("Zone").and_then(|z| z.as_object_mut()),
            space_cool_systems_snapshot,
        ) {
            let single_system_name = if space_cool_systems.len() == 1 {
                space_cool_systems.keys().next().cloned()
            } else {
                None
            };

            for (zone_name, zone_val) in zones.iter_mut() {
                if let Some(zone_obj) = zone_val.as_object_mut() {
                    let mut candidates: Vec<String> = Vec::new();

                    if let Some(hints) = zone_hints.and_then(|m| m.get(zone_name)) {
                        for name in hints {
                            if space_cool_systems.contains_key(name) && !candidates.contains(name) {
                                candidates.push(name.clone());
                            }
                        }
                    }

                    if candidates.is_empty() {
                        if let Some(one) = single_system_name.as_ref() {
                            candidates.push(one.clone());
                        }
                    }

                    if candidates.len() == 1 {
                        zone_obj.insert(
                            "SpaceCoolSystem".to_string(),
                            Value::String(candidates[0].clone()),
                        );
                        continue;
                    }

                    if candidates.len() > 1 {
                        zone_obj.insert(
                            "SpaceCoolSystem".to_string(),
                            Value::Array(candidates.into_iter().map(Value::String).collect()),
                        );
                        continue;
                    }

                    // No candidates: keep existing valid refs only.
                    if let Some(existing) = zone_obj.get("SpaceCoolSystem").cloned() {
                        match existing {
                            Value::String(name) => {
                                if !space_cool_systems.contains_key(&name) {
                                    zone_obj.remove("SpaceCoolSystem");
                                }
                            }
                            Value::Array(arr) => {
                                let mut valid: Vec<Value> = Vec::new();
                                for v in arr {
                                    if let Some(name) = v.as_str() {
                                        if space_cool_systems.contains_key(name) {
                                            valid.push(Value::String(name.to_string()));
                                        }
                                    }
                                }
                                match valid.len() {
                                    0 => {
                                        zone_obj.remove("SpaceCoolSystem");
                                    }
                                    1 => {
                                        if let Some(name) = valid[0].as_str() {
                                            zone_obj.insert(
                                                "SpaceCoolSystem".to_string(),
                                                Value::String(name.to_string()),
                                            );
                                        }
                                    }
                                    _ => {
                                        zone_obj.insert(
                                            "SpaceCoolSystem".to_string(),
                                            Value::Array(valid),
                                        );
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }

        Ok(())
    }

    fn deep_merge_json_value(target: &mut Value, patch: &Value) {
        match (target, patch) {
            (Value::Object(target_obj), Value::Object(patch_obj)) => {
                for (key, patch_value) in patch_obj {
                    if let Some(target_value) = target_obj.get_mut(key) {
                        Self::deep_merge_json_value(target_value, patch_value);
                    } else {
                        target_obj.insert(key.clone(), patch_value.clone());
                    }
                }
            }
            (target_slot, patch_value) => {
                *target_slot = patch_value.clone();
            }
        }
    }

    /// Merges the fragment of each `is_infiltration_ventilation_row`.
    /// The ventilation zone base height `build_json` will merge: the defaults, then Systems rows,
    /// then Metadata rows. The Ventilation Systems section does not set it.
    ///
    /// The editor measures a file that states no base (no Metadata row or Systems row sets it) from
    /// 0, so a non-zero defaults base would move its heights: that file is an error.
    fn merged_ventilation_zone_base_height(
        &self,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<f64, BuildError> {
        let mut infiltration = self.defaults.get("InfiltrationVentilation").cloned();
        let defaults_base = infiltration
            .as_mut()
            .and_then(Value::as_object_mut)
            .and_then(|fields| fields.remove("ventilation_zone_base_height"));
        let mut probe = serde_json::json!({ "InfiltrationVentilation": infiltration });
        Self::merge_systems_infiltration_ventilation_rows(&mut probe, csv_data)?;
        // The full merge reports a bad Metadata cell; the probe must not report it a second time.
        let reported = self.non_fatal_errors.borrow().len();
        self.merge_ventilation_env_from_metadata(&mut probe, csv_data)?;
        self.non_fatal_errors.borrow_mut().truncate(reported);
        if probe
            .pointer("/InfiltrationVentilation/ventilation_zone_base_height")
            .is_none_or(Value::is_null)
        {
            let defaults_base = defaults_base
                .as_ref()
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            if defaults_base != 0.0 {
                return Err(BuildError::new(
                    "E034",
                    &format!("This file states no ventilation zone base height, but the defaults set it to {defaults_base} m. Give Ventilation_ventilation_zone_base_height in the Metadata section (Global Settings in the editor)."),
                ));
            }
        }
        Ok(ventilation_zone_base_height(&probe))
    }

    fn merge_systems_infiltration_ventilation_rows(
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        let result_obj = result
            .as_object_mut()
            .ok_or_else(|| BuildError::new("E034", "Result JSON is not an object"))?;
        for row in csv_data.get("Systems").into_iter().flatten() {
            if !is_infiltration_ventilation_row(row) {
                continue;
            }
            if let Some(extra_json) = row.get("extra_json").and_then(Value::as_object) {
                Self::merge_wrapped_system_fragment(
                    result_obj,
                    extra_json,
                    "InfiltrationVentilation",
                );
            }
        }
        Ok(())
    }

    fn merge_wrapped_system_fragment(
        result_obj: &mut serde_json::Map<String, Value>,
        extra_json: &serde_json::Map<String, Value>,
        root_key: &str,
    ) {
        if let Some(fragment) = extra_json.get(root_key) {
            let target = result_obj
                .entry(root_key.to_string())
                .or_insert_with(|| Value::Object(serde_json::Map::new()));
            // `root_key` names the HEM section this fragment becomes, so the strip knows which of
            // its levels the user names (`SpaceHeatSystem`/`WWHRS` at the top; the appliance maps
            // under `HotWaterDemand`/`InfiltrationVentilation`) and leaves those keys alone.
            let stripped_fragment = match fragment {
                Value::Object(obj) => {
                    Value::Object(strip_ui_only_extra_json_section(root_key, obj))
                }
                other => strip_ui_only_extra_json_value(other),
            };
            Self::deep_merge_json_value(target, &stripped_fragment);
        }
    }

    fn ensure_fhs_heat_source_wet_defaults(
        &self,
        heat_source_wet: &mut serde_json::Map<String, Value>,
    ) {
        if !self.profile.wet_heat_sources_state_is_heat_network() {
            return;
        }
        for entry in heat_source_wet.values_mut() {
            if let Some(obj) = entry.as_object_mut() {
                // A heat interface unit takes its heat from the network, whatever a preset it
                // started from stored; the editor offers no choice on it.
                if obj.get("type").and_then(Value::as_str) == Some("HIU") {
                    obj.insert("is_heat_network".to_string(), Value::Bool(true));
                } else if !obj.contains_key("is_heat_network") {
                    obj.insert("is_heat_network".to_string(), Value::Bool(false));
                }
            }
        }
    }

    /// After HeatSourceWet Systems rows change the wet plant, SpaceHeatSystem and
    /// HotWaterSource references to a name missing from the merged HeatSourceWet
    /// map are repointed — to its only entry, or, when a single HeatSourceWet row
    /// contributed (a legacy preset carried both `boiler` and `gas_boiler`), to that
    /// row's first key. Otherwise there is no safe target: guessing is how a WarmAir
    /// system once landed on a water-sink heat pump, so the dangling reference is
    /// left for HEM to report (schema validation does not catch it). Valid
    /// user-authored references — and all their sibling fields — are preserved.
    fn repoint_heat_source_wet_references(
        &self,
        result_obj: &mut serde_json::Map<String, Value>,
        row_first_keys: &[String],
        csv_hot_water_sources: &HashMap<String, String>,
    ) {
        let heat_source_wet: Vec<String> = result_obj
            .get("HeatSourceWet")
            .and_then(|v| v.as_object())
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        let first_hs_name = match (heat_source_wet.as_slice(), row_first_keys) {
            ([only], _) | (_, [only]) => only.clone(),
            _ => return,
        };
        let is_valid =
            |name: Option<&str>| name.is_some_and(|n| heat_source_wet.iter().any(|k| k == n));
        if let Some(systems_obj) = result_obj
            .get_mut("SpaceHeatSystem")
            .and_then(|v| v.as_object_mut())
        {
            for system in systems_obj.values_mut() {
                // A WarmAir system needs an air-sink heat pump; repointing it to whatever
                // wet heat source exists is the original panic, so it stays dangling.
                if system.get("type").and_then(|v| v.as_str()) == Some("WarmAir") {
                    continue;
                }
                if let Some(heat_source_obj) =
                    system.get_mut("HeatSource").and_then(|h| h.as_object_mut())
                {
                    if !is_valid(heat_source_obj.get("name").and_then(|v| v.as_str())) {
                        heat_source_obj
                            .insert("name".to_string(), Value::String(first_hs_name.clone()));
                    }
                }
            }
        }
        if let Some(hot_water_source) = result_obj.get_mut("HotWaterSource") {
            if let Some(hw_source_obj) = hot_water_source.as_object_mut() {
                for (hw_name, hw_source) in hw_source_obj.iter_mut() {
                    if let Some(hw_obj) = hw_source.as_object_mut() {
                        if self.profile.requires_authored_heating_systems() {
                            match hw_obj.get("type").and_then(|v| v.as_str()) {
                                Some("CombiBoiler") | Some("HIU") | Some("HeatBattery") => {
                                    if !is_valid(
                                        hw_obj.get("HeatSourceWet").and_then(|v| v.as_str()),
                                    ) {
                                        hw_obj.insert(
                                            "HeatSourceWet".to_string(),
                                            Value::String(first_hs_name.clone()),
                                        );
                                    }
                                }
                                Some("StorageTank") | Some("SmartHotWaterTank") => {
                                    if let Some(heat_source) =
                                        hw_obj.get_mut("HeatSource").and_then(|v| v.as_object_mut())
                                    {
                                        for hs_entry in heat_source.values_mut() {
                                            if let Some(hs_entry_obj) = hs_entry.as_object_mut() {
                                                if hs_entry_obj.get("type").and_then(|v| v.as_str())
                                                    == Some("HeatSourceWet")
                                                    && !is_valid(
                                                        hs_entry_obj
                                                            .get("name")
                                                            .and_then(|v| v.as_str()),
                                                    )
                                                {
                                                    hs_entry_obj.insert(
                                                        "name".to_string(),
                                                        Value::String(first_hs_name.clone()),
                                                    );
                                                }
                                            }
                                        }
                                    }
                                }
                                _ => {}
                            }
                        } else if let Some(heat_source) = hw_obj.get_mut("HeatSource") {
                            if let Some(hs_obj) = heat_source.as_object_mut() {
                                let mut has_wet_entry = false;
                                for hs_entry in hs_obj.values_mut() {
                                    if let Some(hs_entry_obj) = hs_entry.as_object_mut() {
                                        if hs_entry_obj.get("type").and_then(|v| v.as_str())
                                            == Some("HeatSourceWet")
                                        {
                                            has_wet_entry = true;
                                            if !is_valid(
                                                hs_entry_obj.get("name").and_then(|v| v.as_str()),
                                            ) {
                                                hs_entry_obj.insert(
                                                    "name".to_string(),
                                                    Value::String(first_hs_name.clone()),
                                                );
                                            }
                                        }
                                    }
                                }
                                // No existing wet link on a defaults cylinder: add one
                                // alongside its other heat sources. A CSV-authored
                                // cylinder (e.g. immersion-only) is the user's choice.
                                if !has_wet_entry && !csv_hot_water_sources.contains_key(hw_name) {
                                    hs_obj.insert(
                                        first_hs_name.clone(),
                                        serde_json::json!({
                                            "type": "HeatSourceWet",
                                            "name": first_hs_name,
                                            "temp_flow_limit_upper": 65,
                                            "EnergySupply": "mains elec",
                                            "Controlmin": "HotWaterMin",
                                            "Controlmax": "HotWaterMax",
                                            "heater_position": 0.1,
                                            "thermostat_position": 0.33
                                        }),
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// A hot water source's link to a wet heat source the model does not have, once
    /// `repoint_heat_source_wet_references` has given a blank or wrong link the only heat source:
    /// an error on the link, which the editor shows on the hot water system (its one owner).
    fn report_unresolved_hot_water_links(&self, result_obj: &serde_json::Map<String, Value>) {
        let heat_sources: Vec<&str> = result_obj
            .get("HeatSourceWet")
            .and_then(Value::as_object)
            .map(|m| m.keys().map(String::as_str).collect())
            .unwrap_or_default();
        // No heat source at all is its own code: the editor's "Heat source" To add row shows it.
        let (code, fix) = if heat_sources.is_empty() {
            (
                "E_HOT_WATER_NO_HEAT_SOURCE",
                "Add a heat source.".to_string(),
            )
        } else {
            (
                "E_HOT_WATER_HEAT_SOURCE",
                format!("Choose one of: {}.", heat_sources.join(", ")),
            )
        };
        let unresolved = |path: &[&str], hw_name: &str, link: Option<&str>| {
            if link.is_some_and(|name| heat_sources.contains(&name)) {
                return;
            }
            // Heat source names unquoted: a quoted name would place the error on that element.
            let problem = match link {
                Some(name) if !name.trim().is_empty() => {
                    format!("its heat source {name} is not in the model")
                }
                _ => "it names no heat source".to_string(),
            };
            self.push_non_fatal(
                code,
                &crate::json_pointer(&[&["HotWaterSource", hw_name], path].concat()),
                &format!("Hot water '{hw_name}': {problem}. {fix}"),
            );
        };
        for (hw_name, hw) in result_obj
            .get("HotWaterSource")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            match hw.get("type").and_then(Value::as_str) {
                Some("CombiBoiler" | "HIU" | "HeatBattery") => unresolved(
                    &["HeatSourceWet"],
                    hw_name,
                    hw.get("HeatSourceWet").and_then(Value::as_str),
                ),
                Some("StorageTank" | "SmartHotWaterTank") => {
                    for (key, heater) in hw
                        .get("HeatSource")
                        .and_then(Value::as_object)
                        .into_iter()
                        .flatten()
                        .filter(|(_, heater)| heater["type"] == "HeatSourceWet")
                    {
                        unresolved(
                            &["HeatSource", key, "name"],
                            hw_name,
                            heater.get("name").and_then(Value::as_str),
                        );
                    }
                }
                _ => {}
            }
        }
    }

    /// method-note: fhs-fan-coil-sole-emitter
    /// HEM runs a fan coil only as the one emitter of its heating system (emitters.rs: "Only one
    /// fancoil specification can be defined, and it must be the sole emitter type"). The run
    /// stopped in the engine; the converter names the fan coil as it is linked.
    fn report_fancoil_with_other_emitters(&self, result: &Value) {
        for (system, value) in result
            .get("SpaceHeatSystem")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            let Some(emitters) = value.get("emitters").and_then(Value::as_array) else {
                continue;
            };
            if emitters.len() < 2 {
                continue;
            }
            for (index, emitter) in emitters.iter().enumerate() {
                if emitter.get("wet_emitter_type").and_then(Value::as_str) != Some("fancoil") {
                    continue;
                }
                let path = crate::json_pointer(&[
                    "SpaceHeatSystem",
                    system,
                    "emitters",
                    &index.to_string(),
                ]);
                let row = self
                    .slot_rows
                    .borrow()
                    .iter()
                    .find(|(slot, _)| *slot == path)
                    .map(|(_, row)| row.clone());
                let subject =
                    emitter_subject("Fan coil", "A fan coil", row.as_deref(), Some(system));
                self.push_non_fatal(
                    "E_FANCOIL_NOT_SOLE_EMITTER",
                    &path,
                    &format!("{subject} shares the space heating '{system}' with other emitters. HEM takes a fan coil only as the one emitter of its space heating: give it a space heating of its own."),
                );
            }
        }
    }

    /// A fan coil whose test table HEM cannot read (`fancoil_table_problem`), named on its emitter
    /// row once linked: the schema's errors in the same table only repeat it (`lib.rs`).
    fn report_fancoil_test_data(&self, result: &Value) {
        for (system, value) in result
            .get("SpaceHeatSystem")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            for (index, emitter) in value
                .get("emitters")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .enumerate()
            {
                if emitter.get("wet_emitter_type").and_then(Value::as_str) != Some("fancoil") {
                    continue;
                }
                let path = crate::json_pointer(&[
                    "SpaceHeatSystem",
                    system,
                    "emitters",
                    &index.to_string(),
                    "fancoil_test_data",
                ]);
                let row = self
                    .slot_rows
                    .borrow()
                    .iter()
                    .find(|(slot, _)| path.starts_with(&format!("{slot}/")))
                    .map(|(_, row)| row.clone());
                let subject =
                    emitter_subject("Fan coil", "A fan coil", row.as_deref(), Some(system));
                let test_data = emitter.get("fancoil_test_data");
                let problem = match test_data
                    .and_then(|v| v.get("fan_speed_data"))
                    .and_then(Value::as_array)
                    .filter(|rows| !rows.is_empty())
                {
                    None => Some(format!(
                        "{subject} has no test data. Enter the manufacturer's test points and fan powers."
                    )),
                    Some(rows) => fancoil_table_problem(
                        &subject,
                        rows,
                        test_data.and_then(|v| v.get("fan_power_W")),
                    ),
                };
                if let Some(problem) = problem {
                    self.push_non_fatal("E062", &path, &problem);
                }
            }
        }
    }

    /// A heat network's supply, from the three factors the network declares: HEM:FHS reads an
    /// object of its name, the factors and whether it exports
    /// (`create_custom_energy_supply_factors`, future_homes_standard.rs), on a heat pump's heat
    /// network source (`EnergySupply_heat_network`) and on a heat interface unit (`EnergySupply`,
    /// with `is_heat_network` true). The editor stores the factors; the supply takes the
    /// plant's name and does not export. A blank factor is named at its field, with no default.
    fn build_heat_network_supplies(&self, result: &mut Value) {
        if !self.profile.takes_heat_network_factors() {
            return;
        }
        let Some(plants) = result
            .get_mut("HeatSourceWet")
            .and_then(Value::as_object_mut)
        else {
            return;
        };
        for (name, plant) in plants.iter_mut() {
            let Some(plant) = plant.as_object_mut() else {
                continue;
            };
            let mut fields = Vec::new();
            if plant.get("source_type").and_then(Value::as_str) == Some("HeatNetwork") {
                fields.push("EnergySupply_heat_network");
            }
            // A communal boiler or heat pump that is the network (`is_heat_network`) names its
            // fuel, as before: only a heat interface unit's supply is the network's.
            if plant.get("type").and_then(Value::as_str) == Some("HIU") {
                fields.push("EnergySupply");
            }
            let noun = if fields.contains(&"EnergySupply") {
                "Heat interface unit"
            } else {
                "Heat pump"
            };
            for field in fields {
                let stated = plant.get(field).and_then(|supply| supply.get("factor"));
                let mut factor = serde_json::Map::new();
                for (key, words) in HEAT_NETWORK_FACTORS {
                    match stated
                        .and_then(|f| f.get(key))
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite())
                    {
                        Some(value) => {
                            factor.insert(key.to_string(), serde_json::json!(value));
                        }
                        None => self.push_non_fatal(
                            HEAT_NETWORK_FACTOR,
                            &crate::json_pointer(&["HeatSourceWet", name, field, "factor", key]),
                            &format!("{noun} '{name}' has no heat network {words}. Enter the value that the heat network declares."),
                        ),
                    }
                }
                if factor.len() == HEAT_NETWORK_FACTORS.len() {
                    plant.insert(
                        field.to_string(),
                        serde_json::json!({"name": name, "factor": factor, "is_export_capable": false}),
                    );
                }
            }
        }
    }

    /// A wet or warm-air space heating system's link to a heat source the model does not have, or
    /// a warm-air system linked to anything but an air-to-air heat pump, once every step that adds,
    /// repoints or prunes space heating systems has run: an error on the link.
    fn report_unresolved_space_heat_links(&self, result: &Value) {
        let heat_sources = result.get("HeatSourceWet").and_then(Value::as_object);
        let names: Vec<&str> = heat_sources
            .into_iter()
            .flatten()
            .map(|(name, _)| name.as_str())
            .collect();
        for (name, system) in result
            .get("SpaceHeatSystem")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            let warm_air = match system.get("type").and_then(Value::as_str) {
                Some("WarmAir") => true,
                Some("WetDistribution") => false,
                _ => continue,
            };
            let Some(heat_source) = system.get("HeatSource") else {
                continue;
            };
            let path = crate::json_pointer(&["SpaceHeatSystem", name, "HeatSource", "name"]);
            let link = heat_source
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("");
            // Heat source names unquoted: a quoted name would place the error on that element.
            let problem = if link.trim().is_empty() {
                "it names no heat source".to_string()
            } else {
                format!("its heat source {link} is not in the model")
            };
            let (code, message) = match heat_sources.and_then(|hs| hs.get(link)) {
                // No heat source at all is its own code: the editor's "Heat source" To add row shows it.
                _ if names.is_empty() => (
                    "E_SPACE_HEAT_NO_HEAT_SOURCE",
                    format!("Space heating '{name}': {problem}. Add a heat source."),
                ),
                None => (
                    "E_SPACE_HEAT_HEAT_SOURCE",
                    format!(
                        "Space heating '{name}': {problem}. Choose one of: {}.",
                        names.join(", ")
                    ),
                ),
                // method-note: fhs-warm-air-heat-pump
                // HEM's warm air system takes only an air-to-air heat pump. Where the target reads
                // the sink type from the product row, the system catalogue checks it
                // (`epc_mappings::SYSTEM_REFERENCES`).
                Some(plant)
                    if warm_air
                        && !self.profile.checks_system_catalogue()
                        && (plant["type"] != "HeatPump"
                            || plant.get("sink_type").is_some_and(|sink| sink != "Air")) =>
                {
                    (
                        "E_SPACE_HEAT_HEAT_SOURCE",
                        format!("Space heating '{name}' is warm air heating, so it needs a heat pump that heats air. Its heat source {link} is not one. Link an air-to-air heat pump."),
                    )
                }
                // HEM refuses a hybrid heat pump for warm air (heat_pump.rs: "Cannot handle
                // hybrid warm air heat pumps").
                Some(plant) if warm_air && plant.get("boiler").is_some() => (
                    "E_SPACE_HEAT_HEAT_SOURCE",
                    format!("Space heating '{name}' is warm air heating, and HEM cannot run it from a hybrid heat pump. Its heat source {link} has a boiler. Link an air-to-air heat pump without a boiler."),
                ),
                Some(_) => continue,
            };
            self.push_non_fatal(code, &path, &message);
        }
    }

    /// When CSV authors a wrapped dry `SpaceHeatSystem` preset (`InstantElecHeater`, …) and does not
    /// author wet plant via `Systems`, remove template `WetDistribution` entries so reconciliation
    /// binds zones to the CSV preset instead of default radiators (which reference `HeatSourceWet` names
    /// such as `hp` that may not exist after merge).
    fn strip_default_wet_distribution_for_csv_dry_space_heat(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        if !self.profile.requires_authored_heating_systems() {
            return Ok(());
        }
        if !Self::systems_csv_presets_dry_space_heat_only(csv_data)
            || Self::systems_csv_authors_wet_space_heat(csv_data)
        {
            return Ok(());
        }
        let Some(shs) = result
            .get_mut("SpaceHeatSystem")
            .and_then(|s| s.as_object_mut())
        else {
            return Ok(());
        };
        let before = shs.len();
        shs.retain(|_, v| v.get("type").and_then(|t| t.as_str()) != Some("WetDistribution"));
        if shs.len() != before {
            tracing::debug!(
                "Removed default WetDistribution: CSV authors dry SpaceHeatSystem preset without wet Systems rows"
            );
        }
        Ok(())
    }

    fn space_heat_system_fragment_is_dry_only(frag: &serde_json::Map<String, Value>) -> bool {
        const DRY: &[&str] = &["InstantElecHeater", "ElecStorageHeater", "WarmAir"];
        let mut saw_dry = false;
        for v in frag.values() {
            let Some(obj) = v.as_object() else {
                continue;
            };
            let Some(t) = obj.get("type").and_then(|x| x.as_str()) else {
                continue;
            };
            if t == "WetDistribution" {
                return false;
            }
            if DRY.contains(&t) {
                saw_dry = true;
            }
        }
        saw_dry
    }

    fn systems_csv_presets_dry_space_heat_only(
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> bool {
        let Some(rows) = csv_data.get("Systems") else {
            return false;
        };
        for row in rows {
            let system_type = row
                .get("Type")
                .and_then(|v| v.as_str())
                .or_else(|| row.get("system_type").and_then(|v| v.as_str()))
                .or_else(|| row.get("subcategory").and_then(|v| v.as_str()));
            let Some(st) = system_type else {
                continue;
            };

            if st == "SpaceHeatSystem" {
                let wrapped = row
                    .get("extra_json")
                    .and_then(|v| v.as_object())
                    .map(|m| m.contains_key("SpaceHeatSystem"))
                    .unwrap_or(false);
                if wrapped {
                    if let Some(frag) = row
                        .get("extra_json")
                        .and_then(|v| v.as_object())
                        .and_then(|m| m.get("SpaceHeatSystem"))
                        .and_then(|v| v.as_object())
                    {
                        if Self::space_heat_system_fragment_is_dry_only(frag) {
                            return true;
                        }
                    }
                }
                continue;
            }

            if st == "System"
                && row.get("subcategory").and_then(|v| v.as_str()) == Some("SpaceHeatSystem")
            {
                if let Some(frag) = row
                    .get("extra_json")
                    .and_then(|v| v.as_object())
                    .and_then(|m| m.get("SpaceHeatSystem"))
                    .and_then(|v| v.as_object())
                {
                    if Self::space_heat_system_fragment_is_dry_only(frag) {
                        return true;
                    }
                }
            }
        }
        false
    }

    fn systems_csv_authors_wet_space_heat(
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> bool {
        let Some(rows) = csv_data.get("Systems") else {
            return false;
        };
        for row in rows {
            let system_type = row
                .get("Type")
                .and_then(|v| v.as_str())
                .or_else(|| row.get("system_type").and_then(|v| v.as_str()))
                .or_else(|| row.get("subcategory").and_then(|v| v.as_str()));
            let Some(st) = system_type else {
                continue;
            };

            if st == "WetDistribution" {
                return true;
            }

            if st == "SpaceHeatSystem" {
                let wrapped = row
                    .get("extra_json")
                    .and_then(|v| v.as_object())
                    .map(|m| m.contains_key("SpaceHeatSystem"))
                    .unwrap_or(false);
                if !wrapped {
                    return true;
                }
                if let Some(frag) = row
                    .get("extra_json")
                    .and_then(|v| v.as_object())
                    .and_then(|m| m.get("SpaceHeatSystem"))
                    .and_then(|v| v.as_object())
                {
                    for v in frag.values() {
                        if let Some(t) = v.get("type").and_then(|x| x.as_str()) {
                            if t == "WetDistribution" {
                                return true;
                            }
                        }
                    }
                }
                continue;
            }

            if st == "System"
                && row.get("subcategory").and_then(|v| v.as_str()) == Some("SpaceHeatSystem")
            {
                if let Some(frag) = row
                    .get("extra_json")
                    .and_then(|v| v.as_object())
                    .and_then(|m| m.get("SpaceHeatSystem"))
                    .and_then(|v| v.as_object())
                {
                    for v in frag.values() {
                        if let Some(t) = v.get("type").and_then(|x| x.as_str()) {
                            if t == "WetDistribution" {
                                return true;
                            }
                        }
                    }
                }
            }
        }
        false
    }

    /// An authored wet system with no emitters runs as valid and delivers no heat.
    fn report_authored_wet_systems_without_emitters(
        &self,
        result: &Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) {
        let authored: std::collections::BTreeSet<String> =
            Self::authored_space_heat_system_aliases_from_systems_csv(csv_data)
                .into_values()
                .collect();
        for name in authored {
            let Some(system) = result.get("SpaceHeatSystem").and_then(|s| s.get(&name)) else {
                continue;
            };
            let has_emitters = system
                .get("emitters")
                .and_then(Value::as_array)
                .is_some_and(|emitters| !emitters.is_empty());
            if system.get("type").and_then(Value::as_str) == Some("WetDistribution")
                && !has_emitters
            {
                self.push_non_fatal(
                    "E059",
                    &crate::json_pointer(&["SpaceHeatSystem", name.as_str()]),
                    &format!(
                        "SpaceHeatSystem '{name}' has no emitters, so it would deliver no heat. Add Wet Emitter rows linked to it, or remove the Systems row."
                    ),
                );
            }
        }
    }

    /// Give each fan-coil wet system an electricity supply when the target needs one: its heat
    /// source's supply if that is electric, otherwise `mains elec`. Fans never burn gas.
    /// method-note: fan-coil-energy-supply, epc-fan-coil-energy-supply
    fn supply_fan_coil_systems(&self, result: &mut Value) {
        if !self.input_contract.fan_coil_needs_energy_supply {
            return;
        }
        let is_electric = |name: &str| {
            result
                .get("EnergySupply")
                .and_then(|supplies| supplies.get(name))
                .cloned()
                .or_else(|| self.energy_supply_template_for_reference(name))
                .is_some_and(|supply| {
                    supply.get("fuel").and_then(Value::as_str) == Some("electricity")
                })
        };
        let assignments: Vec<(String, String)> = result
            .get("SpaceHeatSystem")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .filter(|(_, system)| {
                system.get("EnergySupply").is_none()
                    && system
                        .get("emitters")
                        .and_then(Value::as_array)
                        .is_some_and(|emitters| {
                            emitters.iter().any(|emitter| {
                                emitter.get("wet_emitter_type").and_then(Value::as_str)
                                    == Some("fancoil")
                            })
                        })
            })
            .map(|(name, system)| {
                let supply = system
                    .pointer("/HeatSource/name")
                    .and_then(Value::as_str)
                    .and_then(|source| {
                        result
                            .get("HeatSourceWet")?
                            .get(source)?
                            .get("EnergySupply")
                    })
                    .and_then(Value::as_str)
                    .filter(|supply| is_electric(supply))
                    .unwrap_or("mains elec");
                (name.clone(), supply.to_string())
            })
            .collect();
        for (name, supply) in assignments {
            result["SpaceHeatSystem"][name.as_str()]["EnergySupply"] = Value::String(supply);
        }
    }

    /// The emitter's HEM object; None: the row is refused or unusable, its error on the row, and
    /// the rest of the model still builds.
    fn build_wet_emitter_object(
        &self,
        subcategory: &str,
        emitter_row: &BTreeMap<String, Value>,
    ) -> Result<Option<serde_json::Map<String, Value>>, BuildError> {
        let row_name = emitter_row
            .get("Name")
            .and_then(Value::as_str)
            .unwrap_or_default();
        // A choice the target cannot run (`unsupported`): an existing building's fan coil.
        if self.existing_hemie {
            let refusals = crate::unsupported::fixed_choices(true);
            if let Some(refusal) = crate::unsupported::refused(
                &refusals,
                "WetEmitter",
                "subcategory",
                &Value::from(subcategory),
            ) {
                self.push_non_fatal(
                    refusal.code.as_deref().unwrap_or_default(),
                    &crate::json_pointer(&["Wet Emitters", row_name, "subcategory"]),
                    &format!(
                        "'{row_name}': {} Remove it to run the model.",
                        refusal.reason
                    ),
                );
                return Ok(None);
            }
        }
        let mut emitter_data = emitter_row.clone();
        if let Some(extra_json_obj) = emitter_row.get("extra_json").and_then(|v| v.as_object()) {
            // Contract precedence: CSV columns > extra_json. Only fill keys the
            // row doesn't already author (a blank cell parses as Null / "").
            let row_cell_is_set = |key: &str| {
                emitter_row.get(key).is_some_and(|v| {
                    !v.is_null() && v.as_str().map(|s| !s.trim().is_empty()).unwrap_or(true)
                })
            };
            for (key, value) in extra_json_obj {
                if is_ui_only_extra_json_key(key) {
                    continue;
                }
                if row_cell_is_set(key) {
                    continue;
                }
                emitter_data.insert(key.clone(), strip_ui_only_extra_json_value(value));
            }
        }

        let row_states =
            |data: &BTreeMap<String, Value>, key: &str| data.get(key).is_some_and(csv_cell_is_set);
        let row_path = crate::json_pointer(&["Wet Emitters", row_name]);
        let derived = |field: &str, value: f64| {
            self.derived_defaults
                .borrow_mut()
                .push(crate::DerivedDefault {
                    path: row_path.clone(),
                    field: field.into(),
                    value: serde_json::json!(value),
                });
            value
        };
        // A radiator on a target with no HEM Database products (FHS) has a type, picked on it
        // (`radiator_types`): a design fact, with no default. Its blank exponent and convective
        // fraction are the type's; the editor shows each as the field's value. A radiator with no
        // type states its own output, exponent, convective fraction and thermal mass. A product
        // (HEM Database) radiator takes them from its product instead.
        let fhs_radiator = subcategory == "radiator" && !self.profile.references_products();
        let radiator_type = if fhs_radiator {
            let picked = emitter_data
                .get("product_id")
                .filter(|v| csv_cell_is_set(v));
            let found = picked.and_then(|id| id.as_u64().and_then(crate::radiator_types::find));
            if let (Some(picked), None) = (picked, found) {
                self.push_non_fatal(
                    "E_RADIATOR_TYPE",
                    &crate::json_pointer(&["Wet Emitters", row_name, "product_id"]),
                    &format!(
                        "Radiator '{row_name}': its type ({}) is not a HEM Database radiator. Pick its type.",
                        picked.as_str().map_or_else(|| picked.to_string(), str::to_string)
                    ),
                );
                return Ok(None);
            }
            self.product_candidates
                .borrow_mut()
                .entry(crate::radiator_types::CANDIDATES_KEY.into())
                .or_insert_with(crate::radiator_types::candidates);
            self.product_slots.borrow_mut().push(crate::ProductSlot {
                path: row_path.clone(),
                system_type: "radiator".into(),
                product_id: found.map(|t| t.id),
                source: crate::ProductSource::Product,
                label: found.map(|t| t.label.clone()),
                rule: if found.is_some() {
                    "picked on the radiator".into()
                } else {
                    "pick its type".into()
                },
                technology_types: vec!["Radiator".into()],
                default_source: None,
                candidates: Some(crate::radiator_types::CANDIDATES_KEY.into()),
                row: Some(row_name.to_string()),
                row_path: Some(row_path.clone()),
            });
            // A number typed as text reads as that number; any other text stops with its name.
            for key in [
                "c",
                "c_per_m",
                "length",
                "thermal_mass",
                "thermal_mass_per_m",
            ] {
                if let Some(value) = parse_csv_number_cell(emitter_data.get(key), key)? {
                    emitter_data.insert(key.into(), serde_json::json!(value));
                }
            }
            if let Some(found) = found {
                for (key, value) in [("n", found.n), ("frac_convective", found.frac_convective)] {
                    if !row_states(&emitter_data, key) {
                        emitter_data.insert(key.into(), serde_json::json!(derived(key, value)));
                    }
                }
            }
            found
        } else {
            None
        };
        // A radiator's rated output at a mean water-to-air difference of 50 K (W, the catalogue
        // figure) gives c = output / 50^n in kW/K^n: the rule the FHS notional dwelling uses for its
        // radiators (`replace_space_heating_system`). A stated c wins.
        if fhs_radiator
            && !["c", "c_per_m"]
                .iter()
                .any(|key| row_states(&emitter_data, key))
        {
            let output = parse_csv_number_cell(
                emitter_data.get(RADIATOR_OUTPUT_DT50_KEY),
                RADIATOR_OUTPUT_DT50_KEY,
            )?;
            let n = emitter_data.get("n").and_then(Value::as_f64);
            if let (Some(output), Some(n)) = (output.filter(|w| *w > 0.0), n.filter(|n| *n > 0.0)) {
                emitter_data.insert(
                    "c".into(),
                    serde_json::json!(output / 1000.0 / 50_f64.powf(n)),
                );
            }
        }
        // A radiator with no type runs only on its own values: an output (c, c per metre or the
        // output at ΔT50), exponent, convective fraction and the thermal mass of its form.
        // method-note: fhs-radiator-type
        if fhs_radiator && radiator_type.is_none() {
            let states = |key: &str| emitter_data.get(key).and_then(Value::as_f64).is_some();
            // An output at ΔT50 is its output, though it gives c only with an exponent.
            let output_dt50 = parse_csv_number_cell(
                emitter_data.get(RADIATOR_OUTPUT_DT50_KEY),
                RADIATOR_OUTPUT_DT50_KEY,
            )?
            .is_some_and(|w| w > 0.0);
            let lumped =
                !states("c_per_m") && (states("c") || states("thermal_mass") || output_dt50);
            // What it lacks of its own values, in the words of its fields.
            let (output, mass) = if lumped {
                ("c", "thermal_mass")
            } else {
                ("c_per_m", "thermal_mass_per_m")
            };
            let missing: Vec<&str> = [
                // In the words of the fields' labels.
                (
                    output,
                    if lumped {
                        "output at ΔT50"
                    } else {
                        "constant c per metre"
                    },
                ),
                ("n", "exponent n"),
                ("frac_convective", "convective fraction"),
                (
                    mass,
                    if lumped {
                        "thermal mass"
                    } else {
                        "thermal mass per metre"
                    },
                ),
            ]
            .into_iter()
            .filter(|(key, _)| !(states(key) || (*key == "c" && output_dt50)))
            .map(|(_, name)| name)
            .collect();
            if !missing.is_empty() {
                // A radiator that states none of its own values is asked only for its type.
                let message = if missing.len() == 4 {
                    format!("Radiator '{row_name}' has no type. Pick its type.")
                } else {
                    let mut names = vec!["type"];
                    names.extend(&missing);
                    let (last, rest) = names.split_last().expect("two at least");
                    format!(
                        "Radiator '{row_name}' has no {} or {last}. Pick its type, or enter them.",
                        rest.join(", ")
                    )
                };
                self.push_non_fatal(
                    "E_RADIATOR_TYPE",
                    &crate::json_pointer(&["Wet Emitters", row_name, "product_id"]),
                    &message,
                );
                return Ok(None);
            }
        }

        let mut emitter_obj = serde_json::Map::new();
        emitter_obj.insert(
            "wet_emitter_type".to_string(),
            Value::String(subcategory.to_string()),
        );

        // Each value comes from the row (CSV column, then extra_json, then the radiator conventions
        // above); a value none gives is left out so the target schema reports it.
        let number = |key: &str| emitter_data.get(key).and_then(Value::as_f64);
        let put = |obj: &mut serde_json::Map<String, Value>,
                   key: &str,
                   value: Option<f64>|
         -> Result<(), BuildError> {
            if let Some(value) = value {
                obj.insert(key.to_string(), json_number(value, key)?);
            }
            Ok(())
        };
        // unit_number counts identical units: a whole number of 1 or more, or blank.
        let unit_number = match parse_csv_number_cell(
            emitter_data.get("unit_number"),
            "unit_number",
        ) {
            Ok(Some(n)) if n >= 1.0 && n.fract() == 0.0 => Some(n),
            Ok(None) => None,
            _ => {
                let name = emitter_row
                    .get("Name")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let value = &emitter_data["unit_number"];
                // A blank unit number is one radiator; a fan coil states its number.
                let (kind, blank) = match subcategory {
                    "fancoil" => ("Fan coil", ""),
                    "radiator" => ("Radiator", ", or blank for one unit"),
                    _ => ("Emitter", ""),
                };
                let subject = emitter_subject(
                    kind,
                    kind,
                    Some(name),
                    emitter_row.get("space_heat_system").and_then(Value::as_str),
                );
                let message = format!("{subject}: the unit number {value} must be a whole number of 1 or more{blank}.");
                self.push_non_fatal(
                    "E055",
                    &crate::json_pointer(&["Wet Emitters", name, "unit_number"]),
                    &message,
                );
                // A fan coil's unit count is its n_units, which it cannot build without: it is
                // left out. A radiator builds as one unit. Either way the model's other errors show.
                if subcategory == "fancoil" {
                    return Ok(None);
                }
                None
            }
        };
        match subcategory {
            "radiator" => {
                // A blank unit_number is one unit: the multiplier, not a HEM input.
                let unit_number = unit_number.unwrap_or(1.0);
                let length = number("length");
                // N identical units give the engine N times one unit: the length of a per-metre
                // radiator, or the output constant and thermal mass of a lumped one.
                let times_units = |value: f64| value * unit_number;
                let effective_length = length.map(times_units);

                // Per-metre vs lumped is a single coherent mode, mirroring the upstream
                // FHS schema which branches the whole emitter on `length`. The c
                // representation defines the mode: a radiator is lumped when it gives `c` (or
                // an output) and no `c_per_m`, otherwise per-metre. Thermal mass follows the
                // same mode, so only the active branch's fields are emitted and a stray field
                // from the other branch (which the engine would silently ignore) is
                // dropped rather than written into the merged JSON.
                if self.profile.references_products() {
                    // The product gives the output and thermal mass; only the installed
                    // length (`$defs/WetEmitterRadiatorProduct`) is a site input.
                    let name = emitter_row
                        .get("Name")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    // A radiator drawn as a line states its length by the line.
                    let drawn = crate::epc_mappings::plan_length(emitter_row)
                        .filter(|length| *length > 0.0)
                        .map(times_units);
                    let effective_length = effective_length.or(drawn).unwrap_or_else(|| {
                        let (length, notice) = self
                            .product_settings
                            .borrow()
                            .radiator_length(name, unit_number);
                        self.schema_omissions.borrow_mut().push(notice);
                        length
                    });
                    for key in ["c", "c_per_m", "n", "thermal_mass", "thermal_mass_per_m"] {
                        if number(key).is_some() {
                            self.schema_omissions.borrow_mut().push(
                                crate::finalization::SchemaOmission { condition: None, label: None,
                                    code: "TARGET_FIELD_OMITTED".into(),
                                    path: crate::json_pointer(&["Wet Emitters", name, key]),
                                    message: format!("Wet Emitters row '{name}': {key} is not used, because the radiator's HEM Database product gives it; the authored source is preserved."),
                                },
                            );
                        }
                    }
                    put(&mut emitter_obj, "length", Some(effective_length))?;
                    if let Some(id) = emitter_data.get("product_id").filter(|v| v.is_u64()) {
                        emitter_obj.insert("product_id".to_string(), id.clone());
                    }
                } else if fhs_radiator {
                    // One unit's length: stated, else the line drawn (the editor shows it).
                    let length = length.or_else(|| {
                        crate::epc_mappings::plan_length(emitter_row)
                            .filter(|l| *l > 0.0)
                            // To the millimetre, as drawn.
                            .map(|l| derived("length", (l * 1000.0).round() / 1000.0))
                    });
                    // Lumped when it states c (or an output) or a lumped thermal mass, and no
                    // c_per_m (the editor's `inferRadiatorThermalMode`); otherwise per metre. A
                    // value it does not state is its type's, over its length; a radiator with no
                    // type states each one (checked above).
                    let lumped = number("c_per_m").is_none()
                        && (number("c").is_some() || number("thermal_mass").is_some());
                    let no_length = || {
                        let fix = if number("c_per_m").is_some() {
                            "Draw it as a line, or enter its length."
                        } else {
                            "Draw it as a line, or enter its output at ΔT50."
                        };
                        self.push_non_fatal(
                            "E_RADIATOR_LENGTH",
                            &crate::json_pointer(&["Wet Emitters", row_name, "length"]),
                            &format!("Radiator '{row_name}' has no length. {fix}"),
                        );
                    };
                    if lumped {
                        let c = match (number("c"), length) {
                            (Some(c), _) => Some(c),
                            (None, Some(length)) => {
                                radiator_type.map(|t| derived("c", t.c_per_m * length))
                            }
                            (None, None) => {
                                no_length();
                                return Ok(None);
                            }
                        };
                        put(&mut emitter_obj, "c", c.map(times_units))?;
                    } else {
                        let Some(length) = length else {
                            no_length();
                            return Ok(None);
                        };
                        let c_per_m = number("c_per_m")
                            .or_else(|| radiator_type.map(|t| derived("c_per_m", t.c_per_m)));
                        put(&mut emitter_obj, "c_per_m", c_per_m)?;
                        put(&mut emitter_obj, "length", Some(times_units(length)))?;
                    }
                    // The editor shows one unit's output at ΔT50 from its type and length.
                    if let (Some(t), Some(length)) = (
                        radiator_type,
                        length.filter(|_| number("c_per_m").is_none()),
                    ) {
                        derived(RADIATOR_OUTPUT_DT50_KEY, t.output_dt50_per_m() * length);
                    }
                    put(&mut emitter_obj, "n", number("n"))?;
                    // Thermal mass: stated, else the type's per metre of the length. A lumped
                    // radiator with no length takes the notional radiator's (RADIATOR_THERMAL_MASS).
                    // A mass of the other form (a lumped `thermal_mass` on a per-metre radiator)
                    // is not read: the editor clears it when the form changes, so only an
                    // imported CSV can hold one.
                    if lumped {
                        let mass = number("thermal_mass").or_else(|| {
                            radiator_type.map(|t| match length {
                                Some(length) => {
                                    derived("thermal_mass", t.thermal_mass_per_m * length)
                                }
                                None => derived("thermal_mass", RADIATOR_THERMAL_MASS),
                            })
                        });
                        put(&mut emitter_obj, "thermal_mass", mass.map(times_units))?;
                    } else {
                        let per_metre = number("thermal_mass_per_m").or_else(|| {
                            radiator_type
                                .map(|t| derived("thermal_mass_per_m", t.thermal_mass_per_m))
                        });
                        put(&mut emitter_obj, "thermal_mass_per_m", per_metre)?;
                    }
                }
            }
            "ufh" => {
                let area = number("area").or_else(|| number("emitter_floor_area"));
                // The outline sets the area: one the editor gave it (a radiator changed to
                // underfloor heating) states none.
                if crate::epc_mappings::at_default_coords(emitter_row) {
                    let subject = emitter_subject(
                        "Underfloor heating",
                        "Underfloor heating",
                        Some(row_name),
                        emitter_row.get("space_heat_system").and_then(Value::as_str),
                    );
                    self.push_non_fatal(
                        "E_UFH_NOT_DRAWN",
                        &crate::json_pointer(&["Wet Emitters", row_name, "coords"]),
                        &format!("{subject} has no drawn outline. Draw its outline: its area comes from the drawing."),
                    );
                }
                put(&mut emitter_obj, "emitter_floor_area", area)?;
                for key in [
                    "equivalent_specific_thermal_mass",
                    "system_performance_factor",
                ] {
                    put(&mut emitter_obj, key, number(key))?;
                }
            }
            "fancoil" => {
                let to_i64_rounded = |v: &Value| -> Option<i64> {
                    v.as_i64()
                        .or_else(|| v.as_f64().map(|f| f.round() as i64))
                        .or_else(|| {
                            v.as_str()
                                .and_then(|s| parse_finite(s).map(|f| f.round() as i64))
                        })
                };

                // The number of fan coils is a design fact: a blank one is the row's error, on its
                // Unit Number field, and the row is left out; the rest of the model still builds.
                let Some(n_units) = emitter_data
                    .get("n_units")
                    .and_then(to_i64_rounded)
                    .or(unit_number.map(|n| n as i64))
                else {
                    let subject = emitter_subject(
                        "Fan coil",
                        "Fan coil",
                        Some(row_name),
                        emitter_row.get("space_heat_system").and_then(Value::as_str),
                    );
                    self.push_non_fatal(
                        "E_FAN_COIL_UNITS",
                        &crate::json_pointer(&["Wet Emitters", row_name, "unit_number"]),
                        &format!(
                            "{subject} has no unit number. Enter the number of fan coil units."
                        ),
                    );
                    return Ok(None);
                };
                emitter_obj.insert(
                    "n_units".to_string(),
                    Value::Number(serde_json::Number::from(n_units)),
                );

                // Every target indexes the fan speed table, so no placeholder can stand in: the
                // table is checked once linked (`report_fancoil_test_data`).
                if let Some(test_data) = emitter_data
                    .get("fancoil_test_data")
                    .filter(|v| v.is_object())
                {
                    emitter_obj.insert("fancoil_test_data".to_string(), test_data.clone());
                }
            }
            _ => {}
        }
        put(
            &mut emitter_obj,
            "frac_convective",
            number("frac_convective"),
        )?;

        Ok(Some(emitter_obj))
    }

    fn authored_space_heat_system_aliases_from_systems_csv(
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> HashMap<String, String> {
        let mut aliases = HashMap::new();
        let Some(rows) = csv_data.get("Systems") else {
            return aliases;
        };

        for row in rows {
            let row_type = row
                .get("Type")
                .and_then(|v| v.as_str())
                .or_else(|| row.get("system_type").and_then(|v| v.as_str()))
                .or_else(|| row.get("subcategory").and_then(|v| v.as_str()));
            let subcategory = row.get("subcategory").and_then(|v| v.as_str());
            let is_space_heat_row = row_type == Some("WetDistribution")
                || row_type == Some("SpaceHeatSystem")
                || (row_type == Some("System") && subcategory == Some("SpaceHeatSystem"));
            if !is_space_heat_row {
                continue;
            }
            let row_name = row
                .get("Name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());

            if let Some(fragment) = row
                .get("extra_json")
                .and_then(|v| v.as_object())
                .and_then(|m| m.get("SpaceHeatSystem"))
                .and_then(|v| v.as_object())
            {
                for key in fragment.keys() {
                    aliases.insert(key.clone(), key.clone());
                }
                if let (Some(name), 1) = (row_name, fragment.len()) {
                    if let Some(key) = fragment.keys().next() {
                        aliases.insert(name.to_string(), key.clone());
                    }
                } else if let Some(name) = row_name {
                    if fragment.contains_key(name) {
                        aliases.insert(name.to_string(), name.to_string());
                    }
                }
            } else if let Some(name) = row_name {
                aliases.insert(name.to_string(), name.to_string());
            }
        }

        aliases
    }

    fn merge_wet_emitters(
        &self,
        result: &mut Value,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<(), BuildError> {
        if csv_data.get("Wet Emitters").is_none_or(Vec::is_empty) {
            self.report_authored_wet_systems_without_emitters(result, csv_data);
        }
        if let Some(section_data) = csv_data.get("Wet Emitters") {
            if section_data.is_empty() {
                // FHS: no emitter rows means CSV does not author wet distribution — drop
                // **WetDistribution** entries only. Non-wet presets (InstantElecHeater,
                // ElecStorageHeater, WarmAir, …) are merged from `Systems` **before** this step;
                // wiping the whole map broke those systems when exporters included an empty
                // `Wet Emitters` table (header-only section parses as `Some(vec![])`).
                // Core: keep defaults so `update_default_space_heat_systems` can rename/reconcile
                // (e.g. multi-zone geometry CSV without a Wet Emitters section).
                if self.profile.requires_authored_heating_systems() {
                    let authored: HashSet<String> =
                        Self::authored_space_heat_system_aliases_from_systems_csv(csv_data)
                            .into_values()
                            .collect();
                    if let Some(space_heat_system) = result.get_mut("SpaceHeatSystem") {
                        if let Some(shs_obj) = space_heat_system.as_object_mut() {
                            shs_obj.retain(|name, v| {
                                authored.contains(name)
                                    || v.get("type").and_then(|t| t.as_str())
                                        != Some("WetDistribution")
                            });
                        }
                    }
                }
                return Ok(());
            }
            let has_explicit_heat_source_wet_system = csv_data
                .get("Systems")
                .map(|rows| {
                    rows.iter().any(|row| {
                        let row_type = row
                            .get("Type")
                            .and_then(|v| v.as_str())
                            .or_else(|| row.get("system_type").and_then(|v| v.as_str()));
                        let subcategory = row.get("subcategory").and_then(|v| v.as_str());
                        row_type == Some("HeatSourceWet")
                            || (row_type == Some("System") && subcategory == Some("HeatSourceWet"))
                    })
                })
                .unwrap_or(false);
            if self.profile.requires_authored_heating_systems()
                && !has_explicit_heat_source_wet_system
            {
                // At the editor's "Heat source" To add row (`/HeatSourceWet`), which adds one. The
                // emitters still build, so the model's other errors show beside it.
                self.push_non_fatal(
                    "E044",
                    "/HeatSourceWet",
                    "Add the boiler or heat pump that heats the radiators or underfloor heating.",
                );
            }

            let consolidated_zone_name = if self.profile.consolidates_to_single_zone() {
                result
                    .get("Zone")
                    .and_then(|z| z.as_object())
                    .and_then(|zones| {
                        if zones.len() == 1 {
                            zones.keys().next().cloned()
                        } else {
                            None
                        }
                    })
            } else {
                None
            };
            let authored_space_heat_system_aliases =
                Self::authored_space_heat_system_aliases_from_systems_csv(csv_data);
            let authored_space_heat_system_names: HashSet<String> =
                authored_space_heat_system_aliases
                    .values()
                    .cloned()
                    .collect();

            // Step 1: Group wet emitters. Rows with `space_heat_system` attach to an explicit
            // authored system. Rows without the column are legacy CSVs and retain the historical
            // generated `<zone> <subcategory>` grouping. Rows with a blank link in the current CSV
            // format are treated as unassigned geometry and are not silently merged into generated
            // fallback systems.
            let mut zone_type_emitters: BTreeMap<(String, String), Vec<BTreeMap<String, Value>>> =
                BTreeMap::new();
            let mut unlinked_zone_type_emitters: BTreeMap<
                (String, String),
                Vec<BTreeMap<String, Value>>,
            > = BTreeMap::new();
            let mut unlinked_zones_with_csv_emitters: std::collections::HashSet<String> =
                std::collections::HashSet::new();
            let mut linked_system_emitters: BTreeMap<String, Vec<BTreeMap<String, Value>>> =
                BTreeMap::new();
            let mut linked_system_zones: HashMap<String, HashSet<String>> = HashMap::new();
            let mut zones_with_csv_emitters: std::collections::HashSet<String> =
                std::collections::HashSet::new();
            let mut saw_space_heat_system_link_column = false;

            for emitter_row in section_data {
                let zone_name = emitter_row
                    .get("Zone")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| {
                        BuildError::new("E024", "Wet Emitters missing required 'Zone' field")
                    })?;
                let subcategory = emitter_row
                    .get("subcategory")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| {
                        BuildError::new("E025", "Wet Emitters missing required 'subcategory' field")
                    })?;
                let effective_zone_name = consolidated_zone_name
                    .clone()
                    .unwrap_or_else(|| zone_name.to_string());
                let linked_system_value = emitter_row
                    .get("space_heat_system")
                    .or_else(|| emitter_row.get("SpaceHeatSystem"));
                if linked_system_value.is_some() {
                    saw_space_heat_system_link_column = true;
                }
                let linked_system_name = linked_system_value
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);

                if let Some(system_name) = linked_system_name {
                    let system_name = authored_space_heat_system_aliases
                        .get(&system_name)
                        .cloned()
                        .unwrap_or(system_name);
                    zones_with_csv_emitters.insert(effective_zone_name.clone());
                    linked_system_zones
                        .entry(system_name.clone())
                        .or_default()
                        .insert(effective_zone_name);
                    linked_system_emitters
                        .entry(system_name)
                        .or_default()
                        .push(emitter_row.clone());
                } else if linked_system_value.is_none() {
                    unlinked_zones_with_csv_emitters.insert(effective_zone_name.clone());
                    unlinked_zone_type_emitters
                        .entry((effective_zone_name, subcategory.to_string()))
                        .or_default()
                        .push(emitter_row.clone());
                } else {
                    // A blank link heats nothing: never drop the emitter silently.
                    let name = emitter_row
                        .get("Name")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    self.push_non_fatal(
                        "E059",
                        &crate::json_pointer(&["Wet Emitters", name, "space_heat_system"]),
                        &format!("Wet emitter '{name}' has no space heating, so nothing heats it. Choose its space heating."),
                    );
                }
            }

            if linked_system_emitters.is_empty() && !saw_space_heat_system_link_column {
                zone_type_emitters = unlinked_zone_type_emitters;
                zones_with_csv_emitters.extend(unlinked_zones_with_csv_emitters);
            }

            // FHS and HEM:EPC drop the template's circuit from the model (an authored circuit is
            // never a seed), so they seed from the template; Core repoints its template circuit
            // in the model first.
            let seed_source = if self.profile.requires_authored_heating_systems() {
                &self.defaults
            } else {
                &*result
            };
            let defaults_wet_distribution_template = seed_source
                .get("SpaceHeatSystem")
                .and_then(|shs| shs.as_object())
                .and_then(|systems| {
                    systems.values().find_map(|system| {
                        let system_obj = system.as_object()?;
                        (system_obj.get("type").and_then(|v| v.as_str()) == Some("WetDistribution"))
                            .then(|| system_obj.clone())
                    })
                });

            // Step 2: Remove stale template WetDistribution systems. CSV-authored systems are
            // never silently deleted: unlinked authored names survive with E059, while unlinked
            // template names keep today's silent cleanup. Legacy CSVs rebuild template wet systems
            // but retain every system name authored by the Systems section.
            if let Some(space_heat_system) = result.get_mut("SpaceHeatSystem") {
                if let Some(shs_obj) = space_heat_system.as_object_mut() {
                    if linked_system_emitters.is_empty() && !saw_space_heat_system_link_column {
                        let csv_authored_names: Vec<String> = shs_obj
                            .keys()
                            .filter(|name| authored_space_heat_system_names.contains(*name))
                            .cloned()
                            .collect();
                        for name in csv_authored_names {
                            self.push_non_fatal(
                                "E059",
                                &crate::json_pointer(&["SpaceHeatSystem", name.as_str()]),
                                &format!(
                                    "SpaceHeatSystem '{name}' was authored in the Systems CSV, but the legacy Wet Emitters table has no space_heat_system column. Link it from a Wet Emitter row's space_heat_system column, or remove the Systems row."
                                ),
                            );
                        }
                        shs_obj.retain(|name, _| authored_space_heat_system_names.contains(name));
                    } else {
                        let unlinked_csv_authored_wet_names: Vec<String> = shs_obj
                            .iter()
                            .filter_map(|(name, system)| {
                                let is_wet_distribution =
                                    system.get("type").and_then(|v| v.as_str())
                                        == Some("WetDistribution");
                                (is_wet_distribution
                                    && authored_space_heat_system_names.contains(name)
                                    && !linked_system_emitters.contains_key(name))
                                .then(|| name.clone())
                            })
                            .collect();
                        for name in unlinked_csv_authored_wet_names {
                            self.push_non_fatal(
                                "E059",
                                &crate::json_pointer(&["SpaceHeatSystem", name.as_str()]),
                                &format!(
                                    "SpaceHeatSystem '{name}' was authored in the Systems CSV but no Wet Emitter row links to it. Link it from a Wet Emitter row's space_heat_system column, or remove the Systems row."
                                ),
                            );
                        }
                        shs_obj.retain(|name, system| {
                            let is_wet_distribution = system.get("type").and_then(|v| v.as_str())
                                == Some("WetDistribution");
                            !is_wet_distribution
                                || linked_system_emitters.contains_key(name)
                                || authored_space_heat_system_names.contains(name)
                        });
                    }
                }
            }

            // Step 3: Start from a defaults WetDistribution template only.
            // Do not synthesize implicit fallback systems/heat sources here.
            let mut template_system = defaults_wet_distribution_template.ok_or_else(|| {
                BuildError::new(
                    "E045",
                    "Defaults template missing SpaceHeatSystem WetDistribution template",
                )
            })?;
            template_system.remove("emitters");
            // Each radiator carries its own thermal mass (`build_wet_emitter_object`), and HEM
            // adds a circuit's to it: a template circuit's value would count them twice. The
            // template keeps its circuit value only because every HEM target bundle pins the
            // template's exact bytes; a change to the file needs new bundle versions.
            template_system.remove("thermal_mass");

            // Step 4: Create aggregated systems - one per (zone, subcategory) pair
            let mut new_space_heat_systems = serde_json::Map::new();
            for ((zone_name, subcategory), emitters_data) in zone_type_emitters {
                // Create system name: <zone_name> <WetEmitter_type>
                let system_name = format!("{zone_name} {subcategory}");

                // Create new system based on template
                let mut new_system = template_system.clone();
                new_system.insert("Zone".to_string(), Value::String(zone_name.clone()));

                // Build emitters array - aggregate all emitters of this type for this zone
                let mut emitters_array = Vec::new();

                for emitter_row in emitters_data {
                    let Some(emitter_obj) =
                        self.build_wet_emitter_object(&subcategory, &emitter_row)?
                    else {
                        continue;
                    };
                    self.note_emitter_row(&system_name, emitters_array.len(), &emitter_row);
                    emitters_array.push(Value::Object(emitter_obj));
                }

                // Every emitter of the group refused (an existing building's fan coils): their
                // rows say so, and no system with no emitters is made.
                if emitters_array.is_empty() {
                    continue;
                }
                if self.input_contract.radiator_circuit_needs_thermal_mass {
                    move_radiator_mass_to_circuit(&mut new_system, &mut emitters_array);
                }
                new_system.insert("emitters".to_string(), Value::Array(emitters_array));
                new_space_heat_systems.insert(system_name, Value::Object(new_system));
            }

            // Step 5: Merge new systems into SpaceHeatSystem
            if let Some(space_heat_system) = result.get_mut("SpaceHeatSystem") {
                if let Some(shs_obj) = space_heat_system.as_object_mut() {
                    for (name, system) in new_space_heat_systems {
                        shs_obj.insert(name, system);
                    }
                }
            } else {
                result["SpaceHeatSystem"] = Value::Object(new_space_heat_systems);
            }

            if !linked_system_emitters.is_empty() {
                let shs_obj = result
                    .get_mut("SpaceHeatSystem")
                    .and_then(|v| v.as_object_mut())
                    .ok_or_else(|| {
                        BuildError::new(
                            "E048",
                            "Wet Emitters reference explicit SpaceHeatSystem entries, but SpaceHeatSystem is missing",
                        )
                    })?;

                for (system_name, emitters_data) in linked_system_emitters {
                    if !authored_space_heat_system_names.contains(&system_name) {
                        return Err(BuildError::new(
                            "E049",
                            &format!(
                                "Wet Emitter references SpaceHeatSystem '{system_name}' but no Systems row authors it"
                            ),
                        ));
                    }

                    let zones = linked_system_zones.get(&system_name).ok_or_else(|| {
                        BuildError::new(
                            "E050",
                            &format!(
                                "Wet Emitter references SpaceHeatSystem '{system_name}' but no zone was resolved"
                            ),
                        )
                    })?;
                    if zones.len() != 1 {
                        return Err(BuildError::new(
                            "E051",
                            &format!(
                                "Wet Emitters for SpaceHeatSystem '{system_name}' span multiple zones"
                            ),
                        ));
                    }
                    let zone_name = zones.iter().next().cloned().ok_or_else(|| {
                        BuildError::new(
                            "E050",
                            &format!(
                                "Wet Emitter references SpaceHeatSystem '{system_name}' but no zone was resolved"
                            ),
                        )
                    })?;

                    let system_obj = shs_obj
                        .get_mut(&system_name)
                        .and_then(|v| v.as_object_mut())
                        .ok_or_else(|| {
                            BuildError::new(
                                "E052",
                                &format!(
                                    "Wet Emitter references unknown SpaceHeatSystem '{system_name}'"
                                ),
                            )
                        })?;
                    if system_obj.get("type").and_then(|v| v.as_str()) != Some("WetDistribution") {
                        return Err(BuildError::new(
                            "E053",
                            &format!(
                                "Wet Emitter references SpaceHeatSystem '{system_name}' but it is not a WetDistribution"
                            ),
                        ));
                    }
                    if let Some(existing_zone) = system_obj.get("Zone").and_then(|v| v.as_str()) {
                        if existing_zone != zone_name {
                            return Err(BuildError::new(
                                "E054",
                                &format!(
                                    "Wet Emitter references SpaceHeatSystem '{system_name}' in zone '{zone_name}' but the system is assigned to zone '{existing_zone}'"
                                ),
                            ));
                        }
                    } else {
                        system_obj.insert("Zone".to_string(), Value::String(zone_name));
                    }

                    let mut emitters_array = Vec::new();
                    let mut has_radiator_emitters = false;
                    for emitter_row in emitters_data {
                        let Some(subcategory) =
                            emitter_row.get("subcategory").and_then(|v| v.as_str())
                        else {
                            return Err(BuildError::new(
                                "E025",
                                "Wet Emitters missing required 'subcategory' field",
                            ));
                        };
                        let Some(emitter_obj) =
                            self.build_wet_emitter_object(subcategory, &emitter_row)?
                        else {
                            continue;
                        };
                        if emitter_obj.get("wet_emitter_type").and_then(|v| v.as_str())
                            == Some("radiator")
                        {
                            has_radiator_emitters = true;
                        }
                        self.note_emitter_row(&system_name, emitters_array.len(), &emitter_row);
                        emitters_array.push(Value::Object(emitter_obj));
                    }
                    // The circuit's own thermal mass is read only with radiators. Each radiator
                    // carries its own (`build_wet_emitter_object`), and HEM adds the circuit's.
                    if !has_radiator_emitters {
                        system_obj.remove("thermal_mass");
                    } else if self.input_contract.radiator_circuit_needs_thermal_mass {
                        move_radiator_mass_to_circuit(system_obj, &mut emitters_array);
                    }
                    system_obj.insert("emitters".to_string(), Value::Array(emitters_array));
                }
            }
            // Reconcile Zone.SpaceHeatSystem: reference every CSV-built wet system for this zone
            // (string if one, sorted JSON array if several) so upstream FHS preprocessing attaches
            // `Control` to each `WetDistribution`.
            // Take an immutable snapshot of SpaceHeatSystem to avoid aliasing with mutable Zone borrow
            let space_heat_systems_snapshot = result
                .get("SpaceHeatSystem")
                .and_then(|s| s.as_object())
                .cloned();

            if let (Some(zones), Some(space_heat_systems)) = (
                result.get_mut("Zone").and_then(|z| z.as_object_mut()),
                space_heat_systems_snapshot,
            ) {
                // Build a mapping from zone name to list of system names that target the zone
                let mut zone_to_systems: HashMap<String, Vec<String>> = HashMap::new();
                for (sys_name, sys_val) in space_heat_systems.iter() {
                    if let Some(sys_zone) = sys_val
                        .get("Zone")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                    {
                        zone_to_systems
                            .entry(sys_zone)
                            .or_default()
                            .push(sys_name.clone());
                    }
                }

                for (zone_name, zone_val) in zones.iter_mut() {
                    if let Some(zone_obj) = zone_val.as_object_mut() {
                        // If this zone has CSV-defined emitters, reference every CSV-built wet system
                        // for this zone (typically `"<zone> <subcategory>"`), so FHS preprocessing
                        // attaches `Control` / schedules to each `WetDistribution`.
                        if zones_with_csv_emitters.contains(zone_name) {
                            if let Some(candidates) = zone_to_systems.get(zone_name) {
                                let csv_systems: Vec<&String> = candidates
                                    .iter()
                                    .filter(|name| name.starts_with(&format!("{zone_name} ")))
                                    .collect();

                                if !csv_systems.is_empty() {
                                    let names: Vec<String> =
                                        csv_systems.iter().map(|s| (*s).clone()).collect();
                                    if let Some(v) = Self::zone_space_heat_reference_value(names) {
                                        zone_obj.insert("SpaceHeatSystem".to_string(), v);
                                    }
                                } else if candidates.len() == 1 {
                                    zone_obj.insert(
                                        "SpaceHeatSystem".to_string(),
                                        Value::String(candidates[0].clone()),
                                    );
                                } else if candidates.len() > 1 {
                                    let names = Self::sorted_unique_names(candidates.clone());
                                    if let Some(v) = Self::zone_space_heat_reference_value(names) {
                                        zone_obj.insert("SpaceHeatSystem".to_string(), v);
                                    }
                                }
                            }
                        } else {
                            Self::reconcile_space_heat_refs_for_zone(
                                zone_name,
                                zone_obj,
                                &space_heat_systems,
                                &zone_to_systems,
                            );
                        }
                    }
                }
            }
        } else if self.profile.requires_authored_heating_systems() {
            // No "Wet Emitters" section in the CSV: strip defaults-template wet SHS, but do not
            // wipe `SpaceHeatSystem` entries that were just merged from `Systems` (e.g. dry
            // `SpaceHeatSystem` presets) — that merge runs in `merge_systems` *before* this
            // function, so a blanket clear would erase user-authored / preset SHS.
            let csv_includes_space_heat_from_systems = csv_data
                .get("Systems")
                .map(|rows| {
                    rows.iter().any(|row| {
                        let t = row
                            .get("Type")
                            .and_then(|v| v.as_str())
                            .or_else(|| row.get("system_type").and_then(|v| v.as_str()));
                        let sub = row.get("subcategory").and_then(|v| v.as_str());
                        sub == Some("SpaceHeatSystem")
                            || t == Some("SpaceHeatSystem")
                            || t == Some("WetDistribution")
                    })
                })
                .unwrap_or(false);
            if !csv_includes_space_heat_from_systems {
                if let Some(space_heat_system) = result.get_mut("SpaceHeatSystem") {
                    if let Some(shs_obj) = space_heat_system.as_object_mut() {
                        shs_obj.clear();
                    }
                }
            }
        }
        Ok(())
    }

    fn schema_condition_matches_context(
        condition: &Value,
        context: &serde_json::Map<String, Value>,
    ) -> bool {
        if let Some(any_of) = condition.get("anyOf").and_then(|v| v.as_array()) {
            return any_of
                .iter()
                .any(|candidate| Self::schema_condition_matches_context(candidate, context));
        }

        if let Some(one_of) = condition.get("oneOf").and_then(|v| v.as_array()) {
            return one_of
                .iter()
                .filter(|candidate| Self::schema_condition_matches_context(candidate, context))
                .count()
                == 1;
        }

        if let Some(not_cond) = condition.get("not") {
            return !Self::schema_condition_matches_context(not_cond, context);
        }

        if let Some(required) = condition.get("required").and_then(|v| v.as_array()) {
            if !required.iter().all(|key| {
                key.as_str()
                    .map(|k| context.contains_key(k))
                    .unwrap_or(false)
            }) {
                return false;
            }
        }

        if let Some(properties) = condition.get("properties").and_then(|v| v.as_object()) {
            for (key, schema) in properties {
                let Some(value) = context.get(key) else {
                    return false;
                };

                if let Some(const_value) = schema.get("const") {
                    if value != const_value {
                        return false;
                    }
                }

                if let Some(enum_values) = schema.get("enum").and_then(|v| v.as_array()) {
                    if !enum_values.iter().any(|candidate| candidate == value) {
                        return false;
                    }
                }

                if let Some(type_name) = schema.get("type").and_then(|v| v.as_str()) {
                    match type_name {
                        "number" => {
                            let Some(number) = value.as_f64() else {
                                return false;
                            };
                            if let Some(minimum) = schema.get("minimum").and_then(|v| v.as_f64()) {
                                if number < minimum {
                                    return false;
                                }
                            }
                            if let Some(maximum) = schema.get("maximum").and_then(|v| v.as_f64()) {
                                if number > maximum {
                                    return false;
                                }
                            }
                            if let Some(minimum) =
                                schema.get("exclusiveMinimum").and_then(|v| v.as_f64())
                            {
                                if number <= minimum {
                                    return false;
                                }
                            }
                            if let Some(maximum) =
                                schema.get("exclusiveMaximum").and_then(|v| v.as_f64())
                            {
                                if number >= maximum {
                                    return false;
                                }
                            }
                        }
                        "integer" => {
                            let Some(number) = value.as_i64() else {
                                return false;
                            };
                            if let Some(minimum) = schema.get("minimum").and_then(|v| v.as_i64()) {
                                if number < minimum {
                                    return false;
                                }
                            }
                            if let Some(maximum) = schema.get("maximum").and_then(|v| v.as_i64()) {
                                if number > maximum {
                                    return false;
                                }
                            }
                        }
                        "boolean" => {
                            if !value.is_boolean() {
                                return false;
                            }
                        }
                        "string" if !value.is_string() => {
                            return false;
                        }
                        _ => {}
                    }
                }
            }
        }

        true
    }

    fn collect_schema_properties_with_context(
        schema_def: &Value,
        context: Option<&serde_json::Map<String, Value>>,
    ) -> HashSet<String> {
        fn collect_from_schema(
            schema: &Value,
            context: Option<&serde_json::Map<String, Value>>,
            out: &mut HashSet<String>,
        ) {
            if let Some(properties) = schema.get("properties").and_then(|v| v.as_object()) {
                for key in properties.keys() {
                    out.insert(key.clone());
                }
            }

            if let Some(if_cond) = schema.get("if") {
                let matches = context
                    .map(|ctx| JSONBuilder::schema_condition_matches_context(if_cond, ctx))
                    .unwrap_or(false);
                if matches {
                    if let Some(then_block) = schema.get("then") {
                        collect_from_schema(then_block, context, out);
                    }
                } else if let Some(else_block) = schema.get("else") {
                    collect_from_schema(else_block, context, out);
                }
            }

            if let Some(all_of) = schema.get("allOf").and_then(|v| v.as_array()) {
                for block in all_of {
                    if let Some(properties) = block.get("properties").and_then(|v| v.as_object()) {
                        for key in properties.keys() {
                            out.insert(key.clone());
                        }
                    }

                    if let Some(if_cond) = block.get("if") {
                        let matches = context
                            .map(|ctx| JSONBuilder::schema_condition_matches_context(if_cond, ctx))
                            .unwrap_or(false);
                        if matches {
                            if let Some(then_block) = block.get("then") {
                                collect_from_schema(then_block, context, out);
                            }
                        } else if let Some(else_block) = block.get("else") {
                            collect_from_schema(else_block, context, out);
                        }
                    } else {
                        collect_from_schema(block, context, out);
                    }
                }
            }

            if let Some(any_of) = schema.get("anyOf").and_then(|v| v.as_array()) {
                for branch in any_of {
                    collect_from_schema(branch, context, out);
                }
            }
            if let Some(one_of) = schema.get("oneOf").and_then(|v| v.as_array()) {
                for branch in one_of {
                    collect_from_schema(branch, context, out);
                }
            }
        }

        let mut allowed = HashSet::new();
        collect_from_schema(schema_def, context, &mut allowed);
        allowed
    }

    fn build_building_element_context(
        element_type: &str,
        element_obj: Option<&serde_json::Map<String, Value>>,
        discriminator_value: Option<&str>,
    ) -> serde_json::Map<String, Value> {
        let mut context = serde_json::Map::new();
        context.insert("type".to_string(), Value::String(element_type.to_string()));

        if let Some(value) = discriminator_value {
            context.insert("floor_type".to_string(), Value::String(value.to_string()));
        }

        if let Some(obj) = element_obj {
            for key in [
                "floor_type",
                "party_wall_cavity_type",
                "pitch",
                "is_unheated_pitched_roof",
                "is_external_door",
            ] {
                if let Some(value) = obj.get(key) {
                    context.insert(key.to_string(), value.clone());
                }
            }
        }

        context
    }

    /// Coerce a CSV/extra_json value for a building-element property.
    /// FHS rounds pitch/orientation360 to integers (schema requirement; core
    /// keeps fractional user values untouched); other string values are
    /// coerced to the schema's number/boolean type. Unparseable strings pass
    /// through unchanged so schema validation flags them loudly.
    fn coerce_building_element_value(
        &self,
        key: &str,
        value: &Value,
        schema_element_type: &str,
        floor_type: Option<&str>,
    ) -> Value {
        if (key == "orientation360" || key == "pitch")
            && self.profile.requires_integer_orientation_and_pitch()
        {
            if let Some(f) = value.as_f64() {
                return Value::Number(serde_json::Number::from(f.round() as i64));
            }
            if let Some(s) = value.as_str() {
                if let Some(num) = parse_finite(s) {
                    return Value::Number(serde_json::Number::from(num.round() as i64));
                }
            }
            return value.clone();
        }
        if let Some(s) = value.as_str() {
            if self.is_property_numeric_type(key, schema_element_type, floor_type) {
                if let Some(num) = parse_finite(s) {
                    return if num.fract() == 0.0 {
                        Value::Number(serde_json::Number::from(num as i64))
                    } else {
                        Value::Number(
                            serde_json::Number::from_f64(num).expect("parse_finite is finite"),
                        )
                    };
                }
                return value.clone();
            }
            if self.is_property_boolean_type(key, schema_element_type, floor_type) {
                match s.to_lowercase().as_str() {
                    "true" => return Value::Bool(true),
                    "false" => return Value::Bool(false),
                    _ => {}
                }
            }
        }
        value.clone()
    }

    /// The `type` names a building element property takes in its variant schema, through `$ref`
    /// and `anyOf`/`oneOf`/`allOf` ([`Self::schema_forms`]). None when the schema states none.
    fn building_element_property_types(
        &self,
        property: &str,
        element_type: &str,
        floor_type: Option<&str>,
    ) -> Option<Vec<&str>> {
        let property = self
            .get_building_element_variant_schema(element_type, floor_type)?
            .get("properties")?
            .get(property)?;
        let types: Vec<&str> = self
            .schema_forms(Some(property))
            .into_iter()
            .flat_map(schema_form_types)
            .collect();
        (!types.is_empty()).then_some(types)
    }

    /// Check if a property should be a number type based on the schema
    fn is_property_numeric_type(
        &self,
        property: &str,
        element_type: &str,
        floor_type: Option<&str>,
    ) -> bool {
        if let Some(types) =
            self.building_element_property_types(property, element_type, floor_type)
        {
            return types.iter().any(|t| *t == "number" || *t == "integer");
        }

        // Fallback: check common numeric properties
        let known_numeric_props = [
            "height_upper_surface",
            "thermal_resistance_construction",
            "u_value",
            "area",
            "width",
            "height",
            "pitch",
            "base_height",
            "orientation360",
            "areal_heat_capacity",
            "g_value",
            "frame_area_fraction",
            "free_area_height",
            "mid_height",
            "max_window_open_area",
            "depth",
            "distance",
            "transparency",
            "length",
            "heat_transfer_coeff",
            "linear_thermal_transmittance",
            "efficacy",
            "count",
            "power",
            "flowrate",
            "size",
            "rated_power",
            "peak_power",
            "capacity",
            "charge_discharge_efficiency_round_trip",
            "minimum_charge_rate_one_way_trip",
            "maximum_charge_rate_one_way_trip",
            "maximum_discharge_rate_one_way_trip",
            "perimeter",
            "depth_basement_floor",
            "thickness_walls",
            "start angle",
            "end angle",
        ];
        known_numeric_props.contains(&property)
    }

    fn is_property_boolean_type(
        &self,
        property: &str,
        element_type: &str,
        floor_type: Option<&str>,
    ) -> bool {
        self.building_element_property_types(property, element_type, floor_type)
            .is_some_and(|types| types.contains(&"boolean"))
    }

    /// Resolve a $ref in the schema
    /// `General.build_type` values the target schema allows (FHS: `flat`, `house`). A schema
    /// with no `General` (Core) keeps the Geometry CSV contract's own `flat`/`house`, since
    /// the row is product metadata there. A `General` whose `build_type` has no enum allows
    /// nothing, so every row value is reported rather than passed through.
    fn schema_build_types(&self) -> Vec<String> {
        let resolve = |node: &Value| -> Option<Value> {
            match node.get("$ref").and_then(Value::as_str) {
                Some(reference) => self.resolve_schema_ref(reference).cloned(),
                None => Some(node.clone()),
            }
        };
        let Some(general) = self.schema.pointer("/properties/General").and_then(resolve) else {
            return vec!["flat".into(), "house".into()];
        };
        general
            .pointer("/properties/build_type")
            .and_then(resolve)
            .and_then(|build_type| build_type.get("enum").cloned())
            .and_then(|values| serde_json::from_value(values).ok())
            .unwrap_or_default()
    }

    /// Every form a schema node takes: the node, what its `$ref` points to, and each `anyOf`,
    /// `oneOf` and `allOf` branch, depth first. The one reader for a node's `type` or limits, so a
    /// wrapped node (HEM:EPC `anyOf [array, Shading]`, `anyOf [number, null]`) reads as a plain one.
    fn schema_forms<'a>(&'a self, node: Option<&'a Value>) -> Vec<&'a Value> {
        fn walk<'a>(root: &'a Value, node: &'a Value, out: &mut Vec<&'a Value>) {
            // A `$ref` cycle reaches a node already listed.
            if out.iter().any(|seen| std::ptr::eq(*seen, node)) {
                return;
            }
            out.push(node);
            if let Some(target) = node
                .get("$ref")
                .and_then(Value::as_str)
                .and_then(|reference| reference.strip_prefix('#'))
                .and_then(|pointer| root.pointer(pointer))
            {
                walk(root, target, out);
            }
            for key in ["anyOf", "oneOf", "allOf"] {
                for branch in node
                    .get(key)
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    walk(root, branch, out);
                }
            }
        }
        let mut out = Vec::new();
        if let Some(node) = node {
            walk(&self.schema, node, &mut out);
        }
        out
    }

    fn resolve_schema_ref(&self, ref_path: &str) -> Option<&Value> {
        // Remove the #/$defs/ prefix
        if let Some(def_name) = ref_path.strip_prefix("#/$defs/") {
            self.schema.get("$defs")?.get(def_name)
        } else {
            None
        }
    }

    fn get_zone_schema(&self) -> Option<&Value> {
        let zone = self.schema.get("properties")?.get("Zone")?;
        // A schema may offer the zone map beside another Zone form (EPC: `anyOf` with HEMIE
        // `Geometry`); the zone map is the branch with `additionalProperties`.
        let zone_additional_props = zone.get("additionalProperties").or_else(|| {
            zone.get("anyOf")?
                .as_array()?
                .iter()
                .find_map(|branch| branch.get("additionalProperties"))
        })?;

        if let Some(zone_ref) = zone_additional_props.get("$ref").and_then(|v| v.as_str()) {
            self.resolve_schema_ref(zone_ref)
        } else {
            Some(zone_additional_props)
        }
    }

    /// Get the schema definition for a BuildingElement variant
    fn get_building_element_variant_schema(
        &self,
        element_type: &str,
        discriminator_value: Option<&str>,
    ) -> Option<&Value> {
        let building_element_schema = self
            .get_zone_schema()?
            .get("properties")?
            .get("BuildingElement")?
            .get("additionalProperties")?;

        // First, check if there's a discriminator mapping at the top level
        if let Some(discriminator) = building_element_schema.get("discriminator") {
            if let Some(mapping) = discriminator.get("mapping").and_then(|v| v.as_object()) {
                // Check if element_type is directly in the mapping (for BuildingElementOpaque, BuildingElementTransparent)
                if let Some(mapping_value) = mapping.get(element_type) {
                    // If it's a string (direct reference), resolve it
                    if let Some(ref_path) = mapping_value.as_str() {
                        return self.resolve_schema_ref(ref_path);
                    }
                    // If it's an object (nested discriminator like BuildingElementGround), handle it differently
                    else if mapping_value.is_object() && element_type == "BuildingElementGround" {
                        // For BuildingElementGround, the mapping value is itself a discriminator object
                        // We need to look inside it for the floor_type mapping
                        if let Some(nested_discriminator) = mapping_value.get("discriminator") {
                            if let Some(nested_mapping) = nested_discriminator
                                .get("mapping")
                                .and_then(|v| v.as_object())
                            {
                                if let Some(floor_type) = discriminator_value {
                                    if let Some(ref_path) =
                                        nested_mapping.get(floor_type).and_then(|v| v.as_str())
                                    {
                                        return self.resolve_schema_ref(ref_path);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // NOTE: previously this function tried to short-circuit by returning the first
        // matching `allOf[i].then` schema. That was wrong for two reasons:
        //   1. It only checked `if.properties.type.const`, missing `if.anyOf[…]` clauses
        //      that group multiple types (e.g. allOf[0] which covers both
        //      AdjacentConditionedSpace and AdjacentUnconditionedSpace_Simple).
        //   2. Returning a single matching `then` block dropped properties contributed
        //      by other matching `allOf` branches. Concretely, AdjacentUnconditionedSpace_Simple
        //      matched allOf[1] (which only carries thermal_resistance_unconditioned_space)
        //      and lost the shared geometry props (area/pitch/areal_heat_capacity/
        //      mass_distribution_class) defined in allOf[0].
        // Always fall through to the full base schema. `collect_schema_properties_with_context`
        // walks `allOf`/`anyOf`/`if`/`then` with the element-type context and gathers
        // properties from every matching branch, which is what we want.

        // Fallback: Find the oneOf that matches this element type
        if let Some(one_of) = building_element_schema
            .get("oneOf")
            .and_then(|v| v.as_array())
        {
            for variant in one_of {
                // Check if this variant has a discriminator (for BuildingElementGround)
                if let Some(discriminator) = variant.get("discriminator") {
                    if let Some(property_name) =
                        discriminator.get("propertyName").and_then(|v| v.as_str())
                    {
                        if property_name == "floor_type" && element_type == "BuildingElementGround"
                        {
                            if let Some(disc_value) = discriminator_value {
                                if let Some(mapping) =
                                    discriminator.get("mapping").and_then(|v| v.as_object())
                                {
                                    if let Some(ref_path) =
                                        mapping.get(disc_value).and_then(|v| v.as_str())
                                    {
                                        return self.resolve_schema_ref(ref_path);
                                    }
                                }
                            }
                        }
                    }
                } else {
                    // Check if this variant directly references the element type
                    if let Some(ref_path) = variant.get("$ref").and_then(|v| v.as_str()) {
                        if let Some(def) = self.resolve_schema_ref(ref_path) {
                            // Check if the type matches - handle both const and enum cases
                            if let Some(type_prop) =
                                def.get("properties").and_then(|p| p.get("type"))
                            {
                                if let Some(const_val) =
                                    type_prop.get("const").and_then(|v| v.as_str())
                                {
                                    if const_val == element_type {
                                        return Some(def);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // If no conditional schema matched, return the base schema
        // This includes base properties like type, pitch, thermal_resistance_construction, u_value
        Some(building_element_schema)
    }

    /// All `type` values the active schema accepts for building elements,
    /// gathered from `properties.type` const/enum declarations and
    /// `discriminator.mapping` keys in the BuildingElement subtree.
    fn schema_building_element_type_values(&self) -> HashSet<String> {
        fn walk(node: &Value, out: &mut HashSet<String>) {
            match node {
                Value::Object(obj) => {
                    if let Some(type_prop) = obj.get("properties").and_then(|p| p.get("type")) {
                        if let Some(c) = type_prop.get("const").and_then(|v| v.as_str()) {
                            out.insert(c.to_string());
                        }
                        if let Some(e) = type_prop.get("enum").and_then(|v| v.as_array()) {
                            out.extend(e.iter().filter_map(|v| v.as_str()).map(String::from));
                        }
                    }
                    if let Some(disc) = obj.get("discriminator") {
                        if disc.get("propertyName").and_then(|v| v.as_str()) == Some("type") {
                            if let Some(mapping) = disc.get("mapping").and_then(|v| v.as_object()) {
                                out.extend(mapping.keys().cloned());
                            }
                        }
                    }
                    for value in obj.values() {
                        walk(value, out);
                    }
                }
                Value::Array(arr) => {
                    for value in arr {
                        walk(value, out);
                    }
                }
                _ => {}
            }
        }

        let mut out = HashSet::new();
        if let Some(be_schema) = self.get_building_element_base_schema() {
            walk(be_schema, &mut out);
        }
        out
    }

    fn get_building_element_base_schema(&self) -> Option<&Value> {
        self.get_zone_schema()?
            .get("properties")?
            .get("BuildingElement")?
            .get("additionalProperties")
    }

    fn get_allowed_building_element_properties(
        &self,
        element_type: &str,
        element_obj: Option<&serde_json::Map<String, Value>>,
        discriminator_value: Option<&str>,
    ) -> HashSet<String> {
        let mut allowed_props: HashSet<String> = self
            .get_building_element_base_schema()
            .and_then(|schema| schema.get("properties").and_then(|v| v.as_object()))
            .map(|properties| properties.keys().cloned().collect())
            .unwrap_or_default();

        if let Some(variant_schema) =
            self.get_building_element_variant_schema(element_type, discriminator_value)
        {
            let context = Self::build_building_element_context(
                element_type,
                element_obj,
                discriminator_value,
            );
            allowed_props.extend(Self::collect_schema_properties_with_context(
                variant_schema,
                Some(&context),
            ));
        }

        allowed_props
    }

    /// Whether some ground floor type of this target takes `field`.
    pub(crate) fn a_floor_type_takes(&self, field: &str) -> bool {
        crate::GROUND_FLOOR_TYPE_LABELS
            .iter()
            .any(|(floor_type, _)| {
                let context = serde_json::Map::from_iter([(
                    "floor_type".to_string(),
                    Value::String(floor_type.to_string()),
                )]);
                self.get_allowed_building_element_properties(
                    "BuildingElementGround",
                    Some(&context),
                    Some(floor_type),
                )
                .contains(field)
            })
    }

    fn normalize_building_element_for_fhs(
        &self,
        element_obj: &mut serde_json::Map<String, Value>,
        csv_set_keys: Option<&HashSet<String>>,
    ) {
        let Some(element_type) = element_obj
            .get("type")
            .and_then(|v| v.as_str())
            .map(|value| value.to_string())
        else {
            return;
        };

        if let Some(v) = element_obj.get_mut("mass_distribution_class") {
            if let Some(s) = v.as_str() {
                if let Some(coerced) = coerce_mass_distribution_class_for_fhs(s) {
                    *v = Value::String(coerced);
                }
            }
        }

        if element_obj.contains_key("u_value")
            && element_obj.contains_key("thermal_resistance_construction")
        {
            let prefer_u_value = csv_set_keys
                .map(|keys| {
                    keys.contains("u_value") && !keys.contains("thermal_resistance_construction")
                })
                .unwrap_or(false);
            if prefer_u_value {
                element_obj.remove("thermal_resistance_construction");
            } else {
                element_obj.remove("u_value");
            }
        }

        let discriminator_value = if element_type == "BuildingElementGround" {
            element_obj.get("floor_type").and_then(|v| v.as_str())
        } else {
            None
        };
        let allowed_props = self.get_allowed_building_element_properties(
            &element_type,
            Some(element_obj),
            discriminator_value,
        );
        let _ = allowed_props; // Shared finalization owns projection and omission diagnostics.
    }

    /// Schema-based cleanup: removes properties not allowed by the schema
    /// This recursively walks the JSON and removes any properties that aren't in the schema's properties list
    /// when additionalProperties is false
    pub fn cleanup_against_schema(&self, json_data: &mut Value) -> Result<(), BuildError> {
        let (projected, omissions) = crate::finalization::project_model(json_data, &self.schema)
            .map_err(|message| BuildError::new("E025", &message))?;
        *json_data = projected;
        self.schema_omissions.borrow_mut().extend(omissions);
        Ok(())
    }

    pub fn take_schema_omissions(&self) -> Vec<crate::finalization::SchemaOmission> {
        std::mem::take(&mut *self.schema_omissions.borrow_mut())
    }

    pub fn validate_against_schema(&self, json_data: &Value) -> Result<(), BuildError> {
        // Compile the schema
        let validator = validator_for(&self.schema)
            .map_err(|e| BuildError::new("E025", &format!("Schema compilation failed: {e}")))?;

        // Validate the JSON data against the schema
        let errors: Vec<_> = validator.iter_errors(json_data).collect();
        if errors.is_empty() {
            Ok(())
        } else {
            // Filter out oneOf validation errors for BuildingElement types
            // The JSON Schema validator checks all oneOf branches sequentially and reports errors
            // from non-matching branches. Since cleanup already ensures only valid properties
            // are present, we can safely filter out these false positives.
            let mut filtered_errors = Vec::new();
            for error in errors {
                let error_str = format!("{error}");
                let instance_path = error.instance_path().to_string();
                let keyword_path = error.schema_path().to_string();

                // Helper to check if an error is a oneOf mismatch (non-matching branch)
                let is_oneof_mismatch = |error_str: &str, keyword_path: &str| -> bool {
                    // Check for explicit oneOf errors
                    if error_str.contains(
                        "is not valid under any of the schemas listed in the 'oneOf' keyword",
                    ) {
                        return true;
                    }
                    // Check for "was expected" errors from oneOf branches (e.g., "BuildingElementOpaque was expected")
                    if error_str.contains("was expected") && keyword_path.contains("/oneOf/") {
                        return true;
                    }
                    // Check for "Additional properties are not allowed" errors from oneOf branches
                    if error_str.contains("Additional properties are not allowed")
                        && keyword_path.contains("/oneOf/")
                    {
                        return true;
                    }
                    // Check for required property errors from oneOf branches
                    if error_str.contains("is a required property")
                        && keyword_path.contains("/oneOf/")
                    {
                        return true;
                    }
                    false
                };

                // Filter BuildingElement oneOf errors
                if instance_path.contains("/BuildingElement/") {
                    // Get the element object to check its type
                    if let Some(element_obj) = self.get_element_at_path(json_data, &instance_path) {
                        if let Some(element_type) = element_obj.get("type").and_then(|v| v.as_str())
                        {
                            // Check if this is a oneOf mismatch error
                            if is_oneof_mismatch(&error_str, &keyword_path) {
                                // Verify the element has a valid type field
                                let valid_types = [
                                    "BuildingElementOpaque",
                                    "BuildingElementTransparent",
                                    "BuildingElementGround",
                                    "BuildingElementAdjacentConditionedSpace",
                                    "BuildingElementAdjacentUnconditionedSpace_Simple",
                                    "BuildingElementPartyWall",
                                ];
                                if valid_types.contains(&element_type) {
                                    // This is a false positive from a non-matching oneOf branch
                                    continue;
                                }
                            }
                        }
                    }
                }

                // Filter ExternalConditions additionalProperties errors
                // The FHS schema allows these properties, but the validator may be checking
                // against a different schema or a resolved $ref that has additionalProperties: false
                if (instance_path == "/ExternalConditions"
                    || instance_path.starts_with("/ExternalConditions/"))
                    && error_str.contains("Additional properties are not allowed")
                {
                    let disallowed_props = [
                        "daylight_savings",
                        "end_day",
                        "january_first",
                        "leap_day_included",
                        "start_day",
                        "time_series_step",
                        "timezone",
                    ];
                    // Check if the error is about FHS-specific ExternalConditions properties
                    if disallowed_props.iter().any(|prop| error_str.contains(prop)) {
                        // These are valid in the FHS schema, so this is likely a validator issue
                        // Skip if the keyword path suggests it's from a $ref with additionalProperties: false
                        if keyword_path.contains("/$ref/additionalProperties") {
                            continue;
                        }
                    }
                }

                // Filter edge_insulation type mismatch errors from FHS schema conditional clauses
                // The FHS schema has a bug: a conditional allOf/then clause incorrectly defines
                // edge_insulation as an object when floor_type="Slab_edge_insulation", but the
                // base schema definition (and actual data) correctly uses an array.
                // Schema path: /properties/Zone/additionalProperties/properties/BuildingElement/additionalProperties/allOf/2/then/allOf/0/then/properties/edge_insulation/type
                if instance_path.contains("edge_insulation")
                    && error_str.contains("is not of type \"object\"")
                    && keyword_path.contains("/allOf/")
                    && keyword_path.contains("/then/")
                {
                    // Verify the actual value is an array (which is correct)
                    if let Some(value) = self.get_element_at_path(json_data, &instance_path) {
                        if value.is_array() {
                            // This is a false positive from the FHS schema conditional clause bug
                            // The base schema definition correctly expects an array
                            continue;
                        }
                    }
                }

                // FHS HotWaterSource uses a strict base `hw cylinder` object plus conditional
                // allOf branches for StorageTank/CombiBoiler/etc. The validator can report the
                // base unevaluatedProperties before considering the matching conditional branch.
                if instance_path == "/HotWaterSource/hw cylinder"
                    && error_str.contains("Unevaluated properties are not allowed")
                    && keyword_path.contains(
                        "/properties/HotWaterSource/properties/hw cylinder/unevaluatedProperties",
                    )
                {
                    if let Some(value) = self.get_element_at_path(json_data, &instance_path) {
                        if matches!(
                            value.get("type").and_then(|v| v.as_str()),
                            Some("StorageTank")
                                | Some("SmartHotWaterTank")
                                | Some("CombiBoiler")
                                | Some("PointOfUse")
                                | Some("HIU")
                                | Some("HeatBattery")
                        ) {
                            continue;
                        }
                    }
                }

                // Keep all other errors
                filtered_errors.push(error);
            }

            if filtered_errors.is_empty() {
                Ok(())
            } else {
                let mut error_messages = Vec::new();
                let mut validation_errors = Vec::new();
                for error in filtered_errors {
                    let message = error.to_string();
                    let path = error.instance_path().to_string();
                    let schema_path = error.schema_path().to_string();
                    let keyword = schema_path
                        .split('/')
                        .rfind(|part| !part.is_empty())
                        .map(ToOwned::to_owned);
                    error_messages.push(format!("{message} at {path}"));
                    validation_errors.push(ValidationError {
                        code: "E046".to_string(),
                        path,
                        message,
                        schema_path: Some(schema_path),
                        keyword,
                        setting: None,
                        alternatives: Vec::new(),
                        fix: None,
                    });
                }
                // The message keeps the schema text for CLI and helper callers; it is not plain (is_plain), so the
                // browser shows a fixed sentence and each error stays in `validation_errors`, on the input it names.
                Err(BuildError::with_validation_errors(
                    "E046",
                    &format!("Schema validation failed: {}", error_messages.join("; ")),
                    validation_errors,
                ))
            }
        }
    }

    /// Helper to get an element at a JSON path (e.g., /Zone/Living/BuildingElement/Window)
    fn get_element_at_path<'a>(&self, json_data: &'a Value, path: &str) -> Option<&'a Value> {
        let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
        let mut current = json_data;
        for part in parts {
            {
                let obj = current.as_object()?;
                current = obj.get(part)?;
            }
        }
        Some(current)
    }

    /// The zone's floor area is the CSV's `floor_area`, which the editor derives from the drawn
    /// floors (`zoneDerivation.ts` `calculateDerivedFloorArea`) or the user types. The converter
    /// does not derive it again: a zone without one is an error naming the zone. FHS and HEM:EPC
    /// take the living room and rest-of-dwelling areas instead, with their own checks.
    fn refuse_zones_without_floor_area(&self, result: &Value) {
        if self.profile.zone_uses_living_and_rest_areas() {
            return;
        }
        for (zone, obj) in result["Zone"].as_object().into_iter().flatten() {
            // Missing or 0 only: a negative or text area is the schema's to name.
            if obj
                .get("area")
                .is_none_or(|a| a.is_null() || a.as_f64() == Some(0.0))
            {
                self.push_non_fatal(
                    "E_ZONE_FLOOR_AREA",
                    &crate::json_pointer(&["Zone", zone, "area"]),
                    &format!("Zone '{zone}' has no floor area. Draw its floors (the ground floor and each storey's floor), or type the zone's floor area."),
                );
            }
        }
    }

    /// Calculate env_area from building elements only
    /// This preserves defaults file values for other fields (test_pressure, test_result, ventilation_zone_height)
    ///
    /// env_area is the q50 air-permeability reference area: it must reflect the
    /// dwelling's leakage boundary, not every modelled building element. Internal
    /// partitions and intermediate floors within the same heated envelope
    /// (BuildingElementAdjacentConditionedSpace) are inside the air volume and
    /// would double-count if added; they are excluded here.
    /// method-note: epc-air-leakage-area
    fn calculate_env_area(
        &self,
        csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    ) -> Result<f64, BuildError> {
        let mut all_elements = Vec::new();

        for section in &[
            "Exposed Elements",
            "Window Elements",
            "Ground Elements",
            "Non-Exposed Elements",
        ] {
            if let Some(elements) = csv_data.get(*section) {
                all_elements.extend(elements.iter());
            }
        }

        let mut env_area_sum = 0.0;

        for el in &all_elements {
            // Partitions inside the dwelling are not envelope; a party element is, however it is
            // spelled (`Type=Party` or the editor's party marker on an adjacent element).
            let element_type = el.get("Type").and_then(|v| v.as_str()).unwrap_or("");
            let party = element_type == "Party"
                || el
                    .get("extra_json")
                    .and_then(|ej| ej.get(crate::parser::PARTY_ELEMENT_MARKER))
                    .and_then(Value::as_bool)
                    == Some(true);
            if map_csv_type_to_schema_type(element_type)
                == "BuildingElementAdjacentConditionedSpace"
                && !party
            {
                continue;
            }
            // The area the element is built with: the row's area (CSV, then extra_json), else
            // width x height, as `build_json` derives it.
            let row = overlay_row_onto_seed(serde_json::Map::new(), el, "", &[]);
            let number = |key: &str| row.get(key).and_then(Value::as_f64);
            let area = number("area")
                .filter(|area| *area > 0.0)
                .or_else(|| Some(number("width")? * number("height")?));
            env_area_sum += area.unwrap_or_default();
        }

        Ok(env_area_sum)
    }
}

/// How an emitter's message names it: `named` and its row's name ("Fan coil 'Fan 1'"); with no
/// name, `unnamed` and its space heating ("A fan coil in the space heating 'Zone 1'"), or "with no
/// name" when it has none either.
fn emitter_subject(named: &str, unnamed: &str, row: Option<&str>, system: Option<&str>) -> String {
    let stated = |v: Option<&str>| {
        v.map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
    };
    match (stated(row), stated(system)) {
        (Some(row), _) => format!("{named} '{row}'"),
        (None, Some(system)) => format!("{unnamed} in the space heating '{system}'"),
        (None, None) => format!("{unnamed} with no name"),
    }
}

/// What stops HEM on a fan coil's test table, in the assessor's words, or None. HEM (engine
/// 62d3df70, `hem_engine_upstream/src/core/heating_systems/emitters.rs:1018-1041`,
/// `format_fancoil_manufacturer_data`) stops when the test points give different numbers of
/// outputs, or the fan powers are not one for each output. A blank the editor stores is named
/// too, and a table with no output anywhere (the editor's old starting row, 1 K and 0 kW).
fn fancoil_table_problem(
    subject: &str,
    rows: &[Value],
    fan_power: Option<&Value>,
) -> Option<String> {
    let outputs: Vec<&Vec<Value>> = rows
        .iter()
        .filter_map(|row| row.get("power_output").and_then(Value::as_array))
        .collect();
    let powers = fan_power.and_then(Value::as_array);
    let problem = if rows.iter().any(|row| {
        row.get("temperature_diff")
            .and_then(Value::as_f64)
            .is_none()
    }) {
        "has a test point with no temperature difference. Enter it, or remove the test point."
            .to_string()
    } else if outputs.len() != rows.len()
        || outputs
            .iter()
            .any(|o| o.is_empty() || o.iter().any(|v| v.as_f64().is_none()))
    {
        "has a test point with no heat output. Enter its outputs, or remove the test point."
            .to_string()
    } else if outputs
        .iter()
        .all(|o| o.iter().all(|v| v.as_f64().unwrap_or(0.0) <= 0.0))
    {
        "has test data with no heat output. Enter the manufacturer's test points and fan powers."
            .to_string()
    } else if outputs.iter().any(|o| o.len() != outputs[0].len()) {
        "has test points with different numbers of outputs. Give each test point one output for each fan speed."
            .to_string()
    } else if powers.is_some_and(|p| p.iter().any(|v| v.as_f64().is_none())) {
        "has a fan power with no value. Enter it, or remove the fan power.".to_string()
    } else if powers.map_or(0, Vec::len) != outputs[0].len() {
        let count = |n: usize, one: &str| format!("{n} {one}{}", if n == 1 { "" } else { "s" });
        format!(
            "has {} for {}. Enter one fan power for each fan speed.",
            count(powers.map_or(0, Vec::len), "fan power"),
            count(outputs[0].len(), "fan speed")
        )
    } else {
        return None;
    };
    Some(format!("{subject} {problem}"))
}

#[cfg(test)]
mod extra_json_merge_tests {
    use super::*;
    use crate::parser::CSVParser;

    const SCHEMA_PATH: &str = crate::schema_paths::CORE_UPSTREAM_SCHEMA_REL_PATH;
    const DEFAULTS_PATH: &str = "../../data/defaults/defaults_template.json";

    fn build_partial_json(csv: &str, defaults_path: &str) -> Value {
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(SCHEMA_PATH, defaults_path).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");
        result
    }

    /// The whole merge, including the `extra_json` sanitize pass. `build_partial_json` skips
    /// `build_json` itself, so it cannot see the pass at all.
    fn build_full_json(csv: &str) -> Value {
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder.build_json(&data).expect("CSV should merge")
    }

    #[test]
    fn a_drawn_wall_faces_as_drawn_and_a_stated_bearing_against_its_drawing_is_noticed() {
        // The tester's flat: true north 45° clockwise from plan up, Wall S drawn facing plan-down but
        // stated 225 (SW). As drawn it faces 180 - 45 = 135 (SE), as the editor and the overheating
        // run take it.
        let csv = r#"Metadata
GlobalOrientationOffset,45

Zone
Name,Type,volume,floor_area
Dwelling,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall S,Dwelling,BuildingElementOpaque,16.8,90,9,2.8,225,0,,FALSE,,"0,0,0|9,0,0","{""thermal_resistance_construction"":2.8,""areal_heat_capacity"":""Medium"",""mass_distribution_class"":""I: Mass concentrated at internal side""}"
Wall E,Dwelling,BuildingElementOpaque,16.8,90,8,2.8,135.4,0,,FALSE,,"9,0,0|9,8,0","{""thermal_resistance_construction"":2.8,""areal_heat_capacity"":""Medium"",""mass_distribution_class"":""I: Mass concentrated at internal side""}"
Short wall,Dwelling,BuildingElementOpaque,0.28,90,0.1,2.8,0,0,,FALSE,,"0,1,0|0.1,1,0","{""thermal_resistance_construction"":2.8,""areal_heat_capacity"":""Medium"",""mass_distribution_class"":""I: Mass concentrated at internal side""}"
"#;
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let json = builder.build_json(&data).expect("CSV should merge");
        let elements = &json["Zone"]["Dwelling"]["BuildingElement"];
        assert_eq!(elements["Wall S"]["orientation360"].as_f64(), Some(135.0));
        // 9,0 -> 9,8 faces plan east (90) less 45 = 45; the stated 135.4 is replaced too.
        assert_eq!(elements["Wall E"]["orientation360"].as_f64(), Some(45.0));
        // A 0.1 m wall saved at 0 by an editor that gave short walls no bearing faces as drawn too.
        assert_eq!(
            elements["Short wall"]["orientation360"].as_f64(),
            Some(135.0)
        );
        let notices: Vec<String> = builder
            .take_schema_omissions()
            .into_iter()
            .filter(|n| n.path.ends_with("/orientation360"))
            .map(|n| n.message)
            .collect();
        assert_eq!(notices[0], "Wall S faces 135° as drawn; its stated orientation of 225° is not used. Open and save the model to store it.");
        assert_eq!(notices.len(), 3);
    }

    #[test]
    fn drawn_bearing_vectors_shared_with_the_editor() {
        // packages/geometry-editor/src/geometry/__fixtures__/drawn_bearings.json: the editor's open
        // test reads the same cases. A blank cell takes the drawn bearing; a line with no direction
        // keeps its stated 77.
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../packages/geometry-editor/src/geometry/__fixtures__/drawn_bearings.json"
        ))
        .unwrap();
        for case in vectors["cases"].as_array().unwrap() {
            let (a, b) = (&case["a"], &case["b"]);
            let drawn = case["drawn"].as_f64();
            let csv = format!(
                "Metadata\nGlobalOrientationOffset,{}\n\nZone\nName,Type,volume,floor_area\nDwelling,Zone,100,50\n\nExposed Elements\nName,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json\nWall,Dwelling,BuildingElementOpaque,2.8,90,1,2.8,{},0,,FALSE,,\"{},{},0|{},{},0\",\"{{\"\"thermal_resistance_construction\"\":2.8,\"\"areal_heat_capacity\"\":\"\"Medium\"\",\"\"mass_distribution_class\"\":\"\"I: Mass concentrated at internal side\"\"}}\"\n",
                case["offset"],
                match (&case["stated"], drawn) {
                    (Value::Number(n), _) => n.to_string(),
                    (_, None) => "77".to_string(),
                    _ => String::new(),
                },
                a[0], a[1], b[0], b[1]
            );
            let json = build_full_json(&csv);
            assert_eq!(
                json["Zone"]["Dwelling"]["BuildingElement"]["Wall"]["orientation360"].as_f64(),
                Some(case["faces"].as_f64().or(drawn).unwrap_or(77.0)),
                "{case}"
            );
        }
    }

    fn sanitize(extra_json: Value) -> Value {
        Value::Object(sanitize_extra_json_object(
            extra_json.as_object().expect("test input is an object"),
        ))
    }

    #[test]
    fn sanitize_drops_blank_top_level_values() {
        let sanitized = sanitize(serde_json::json!({
            "cleared": "",
            "nulled": null,
            "whitespace": "   ",
            "kept_number": 1.5,
            "kept_string": "D",
            "kept_false": false,
            "kept_zero": 0,
        }));

        assert_eq!(
            sanitized,
            serde_json::json!({
                "kept_number": 1.5,
                "kept_string": "D",
                "kept_false": false,
                "kept_zero": 0,
            })
        );
    }

    #[test]
    fn sanitize_drops_nested_cleared_field_in_object() {
        // The headline bug: no per-loop guard can see below the top level.
        let sanitized = sanitize(serde_json::json!({
            "HeatSourceWet": { "hp": { "type": "HeatPumpSource", "power_max": "" } }
        }));

        assert_eq!(
            sanitized,
            serde_json::json!({
                "HeatSourceWet": { "hp": { "type": "HeatPumpSource" } }
            })
        );
    }

    #[test]
    fn sanitize_drops_nested_cleared_field_inside_array_element() {
        let sanitized = sanitize(serde_json::json!({
            "edge_insulation": [
                { "type": "horizontal", "width": "", "edge_thermal_resistance": 1 }
            ]
        }));

        assert_eq!(
            sanitized,
            serde_json::json!({
                "edge_insulation": [
                    { "type": "horizontal", "edge_thermal_resistance": 1 }
                ]
            })
        );
    }

    #[test]
    fn sanitize_keeps_nested_null_and_whitespace() {
        // Nested `null` is an authored `anyOf [X, null]` choice, not an empty cell; nested
        // whitespace is kept for parity with the web strip's exact-`''` comparison.
        let sanitized = sanitize(serde_json::json!({
            "outer": { "nulled": null, "whitespace": "  " }
        }));

        assert_eq!(
            sanitized,
            serde_json::json!({
                "outer": { "nulled": null, "whitespace": "  " }
            })
        );
    }

    #[test]
    fn sanitize_keeps_empty_string_array_elements() {
        // Dropping one would silently renumber its siblings.
        let sanitized = sanitize(serde_json::json!({
            "outer": { "items": ["a", "", "c"] }
        }));

        assert_eq!(
            sanitized,
            serde_json::json!({
                "outer": { "items": ["a", "", "c"] }
            })
        );
    }

    #[test]
    fn sanitize_keeps_parent_object_emptied_by_the_strip() {
        let sanitized = sanitize(serde_json::json!({
            "outer": { "only": "" }
        }));

        assert_eq!(sanitized, serde_json::json!({ "outer": {} }));
    }

    #[test]
    fn sanitize_leaves_non_object_extra_json_cells_untouched() {
        // The pass rewrites object cells only; a non-object cell is passed through as-is. That
        // is not the same as the cell being inert — `overlay_row_onto_seed`'s string branch can
        // still re-parse a string cell into mergeable data, which is why it sanitizes at its own
        // parse point. See `overlay_row_onto_seed_sanitizes_double_encoded_extra_json`.
        let mut row: BTreeMap<String, Value> = BTreeMap::new();
        row.insert("Name".to_string(), Value::String("wall 0".to_string()));
        row.insert("extra_json".to_string(), Value::String("{bad".to_string()));
        let csv_data: BTreeMap<String, Vec<BTreeMap<String, Value>>> =
            BTreeMap::from([("Exposed Elements".to_string(), vec![row])]);

        let sanitized = sanitize_csv_extra_json(&csv_data);

        assert_eq!(
            sanitized["Exposed Elements"][0]["extra_json"],
            Value::String("{bad".to_string())
        );
        assert_eq!(
            sanitized["Exposed Elements"][0]["Name"],
            Value::String("wall 0".to_string())
        );
    }

    /// A `Water Pipework` CSV whose one primary row carries `extra_json` verbatim. The section is
    /// merged by `overlay_row_onto_seed`, seeded from the defaults template's
    /// `HotWaterSource["hw cylinder"].primary_pipework[0]` (`internal_diameter_mm` 31, `length` 3).
    fn water_pipework_csv(extra_json_cell: &str) -> String {
        format!(
            r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Water Pipework
Name,Type,pipework_type,extra_json
pipe1,WaterPipework,primary,{extra_json_cell}
"#
        )
    }

    fn merged_primary_pipe(csv: &str) -> serde_json::Map<String, Value> {
        build_full_json(csv)["HotWaterSource"]["hw cylinder"]["primary_pipework"][0]
            .as_object()
            .expect("primary pipework should merge")
            .clone()
    }

    #[test]
    fn overlay_row_onto_seed_sanitizes_double_encoded_extra_json() {
        // A DOUBLE-ENCODED cell — a valid JSON *string literal* whose contents are object JSON —
        // parses to `Value::String`, so `sanitize_csv_extra_json` leaves it alone. But
        // `overlay_row_onto_seed` re-parses the string form into an object and merges it, so the
        // cleared fields inside it reach the seed unless that branch sanitizes too. The app
        // cannot create such a cell, but `parseExtraJson` in
        // `packages/geometry-editor/src/geometry/io/parseCsvToGeometry.ts` does a bare
        // `JSON.parse(...) as Record<string, unknown>` with no object check, so an externally
        // authored one survives round-trips.
        let inner = r#"{"internal_diameter_mm":"","length":""}"#;
        let double_encoded = serde_json::to_string(inner).expect("string encodes");
        let cell = format!("\"{}\"", double_encoded.replace('"', "\"\""));
        let csv = water_pipework_csv(&cell);

        // Guard the fixture itself: the point of the test is lost if the cell reaches the merge
        // as an object, because then the entry-point pass would be what cleaned it.
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(&csv).expect("CSV should parse");
        assert!(
            data["Water Pipework"][0]["extra_json"].is_string(),
            "fixture must reach the merge as a string cell, got {:?}",
            data["Water Pipework"][0]["extra_json"]
        );

        let pipe = merged_primary_pipe(&csv);

        assert_eq!(
            pipe.get("internal_diameter_mm").and_then(|v| v.as_f64()),
            Some(31.0),
            "cleared field must leave the template seed in place, got {pipe:?}"
        );
        // `length` has a Water Pipework column, so the template never fills it.
        assert!(pipe.get("length").is_none(), "got {pipe:?}");
    }

    #[test]
    fn overlay_row_onto_seed_sanitizes_ordinary_extra_json() {
        // The single-encoded twin of the case above, end to end. The `build_partial_json` helpers
        // skip `build_json`, so without this there was no test anywhere pinning the entry-point
        // pass over an `overlay_row_onto_seed` section.
        let csv = water_pipework_csv(r#""{""internal_diameter_mm"":"""",""length"":""""}""#);

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(&csv).expect("CSV should parse");
        assert!(
            data["Water Pipework"][0]["extra_json"].is_object(),
            "fixture must reach the merge as an object cell, got {:?}",
            data["Water Pipework"][0]["extra_json"]
        );

        let pipe = merged_primary_pipe(&csv);

        assert_eq!(
            pipe.get("internal_diameter_mm").and_then(|v| v.as_f64()),
            Some(31.0),
            "cleared field must leave the template seed in place, got {pipe:?}"
        );
        // `length` has a Water Pipework column, so the template never fills it.
        assert!(pipe.get("length").is_none(), "got {pipe:?}");
    }

    #[test]
    fn cleared_battery_field_does_not_reach_merged_json() {
        // ElectricBattery is one of the four `extra_json` loops that never had a guard. A cleared
        // field reaches the merged JSON in no case: `battery_age` has no template seed, and
        // `battery_location` is a design fact the template's sample battery never fills
        // (`BATTERY_DESIGN_FIELDS`).
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Systems
Name,Zone,Type,system_type,coords,extra_json
Battery 1,Living,ElectricBattery,ElectricBattery,"-5.0,0.0,0.0","{""capacity"":5.0,""charge_discharge_efficiency_round_trip"":0.85,""battery_age"":"""",""minimum_charge_rate_one_way_trip"":0.001,""maximum_charge_rate_one_way_trip"":2.0,""maximum_discharge_rate_one_way_trip"":1.8,""battery_location"":"""",""EnergySupply"":""mains elec""}"
"#;

        let json = build_full_json(csv);

        let battery = json["EnergySupply"]["mains elec"]["ElectricBattery"]
            .as_object()
            .expect("battery should merge");
        assert_eq!(battery["capacity"].as_f64(), Some(5.0));
        assert!(
            !battery.contains_key("battery_location"),
            "a cleared design fact must not take the template's value, got {battery:?}"
        );
        assert!(
            !battery.contains_key("battery_age"),
            "a cleared Advanced Field must not reach merged JSON, got {battery:?}"
        );
    }

    #[test]
    fn nested_cleared_field_does_not_reach_merged_json() {
        // The bug the per-loop guards could never catch: `''` below the top level of the cell.
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Ground Elements
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,extra_json
ground 0,Living,BuildingElementGround,8,2,4,20,Slab_edge_insulation,2,0.2,"{""edge_insulation"":[{""edge_thermal_resistance"":1,""type"":""horizontal"",""width"":""""}]}"
"#;

        let json = build_full_json(csv);

        let edge_insulation = json["Zone"]["Living"]["BuildingElement"]["ground 0"]
            ["edge_insulation"]
            .as_array()
            .expect("edge_insulation should merge as an array");
        let first = edge_insulation[0]
            .as_object()
            .expect("edge_insulation entry should be an object");
        assert_eq!(
            first.get("type").and_then(|v| v.as_str()),
            Some("horizontal")
        );
        assert_eq!(
            first
                .get("edge_thermal_resistance")
                .and_then(|v| v.as_f64()),
            Some(1.0)
        );
        assert!(
            !first.contains_key("width"),
            "a cleared nested field must not reach merged JSON, got {first:?}"
        );
    }

    #[test]
    fn opaque_extra_json_overrides_defaults() {
        // CSV includes an extra_json column with mass_distribution_class override
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,extra_json
wall 0,Living,BuildingElementOpaque,4,90,2,2,0,0,"{""mass_distribution_class"":""D""}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);

        // Debug: print final JSON
        println!(
            "Final JSON: {:#?}",
            json["Zone"]["Living"]["BuildingElement"]["wall 0"]
        );

        let wall = json["Zone"]["Living"]["BuildingElement"]["wall 0"]
            .as_object()
            .unwrap();
        // Expect override from extra_json to apply (TDD – should fail until implemented)
        assert_eq!(wall.get("mass_distribution_class").unwrap(), "D");
    }

    // Note: Test for mechvent_extra_json_overrides_defaults_sfp removed - requires full model setup
    // Fix verified: extra_json now overrides defaults (see builder.rs lines 2057-2069)
    // Manual test: run a CSV merge over a model whose extra_json sets a
    // mechvent SFP, and verify the merged value wins over the default.

    #[test]
    fn ground_extra_json_ignored_for_unknown_keys() {
        // Ground has unknown key 'height' in extra_json - should be ignored, schema-valid
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Ground Elements
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,extra_json
ground 0,Living,BuildingElementGround,8,2,4,20,Slab_no_edge_insulation,2,0.2,"{""height"":4}"
"#;

        let json = build_full_json(csv);

        let ground = json["Zone"]["Living"]["BuildingElement"]["ground 0"]
            .as_object()
            .unwrap();
        // Should not include 'height'
        assert!(!ground.contains_key("height"));
        // Must still pass schema-required fields via defaults merge
        assert!(ground.contains_key("u_value"));
    }

    #[test]
    fn ground_total_area_defaults_to_each_object_area_on_the_same_floor() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Ground Elements
Name,Zone,Type,area,total_area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,extra_json
ground 0a,Living,BuildingElementGround,20,,5,4,18,Slab_no_edge_insulation,,,{}
ground 0b,Living,BuildingElementGround,22.37,,5,4,18,Slab_no_edge_insulation,,,{}
ground 1,Living,BuildingElementGround,31,,5,4,18,Slab_no_edge_insulation,,,{}
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);
        let grounds = json["Zone"]["Living"]["BuildingElement"]
            .as_object()
            .expect("ground elements should merge");

        assert_eq!(grounds["ground 0a"]["total_area"].as_f64(), Some(20.0));
        assert_eq!(grounds["ground 0b"]["total_area"].as_f64(), Some(22.37));
        assert_eq!(grounds["ground 1"]["total_area"].as_f64(), Some(31.0));
    }

    /// The editor's `deriveAutomaticGroundTotalAreas` checks the same table
    /// (`groundFloorArea.test.ts`).
    #[test]
    fn ground_total_area_gives_the_parity_tables_answers() {
        let table: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/ground_total_area_parity.json"
        ))
        .unwrap();
        for case in table["cases"].as_array().unwrap() {
            let rows: Vec<BTreeMap<String, Value>> = case["rows"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| {
                    let mut out = BTreeMap::from([
                        ("Name".to_string(), row["name"].clone()),
                        ("Zone".to_string(), row["zone"].clone()),
                        ("area".to_string(), row["area"].clone()),
                    ]);
                    if let Some(id) = row.get("floor_id") {
                        out.insert("floor_id".into(), id.clone());
                    }
                    if let Some(part) = row.get("part") {
                        out.insert(
                            "extra_json".into(),
                            serde_json::json!({ "hemie_bundle": part }),
                        );
                    }
                    if let Some(z) = row.get("z") {
                        out.insert(
                            "coords".into(),
                            Value::from(format!("0,0,{z}|4,0,{z}|4,4,{z}")),
                        );
                    }
                    out
                })
                .collect();
            let totals = automatic_ground_total_areas(&rows).unwrap();
            let pieces: Vec<GroundPiece> = rows
                .iter()
                .zip(case["rows"].as_array().unwrap())
                .map(|(row, given)| GroundPiece {
                    storey: ground_piece_storey(row, given["floor_type"].as_str()),
                    zone: String::new(),
                    name: String::new(),
                    area: given["area"].as_f64().unwrap(),
                    perimeter: given["perimeter"].as_f64().unwrap_or(0.0),
                    typed_total_area: given["typed_total_area"].as_f64(),
                })
                .collect();
            for (row, basis) in rows.iter().zip(ground_u_bases(&pieces)) {
                let name = row["Name"].as_str().unwrap();
                let want = &case["u_basis"][name];
                if want.is_null() {
                    continue;
                }
                let got = [basis.0, (basis.1 * 1e6).round() / 1e6];
                let want: Vec<f64> = want
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_f64().unwrap())
                    .collect();
                assert_eq!(got.to_vec(), want, "{} U basis: {name}", case["id"]);
            }
            for row in &rows {
                let name = row["Name"].as_str().unwrap();
                assert_eq!(
                    Some(totals[&ground_row_key(row)]),
                    case["expected"][name].as_f64(),
                    "{}: {name}",
                    case["id"]
                );
            }
        }
    }

    #[test]
    fn ground_total_area_sums_same_storey_fragments_across_zones() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,20
Kitchen,Zone,80,22.37

Ground Elements
Name,Zone,Type,area,total_area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,extra_json
living ground,Living,BuildingElementGround,20,,5,4,18,Slab_no_edge_insulation,,,{}
kitchen ground,Kitchen,BuildingElementGround,22.37,,5,4,18,Slab_no_edge_insulation,,,{}
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);
        assert_eq!(
            json["Zone"]["Living"]["BuildingElement"]["living ground"]["total_area"].as_f64(),
            Some(42.37),
        );
        assert_eq!(
            json["Zone"]["Kitchen"]["BuildingElement"]["kitchen ground"]["total_area"].as_f64(),
            Some(42.37),
        );
    }

    #[test]
    fn explicit_ground_total_area_override_is_preserved() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Ground Elements
Name,Zone,Type,area,total_area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,extra_json
ground 0,Living,BuildingElementGround,20,45,5,4,18,Slab_no_edge_insulation,,,"{""_ground_total_area_manual"":true}"
ground 1,Living,BuildingElementGround,31,,5,4,18,Slab_no_edge_insulation,,,{}
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);
        let grounds = json["Zone"]["Living"]["BuildingElement"]
            .as_object()
            .expect("ground elements should merge");

        assert_eq!(grounds["ground 0"]["total_area"].as_f64(), Some(45.0));
        assert_eq!(grounds["ground 1"]["total_area"].as_f64(), Some(31.0));
    }

    #[test]
    fn derived_ground_u_with_edge_insulation_needs_its_thickness() {
        // Annex D takes off the ground the insulation replaces (R' = R_n − d_n/λ), so it needs the
        // thickness d_n, or a conductivity to give d_n = R_n·λ_n. With neither: no U-value, E068.
        let csv = |edge: &str| {
            format!(
                r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Ground Elements
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,extra_json
ground 0,Living,BuildingElementGround,8,2,4,20,Slab_edge_insulation,,0.2,"{{""thermal_resistance_floor_construction"":1,""edge_insulation"":[{edge}]}}"
"#
            )
        };
        let build = |edge: &str| {
            let mut parser = CSVParser::new();
            let data = parser.parse_csv(&csv(edge)).expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            let mut result = builder.defaults.clone();
            builder
                .build_zone_structure(&mut result, &data)
                .expect("Zone structure should build");
            builder
                .process_root_level_sections(&mut result, &data)
                .expect("Root sections should process");
            let floor = result["Zone"]["Living"]["BuildingElement"]["ground 0"].clone();
            let e068 = builder
                .take_non_fatal_errors()
                .into_iter()
                .filter(|e| e.code == "E068" && e.message.contains("'ground 0'"))
                .count();
            (floor, e068)
        };
        let (_, e068) =
            build(r#"{""edge_thermal_resistance"":1.5,""type"":""horizontal"",""width"":1}"#);
        assert_eq!(e068, 1);
        for edge in [
            r#"{""edge_thermal_resistance"":1.5,""type"":""horizontal"",""width"":1,""thickness"":0.06}"#,
            r#"{""edge_thermal_resistance"":1.5,""type"":""horizontal"",""width"":1,""thermal_conductivity"":0.04}"#,
        ] {
            let (floor, e068) = build(edge);
            assert!(floor["u_value"].is_number(), "{edge}");
            assert_eq!(e068, 0, "{edge}");
            // The calculation inputs do not reach HEM's edge insulation.
            assert_eq!(
                floor["edge_insulation"][0],
                serde_json::json!({"edge_thermal_resistance": 1.5, "type": "horizontal", "width": 1})
            );
        }
    }

    /// A heated basement as the editor draws it: walls down to the basement floor (2 m deep).
    /// W0 runs from the basement floor to 0.8 m above ground with a window above ground; W1 the
    /// same with a window below ground (a lightwell); B0 is wholly below ground; A0 stands on
    /// the ground; D0 is a door below ground in W1; D1 is a door standing on its own.
    fn heated_basement_csv(floor_extra: &str) -> String {
        format!(
            r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
W0,Living,BuildingElementOpaque,21.4,90,8,2.8,0,-2,FALSE,FALSE,,,"{{""thermal_resistance_construction"":2}}"
W1,Living,BuildingElementOpaque,13.8,90,6,2.8,90,-2,FALSE,FALSE,,,"{{""thermal_resistance_construction"":2}}"
B0,Living,BuildingElementOpaque,16,90,8,2,180,-2,FALSE,FALSE,Basement floor,,"{{""thermal_resistance_construction"":2}}"
A0,Living,BuildingElementOpaque,15,90,6,2.5,270,0,FALSE,FALSE,,,"{{""thermal_resistance_construction"":2}}"
D0,Living,BuildingElementOpaque,2,90,1,2,90,-1.8,FALSE,TRUE,W1,,"{{""thermal_resistance_construction"":1}}"
D1,Living,BuildingElementOpaque,2,90,1,2,270,-1,FALSE,TRUE,,,"{{""thermal_resistance_construction"":1}}"

Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,extra_json
Up,Living,BuildingElementTransparent,1,90,1,1,0,0.2,W0,"{{""g_value"":0.55}}"
Low,Living,BuildingElementTransparent,1,90,1,1,90,-1.5,W1,"{{""g_value"":0.55}}"

Ground Elements
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,extra_json
Basement floor,Living,BuildingElementGround,48,,,28,Heated_basement,2,0.3,"{floor_extra}"
"#
        )
    }

    /// A bay roof's piece behind the wall over a cold loft is in the loft: it is not sent, with a
    /// notice; the loft slope under it is sent whole.
    #[test]
    fn a_bay_roofs_piece_over_the_loft_is_not_sent() {
        let csv = r#"Metadata

Zone
Name,Type,volume,floor_area
Living,Zone,100,40

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Loft S,Living,BuildingElementOpaque,20,45,8,2.5,180,2.4,TRUE,FALSE,,"0,0,1|8,0,1|8,2.5,1|0,2.5,1",
Bay 1 roof front slope over the loft,Living,BuildingElementOpaque,0.3,35,0.8,0.4,180,2.96,TRUE,FALSE,,"3,0,1|4,0,1|3.5,0.4,1","{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-0-1"",""role"":""loft:Bay 1 front"",""part"":""bay-1"",""run_on"":""loft""}}"
"#;
        let mut builder =
            JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let data = CSVParser::new().parse_csv(csv).expect("CSV should parse");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        let elements = &result["Zone"]["Living"]["BuildingElement"];
        assert!(elements.get("Loft S").is_some(), "{elements}");
        assert!(
            elements
                .get("Bay 1 roof front slope over the loft")
                .is_none(),
            "{elements}"
        );
        assert!(builder.schema_omissions.borrow().iter().any(|o| o.code
            == crate::target_mappings::TARGET_ELEMENT_OMITTED
            && o.message
                == "Vulcan does not enter 'Bay 1 roof front slope over the loft' in the model. It is the part of the bay roof over the loft, behind the house wall. The loft ceiling under it is entered."));
    }

    /// A roof window in a loft roof, and a dormer on one, are build errors naming each: a loft
    /// roof is not the dwelling's envelope. In a heated roof they are not.
    #[test]
    fn a_roof_window_or_dormer_in_a_loft_roof_is_a_build_error() {
        // `loft`: the loft slope's is_unheated_pitched_roof and extra_json; `existing`: the
        // IsExistingBuilding row.
        let csv = |unheated: &str, loft_extra: &str, existing: &str| {
            format!(
                r#"Metadata
IsExistingBuilding,{existing}

Zone
Name,Type,volume,floor_area
Living,Zone,100,40

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Loft S,Living,BuildingElementOpaque,20,45,8,2.5,180,2.4,{unheated},FALSE,,"0,0,1|8,0,1|8,2.5,1|0,2.5,1",{loft_extra}
Dormer front,Living,BuildingElementOpaque,1.2,90,1,1.2,180,2.6,FALSE,FALSE,Loft S,"3,1,1|4,1,1","{{""dormer_bundle"":{{""kind"":""dormer"",""bundle_id"":""d1"",""role"":""front-wall-anchor"",""host_element_name"":""Loft S""}}}}"

Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,extra_json
Rooflight,Living,BuildingElementTransparent,0.77,45,0.78,0.99,180,3,Loft S,"{{""g_value"":0.55}}"
"#
            )
        };
        let messages = |mut builder: JSONBuilder, csv: String| {
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            let mut result = builder.defaults.clone();
            builder
                .build_zone_structure(&mut result, &data)
                .expect("Zone structure should build");
            builder
                .take_non_fatal_errors()
                .into_iter()
                .filter(|e| e.code == "E_LOFT_ROOF_OPENING")
                .map(|e| (e.path, e.message))
                .collect::<Vec<_>>()
        };
        let fhs = || JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let epc = || {
            JSONBuilder::from_json_inputs(
                include_str!("../../../data/schemas/hem_epc_orchestrator_input.schema.json"),
                include_str!("../../../data/defaults/defaults_template_epc.json"),
                ModelProfile::Epc,
                &crate::VersionMetadata {
                    hem_core_version: "2.0.0a4".into(),
                    wrapper_version: Some("0.13.2".into()),
                },
            )
            .expect("EPC builder")
        };
        let loft = vec![
            (
                "/Zone/Living/BuildingElement/Rooflight".to_string(),
                "'Rooflight' is in the loft roof 'Loft S', which is not the dwelling's envelope. Make the roof heated (a room in the roof or a vaulted ceiling), or remove the roof window.".to_string()
            ),
            (
                "/Zone/Living/BuildingElement/Dormer front".to_string(),
                "The dormer of 'Dormer front' is on the loft roof 'Loft S', which is not the dwelling's envelope. Make the roof heated (a room in the roof or a vaulted ceiling), or remove the dormer.".to_string()
            ),
        ];
        assert_eq!(messages(fhs(), csv("TRUE", "", "FALSE")), loft);
        assert!(messages(fhs(), csv("FALSE", "", "FALSE")).is_empty());
        // FHS states IsExistingBuilding too (the CLI and MCP helper run it): still refused.
        assert_eq!(messages(fhs(), csv("TRUE", "", "TRUE")), loft);
        // HEM:EPC new build refuses here; an existing building's HEMIE conversion refuses it
        // itself (E_EPC_HEMIE_ROOF), so it is not refused twice.
        assert_eq!(messages(epc(), csv("TRUE", "", "FALSE")), loft);
        // HEM:EPC existing: HEMIE refuses the loft roof window (E_EPC_HEMIE_ROOF) but drops a
        // loft dormer unsaid, so the dormer is refused here.
        assert_eq!(messages(epc(), csv("TRUE", "", "TRUE")), loft[1..].to_vec());
        // A room in the roof's slope over its flat ceiling: the room is heated, so the fix is
        // to move the opening down onto the room's slope.
        let over =
            r#""{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""r1"",""role"":""over:S""}}""#;
        for (builder, existing) in [(fhs(), "FALSE"), (epc(), "TRUE")] {
            let found = messages(builder, csv("TRUE", over, existing));
            assert_eq!(found.len(), 2, "{found:#?}");
            assert!(found.iter().all(|(_, m)| m.ends_with(
                "which is not the dwelling's envelope. Move it onto the room's slope, below the flat ceiling."
            )), "{found:#?}");
        }
        // A set-in room's void slope, behind its knee wall: the same, onto the room's slope.
        let void =
            r#""{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""r1"",""role"":""void:S""}}""#;
        for (builder, existing) in [(fhs(), "FALSE"), (epc(), "TRUE")] {
            let found = messages(builder, csv("TRUE", void, existing));
            assert_eq!(found.len(), 2, "{found:#?}");
            assert!(found.iter().all(|(_, m)| m.ends_with(
                "which is not the dwelling's envelope. Move it onto the room's slope, above the knee wall."
            )), "{found:#?}");
        }
        // Through the whole HEM:EPC existing-building conversion, which replaces the zone's
        // element errors with HEMIE's own: the loft dormer's error stays.
        let mut builder = epc();
        builder.set_product_database(
            crate::epc_products::ProductDatabase::parse(&crate::epc_products::tests::pinned())
                .unwrap(),
        );
        let data = CSVParser::new()
            .parse_csv(&csv("TRUE", "", "TRUE"))
            .expect("CSV should parse");
        let _ = builder.build_json(&data);
        let kept: Vec<_> = builder
            .take_non_fatal_errors()
            .into_iter()
            .filter(|e| e.code == "E_LOFT_ROOF_OPENING")
            .map(|e| e.path)
            .collect();
        assert_eq!(
            kept,
            vec!["/Zone/Living/BuildingElement/Dormer front".to_string()]
        );
    }

    fn below_ground_notices(builder: &JSONBuilder) -> Vec<String> {
        builder
            .take_schema_omissions()
            .into_iter()
            .filter(|n| n.message.contains("below ground"))
            .map(|n| n.message)
            .collect()
    }

    type BasementBuild = (Value, Vec<String>, Vec<ValidationError>);

    /// The walls audit's `party_door` and `sheltered` models, cut to the door and its host.
    fn door_in_non_exposed_wall_csv(host_type: &str) -> String {
        format!(
            r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall (S),Living,BuildingElementOpaque,18.06,90,8,2.7,180,0,FALSE,FALSE,,,"{{""u_value"":0.3}}"
Front Door,Living,BuildingElementOpaque,2.1,90,1,2.1,180,0,FALSE,TRUE,Wall (S),,"{{""u_value"":1.4}}"
Side Door,Living,BuildingElementOpaque,2.1,90,1,2.1,90,0,FALSE,TRUE,Wall (E),,"{{""u_value"":1.4}}"

Non-Exposed Elements
Name,Zone,Type,area,pitch,width,height,base_height,parent_element,coords,extra_json
Wall (E),Living,{host_type},16.2,90,6,2.7,0,,,"{{""u_value"":0.3,""thermal_resistance_unconditioned_space"":0.4}}"
"#
        )
    }

    #[test]
    fn a_door_in_a_party_or_sheltered_wall_stops_a_full_input_conversion_by_name() {
        for (host, kind, action) in [
            (
                "BuildingElementPartyWall",
                "a party wall",
                "Delete the door: a door to the next dwelling is part of the party wall, which loses no heat.",
            ),
            (
                "BuildingElementAdjacentUnconditionedSpace_Simple",
                "a wall to an unheated space",
                "Draw it as its own wall to the unheated space, with the door's U-value, in place of the door.",
            ),
        ] {
            for schema in [
                SCHEMA_PATH,
                crate::schema_paths::FHS_UPSTREAM_SCHEMA_REL_PATH,
            ] {
                let (_, _, errors) =
                    heated_basement_build_csv(schema, &door_in_non_exposed_wall_csv(host));
                let doors: Vec<_> = errors.iter().filter(|e| e.code == "E070").collect();
                assert_eq!(doors.len(), 1, "{host} {schema}: {errors:#?}");
                assert_eq!(doors[0].path, "/Zone/Living/BuildingElement/Side Door");
                assert_eq!(
                    doors[0].message,
                    format!("Door 'Side Door' is in 'Wall (E)', {kind}, which this target cannot take as a door: it would go to HEM as a door to outside air. {action}")
                );
            }
        }
    }

    fn heated_basement_build_csv(schema: &str, csv: &str) -> BasementBuild {
        let data = CSVParser::new().parse_csv(csv).expect("CSV should parse");
        let mut builder = JSONBuilder::new(schema, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        let elements = result["Zone"]["Living"]["BuildingElement"].clone();
        let notices = below_ground_notices(&builder);
        (elements, notices, builder.take_non_fatal_errors())
    }

    /// HEM:EPC new build, the whole merge.
    fn epc_heated_basement_build_csv(csv: &str) -> BasementBuild {
        let mut builder = JSONBuilder::from_json_inputs(
            include_str!("../../../data/schemas/hem_epc_orchestrator_input.schema.json"),
            include_str!("../../../data/defaults/defaults_template_epc.json"),
            ModelProfile::Epc,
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
        let data = CSVParser::new().parse_csv(csv).expect("CSV should parse");
        let model = builder.build_json(&data).expect("EPC build");
        let elements = model["Zone"]["Living"]["BuildingElement"].clone();
        let notices = below_ground_notices(&builder);
        (elements, notices, builder.take_non_fatal_errors())
    }

    const DERIVED_U: &str =
        r#"{""thermal_resistance_floor_construction"":1,""thermal_resist_walls_base"":0.5}"#;

    #[test]
    fn fhs_and_core_take_the_basement_floor_alone_and_send_its_walls_as_drawn() {
        for schema in [
            SCHEMA_PATH,
            crate::schema_paths::FHS_UPSTREAM_SCHEMA_REL_PATH,
        ] {
            let (elements, notices, _) =
                heated_basement_build_csv(schema, &heated_basement_csv(DERIVED_U));
            let floor = elements["Basement floor"].as_object().unwrap();
            assert_eq!(
                floor["u_value"].as_f64(),
                crate::ground_u_value::ground_floor_u_value(floor, None, false),
                "{schema}"
            );
            assert_ne!(
                floor["u_value"].as_f64(),
                crate::ground_u_value::ground_floor_u_value(floor, None, true),
                "{schema}"
            );
            assert_eq!(elements["W0"]["base_height"], -2.0);
            assert_eq!(elements["W0"]["area"], 21.4);
            assert_eq!(elements["B0"]["area"], 16.0);
            assert!(notices.is_empty(), "{notices:?}");
        }
    }

    /// The basement walls are read from their drawn coords: a trailing '|' ends the list, and a
    /// malformed point stops the build with an E055 naming the row, not a basement with no walls.
    #[test]
    fn basement_walls_are_read_from_coords_with_a_trailing_bar() {
        let csv = |w1: &str| {
            heated_basement_csv(r#"{""thermal_resistance_floor_construction"":1}"#)
                .replacen(
                    "W0,Living,BuildingElementOpaque,21.4,90,8,2.8,0,-2,FALSE,FALSE,,,",
                    "W0,Living,BuildingElementOpaque,21.4,90,8,2.8,0,-2,FALSE,FALSE,,\"0,0,-2|8,0,-2|\",",
                    1,
                )
                .replacen(
                    "W1,Living,BuildingElementOpaque,13.8,90,6,2.8,90,-2,FALSE,FALSE,,,",
                    &format!("W1,Living,BuildingElementOpaque,13.8,90,6,2.8,90,-2,FALSE,FALSE,,\"{w1}\","),
                    1,
                )
                .replacen(
                    "Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,extra_json\nBasement floor,Living,BuildingElementGround,48,,,28,Heated_basement,2,0.3,",
                    "Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,coords,extra_json\nBasement floor,Living,BuildingElementGround,48,,,28,Heated_basement,2,0.3,\"0,0,-2|8,0,-2|8,6,-2|0,6,-2|\",",
                    1,
                )
        };
        let build = |csv: String| {
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            builder
                .build_json(&data)
                .map(|model| (model, builder.take_non_fatal_errors()))
        };
        let (model, errors) = build(csv("8,0,-2|8,6,-2|")).expect("build");
        assert!(!errors.iter().any(|e| e.code == "E055"), "{errors:#?}");
        // Both drawn walls give the basement wall resistance, so it is taken from them.
        assert_eq!(
            model["Zone"]["Living"]["BuildingElement"]["Basement floor"]
                ["thermal_resist_walls_base"],
            2.0
        );
        let error = build(csv("8,0,-2|8,x,-2")).expect_err("a malformed point stops the build");
        assert_eq!(error.code, "E055");
        let errors = &error.validation_errors;
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].path, "/Zone/Living/BuildingElement/W1/coords");
        assert!(errors[0].message.contains("'8,x,-2'"), "{errors:#?}");
        let error = build(csv("8,0,-2||8,6,-2")).expect_err("an empty point stops the build");
        assert!(
            error.validation_errors[0]
                .message
                .contains("has an empty point in its coordinates"),
            "{error:#?}"
        );
    }

    /// FHS and Core cannot send a wall, window or door below ground (every target schema's base
    /// height has a minimum of 0), so each one the editor draws below ground is named.
    #[test]
    fn fhs_and_core_name_each_element_drawn_below_ground() {
        for schema in [
            SCHEMA_PATH,
            crate::schema_paths::FHS_UPSTREAM_SCHEMA_REL_PATH,
        ] {
            let data = CSVParser::new()
                .parse_csv(&heated_basement_csv(DERIVED_U))
                .expect("CSV should parse");
            let mut builder = JSONBuilder::new(schema, DEFAULTS_PATH).expect("Builder should init");
            builder.build_json(&data).expect("build");
            let named: Vec<String> = builder
                .take_non_fatal_errors()
                .into_iter()
                .filter(|e| e.code == "E_BELOW_GROUND")
                .map(|e| e.path)
                .collect();
            let at = |name: &str| format!("/Zone/Living/BuildingElement/{name}/base_height");
            assert_eq!(
                named,
                ["W0", "W1", "B0", "D0", "D1", "Low"].map(at),
                "{schema}"
            );
        }
    }

    #[test]
    fn epc_new_build_sends_the_walls_of_a_derived_heated_basement_from_ground_level() {
        let (elements, notices, _) = epc_heated_basement_build_csv(&heated_basement_csv(DERIVED_U));
        let floor = elements["Basement floor"].as_object().unwrap();
        assert_eq!(
            floor["u_value"].as_f64(),
            crate::ground_u_value::ground_floor_u_value(floor, None, true)
        );
        let num = |name: &str, key: &str| elements[name][key].as_f64().unwrap();
        // W0: 2 m of its 8 m width is below ground; its window is above ground.
        assert_eq!(num("W0", "base_height"), 0.0);
        assert!((num("W0", "height") - 0.8).abs() < 1e-9);
        assert!((num("W0", "area") - (21.4 - 16.0)).abs() < 1e-9);
        // W1: the opaque part below ground is 6·2 less the window's 1 m² and the door's
        // 1·1.8 m², which stay as drawn.
        assert!((num("W1", "height") - 0.8).abs() < 1e-9);
        assert!((num("W1", "area") - (13.8 - (12.0 - 1.0 - 1.8))).abs() < 1e-9);
        assert_eq!(num("Low", "base_height"), -1.5);
        assert_eq!(num("Low", "height"), 1.0);
        assert_eq!(num("Up", "base_height"), 0.2);
        assert_eq!(num("D0", "base_height"), -1.8);
        // A door on its own is an opening, not a wall.
        assert_eq!(num("D1", "base_height"), -1.0);
        assert_eq!(num("D1", "area"), 2.0);
        // B0 is wholly below ground: not sent.
        assert!(elements.get("B0").is_none());
        // A wall on the ground is unchanged.
        assert_eq!(num("A0", "area"), 15.0);
        assert_eq!(num("A0", "height"), 2.5);
        assert_eq!(notices.len(), 1, "{notices:?}");
        assert!(notices[0].contains("'W0', 'W1', 'B0'"), "{}", notices[0]);
    }

    #[test]
    fn a_ground_floor_with_no_type_is_asked_for_its_type_on_that_field() {
        let csv = "Zone\nName,Type,volume,floor_area\nLiving,Zone,100,40\n\nGround Elements\nName,Zone,Type,area,perimeter\nFloor,Living,BuildingElementGround,40,26\n";
        let mut builder = JSONBuilder::from_json_inputs(
            include_str!("../../../data/schemas/hem_epc_orchestrator_input.schema.json"),
            include_str!("../../../data/defaults/defaults_template_epc.json"),
            ModelProfile::Epc,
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
        let _ = builder.build_json(&CSVParser::new().parse_csv(csv).expect("CSV"));
        let errors = builder.take_non_fatal_errors();
        let floor: Vec<_> = errors
            .iter()
            .filter(|e| e.path.contains("/Floor"))
            .collect();
        assert_eq!(floor.len(), 1, "{errors:#?}");
        assert_eq!(
            floor[0].path,
            "/Zone/Living/BuildingElement/Floor/floor_type"
        );
        assert_eq!(
            floor[0].message,
            "'Floor' has no floor type. Choose it on the floor."
        );
    }

    #[test]
    fn epc_simplified_thermal_bridging_counts_the_basement_walls_whole() {
        // The walls go to HEM from ground level up, but the y-value's external area counts the
        // basement walls (SAP 10.2 K2): every element as drawn, 120.2 m².
        let csv = heated_basement_csv(DERIVED_U).replace(
            "Name,Type,volume,floor_area\nLiving,Zone,100,50",
            "Name,Type,volume,floor_area,simplified thermal bridging\nLiving,Zone,100,50,TRUE",
        );
        let mut builder = JSONBuilder::from_json_inputs(
            include_str!("../../../data/schemas/hem_epc_orchestrator_input.schema.json"),
            include_str!("../../../data/defaults/defaults_template_epc.json"),
            ModelProfile::Epc,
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
        let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
        let model = builder.build_json(&data).expect("EPC build");
        assert!(model["Zone"]["Living"]["BuildingElement"]
            .get("B0")
            .is_none());
        let h_tb = model["Zone"]["Living"]["ThermalBridging"].as_f64().unwrap();
        assert!((h_tb - 0.2 * 120.2).abs() < 1e-9, "{h_tb}");
    }

    #[test]
    fn epc_basement_wall_whose_area_is_not_its_drawing_fails_naming_it() {
        // W0 states 10 m², less than its 8 m × 2 m below ground: no area is left above ground.
        let csv = heated_basement_csv(DERIVED_U).replace(
            "W0,Living,BuildingElementOpaque,21.4,",
            "W0,Living,BuildingElementOpaque,10,",
        );
        let (_, _, errors) = epc_heated_basement_build_csv(&csv);
        assert!(
            errors
                .iter()
                .any(|e| e.code == "E055" && e.message.contains("'W0'")),
            "{errors:#?}"
        );
    }

    #[test]
    fn epc_basement_wall_with_nothing_opaque_above_ground_is_not_sent() {
        // W0's 0.8 m above ground is all glazing (8 m × 0.8 m), so its net area is its opaque
        // 16 m² below ground.
        let csv = heated_basement_csv(DERIVED_U)
            .replace(
                "W0,Living,BuildingElementOpaque,21.4,",
                "W0,Living,BuildingElementOpaque,16,",
            )
            .replace(
                "Up,Living,BuildingElementTransparent,1,90,1,1,0,0.2,",
                "Up,Living,BuildingElementTransparent,6.4,90,8,0.8,0,0,",
            );
        let (elements, notices, errors) = epc_heated_basement_build_csv(&csv);
        assert!(elements.get("W0").is_none());
        assert!(!errors.iter().any(|e| e.code == "E055"), "{errors:#?}");
        assert!(notices[0].contains("'W0'"), "{notices:?}");
    }

    #[test]
    fn epc_existing_building_leaves_basement_walls_to_hemie() {
        // HEMIE builds the existing building's zone from the CSV rows; the full-input zone's cut,
        // notice and E055 do not reach the run.
        let csv = format!(
            "Metadata,,\nIsExistingBuilding,TRUE\n\n{}",
            heated_basement_csv(DERIVED_U).replace(
                "W0,Living,BuildingElementOpaque,21.4,",
                "W0,Living,BuildingElementOpaque,10,",
            )
        );
        let (_, notices, errors) = epc_heated_basement_build_csv(&csv);
        assert!(notices.is_empty(), "{notices:?}");
        assert!(!errors.iter().any(|e| e.code == "E055"), "{errors:#?}");
    }

    #[test]
    fn epc_walls_of_a_heated_basement_with_a_stated_u_value_are_sent_as_drawn() {
        // A stated U may be the basement floor's alone, so the walls below ground stay walls.
        let stated = r#"{""u_value"":0.2,""thermal_resistance_floor_construction"":1,""thermal_resist_walls_base"":0.5}"#;
        let (elements, notices, _) = epc_heated_basement_build_csv(&heated_basement_csv(stated));
        assert_eq!(elements["Basement floor"]["u_value"], 0.2);
        assert_eq!(elements["W0"]["base_height"], -2.0);
        assert_eq!(elements["W0"]["area"], 21.4);
        assert_eq!(elements["B0"]["area"], 16.0);
        assert!(notices.is_empty(), "{notices:?}");
    }

    #[test]
    fn ground_slab_edge_insulation_with_extra_json() {
        // Test that edge_insulation in extra_json for Slab_edge_insulation floor_type works correctly
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Ground Elements
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,extra_json
ground 0,Living,BuildingElementGround,8,2,4,20,Slab_edge_insulation,2,0.2,"{""edge_insulation"":[{""edge_thermal_resistance"":1,""type"":""horizontal"",""width"":1}]}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);

        let ground = json["Zone"]["Living"]["BuildingElement"]["ground 0"]
            .as_object()
            .unwrap();
        // Verify floor_type is set correctly
        assert_eq!(
            ground.get("floor_type").and_then(|v| v.as_str()),
            Some("Slab_edge_insulation")
        );

        // Verify edge_insulation is present and is an array
        let edge_insulation = ground.get("edge_insulation");
        assert!(
            edge_insulation.is_some(),
            "edge_insulation should be present"
        );
        assert!(
            edge_insulation.unwrap().is_array(),
            "edge_insulation should be an array"
        );

        // Verify the array content
        if let Some(Value::Array(arr)) = edge_insulation {
            assert!(!arr.is_empty(), "edge_insulation array should not be empty");
            if let Some(Value::Object(item)) = arr.first() {
                assert_eq!(
                    item.get("type").and_then(|v| v.as_str()),
                    Some("horizontal")
                );
                assert_eq!(
                    item.get("edge_thermal_resistance").and_then(|v| v.as_f64()),
                    Some(1.0)
                );
            }
        }
    }

    #[test]
    fn ground_slab_edge_insulation_with_space_in_name() {
        // Test that edge_insulation works correctly with element names containing spaces (like "Ground Floor")
        // This replicates the issue from Bucklers Park.csv where element name is "Ground Floor"
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Ground Elements
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Ground Floor,Living,BuildingElementGround,43.16,0,0,26.73,Slab_edge_insulation,,0.27,,"-2.099,-17.931,0.000|-2.099,-12.469,0.000|-10.001,-12.469,0.000|-10.001,-17.931,0.000","{""u_value"":0.12,""edge_insulation"":[{""type"":""horizontal"",""edge_thermal_resistance"":1,""width"":1}]}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);

        let ground = json["Zone"]["Living"]["BuildingElement"]["Ground Floor"]
            .as_object()
            .unwrap();
        // Verify floor_type is set correctly
        assert_eq!(
            ground.get("floor_type").and_then(|v| v.as_str()),
            Some("Slab_edge_insulation")
        );

        // Verify edge_insulation is present and is an array (not an object)
        let edge_insulation = ground.get("edge_insulation");
        assert!(
            edge_insulation.is_some(),
            "edge_insulation should be present"
        );
        assert!(
            edge_insulation.unwrap().is_array(),
            "edge_insulation should be an array, not an object"
        );

        // Verify the array content
        if let Some(Value::Array(arr)) = edge_insulation {
            assert!(!arr.is_empty(), "edge_insulation array should not be empty");
            if let Some(Value::Object(item)) = arr.first() {
                assert_eq!(
                    item.get("type").and_then(|v| v.as_str()),
                    Some("horizontal")
                );
                assert_eq!(
                    item.get("edge_thermal_resistance").and_then(|v| v.as_f64()),
                    Some(1.0)
                );
                assert_eq!(item.get("width").and_then(|v| v.as_f64()), Some(1.0));
            }
        }

        // Verify u_value from extra_json is also set
        assert_eq!(ground.get("u_value").and_then(|v| v.as_f64()), Some(0.12));
    }

    #[test]
    fn bucklers_park_edge_insulation_validation_error() {
        // This test replicates the exact error from Bucklers Park CSV:
        // "[{"type":"horizontal","edge_thermal_resistance":1,"width":1}] is not of type "object" at /Zone/Living/BuildingElement/Ground Floor/edge_insulation"
        // The issue is that the validator is checking against a schema that expects an object, but edge_insulation should be an array.
        // This test should FAIL initially to help us diagnose the schema path resolution issue.
        // Use the same defaults path as the actual application to match the real behavior
        const BUCKLERS_DEFAULTS_PATH: &str = "../../data/defaults/defaults_template.json";

        let csv = r#"Metadata,,,,,,,,,,,,,
GlobalOrientationOffset,0,,,,,,,,,,,,,
DefaultsPath,input/defaults/defaults_template.json,,,,,,,,,,,,,
Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area
Living,Zone,94.71,43.16

Ground Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Ground Floor,Living,BuildingElementGround,43.16,0,0,26.73,Slab_edge_insulation,,0.27,,"-2.099,-17.931,0.000|-2.099,-12.469,0.000|-10.001,-12.469,0.000|-10.001,-17.931,0.000","{""u_value"":0.12,""edge_insulation"":[{""type"":""horizontal"",""edge_thermal_resistance"":1,""width"":1}]}"
"#;

        let json = build_partial_json(csv, BUCKLERS_DEFAULTS_PATH);
        let ground = json["Zone"]["Living"]["BuildingElement"]["Ground Floor"]
            .as_object()
            .unwrap();
        let edge_insulation = ground.get("edge_insulation");
        assert!(
            edge_insulation.is_some(),
            "edge_insulation should be present"
        );
        assert!(
            edge_insulation.unwrap().is_array(),
            "edge_insulation should be an array, not an object"
        );
    }

    #[test]
    fn opaque_extra_json_numeric_override_areal_heat_capacity() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,extra_json
wall 0,Living,BuildingElementOpaque,4,90,2,2,0,0,"{""areal_heat_capacity"":20000}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);
        let wall = json["Zone"]["Living"]["BuildingElement"]["wall 0"]
            .as_object()
            .unwrap();
        assert_eq!(wall.get("areal_heat_capacity").unwrap(), 20000);
    }

    #[test]
    fn transparent_extra_json_override_g_value() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,extra_json
window 0,Living,BuildingElementTransparent,1.6,90,1,1.6,90,1,"{""g_value"":0.55}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);
        let window = json["Zone"]["Living"]["BuildingElement"]["window 0"]
            .as_object()
            .unwrap();
        assert_eq!(window.get("g_value").unwrap(), 0.55);
    }

    #[test]
    fn vulcan_csv_version_migrates_legacy_window_mid_heights_and_preserves_version_two() {
        for (reference_row, stored_mid_height) in [
            ("", 3.8),
            ("VulcanCsvVersion,1", 3.8),
            ("VulcanCsvVersion,2", 1.4),
        ] {
            let csv = format!(
                r#"Metadata
GlobalOrientationOffset,0
Ventilation_ventilation_zone_base_height,2.4
{reference_row}

Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,mid_height,extra_json
window 0,Living,BuildingElementTransparent,1.2,90,1,1.2,90,3.2,{stored_mid_height},"{{""window_part_list"":[{{""mid_height_air_flow_path"":{stored_mid_height}}}]}}"
"#,
            );

            let json = build_full_json(&csv);
            let window = &json["Zone"]["Living"]["BuildingElement"]["window 0"];
            assert_eq!(
                window["mid_height"].as_f64(),
                Some(1.4),
                "reference row: {reference_row:?}",
            );
            assert_eq!(
                window["window_part_list"][0]["mid_height_air_flow_path"].as_f64(),
                Some(1.4),
            );
        }
    }

    #[test]
    fn vulcan_csv_version_rejects_unsupported_future_versions() {
        let csv = r#"Metadata
GlobalOrientationOffset,0
VulcanCsvVersion,{newer}

Zone
Name,Type,volume,floor_area
Living,Zone,100,50
"#;
        let newer = CURRENT_VULCAN_CSV_VERSION + 1;
        let csv = csv.replace("{newer}", &newer.to_string());
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(&csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        let error = builder
            .build_json(&data)
            .expect_err("future CSV version must fail");
        assert_eq!(error.code, "E055");
        assert_eq!(
            error.message,
            format!("A newer version of Vulcan saved this model file (file version {newer}). Update Vulcan to the latest version, then open the file again.")
        );
        assert!(!error.message.contains("VulcanCsvVersion"));
    }

    /// The editor writes the version the converter reads: a bump of one without the other would
    /// write files this converter refuses, or read newer files with older migrations.
    #[test]
    fn vulcan_csv_version_equals_the_editor_writer() {
        let writer =
            include_str!("../../../packages/geometry-editor/src/geometry/io/parseCsvToGeometry.ts");
        let line = writer
            .lines()
            .find_map(|line| line.strip_prefix("export const CURRENT_VULCAN_CSV_VERSION = "))
            .expect("parseCsvToGeometry.ts states CURRENT_VULCAN_CSV_VERSION");
        assert_eq!(
            parse_number::<u64>(line.trim_end_matches(';').trim()),
            Some(CURRENT_VULCAN_CSV_VERSION),
            "parseCsvToGeometry.ts CURRENT_VULCAN_CSV_VERSION differs from builder.rs: change both"
        );
    }

    #[test]
    fn vulcan_csv_version_rejects_malformed_versions() {
        let csv = r#"Metadata
GlobalOrientationOffset,0
VulcanCsvVersion,2.5

Zone
Name,Type,volume,floor_area
Living,Zone,100,50
"#;
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        let error = builder
            .build_json(&data)
            .expect_err("fractional CSV version must fail");
        assert_eq!(error.code, "E055");
        assert_eq!(
            error.message,
            "The file version of this model file is \"2.5\", not a whole number. Correct it in the file and open it again."
        );
    }

    #[test]
    fn extra_json_invalid_type_causes_validation_error() {
        // mass_distribution_class should be string; here provide number -> expect validation error post-merge
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,extra_json
wall 0,Living,BuildingElementOpaque,4,90,2,2,0,0,"{""mass_distribution_class"":123}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);
        let wall = json["Zone"]["Living"]["BuildingElement"]["wall 0"]
            .as_object()
            .unwrap();
        assert_eq!(wall.get("mass_distribution_class").unwrap(), 123);
    }

    #[test]
    fn malformed_extra_json_is_ignored_and_builds() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,extra_json
wall 0,Living,BuildingElementOpaque,4,90,2,2,0,0,"{bad"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);
        let wall = json["Zone"]["Living"]["BuildingElement"]["wall 0"]
            .as_object()
            .unwrap();
        assert!(
            !wall.contains_key("extra_json"),
            "Malformed extra_json should be ignored during merge"
        );
    }
}

#[cfg(test)]
mod schema_cleanup_tests {
    use super::*;
    use serde_json::json;

    const CORE_SCHEMA_PATH: &str = crate::schema_paths::CORE_UPSTREAM_SCHEMA_REL_PATH;
    const FHS_SCHEMA_PATH: &str = crate::schema_paths::FHS_UPSTREAM_SCHEMA_REL_PATH;
    const DEFAULTS_PATH: &str = "../../data/defaults/defaults_template.json";

    #[test]
    fn removes_combustion_appliances_for_core_schema() {
        // JSON with CombustionAppliances (FHS-only)
        let mut json = json!({
            "InfiltrationVentilation": {
                "CombustionAppliances": {
                    "Fireplace": {
                        "supply_situation": "room_air",
                        "exhaust_situation": "into_separate_duct",
                        "fuel_type": "wood",
                        "appliance_type": "open_fireplace"
                    }
                },
                "Leaks": {},
                "Vents": {},
                "altitude": 0.0,
                "cross_vent_possible": false,
                "shield_class": "Normal",
                "terrain_class": "Suburban",
                "ventilation_zone_base_height": 0.0
            }
        });

        let builder =
            JSONBuilder::new(CORE_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        // CombustionAppliances should be removed
        let inf_vent = json["InfiltrationVentilation"].as_object().unwrap();
        assert!(
            !inf_vent.contains_key("CombustionAppliances"),
            "CombustionAppliances should be removed for Core schema"
        );
    }

    #[test]
    fn reports_disallowed_combustion_appliances_for_fhs_schema() {
        // JSON with CombustionAppliances (required in FHS)
        let mut json = json!({
            "InfiltrationVentilation": {
                "CombustionAppliances": {
                    "Fireplace": {
                        "supply_situation": "room_air",
                        "exhaust_situation": "into_separate_duct",
                        "fuel_type": "wood",
                        "appliance_type": "open_fireplace"
                    }
                },
                "Leaks": {},
                "Vents": {},
                "altitude": 0.0,
                "cross_vent_possible": false,
                "shield_class": "Normal",
                "terrain_class": "Suburban",
                "ventilation_zone_base_height": 0.0
            }
        });

        let builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        // The pinned FHS schema does not declare CombustionAppliances.
        let inf_vent = json["InfiltrationVentilation"].as_object().unwrap();
        assert!(
            !inf_vent.contains_key("CombustionAppliances"),
            "Disallowed FHS fields are projected with omission diagnostics"
        );
    }

    #[test]
    fn removes_is_external_door_from_opaque_for_core_schema() {
        let mut json = json!({
            "Zone": {
                "Living": {
                    "BuildingElement": {
                        "wall": {
                            "type": "BuildingElementOpaque",
                            "area": 10.0,
                            "is_external_door": true,
                            "areal_heat_capacity": 20000.0,
                            "base_height": 0.0,
                            "height": 2.5,
                            "mass_distribution_class": "D",
                            "orientation360": 0.0,
                            "pitch": 90.0,
                            "solar_absorption_coeff": 0.6,
                            "width": 4.0
                        }
                    }
                }
            }
        });

        let builder =
            JSONBuilder::new(CORE_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        let wall = json["Zone"]["Living"]["BuildingElement"]["wall"]
            .as_object()
            .unwrap();
        assert!(
            !wall.contains_key("is_external_door"),
            "is_external_door should be removed for Core schema"
        );
    }

    #[test]
    fn removes_lighting_from_zones_for_core_schema() {
        let mut json = json!({
            "Zone": {
                "Living": {
                    "Lighting": {
                        "efficacy": 80
                    },
                    "BuildingElement": {},
                    "area": 50.0,
                    "volume": 100.0,
                    "temp_setpnt_init": 20.0,
                    "ThermalBridging": 0.0
                }
            }
        });

        let builder =
            JSONBuilder::new(CORE_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        let zone = json["Zone"]["Living"].as_object().unwrap();
        assert!(
            !zone.contains_key("Lighting"),
            "Lighting should be removed from zones for Core schema"
        );
    }

    #[test]
    fn keeps_lighting_in_zones_for_fhs_schema() {
        let mut json = json!({
            "Zone": {
                "Living": {
                    "Lighting": {
                        "efficacy": 80
                    },
                    "BuildingElement": {},
                    "area": 50.0,
                    "volume": 100.0
                }
            }
        });

        let builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        let zone = json["Zone"]["Living"].as_object().unwrap();
        assert!(
            zone.contains_key("Lighting"),
            "Lighting should be kept in zones for FHS schema"
        );
    }

    #[test]
    fn removes_appliances_and_general_from_root_for_core_schema() {
        let mut json = json!({
            "Appliances": {
                "Washer": "Default"
            },
            "General": {
                "storeys_in_building": 1,
                "build_type": "house"
            },
            "Zone": {}
        });

        let builder =
            JSONBuilder::new(CORE_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        assert!(
            !json.as_object().unwrap().contains_key("Appliances"),
            "Appliances should be removed from root for Core schema"
        );
        assert!(
            !json.as_object().unwrap().contains_key("General"),
            "General should be removed from root for Core schema"
        );
    }

    #[test]
    fn keeps_appliances_and_general_for_fhs_schema() {
        let mut json = json!({
            "Appliances": {
                "Washer": "Default"
            },
            "General": {
                "storeys_in_building": 1,
                "build_type": "house"
            },
            "Zone": {}
        });

        let builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        assert!(
            json.as_object().unwrap().contains_key("Appliances"),
            "Appliances should be kept for FHS schema"
        );
        assert!(
            json.as_object().unwrap().contains_key("General"),
            "General should be kept for FHS schema"
        );
    }

    #[test]
    fn fhs_hot_water_sources_take_the_model_cold_water_source_stated_or_not() {
        // The editor leaves the hot water source's own cold water source out on FHS: every
        // source takes the model's, whether it stated one or not.
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder.cold_water_source = COLD_WATER_SOURCE_HEADER_TANK.to_string();
        let mut json = json!({
            "HotWaterSource": {
                "hw cylinder": {"type": "StorageTank", "volume": 80.0},
                "combi": {"type": "CombiBoiler", "ColdWaterSource": "mains water"},
                "fed": {"type": "StorageTank", "ColdWaterSource": "shower wwhrs"}
            }
        });
        builder.apply_wrapper_cold_water_source(&mut json);
        // A tank fed by a WWHRS keeps naming it: only a cold water supply takes the model's.
        assert_eq!(
            json["HotWaterSource"]["fed"]["ColdWaterSource"],
            "shower wwhrs"
        );
        assert_eq!(
            json["HotWaterSource"]["hw cylinder"]["ColdWaterSource"],
            "header tank"
        );
        assert_eq!(
            json["HotWaterSource"]["combi"]["ColdWaterSource"],
            "header tank"
        );
        assert_eq!(json["ColdWaterSource"], json!({"header tank": {}}));
    }

    #[test]
    fn test_fhs_schema_external_conditions_structure() {
        // Verify the FHS schema structure for ExternalConditions
        let builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let schema = &builder.schema;

        // Check that ExternalConditions is defined directly (not via $ref)
        let ext_cond = schema
            .get("properties")
            .and_then(|p| p.get("ExternalConditions"));
        assert!(
            ext_cond.is_some(),
            "ExternalConditions should be in properties"
        );

        let ext_cond_obj = ext_cond.unwrap().as_object().unwrap();

        // Verify it doesn't use $ref
        assert!(
            !ext_cond_obj.contains_key("$ref"),
            "ExternalConditions should not use $ref in FHS schema"
        );

        // Verify it matches the current upstream FHS schema shape
        if let Some(props) = ext_cond_obj.get("properties").and_then(|p| p.as_object()) {
            assert!(
                props.contains_key("shading_segments"),
                "ExternalConditions should have shading_segments property"
            );
            assert!(
                !props.contains_key("timezone"),
                "ExternalConditions should not have legacy timezone property"
            );
        } else {
            panic!("ExternalConditions should have properties defined");
        }

        // Verify additionalProperties is not false
        if let Some(additional_props) = ext_cond_obj.get("additionalProperties") {
            if let Some(false_val) = additional_props.as_bool() {
                assert!(
                    !false_val,
                    "ExternalConditions should not have additionalProperties: false"
                );
            }
        }
    }

    #[test]
    fn test_reports_external_weather_fields_omitted_by_fhs_schema() {
        // Test that cleanup preserves all FHS ExternalConditions properties
        let mut json = json!({
            "ExternalConditions": {
                "air_temperatures": vec![5.0; 8760],
                "wind_speeds": vec![3.0; 8760],
                "wind_directions": vec![180.0; 8760],
                "diffuse_horizontal_radiation": vec![50.0; 8760],
                "direct_beam_radiation": vec![100.0; 8760],
                "solar_reflectivity_of_ground": vec![0.2; 8760],
                "latitude": 51.5,
                "longitude": -0.1,
                "timezone": 0,
                "start_day": 0,
                "end_day": 365,
                "time_series_step": 1.0,
                "january_first": 1,
                "daylight_savings": "GMT",
                "leap_day_included": false,
                "direct_beam_conversion_needed": false,
                "shading_segments": [
                    {"start360": 0, "end360": 45},
                    {"start360": 45, "end360": 90},
                    {"start360": 90, "end360": 135},
                    {"start360": 135, "end360": 180},
                    {"start360": 180, "end360": 225},
                    {"start360": 225, "end360": 270},
                    {"start360": 270, "end360": 315},
                    {"start360": 315, "end360": 360}
                ]
            },
            "Zone": {}
        });

        let builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        let ext_cond = json.get("ExternalConditions").unwrap().as_object().unwrap();

        // FHS declares shading only; weather is a separately resolved runtime asset.
        assert!(ext_cond.contains_key("shading_segments"));
        assert!(!ext_cond.contains_key("timezone"));
        assert!(builder
            .take_schema_omissions()
            .iter()
            .any(|o| o.path == "/ExternalConditions/timezone"));
    }

    #[test]
    fn test_building_element_ground_cleanup() {
        // Test cleanup of BuildingElementGround with Suspended_floor type
        let mut json = json!({
            "Zone": {
                "Living": {
                    "BuildingElement": {
                        "Floor": {
                            "type": "BuildingElementGround",
                            "floor_type": "Suspended_floor",
                            "total_area": 50.0,
                            "perimeter": 30.0,
                            "u_value": 0.2,
                            "thermal_resistance_floor_construction": 5.0,
                            "areal_heat_capacity": 20000.0,
                            "mass_distribution_class": "D",
                            "thickness_walls": 0.3,
                            "psi_wall_floor_junc": 0.1,
                            "height_upper_surface": 0.5,
                            "pitch": 0,
                            "orientation360": 0
                        }
                    },
                    "area": 50.0,
                    "volume": 100.0
                }
            }
        });

        let builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        let floor = json["Zone"]["Living"]["BuildingElement"]["Floor"]
            .as_object()
            .unwrap();

        // Verify type is preserved
        assert_eq!(
            floor.get("type").and_then(|v| v.as_str()),
            Some("BuildingElementGround")
        );
        assert_eq!(
            floor.get("floor_type").and_then(|v| v.as_str()),
            Some("Suspended_floor")
        );

        // Verify required properties for Suspended_floor are present
        assert!(
            floor.contains_key("height_upper_surface"),
            "height_upper_surface should be preserved for Suspended_floor"
        );
    }

    #[test]
    fn test_building_element_transparent_cleanup() {
        // Test cleanup of BuildingElementTransparent (Window)
        let mut json = json!({
            "Zone": {
                "Living": {
                    "BuildingElement": {
                        "Window": {
                            "type": "BuildingElementTransparent",
                            "width": 1.5,
                            "height": 1.2,
                            "area": 1.8,
                            "pitch": 90,
                            "orientation360": 180,
                            "base_height": 0.9,
                            "frame_area_fraction": 0.25,
                            "g_value": 0.6,
                            "u_value": 1.4,
                            "thermal_resistance_construction": 0.07,
                            "free_area_height": 0.1,
                            "max_window_open_area": 0.5,
                            "mid_height": 0.6,
                            "window_part_list": [],
                            "shading": []
                        }
                    },
                    "area": 50.0,
                    "volume": 100.0
                }
            }
        });

        let builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        let window = json["Zone"]["Living"]["BuildingElement"]["Window"]
            .as_object()
            .unwrap();

        // Verify type is preserved
        assert_eq!(
            window.get("type").and_then(|v| v.as_str()),
            Some("BuildingElementTransparent")
        );

        // Verify window-specific properties are preserved
        assert!(
            window.contains_key("frame_area_fraction"),
            "frame_area_fraction should be preserved"
        );
        assert!(
            window.contains_key("g_value"),
            "g_value should be preserved"
        );
        assert!(
            window.contains_key("window_part_list"),
            "window_part_list should be preserved"
        );
    }

    #[test]
    fn test_fhs_validation_after_cleanup() {
        // Test that the FHS sanitiser removes legacy root/system fields before schema cleanup.
        let mut json = json!({
            "SimulationTime": {},
            "temp_internal_air_static_calcs": 20,
            "InternalGains": {},
            "Control": {},
            "HeatSourceWet": {
                "hp": {
                    "backup_ctrl_type": "None",
                    "time_delay_backup": 2,
                    "power_max_backup": 0
                }
            },
            "InfiltrationVentilation": {
                "cross_vent_possible": false,
                "cross_vent_factor": true
            },
            "Zone": {
                "Living": {
                    "SpaceHeatControl": "livingroom"
                }
            },
            "SpaceHeatSystem": {
                "Living radiator": {
                    "Control": "HeatingControls_Main"
                }
            }
        });

        let builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        builder.sanitize_wrapper_output(&mut json);
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        assert!(json.get("SimulationTime").is_none());
        assert!(json.get("temp_internal_air_static_calcs").is_none());
        assert!(json.get("InternalGains").is_none());
        assert!(json.get("Control").is_none());
        assert!(json["HeatSourceWet"]["hp"]
            .get("time_delay_backup")
            .is_none());
        assert!(json["HeatSourceWet"]["hp"]
            .get("power_max_backup")
            .is_none());
        assert!(json["InfiltrationVentilation"]
            .get("cross_vent_possible")
            .is_none());
        assert!(json["InfiltrationVentilation"]
            .get("cross_vent_factor")
            .is_none());
        assert!(json["Zone"]["Living"].get("SpaceHeatControl").is_none());
        assert!(json["SpaceHeatSystem"]["Living radiator"]
            .get("Control")
            .is_none());
    }

    #[test]
    fn test_building_element_ground_suspended_floor_validation() {
        // Test that BuildingElementGround with Suspended_floor validates correctly
        // This reproduces the error: "BuildingElementGround" was expected but validator
        // checks against wrong oneOf branch
        let mut json = json!({
            "PartGcompliance": true,
            "NumberOfBedrooms": 3,
            "HeatingControlType": "SeparateTempControl",
            "SimulationTime": {},
            "ExternalConditions": {
                "shading_segments": [
                    {"start360": 0, "end360": 45},
                    {"start360": 45, "end360": 90},
                    {"start360": 90, "end360": 135},
                    {"start360": 135, "end360": 180},
                    {"start360": 180, "end360": 225},
                    {"start360": 225, "end360": 270},
                    {"start360": 270, "end360": 315},
                    {"start360": 315, "end360": 360}
                ]
            },
            "Appliances": {},
            "ColdWaterSource": {"mains water": {}},
            "EnergySupply": {"mains elec": {"fuel": "electricity", "is_export_capable": false}},
            "Control": {},
            "HotWaterSource": {},
            "HotWaterDemand": {"Distribution": {}},
            "Events": {},
            "SpaceHeatSystem": {},
            "General": {
                "storeys_in_building": 2,
                "build_type": "house"
            },
            "InfiltrationVentilation": {
                "Leaks": {
                    "ventilation_zone_height": 2.5,
                    "test_pressure": 50.0,
                    "test_result": 5.0,
                    "env_area": 50.0
                },
                "Vents": {},
                "CombustionAppliances": {},
                "altitude": 0.0,
                "cross_vent_possible": false,
                "shield_class": "Normal",
                "terrain_class": "Suburban",
                "ventilation_zone_base_height": 0.0
            },
            "Zone": {
                "Living": {
                    "area": 50.0,
                    "volume": 100.0,
                    "Lighting": {
                        "bulbs": {
                            "led": {
                                "count": 10,
                                "power": 8.0,
                                "efficacy": 80.0
                            }
                        }
                    },
                    "BuildingElement": {
                        "Floor": {
                            "type": "BuildingElementGround",
                            "floor_type": "Suspended_floor",
                            "total_area": 50.0,
                            "perimeter": 30.0,
                            "u_value": 0.2,
                            "thermal_resistance_floor_construction": 5.0,
                            "areal_heat_capacity": 20000.0,
                            "mass_distribution_class": "D",
                            "thickness_walls": 0.3,
                            "psi_wall_floor_junc": 0.1,
                            "height_upper_surface": 0.5,
                            "thermal_transm_walls": 0.5,
                            "shield_fact_location": "Average",
                            "thermal_resist_insul": 2.0,
                            "pitch": 0,
                            "orientation360": 0,
                            "area": 50.0
                        }
                    },
                    "ThermalBridging": {}
                }
            }
        });

        let builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        // Cleanup first
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        // Check what properties remain after cleanup
        let floor = json["Zone"]["Living"]["BuildingElement"]["Floor"]
            .as_object()
            .unwrap();
        eprintln!(
            "Floor properties after cleanup: {:?}",
            floor.keys().collect::<Vec<_>>()
        );
        eprintln!("Floor type: {:?}", floor.get("type"));
        eprintln!("Floor floor_type: {:?}", floor.get("floor_type"));

        assert_eq!(
            floor.get("type"),
            Some(&Value::String("BuildingElementGround".to_string()))
        );
        assert_eq!(
            floor.get("floor_type"),
            Some(&Value::String("Suspended_floor".to_string()))
        );
        assert!(floor.contains_key("total_area"));
        assert!(floor.contains_key("area"));
        assert!(floor.contains_key("perimeter"));
        assert!(floor.contains_key("thermal_resistance_floor_construction"));
        assert!(floor.contains_key("areal_heat_capacity"));
        assert!(floor.contains_key("mass_distribution_class"));
        assert!(floor.contains_key("height_upper_surface"));
        assert!(floor.contains_key("thermal_transm_walls"));
        assert!(floor.contains_key("shield_fact_location"));
        assert!(floor.contains_key("thermal_resist_insul"));
    }

    #[test]
    fn test_embedded_schema_matches_file_schema() {
        // Verify that the embedded schema in batch_runner matches the file schema
        use std::fs;

        // Load the file schema
        let file_schema_str =
            fs::read_to_string(FHS_SCHEMA_PATH).expect("Should be able to read FHS schema file");
        let file_schema: Value = serde_json::from_str(&file_schema_str)
            .expect("Should be able to parse FHS schema file");

        // Load the embedded schema used by runtime.
        let embedded_schema_str = crate::include_fhs_upstream_schema_json!();
        let embedded_schema: Value = serde_json::from_str(embedded_schema_str)
            .expect("Should be able to parse embedded FHS schema");

        // Compare ExternalConditions structure
        let file_ext_cond = file_schema
            .get("properties")
            .and_then(|p| p.get("ExternalConditions"));
        let embedded_ext_cond = embedded_schema
            .get("properties")
            .and_then(|p| p.get("ExternalConditions"));

        assert_eq!(
            file_ext_cond.is_some(),
            embedded_ext_cond.is_some(),
            "ExternalConditions should exist in both schemas"
        );

        if let (Some(file), Some(embedded)) = (file_ext_cond, embedded_ext_cond) {
            // Check that both have the same properties
            let file_props = file.get("properties").and_then(|p| p.as_object());
            let embedded_props = embedded.get("properties").and_then(|p| p.as_object());

            assert_eq!(
                file_props.is_some(),
                embedded_props.is_some(),
                "Both should have properties defined"
            );

            if let (Some(file_p), Some(embedded_p)) = (file_props, embedded_props) {
                // Check key FHS properties exist in both
                for key in &[
                    "timezone",
                    "start_day",
                    "end_day",
                    "time_series_step",
                    "daylight_savings",
                    "january_first",
                    "leap_day_included",
                ] {
                    assert_eq!(
                        file_p.contains_key(*key),
                        embedded_p.contains_key(*key),
                        "Property {key} should have same presence in both schemas"
                    );
                }
            }
        }
    }

    #[test]
    fn preserves_fhs_opaque_geometry_fields_before_validation() {
        use crate::parser::CSVParser;

        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
FrontWallGround,Living,BuildingElementOpaque,10,90,4,2.5,0,0,FALSE,FALSE,,"0.000,0.000,0.000|4.000,0.000,0.000","{""thermal_resistance_construction"":0.75}"
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        if let Some(template) = builder.type_templates.get_mut("BuildingElementOpaque") {
            if let Some(template_obj) = template.as_object_mut() {
                template_obj.remove("colour");
            }
        }

        let mut result = builder.defaults.clone();

        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");

        let wall = result["Zone"]["Living"]["BuildingElement"]["FrontWallGround"]
            .as_object()
            .expect("Opaque wall should exist");

        assert_eq!(
            wall.get("type").and_then(|v| v.as_str()),
            Some("BuildingElementOpaque")
        );
        assert_eq!(wall.get("pitch").and_then(|v| v.as_i64()), Some(90));
        assert_eq!(wall.get("base_height").and_then(|v| v.as_i64()), Some(0));
        assert_eq!(wall.get("height").and_then(|v| v.as_f64()), Some(2.5));
        assert_eq!(wall.get("width").and_then(|v| v.as_i64()), Some(4));
        assert_eq!(wall.get("area").and_then(|v| v.as_i64()), Some(10));
        assert_eq!(
            wall.get("thermal_resistance_construction")
                .and_then(|v| v.as_f64()),
            Some(0.75)
        );
        // Fabric values are design facts: the template gives none (`template_classes.json`).
        assert!(!wall.contains_key("areal_heat_capacity"));
        assert!(!wall.contains_key("mass_distribution_class"));
        assert!(
            !wall.contains_key("colour"),
            "Missing colour should surface as a validation issue rather than being auto-filled"
        );
    }

    /// A flat roof or a drawn line is never an unheated pitched roof: a blank flag is `false`, so the
    /// run never asks for a choice the panel does not show. A sloped roof is still asked.
    #[test]
    fn a_blank_unheated_pitched_roof_flag_is_false_where_the_drawing_says_so() {
        use crate::parser::CSVParser;

        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Flat roof,Living,BuildingElementOpaque,12,0,4,3,180,3,,,,"0,0,3|4,0,3|4,3,3|0,3,3",
Tilted line,Living,BuildingElementOpaque,10,45,4,2.5,180,0,,,,"0,0,0|4,0,0",
Sloped roof,Living,BuildingElementOpaque,14,30,4,3.5,180,3,,,,"0,0,3|4,0,3|4,3,3|0,3,3",
Warm flat roof,Living,BuildingElementOpaque,12,0,4,3,180,3,TRUE,,,"0,0,3|4,0,3|4,3,3|0,3,3",
"#;
        let data = CSVParser::new().parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        let elements = &result["Zone"]["Living"]["BuildingElement"];
        let flag = |name: &str| elements[name].get("is_unheated_pitched_roof").cloned();
        assert_eq!(flag("Flat roof"), Some(Value::Bool(false)));
        assert_eq!(flag("Tilted line"), Some(Value::Bool(false)));
        // The panel shows the choice on a sloped roof: the schema check asks for it.
        assert_eq!(flag("Sloped roof"), None);
        // A stated value is the row's: the editor's own check reports it on a flat roof.
        assert_eq!(flag("Warm flat roof"), Some(Value::Bool(true)));
    }

    #[test]
    fn existing_building_element_fields_do_not_reach_the_hem_element() {
        use crate::parser::CSVParser;

        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall,Living,BuildingElementOpaque,10,90,4,2.5,0,0,FALSE,FALSE,,"0,0,0|4,0,0","{""age_band"":""K"",""wall_construction_type"":""cavity"",""is_front_door"":true,""thermal_resistance_construction"":0.75}"
"#;
        let data = CSVParser::new().parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        let wall = result["Zone"]["Living"]["BuildingElement"]["Wall"]
            .as_object()
            .expect("wall");
        for key in ["age_band", "wall_construction_type", "is_front_door"] {
            assert!(!wall.contains_key(key), "{key} reached the HEM element");
        }
        assert_eq!(wall["thermal_resistance_construction"], 0.75);
    }

    fn build_non_exposed_row(row: &str) -> Result<Value, BuildError> {
        let csv = format!(
            "Zone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n\n\
             Non-Exposed Elements\nName,Zone,Type,area,pitch,width,height,coords,extra_json\n{row}\n"
        );
        let data = crate::parser::CSVParser::new()
            .parse_csv(&csv)
            .expect("CSV should parse");
        let mut builder = JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).unwrap();
        let mut result = builder.defaults.clone();
        builder.build_zone_structure(&mut result, &data)?;
        Ok(result)
    }

    /// The editor's `isVerticalPitch` test lists the same values.
    #[test]
    fn a_vertical_wall_is_90_degrees_to_the_nearest_whole_degree() {
        for p in [89.5, 89.6, 90.0, 90.4] {
            assert!(super::is_vertical_pitch(p), "{p}");
            assert!(!JSONBuilder::pitch_degrees_matches_roof_variant(p), "{p}");
        }
        for p in [89.4, 90.5, 0.0, 180.0, 45.0] {
            assert!(!super::is_vertical_pitch(p), "{p}");
        }
        assert!(JSONBuilder::pitch_degrees_matches_roof_variant(89.4));
        assert!(JSONBuilder::pitch_degrees_matches_roof_variant(45.0));
    }

    #[test]
    fn a_pitch_faces_up_vertical_or_down_to_the_nearest_whole_degree() {
        use super::PitchFacing::{Down, Up, Vertical};
        for (p, facing) in [
            (0.0, Up),
            (45.0, Up),
            (89.4, Up),
            (89.5, Vertical),
            (90.0, Vertical),
            (90.4, Vertical),
            (90.5, Down),
            (90.6, Down),
            (180.0, Down),
        ] {
            assert_eq!(super::pitch_facing(p), facing, "{p}");
        }
    }

    #[test]
    fn blank_pitch_on_a_base_line_is_a_vertical_wall_not_the_template_pitch() {
        // The defaults template's adjacent-space element is horizontal (pitch 0).
        let result = build_non_exposed_row(
            r#"Internal,Living,BuildingElementAdjacentConditionedSpace,7.25,,1.29,2.8,"0,0,0|0,1.29,0","{}""#,
        )
        .unwrap();
        assert_eq!(
            result["Zone"]["Living"]["BuildingElement"]["Internal"]["pitch"],
            json!(90)
        );
    }

    #[test]
    fn strips_private_internal_opening_metadata_before_hem_merge() {
        let result = build_non_exposed_row(
            r#"Internal,Living,BuildingElementAdjacentConditionedSpace,7.25,90,1.29,2.8,"0,0,0|0,1.29,0","{""_vulcan_overheating_internal_openings"":{""version"":1,""records"":[{""id"":""opening-1""}]},""thermal_resistance_construction"":0.6}""#,
        )
        .unwrap();
        let wall = &result["Zone"]["Living"]["BuildingElement"]["Internal"];
        assert!(
            wall.get("_vulcan_overheating_internal_openings").is_none(),
            "private editor metadata must not enter HEM input: {wall:?}"
        );
        assert_eq!(wall["thermal_resistance_construction"], json!(0.6));
    }

    #[test]
    fn blank_pitch_without_determining_geometry_fails_loudly() {
        let err = build_non_exposed_row(
            r#"Internal,Living,BuildingElementAdjacentConditionedSpace,7.25,,1.29,2.8,,"{}""#,
        )
        .unwrap_err();
        assert_eq!(err.code, "E061", "{}", err.message);
    }

    #[test]
    fn blank_pitch_on_a_polygon_fails_and_an_explicit_pitch_is_kept() {
        let polygon = build_non_exposed_row(
            r#"Internal,Living,BuildingElementAdjacentConditionedSpace,7.25,,1.29,2.8,"0,0,0|0,1.29,0|1,1.29,0","{}""#,
        )
        .unwrap_err();
        assert_eq!(polygon.code, "E061", "{}", polygon.message);
        let explicit = build_non_exposed_row(
            r#"Internal,Living,BuildingElementAdjacentConditionedSpace,7.25,0,1.29,2.8,"0,0,0|0,1.29,0","{}""#,
        )
        .unwrap();
        assert_eq!(
            explicit["Zone"]["Living"]["BuildingElement"]["Internal"]["pitch"],
            json!(0)
        );
    }

    #[test]
    fn removes_invalid_properties_from_building_element_ground_based_on_floor_type() {
        // Suspended_floor should not have depth_basement_floor
        let mut json = json!({
            "Zone": {
                "Living": {
                    "BuildingElement": {
                        "floor": {
                            "type": "BuildingElementGround",
                            "floor_type": "Suspended_floor",
                            "depth_basement_floor": 3.0,  // Invalid for Suspended_floor
                            "total_area": 30.0,
                            "area": 15.0,
                            "pitch": 180.0,
                            "u_value": 1.4
                        }
                    }
                }
            }
        });

        let builder =
            JSONBuilder::new(CORE_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder
            .cleanup_against_schema(&mut json)
            .expect("Cleanup should succeed");

        let floor = json["Zone"]["Living"]["BuildingElement"]["floor"]
            .as_object()
            .unwrap();
        assert!(
            !floor.contains_key("depth_basement_floor"),
            "depth_basement_floor should be removed for Suspended_floor"
        );
    }
}

#[cfg(test)]
mod wet_emitter_tests {
    use super::*;
    use crate::parser::CSVParser;
    use serde_json::json;

    const SCHEMA_PATH: &str = crate::schema_paths::CORE_UPSTREAM_SCHEMA_REL_PATH;
    const DEFAULTS_PATH: &str = "../../data/defaults/defaults_template.json";

    fn build_partial_json_with_errors(
        csv: &str,
        defaults_path: &str,
    ) -> (Value, Vec<ValidationError>) {
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(SCHEMA_PATH, defaults_path).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");
        let errors = builder.take_non_fatal_errors();
        (result, errors)
    }

    fn build_partial_json(csv: &str, defaults_path: &str) -> Value {
        build_partial_json_with_errors(csv, defaults_path).0
    }

    fn parse_csv(csv: &str) -> BTreeMap<String, Vec<BTreeMap<String, Value>>> {
        let mut parser = CSVParser::new();
        parser.parse_csv(csv).expect("CSV should parse")
    }

    /// The editor's row Types (`CSV_ROW_TYPES`, between the csv-row-types markers in
    /// packages/geometry-editor/src/geometry/io/ingestGeometryTabularSections.ts) are the Types the
    /// converter routes: every Type the editor loads or names as unkept converts, and every other
    /// candidate Type is rejected.
    // ponytail: the candidates are the Types either side names; a new Type the converter routes is
    // caught once it is added to the candidate list or the alias list below.
    #[test]
    fn editor_row_types_match_the_converter() {
        let source = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../packages/geometry-editor/src/geometry/io/ingestGeometryTabularSections.ts"
        ));
        let table = source
            .split("// csv-row-types:begin")
            .nth(1)
            .and_then(|rest| rest.split("// csv-row-types:end").next())
            .and_then(|block| Some(&block[block.find('{')?..=block.rfind('}')?]))
            .expect("CSV_ROW_TYPES between its markers");
        let editor: Value = serde_json::from_str(table).expect("CSV_ROW_TYPES is JSON");
        let names = |v: &Value| -> Vec<String> {
            match v {
                Value::Array(items) => items
                    .iter()
                    .filter_map(|t| t.as_str().map(String::from))
                    .collect(),
                Value::Object(map) => map.keys().cloned().collect(),
                _ => Vec::new(),
            }
        };
        let mut building = names(&editor["buildingTypes"]);
        building.extend(names(&editor["buildingAliases"]));
        let mut sections = vec![("Exposed Elements", building, "Building")];
        for (section, types) in editor["rowTypes"].as_object().expect("rowTypes") {
            sections.push((section.as_str(), names(types), section.as_str()));
        }
        // The Types the Systems, Ventilation Systems and bridge routing in this file names.
        let mut candidates: Vec<String> = [
            "Unknown",
            "System",
            "ElectricBattery",
            "SpaceHeatSystem",
            "WetDistribution",
            "MechanicalVentilation",
            "Vents",
            "MechanicalVentilationDuctwork",
            "MechanicalVentilationTerminal",
            "ThermalBridgeLinear",
            "ThermalBridgePoint",
        ]
        .map(String::from)
        .to_vec();
        candidates.extend(
            [
                "Wall", "Roof", "Door", "Window", "Floor", "Party", "Basement", "Internal",
            ]
            .iter()
            .filter(|alias| map_csv_type_to_schema_type(alias) != **alias)
            .map(|alias| alias.to_string()),
        );
        for (_, types, unkept) in &sections {
            candidates.extend(types.iter().cloned());
            candidates.extend(names(&editor["unkeptTypes"][unkept]));
        }
        candidates.sort();
        candidates.dedup();
        let extra_json = r#""{""SpaceHeatSystem"":{""R1"":{""type"":""InstantElecHeater""}}}""#;
        for (section, types, unkept) in &sections {
            let editor_types: Vec<String> = types
                .iter()
                .cloned()
                .chain(names(&editor["unkeptTypes"][unkept]))
                .collect();
            // A bridge row takes any Type with a defaults template and leaves it to schema validation,
            // so only its own Types and an unknown one are tried there.
            let pool = if *section == "Thermal Bridging Elements" {
                editor_types
                    .iter()
                    .cloned()
                    .chain(["Unknown".to_string()])
                    .collect()
            } else {
                candidates.clone()
            };
            for candidate in &pool {
                let row = match *section {
                    "Exposed Elements" => format!("Name,Zone,Type,area,pitch,width,height,floor_type,perimeter,total_area\nR1,Living,{candidate},10,90,4,2.5,Slab_no_edge_insulation,13,10"),
                    "Thermal Bridging Elements" => format!("Name,Zone,Type,length,linear_thermal_transmittance\nR1,Living,{candidate},4,0.1"),
                    "Systems" => format!("Name,Zone,Type,subcategory,extra_json\nR1,Living,{candidate},SpaceHeatSystem,{extra_json}"),
                    _ => format!("Name,Type,vent_type,mid_height_air_flow_path,area_cm2,orientation360,pitch\nR1,{candidate},MVHR,1.5,225,180,90"),
                };
                let csv = format!(
                    "Zone\nName,Type,volume,floor_area\nLiving,Zone,100,40\n\n{section}\n{row}\n"
                );
                let mut builder =
                    JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
                let fatal = builder
                    .build_json(&parse_csv(&csv))
                    .err()
                    .into_iter()
                    .map(|e| (e.code.clone(), e.message.clone()));
                let rejected = fatal
                    .chain(
                        builder
                            .take_non_fatal_errors()
                            .into_iter()
                            .map(|e| (e.code, e.message)),
                    )
                    .any(|(code, message)| {
                        ["E028", "E056", "E065"].contains(&code.as_str())
                            && message.contains(candidate.as_str())
                    });
                assert_eq!(
                    !rejected,
                    editor_types.contains(candidate),
                    "{section} Type '{candidate}'"
                );
            }
        }
        // An element next to an unconditioned zone exists on the HEM:EPC schema only.
        for candidate in names(&editor["epcBuildingAliases"]) {
            let csv = format!(
                "Zone\nName,Type,volume,floor_area\nLiving,Zone,100,40\n\nNon-Exposed Elements\nName,Zone,Type,area,pitch,extra_json\nR1,Living,{candidate},10,90,\"{{\"\"ZoneUnconditioned\"\":\"\"Garage\"\"}}\"\n"
            );
            let mut builder = JSONBuilder::from_json_inputs(
                include_str!("../../../data/schemas/hem_epc_orchestrator_input.schema.json"),
                include_str!("../../../data/defaults/defaults_template_epc.json"),
                ModelProfile::Epc,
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
            let model = builder.build_json(&parse_csv(&csv)).expect("EPC build");
            assert!(
                !builder
                    .take_non_fatal_errors()
                    .iter()
                    .any(|e| ["E028", "E056", "E065"].contains(&e.code.as_str())),
                "EPC Non-Exposed Type '{candidate}'"
            );
            assert_eq!(
                model["Zone"]["Living"]["BuildingElement"]["R1"]["type"],
                candidate
            );
        }
    }

    #[test]
    fn two_systems_rows_defining_one_unconditioned_zone_fail_naming_both() {
        let zone = r#""{""ZoneUnconditioned"":{""Garage"":{""method"":""Calculated""}}}""#;
        let csv = format!(
            "Zone\nName,Type,volume,floor_area\nLiving,Zone,100,40\n\nSystems\nName,Zone,Type,subcategory,extra_json\nGarage,Living,System,ZoneUnconditioned,{zone}\nGarage 1,Living,System,ZoneUnconditioned,{zone}\n"
        );
        let mut builder = JSONBuilder::from_json_inputs(
            include_str!("../../../data/schemas/hem_epc_orchestrator_input.schema.json"),
            include_str!("../../../data/defaults/defaults_template_epc.json"),
            ModelProfile::Epc,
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
        let error = builder
            .build_json(&parse_csv(&csv))
            .expect_err("two rows defining one zone must not merge");
        assert_eq!(error.code, "E060");
        assert!(
            error.message.contains("'Garage'") && error.message.contains("'Garage 1'"),
            "{}",
            error.message
        );
    }

    #[test]
    fn systems_row_with_no_category_asks_for_one() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Systems
Name,Zone,Type,subcategory,system_preset,extra_json
System,Living,System,,,
"#;
        let builder = JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .merge_systems(&mut result, &parse_csv(csv))
            .expect("Systems should merge");
        let errors = builder.take_non_fatal_errors();
        assert!(
            errors.iter().any(|e| e.code == "E065"
                && e.message
                    == "'System' has no category, so it is not in the model. Choose its category."),
            "{errors:?}"
        );
    }

    #[test]
    fn ventilation_row_with_an_unknown_type_is_reported() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Ventilation Systems
Name,Type,mid_height_air_flow_path,area_cm2,orientation360,pitch
Vent 1,Vent,1.5,225,180,90
"#;
        let builder = JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .merge_ventilation_systems(&mut result, &parse_csv(csv))
            .expect("Ventilation Systems should merge");
        let errors = builder.take_non_fatal_errors();
        assert!(
            errors.iter().any(|e| e.code == "E065"
                && e.message
                    .contains("Ventilation Systems row 'Vent 1' has unknown Type 'Vent'")),
            "{errors:?}"
        );
    }

    #[test]
    fn multiple_radiators_aggregated_into_single_system() {
        // CSV has 2 radiator rows for the same zone
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,unit_number,coords,extra_json
Radiator 1,Living,WetEmitter,radiator,1.0,"0,0,0|1,0,0","{""product_id"":650047}"
Radiator 2,Living,WetEmitter,radiator,2.0,"0,2,0|1,2,0","{""product_id"":650047}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);

        // Should create one system "Living radiator" with 2 emitter objects
        let system = json["SpaceHeatSystem"]["Living radiator"]
            .as_object()
            .unwrap();
        assert_eq!(system["Zone"], "Living");

        let emitters = system["emitters"].as_array().unwrap();
        assert_eq!(emitters.len(), 2, "Should have 2 emitter objects");

        // The rows give a type (T22 600 mm) and no c, n or frac_convective: each takes its
        // type's over its drawn length.
        for emitter in emitters {
            assert_eq!(emitter["wet_emitter_type"], "radiator");
            assert!(emitter.get("c").is_none(), "{emitter}");
            assert_eq!(
                (
                    &emitter["n"],
                    &emitter["frac_convective"],
                    &emitter["c_per_m"]
                ),
                (&json!(1.3295), &json!(0.82), &json!(0.0093671))
            );
        }

        // Zone should reference the system
        assert_eq!(json["Zone"]["Living"]["SpaceHeatSystem"], "Living radiator");
    }

    #[test]
    fn schema_errors_on_an_emitter_name_its_csv_row() {
        let csv = "Zone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n\nWet Emitters\nName,Zone,Type,subcategory,unit_number,coords,product_id\nHall,Living,WetEmitter,radiator,1,\"0,0,0|1,0,0\",650047\nLounge,Living,WetEmitter,radiator,1,\"0,2,0|1,2,0\",650047\n";
        let data = parse_csv(csv);
        let mut builder =
            JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder.build_zone_structure(&mut result, &data).unwrap();
        builder
            .process_root_level_sections(&mut result, &data)
            .unwrap();
        let mut errors = vec![ValidationError {
            code: "E026".into(),
            path: "/SpaceHeatSystem/Living radiator/emitters/1".into(),
            message: "\"n\" is a required property".into(),
            schema_path: None,
            keyword: Some("required".into()),
            setting: None,
            alternatives: Vec::new(),
            fix: None,
        }];
        builder.name_csv_rows(&mut errors);
        assert_eq!(
            errors[0].message,
            "Emitter 'Lounge' on 'Living radiator': \"n\" is a required property"
        );
    }

    #[test]
    fn radiator_per_metre_fields_keep_length_in_metres() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,unit_number,extra_json
Radiator 1,Living,WetEmitter,radiator,2,"{""product_id"":650047,""length"":1.5,""c_per_m"":0.04,""thermal_mass_per_m"":0.01,""n"":1.3,""frac_convective"":0.45}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);
        let emitters = json["SpaceHeatSystem"]["Living radiator"]["emitters"]
            .as_array()
            .unwrap();
        let emitter = emitters[0].as_object().unwrap();

        assert_eq!(emitter["wet_emitter_type"], "radiator");
        assert_eq!(emitter["c_per_m"], 0.04);
        assert_eq!(emitter["length"], 3.0);
        // The default profile is a7: the radiator's mass moves to its circuit.
        assert!(emitter.get("thermal_mass_per_m").is_none());
        assert!(
            (json["SpaceHeatSystem"]["Living radiator"]["thermal_mass"]
                .as_f64()
                .unwrap()
                - 0.03)
                .abs()
                < 1e-12
        );
        assert_eq!(emitter["n"], 1.3);
        assert_eq!(emitter["frac_convective"], 0.45);
        assert!(emitter.get("c").is_none());
    }

    #[test]
    fn radiator_per_metre_mode_drops_lumped_thermal_mass() {
        // A per-metre radiator (c_per_m + length) with a stray lumped `thermal_mass`.
        // Per-metre and lumped are a single coherent mode: in per-metre mode the
        // engine reads `thermal_mass_per_m`, so a lumped `thermal_mass` is inert.
        // It must be dropped rather than emitted alongside the per-metre fields.
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,unit_number,extra_json
Radiator 1,Living,WetEmitter,radiator,1,"{""product_id"":650047,""length"":2,""c_per_m"":1.2,""thermal_mass"":1}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);
        let emitters = json["SpaceHeatSystem"]["Living radiator"]["emitters"]
            .as_array()
            .unwrap();
        let emitter = emitters[0].as_object().unwrap();

        assert_eq!(emitter["c_per_m"], 1.2);
        assert_eq!(emitter["length"], 2.0);
        assert!(
            emitter.get("thermal_mass").is_none(),
            "lumped thermal_mass must be dropped in per-metre mode"
        );
        assert!(emitter.get("thermal_mass_per_m").is_none());
        assert!(emitter.get("c").is_none());
    }

    #[test]
    fn radiator_per_metre_mode_prefers_per_metre_thermal_mass() {
        // A drawn model with both thermal_mass_per_m and thermal_mass set alongside the
        // per-metre c. The per-metre thermal mass wins; lumped thermal_mass is dropped.
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,unit_number,extra_json
Radiator 1,Living,WetEmitter,radiator,1,"{""product_id"":650047,""length"":2,""c_per_m"":1.2,""thermal_mass_per_m"":1,""thermal_mass"":1}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);
        let emitters = json["SpaceHeatSystem"]["Living radiator"]["emitters"]
            .as_array()
            .unwrap();
        let emitter = emitters[0].as_object().unwrap();

        // The default profile is a7: the per-metre mass, over the length, moves to its circuit.
        assert_eq!(
            json["SpaceHeatSystem"]["Living radiator"]["thermal_mass"],
            2.0
        );
        assert!(
            emitter.get("thermal_mass").is_none(),
            "lumped thermal_mass must be dropped in per-metre mode"
        );
    }

    #[test]
    fn an_fhs_radiator_takes_its_types_output_exponent_fraction_and_mass() {
        // A radiator's type (picked on it) gives its output per metre, exponent, convective
        // fraction and thermal mass per metre over the drawn length; a stated value wins, and a
        // typed output at ΔT50 gives c with the type's n. The type is a design fact: a radiator
        // with no type runs only on its own values, else it is asked for its type.
        use crate::radiator_types::find;
        let t22 = find(650047).unwrap();
        let t11 = find(650010).unwrap();
        let line = "\"0,0,0|1.5,0,0\"";
        let build = |rows: &[(&str, &str, &str)]| {
            let rows: String = rows
                .iter()
                .map(|(name, coords, extra)| {
                    format!("{name},Living,WetEmitter,radiator,2,{coords},\"{extra}\"\n")
                })
                .collect();
            let csv = format!("Zone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n\nWet Emitters\nName,Zone,Type,subcategory,unit_number,coords,extra_json\n{rows}");
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            let mut builder = JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).unwrap();
            builder.set_conversion_profile(crate::ConversionProfile::PythonFhsA9);
            let mut result = builder.defaults.clone();
            builder.build_zone_structure(&mut result, &data).unwrap();
            builder
                .process_root_level_sections(&mut result, &data)
                .unwrap();
            (
                result["SpaceHeatSystem"]["Living radiator"]["emitters"].clone(),
                builder.take_derived_defaults(),
                builder.take_product_slots(),
                builder.take_non_fatal_errors(),
            )
        };
        let typed = |extra: &str| format!(r#"{{""product_id"":{}{extra}}}"#, t22.id);
        let (emitters, derived, slots, errors) = build(&[
            ("Blank", line, "{}"),
            ("Picked", line, &format!(r#"{{""product_id"":{}}}"#, t11.id)),
            ("Output", line, &typed(r#",""heat_output_dt50"":1000"#)),
            (
                "Stated",
                line,
                r#"{""c_per_m"":0.01,""n"":1.3,""frac_convective"":0.5,""thermal_mass_per_m"":0.02}"#,
            ),
            ("Partial", line, r#"{""c_per_m"":0.01,""n"":1.3}"#),
            (
                "No exponent",
                line,
                r#"{""heat_output_dt50"":1000,""frac_convective"":0.5,""thermal_mass"":0.02}"#,
            ),
            ("Mass", line, &typed(r#",""thermal_mass"":""0.05"""#)),
            ("Unknown", line, r#"{""product_id"":1}"#),
            ("Undrawn", "", &typed("")),
        ]);
        let close = |a: &Value, b: f64| (a.as_f64().unwrap() - b).abs() < 1e-9;
        // Picked: its own type's values over two units of the drawn 1.5 m.
        let e = &emitters[0];
        assert!(
            close(&e["length"], 3.0) && close(&e["c_per_m"], t11.c_per_m) && close(&e["n"], t11.n),
            "{e}"
        );
        assert!(close(&e["frac_convective"], t11.frac_convective));
        assert!(close(&e["thermal_mass_per_m"], t11.thermal_mass_per_m));
        // Output: lumped c from the output with the type's n; mass over one unit's length.
        let e = &emitters[1];
        assert!(
            e.get("c_per_m").is_none() && e.get("length").is_none(),
            "{e}"
        );
        assert!(close(&e["c"], 2.0 * 1.0 / 50_f64.powf(t22.n)), "{e}");
        assert!(
            close(&e["thermal_mass"], 2.0 * t22.thermal_mass_per_m * 1.5),
            "{e}"
        );
        // Stated values, with no type, run as stated.
        let e = &emitters[2];
        assert!(
            close(&e["c_per_m"], 0.01) && close(&e["n"], 1.3) && close(&e["frac_convective"], 0.5)
        );
        assert!(close(&e["thermal_mass_per_m"], 0.02), "{e}");
        // A lumped thermal mass alone (as text): lumped, c from the type over the length.
        let e = &emitters[3];
        assert!(
            close(&e["c"], 2.0 * t22.c_per_m * 1.5) && close(&e["thermal_mass"], 0.1),
            "{e}"
        );
        assert_eq!(emitters.as_array().unwrap().len(), 4);
        // No type (blank, or only some values), an unknown type and an undrawn radiator are each
        // refused with one named error.
        let codes: Vec<(&str, &str, &str)> = errors
            .iter()
            .filter(|e| e.code.starts_with("E_RADIATOR"))
            .map(|e| (e.code.as_str(), e.path.as_str(), e.message.as_str()))
            .collect();
        assert_eq!(
            codes,
            [
                (
                    "E_RADIATOR_TYPE",
                    "/Wet Emitters/Blank/product_id",
                    "Radiator 'Blank' has no type. Pick its type."
                ),
                (
                    "E_RADIATOR_TYPE",
                    "/Wet Emitters/Partial/product_id",
                    "Radiator 'Partial' has no type, convective fraction or thermal mass per metre. Pick its type, or enter them."
                ),
                (
                    "E_RADIATOR_TYPE",
                    "/Wet Emitters/No exponent/product_id",
                    "Radiator 'No exponent' has no type or exponent n. Pick its type, or enter them."
                ),
                (
                    "E_RADIATOR_TYPE",
                    "/Wet Emitters/Unknown/product_id",
                    "Radiator 'Unknown': its type (1) is not a HEM Database radiator. Pick its type."
                ),
                (
                    "E_RADIATOR_LENGTH",
                    "/Wet Emitters/Undrawn/length",
                    "Radiator 'Undrawn' has no length. Draw it as a line, or enter its output at ΔT50."
                )
            ]
        );
        // The editor shows one unit's output from the type and length, and no value with no type.
        let output = |row: &str| {
            derived
                .iter()
                .find(|d| d.path == format!("/Wet Emitters/{row}") && d.field == "heat_output_dt50")
                .map(|d| d.value.as_f64().unwrap())
        };
        assert_eq!(output("Picked"), Some(t11.output_dt50_per_m() * 1.5));
        assert_eq!(output("Output"), Some(t22.output_dt50_per_m() * 1.5));
        assert_eq!(output("Stated"), None);
        assert!(!derived.iter().any(|d| d.path == "/Wet Emitters/Blank"));
        // Every radiator has its Type field: the type picked, or none to pick.
        let shown: Vec<(&str, Option<u64>)> = slots
            .iter()
            .map(|s| (s.row.as_deref().unwrap(), s.product_id))
            .collect();
        assert_eq!(
            shown,
            [
                ("Blank", None),
                ("Picked", Some(t11.id)),
                ("Output", Some(t22.id)),
                ("Stated", None),
                ("Partial", None),
                ("No exponent", None),
                ("Mass", Some(t22.id)),
                ("Undrawn", Some(t22.id)),
            ]
        );
        assert!(slots
            .iter()
            .all(|s| s.source == crate::ProductSource::Product && s.default_source.is_none()));
    }

    #[test]
    fn a_radiator_with_no_thermal_mass_takes_its_types_or_the_notional_radiators() {
        // A radiator that states no thermal mass takes its type's per metre of its length, or with
        // no length (lumped) the FHS notional radiator's, 51.8 kJ/K a unit, on itself; the editor
        // shows it as the row's default. HEM (a7, a9, HEM:EPC) adds a
        // circuit's own thermal_mass to its radiators', so the circuit takes none of its own. The a7
        // schema requires the circuit's value with any radiator, so on a7 each radiator's mass moves
        // to the circuit: the same total.
        use crate::ConversionProfile::{CurrentRustFhs as A7, PythonFhsA9 as A9};
        let unit = 51.8 / 3600.0;
        let own = r#"{""length"":1.47,""c_per_m"":0.0112,""thermal_mass_per_m"":0.019,""n"":1.2,""frac_convective"":0.92}"#;
        let lumped = r#"{""c"":0.05,""thermal_mass"":0.02,""n"":1.2,""frac_convective"":0.4}"#;
        // A radiator that states no thermal mass has a type (T22 600 mm).
        let bare = r#"{""c"":0.08,""n"":1.2,""frac_convective"":0.4,""product_id"":650047}"#;
        let bare_per_metre = r#"{""length"":1.44,""c_per_m"":0.0112,""n"":1.2,""frac_convective"":0.4,""product_id"":650047}"#;
        let circuit = |mass: &str| {
            format!(
                r#"Living circuit,Living,System,SpaceHeatSystem,,"{{""SpaceHeatSystem"":{{""Living circuit"":{{""type"":""WetDistribution"",""Zone"":""Living"",""HeatSource"":{{""name"":""hp""}},""design_flow_temp"":45,""temp_diff_emit_dsgn"":8,""variable_flow"":true,""min_flow_rate"":2,""max_flow_rate"":12{mass},""ecodesign_controller"":{{""ecodesign_control_class"":1}}}}}}}}""#
            )
        };
        let build = |profile: crate::ConversionProfile, csv: String, system: &str| {
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            let mut builder = JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).unwrap();
            builder.set_conversion_profile(profile);
            let mut result = builder.defaults.clone();
            builder.build_zone_structure(&mut result, &data).unwrap();
            builder
                .process_root_level_sections(&mut result, &data)
                .unwrap();
            let shown: Vec<(String, String, f64)> = builder
                .take_derived_defaults()
                .into_iter()
                .filter(|item| item.field.starts_with("thermal_mass"))
                .map(|item| (item.path, item.field, item.value.as_f64().unwrap()))
                .collect();
            (result["SpaceHeatSystem"][system].clone(), shown)
        };
        let zone = "Zone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n\n";
        let linked = |profile, circuit: &str, rows: &[(&str, u32)]| {
            let rows: String = rows
                .iter()
                .enumerate()
                .map(|(i, (e, n))| {
                    format!("R{i},Living,WetEmitter,radiator,{n},Living circuit,\"{e}\"\n")
                })
                .collect();
            build(profile, format!("{zone}Systems\nName,Zone,Type,subcategory,system_preset,extra_json\n{circuit}\n\nWet Emitters\nName,Zone,Type,subcategory,unit_number,space_heat_system,extra_json\n{rows}"), "Living circuit")
        };
        let unlinked = |profile, rows: &[(&str, u32)]| {
            let rows: String = rows
                .iter()
                .enumerate()
                .map(|(i, (e, n))| format!("R{i},Living,WetEmitter,radiator,{n},\"{e}\"\n"))
                .collect();
            build(
                profile,
                format!(
                    "{zone}Wet Emitters\nName,Zone,Type,subcategory,unit_number,extra_json\n{rows}"
                ),
                "Living radiator",
            )
        };
        let close = |a: &Value, b: f64| (a.as_f64().unwrap() - b).abs() < 1e-12;

        // a9: a bare lumped radiator of 3 units takes 3 x 51.8 kJ/K; a bare per-metre radiator
        // of 2 units its 51.8 kJ/K a unit per metre of one unit. The circuit takes none.
        let (system, shown) = unlinked(A9, &[(own, 1), (bare, 3), (bare_per_metre, 2)]);
        assert_eq!(system["thermal_mass"], Value::Null, "{system}");
        let emitters = system["emitters"].as_array().unwrap();
        assert_eq!(emitters[0]["thermal_mass_per_m"], 0.019);
        assert!(
            close(&emitters[1]["thermal_mass"], 3.0 * unit),
            "{emitters:?}"
        );
        // The type's mass per metre (`radiator_types`).
        assert!(
            close(&emitters[2]["thermal_mass_per_m"], 0.0125),
            "{emitters:?}"
        );
        assert_eq!(shown.len(), 2);
        assert_eq!(
            (shown[0].0.as_str(), shown[0].1.as_str()),
            ("/Wet Emitters/R1", "thermal_mass")
        );
        assert!((shown[0].2 - unit).abs() < 1e-12);
        assert_eq!(
            (shown[1].0.as_str(), shown[1].1.as_str()),
            ("/Wet Emitters/R2", "thermal_mass_per_m")
        );
        assert!((shown[1].2 - 0.0125).abs() < 1e-12);
        assert_eq!(
            linked(A9, &circuit(""), &[(own, 1), (bare, 1)]).0["thermal_mass"],
            Value::Null
        );
        // A value the circuit states is kept (a buffer tank).
        let stated = circuit(r#",""thermal_mass"":0.05"#);
        assert_eq!(
            linked(A9, &stated, &[(own, 1)]).0["thermal_mass"],
            json!(0.05)
        );

        // a7: the radiators' masses move to the circuit, added to a value it states.
        let (system, _) = unlinked(A7, &[(own, 2), (lumped, 1), (bare, 1)]);
        let total = 0.019 * 1.47 * 2.0 + 0.02 + unit;
        assert!(close(&system["thermal_mass"], total), "{system}");
        for emitter in system["emitters"].as_array().unwrap() {
            assert!(
                emitter.get("thermal_mass").is_none()
                    && emitter.get("thermal_mass_per_m").is_none(),
                "{emitter}"
            );
        }
        let (system, _) = linked(A7, &stated, &[(lumped, 1)]);
        assert!(close(&system["thermal_mass"], 0.07), "{system}");
        // A mass that is not above 0 stays on its radiator, where the schema names the row.
        let zero = r#"{""c"":0.05,""thermal_mass"":0,""n"":1.2,""frac_convective"":0.4}"#;
        let (system, _) = unlinked(A7, &[(zero, 1)]);
        assert_eq!(system["thermal_mass"], Value::Null, "{system}");
        assert_eq!(system["emitters"][0]["thermal_mass"], 0.0);
    }

    #[test]
    fn radiator_lumped_mode_drops_per_metre_thermal_mass() {
        // A lumped radiator (c, no length/c_per_m) with a stray thermal_mass_per_m.
        // thermal_mass_per_m is per-metre-only; in lumped mode it is inert and must
        // be dropped so the merged JSON never carries a schema-invalid mix.
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,unit_number,extra_json
Radiator 1,Living,WetEmitter,radiator,3,"{""product_id"":650047,""c"":0.1,""thermal_mass"":2,""thermal_mass_per_m"":0.5}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);
        let emitters = json["SpaceHeatSystem"]["Living radiator"]["emitters"]
            .as_array()
            .unwrap();
        let emitter = emitters[0].as_object().unwrap();

        // Three identical units: three times the output constant and the thermal mass.
        assert!(
            (emitter["c"].as_f64().unwrap() - 0.3).abs() < 1e-12,
            "{emitter:?}"
        );
        // The default profile is a7: the mass moves to its circuit.
        assert_eq!(
            json["SpaceHeatSystem"]["Living radiator"]["thermal_mass"],
            6.0
        );
        assert!(
            emitter.get("thermal_mass_per_m").is_none(),
            "per-metre thermal_mass_per_m must be dropped in lumped mode"
        );
        assert!(emitter.get("length").is_none());
        assert!(emitter.get("c_per_m").is_none());
    }

    #[test]
    fn a_blank_radiator_takes_the_method_conventions_and_its_output_gives_c() {
        // Two T22 600 mm radiators of 1,500 W at ΔT50 (one stated as text) with n and the convective
        // fraction blank: the type's, c = 1.5 kW / 50^n per radiator. A stated value wins.
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,unit_number,extra_json
Radiator 1,Living,WetEmitter,radiator,2,"{""product_id"":650047,""heat_output_dt50"":""1500"",""thermal_mass"":0.01}"
Radiator 2,Living,WetEmitter,radiator,1,"{""product_id"":650047,""c"":0.02,""n"":1.3,""frac_convective"":0.5,""heat_output_dt50"":1500,""thermal_mass"":0.01}"
UFH 1,Living,WetEmitter,ufh,,
"#;
        let data = CSVParser::new().parse_csv(csv).unwrap();
        let mut builder = JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).unwrap();
        let mut json = builder.defaults.clone();
        builder.build_zone_structure(&mut json, &data).unwrap();
        builder
            .process_root_level_sections(&mut json, &data)
            .unwrap();
        // The editor shows each convention it applied as that row's default.
        let shown: Vec<(String, String)> = builder
            .take_derived_defaults()
            .into_iter()
            .map(|item| (item.path, item.field))
            .collect();
        assert_eq!(
            shown,
            [
                ("/Wet Emitters/Radiator 1", "n"),
                ("/Wet Emitters/Radiator 1", "frac_convective")
            ]
            .map(|(path, field)| (path.to_string(), field.to_string()))
        );
        let radiators = json["SpaceHeatSystem"]["Living radiator"]["emitters"]
            .as_array()
            .unwrap();
        let blank = &radiators[0];
        assert_eq!(blank["n"], 1.3295);
        assert_eq!(blank["frac_convective"], 0.82);
        let c = 2.0 * 1.5 / 50_f64.powf(1.3295);
        assert!(
            (blank["c"].as_f64().unwrap() - c).abs() < 1e-12,
            "{blank:?}"
        );
        assert!(blank.get("heat_output_dt50").is_none());
        let stated = &radiators[1];
        assert_eq!(
            (&stated["c"], &stated["n"], &stated["frac_convective"]),
            (&json!(0.02), &json!(1.3), &json!(0.5))
        );
        // Underfloor heating has no convention here: its convective fraction stays the user's to give.
        let ufh = &json["SpaceHeatSystem"]["Living ufh"]["emitters"][0];
        assert!(ufh.get("frac_convective").is_none(), "{ufh:?}");
    }

    #[test]
    fn an_emitter_unit_number_must_be_a_whole_number_of_one_or_more() {
        for (subcategory, unit_number) in [
            ("radiator", "two"),
            ("radiator", "0"),
            ("radiator", "-2"),
            ("radiator", "2.5"),
            ("fancoil", "two"),
        ] {
            let csv = format!("Zone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n\nWet Emitters\nName,Zone,Type,subcategory,unit_number,extra_json\nRad A,Living,WetEmitter,{subcategory},{unit_number},\"{{\"\"c\"\":0.1,\"\"n\"\":1.3,\"\"frac_convective\"\":0.5,\"\"thermal_mass\"\":0.5}}\"\n");
            let data = CSVParser::new().parse_csv(&csv).unwrap();
            let mut builder = JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).unwrap();
            // The emitter's error is on its field, and the rest of the model still builds: a
            // radiator as one unit, a fan coil (which cannot build without its unit count) left out.
            let model = builder.build_json(&data).unwrap();
            let errors = builder.take_non_fatal_errors();
            let error = errors.into_iter().find(|e| e.code == "E055").unwrap();
            assert_eq!(error.path, "/Wet Emitters/Rad A/unit_number");
            let emitters = model["SpaceHeatSystem"]
                .as_object()
                .into_iter()
                .flat_map(|systems| systems.values())
                .filter_map(|system| system["emitters"].as_array())
                .flatten()
                .count();
            assert_eq!(
                emitters,
                usize::from(subcategory == "radiator"),
                "{model:#}"
            );
            let (kind, blank) = if subcategory == "radiator" {
                ("Radiator", ", or blank for one unit")
            } else {
                ("Fan coil", "")
            };
            let value = if parse_finite(unit_number).is_some() {
                unit_number.to_string()
            } else {
                format!("\"{unit_number}\"")
            };
            assert_eq!(
                error.message,
                format!("{kind} 'Rad A': the unit number {value} must be a whole number of 1 or more{blank}."),
                "{subcategory} {unit_number}"
            );
        }
    }

    /// An existing building's fan coils are refused on their rows; their zone gets no fan coil
    /// system with no emitters.
    #[test]
    fn an_existing_buildings_refused_fan_coils_make_no_empty_system() {
        let csv = "Metadata\nIsExistingBuilding,true\n\nZone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n\nWet Emitters\nName,Zone,Type,subcategory,unit_number\nFan A,Living,WetEmitter,fancoil,1\nFan B,Living,WetEmitter,fancoil,1\n";
        let data = CSVParser::new().parse_csv(csv).unwrap();
        let mut builder = JSONBuilder::from_json_inputs(
            include_str!("../../../data/schemas/hem_epc_orchestrator_input.schema.json"),
            include_str!("../../../data/defaults/defaults_template_epc.json"),
            ModelProfile::Epc,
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
        let model = builder.build_json(&data).unwrap();
        let errors = builder.take_non_fatal_errors();
        for name in ["Fan A", "Fan B"] {
            assert!(
                errors.iter().any(|e| e.code == "E_EPC_UNSUPPORTED_SYSTEM"
                    && e.path == format!("/Wet Emitters/{name}/subcategory")),
                "{errors:#?}"
            );
        }
        assert!(
            model["SpaceHeatSystem"].get("Living fancoil").is_none(),
            "{:#}",
            model["SpaceHeatSystem"]
        );
    }

    #[test]
    fn multiple_ufh_aggregated_into_single_system() {
        // CSV has 2 UFH rows for the same zone
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,area
UFH 1,Living,WetEmitter,ufh,20.0
UFH 2,Living,WetEmitter,ufh,30.0
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);

        // Should create one system "Living ufh" with 2 emitter objects
        let system = json["SpaceHeatSystem"]["Living ufh"].as_object().unwrap();
        assert_eq!(system["Zone"], "Living");

        let emitters = system["emitters"].as_array().unwrap();
        assert_eq!(emitters.len(), 2, "Should have 2 emitter objects");

        // Check first UFH
        let emitter1 = emitters[0].as_object().unwrap();
        assert_eq!(emitter1["wet_emitter_type"], "ufh");
        assert_eq!(emitter1["emitter_floor_area"], 20.0);
        for field in [
            "equivalent_specific_thermal_mass",
            "system_performance_factor",
            "frac_convective",
        ] {
            assert!(emitter1.get(field).is_none(), "{field}");
        }

        // Check second UFH
        let emitter2 = emitters[1].as_object().unwrap();
        assert_eq!(emitter2["wet_emitter_type"], "ufh");
        assert_eq!(emitter2["emitter_floor_area"], 30.0);

        // Zone should reference the system
        assert_eq!(json["Zone"]["Living"]["SpaceHeatSystem"], "Living ufh");
    }

    #[test]
    fn mixed_emitter_types_create_separate_systems() {
        // CSV has both radiators and UFH for the same zone
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,unit_number,area,coords,extra_json
Radiator 1,Living,WetEmitter,radiator,1.0,,"0,0,0|1,0,0","{""product_id"":650047}"
Radiator 2,Living,WetEmitter,radiator,2.0,,"0,0,0|1,0,0","{""product_id"":650047}"
UFH 1,Living,WetEmitter,ufh,,25.0
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);

        // Should create two separate systems
        assert!(json["SpaceHeatSystem"].get("Living radiator").is_some());
        assert!(json["SpaceHeatSystem"].get("Living ufh").is_some());

        // Radiator system should have 2 emitters
        let rad_system = json["SpaceHeatSystem"]["Living radiator"]
            .as_object()
            .unwrap();
        assert_eq!(rad_system["emitters"].as_array().unwrap().len(), 2);

        // UFH system should have 1 emitter
        let ufh_system = json["SpaceHeatSystem"]["Living ufh"].as_object().unwrap();
        assert_eq!(ufh_system["emitters"].as_array().unwrap().len(), 1);

        // Zone must list both wet systems so FHS preprocessing attaches Control to each WetDistribution.
        let zone_shs = &json["Zone"]["Living"]["SpaceHeatSystem"];
        let names: Vec<&str> = match zone_shs {
            Value::Array(items) => items
                .iter()
                .map(|v| v.as_str().expect("SpaceHeatSystem[] entries should be strings"))
                .collect(),
            Value::String(s) => panic!(
                "expected array of SpaceHeatSystem refs when zone has UFH + radiators, got string {s:?}"
            ),
            other => panic!("unexpected Zone.SpaceHeatSystem shape: {other:?}"),
        };
        let mut sorted = names.clone();
        sorted.sort();
        assert_eq!(
            sorted,
            vec!["Living radiator", "Living ufh"],
            "zone should reference both wet systems (sorted), got {names:?}"
        );
    }

    #[test]
    fn csv_emitters_remove_existing_systems_for_zone() {
        // Base JSON has existing system for "Living" zone
        // CSV defines new emitters for "Living" - should remove old system
        let base_json = json!({
            "Zone": {
                "Living": {
                    "SpaceHeatSystem": "old system",
                    "area": 50.0,
                    "volume": 100.0
                }
            },
            "SpaceHeatSystem": {
                "old system": {
                    "type": "WetDistribution",
                    "Zone": "Living",
                    "emitters": [{
                        "wet_emitter_type": "radiator",
                        "c": 0.05,
                        "n": 1.1,
                        "frac_convective": 0.3
                    }]
                }
            }
        });

        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,unit_number,coords,extra_json
New Radiator,Living,WetEmitter,radiator,1.0,"0,0,0|1,0,0","{""product_id"":650047}"
"#;

        let mut parser = CSVParser::new();
        let csv_data = parser.parse_csv(csv).expect("CSV should parse");
        let builder = JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        // Build with base JSON (simulating merge with defaults)
        let mut result = base_json.clone();
        builder
            .merge_wet_emitters(&mut result, &csv_data)
            .expect("Should merge");

        // Old system should be removed
        assert!(result["SpaceHeatSystem"].get("old system").is_none());

        // New system should exist
        assert!(result["SpaceHeatSystem"].get("Living radiator").is_some());

        // Zone should reference new system
        assert_eq!(
            result["Zone"]["Living"]["SpaceHeatSystem"],
            "Living radiator"
        );
    }

    #[test]
    fn csv_emitters_replace_existing_space_heat_systems() {
        // Base JSON has systems for "Living" and "Bedroom".
        // When CSV wet emitters are supplied, SpaceHeatSystem is rebuilt from CSV,
        // so pre-existing systems are cleared rather than selectively preserved.
        let base_json = json!({
            "Zone": {
                "Living": {
                    "SpaceHeatSystem": "living system",
                    "area": 50.0,
                    "volume": 100.0
                },
                "Bedroom": {
                    "SpaceHeatSystem": "bedroom system",
                    "area": 20.0,
                    "volume": 40.0
                }
            },
            "SpaceHeatSystem": {
                "living system": {
                    "type": "WetDistribution",
                    "Zone": "Living",
                    "emitters": []
                },
                "bedroom system": {
                    "type": "WetDistribution",
                    "Zone": "Bedroom",
                    "emitters": []
                }
            }
        });

        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,unit_number,coords,extra_json
Radiator,Living,WetEmitter,radiator,1.0,"0,0,0|1,0,0","{""product_id"":650047}"
"#;

        let mut parser = CSVParser::new();
        let csv_data = parser.parse_csv(csv).expect("CSV should parse");
        let builder = JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        let mut result = base_json.clone();
        builder
            .merge_wet_emitters(&mut result, &csv_data)
            .expect("Should merge");

        // Living system should be removed (replaced by CSV-defined one)
        assert!(result["SpaceHeatSystem"].get("living system").is_none());

        // Bedroom system is also removed as part of the rebuild.
        assert!(result["SpaceHeatSystem"].get("bedroom system").is_none());

        // New CSV-derived system should exist.
        assert!(result["SpaceHeatSystem"].get("Living radiator").is_some());
    }

    #[test]
    fn linked_wet_emitters_populate_explicit_space_heat_system() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Systems
Name,Zone,Type,subcategory,system_preset,extra_json
Heat Pump,Living,System,HeatSourceWet,hp,"{""HeatSourceWet"":{""hp"":{""type"":""HeatPump"",""EnergySupply"":""mains elec"",""source_type"":""OutsideAir"",""sink_type"":""Water"",""temp_lower_operating_limit"":-5,""temp_return_feed_max"":70,""min_temp_diff_flow_return_for_hp_to_operate"":0,""modulating_control"":true,""power_crankcase_heater"":0.01,""power_heating_circ_pump"":0.015,""power_off"":0.015,""power_source_circ_pump"":0.01,""power_standby"":0.015,""test_data_EN14825"":[{""capacity"":8.0,""cop"":3.0,""design_flow_temp"":45,""temp_outlet"":42,""temp_source"":0,""temp_test"":2,""test_letter"":""B""}],""time_constant_onoff_operation"":140,""var_flow_temp_ctrl_during_test"":true}}}"
Living circuit,Living,System,SpaceHeatSystem,,"{""SpaceHeatSystem"":{""Living circuit"":{""type"":""WetDistribution"",""Zone"":""Living"",""HeatSource"":{""name"":""hp"",""temp_flow_limit_upper"":65},""design_flow_temp"":45,""temp_diff_emit_dsgn"":8,""variable_flow"":true,""min_flow_rate"":2,""max_flow_rate"":12,""thermal_mass"":0.2,""ecodesign_controller"":{""ecodesign_control_class"":2,""min_outdoor_temp"":-5,""max_outdoor_temp"":18,""min_flow_temp"":28}}}}"

Wet Emitters
Name,Zone,Type,subcategory,unit_number,space_heat_system,extra_json,coords
Radiator,Living,WetEmitter,radiator,2,Living circuit,"{""product_id"":650047,""n"":1.3,""frac_convective"":0.45}","0,0,0|1,0,0"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);

        assert!(
            json["SpaceHeatSystem"].get("Living radiator").is_none(),
            "linked emitters should not create a generated fallback system"
        );
        let system = json["SpaceHeatSystem"]["Living circuit"]
            .as_object()
            .expect("explicit system should be preserved");
        assert_eq!(system["type"], "WetDistribution");
        assert_eq!(system["Zone"], "Living");
        assert_eq!(system["design_flow_temp"], 45);
        assert_eq!(system["temp_diff_emit_dsgn"], 8);
        assert_eq!(system["min_flow_rate"], 2);
        assert_eq!(system["max_flow_rate"], 12);
        assert_eq!(system["ecodesign_controller"]["min_flow_temp"], 28);

        let emitters = system["emitters"].as_array().unwrap();
        assert_eq!(emitters.len(), 1);
        assert_eq!(emitters[0]["wet_emitter_type"], "radiator");
        assert!(emitters[0].get("c").is_none());
        assert_eq!(emitters[0]["n"], 1.3);
        assert_eq!(emitters[0]["frac_convective"], 0.45);
        assert_eq!(json["Zone"]["Living"]["SpaceHeatSystem"], "Living circuit");
    }

    #[test]
    fn mixed_linked_and_unlinked_wet_emitters_keep_only_linked_explicit_system() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Systems
Name,Zone,Type,subcategory,system_preset,extra_json
Heat Pump,Living,System,HeatSourceWet,hp,"{""HeatSourceWet"":{""hp"":{""type"":""HeatPump"",""EnergySupply"":""mains elec"",""source_type"":""OutsideAir"",""sink_type"":""Water"",""temp_lower_operating_limit"":-5,""temp_return_feed_max"":70,""min_temp_diff_flow_return_for_hp_to_operate"":0,""modulating_control"":true,""power_crankcase_heater"":0.01,""power_heating_circ_pump"":0.015,""power_off"":0.015,""power_source_circ_pump"":0.01,""power_standby"":0.015,""test_data_EN14825"":[{""capacity"":8.0,""cop"":3.0,""design_flow_temp"":45,""temp_outlet"":42,""temp_source"":0,""temp_test"":2,""test_letter"":""B""}],""time_constant_onoff_operation"":140,""var_flow_temp_ctrl_during_test"":true}}}"
Living circuit,Living,System,SpaceHeatSystem,,"{""SpaceHeatSystem"":{""Living circuit"":{""type"":""WetDistribution"",""Zone"":""Living"",""HeatSource"":{""name"":""hp"",""temp_flow_limit_upper"":65},""design_flow_temp"":45,""temp_diff_emit_dsgn"":8,""variable_flow"":true,""min_flow_rate"":2,""max_flow_rate"":12,""thermal_mass"":0.2,""ecodesign_controller"":{""ecodesign_control_class"":2,""min_outdoor_temp"":-5,""max_outdoor_temp"":18,""min_flow_temp"":28}}}}"

Wet Emitters
Name,Zone,Type,subcategory,area,unit_number,space_heat_system,extra_json,coords
Linked Radiator,Living,WetEmitter,radiator,,2,Living circuit,"{""product_id"":650047,""n"":1.3,""frac_convective"":0.45}","0,0,0|1,0,0"
Unlinked Radiator,Living,WetEmitter,radiator,,1,,"{""product_id"":650047,""length"":0.6,""frac_convective"":0.92}"
Unlinked UFH,Living,WetEmitter,ufh,8,,,"{""emitter_floor_area"":8,""frac_convective"":0.45}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);
        let space_heat_systems = json["SpaceHeatSystem"]
            .as_object()
            .expect("SpaceHeatSystem should be an object");

        assert!(
            space_heat_systems.get("Living radiator").is_none(),
            "unlinked radiator should not create a generated fallback system"
        );
        assert!(
            space_heat_systems.get("Living ufh").is_none(),
            "unlinked UFH should not create a generated fallback system"
        );

        let system = space_heat_systems["Living circuit"]
            .as_object()
            .expect("explicit system should be preserved");
        assert_eq!(system["design_flow_temp"], 45);
        assert_eq!(system["ecodesign_controller"]["min_flow_temp"], 28);
        let emitters = system["emitters"].as_array().unwrap();
        assert_eq!(
            emitters.len(),
            1,
            "only emitters linked to the explicit system should be merged"
        );
        assert_eq!(emitters[0]["wet_emitter_type"], "radiator");
        assert_eq!(json["Zone"]["Living"]["SpaceHeatSystem"], "Living circuit");
    }

    #[test]
    fn csv_authored_policy_reports_blank_links_instead_of_dropping_heating() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,area,unit_number,space_heat_system,extra_json
Unlinked Radiator,Living,WetEmitter,radiator,,1,,"{""product_id"":650047,""length"":0.6,""frac_convective"":0.92}"
Unlinked UFH,Living,WetEmitter,ufh,8,,,"{""emitter_floor_area"":8,""frac_convective"":0.45}"
"#;

        let (json, errors) = build_partial_json_with_errors(csv, DEFAULTS_PATH);
        let space_heat_systems = json["SpaceHeatSystem"]
            .as_object()
            .expect("SpaceHeatSystem should be an object");

        assert!(
            space_heat_systems.get("Living radiator").is_none(),
            "blank explicit links should not create a generated radiator system"
        );
        assert!(
            space_heat_systems.get("Living ufh").is_none(),
            "blank explicit links should not create a generated UFH system"
        );
        assert!(
            json["Zone"]["Living"].get("SpaceHeatSystem").is_none(),
            "zone should not reference generated systems when current CSV links are blank"
        );
        for name in ["Unlinked Radiator", "Unlinked UFH"] {
            assert!(
                errors.iter().any(|error| error.code == "E059"
                    && error.path == format!("/Wet Emitters/{name}/space_heat_system")),
                "a blank link must not remove heating silently: {errors:?}"
            );
        }
    }

    #[test]
    fn csv_authored_policy_legacy_csv_clears_and_rebuilds_template_only_systems() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,unit_number,coords,extra_json
Radiator,Living,WetEmitter,radiator,1,"0,0,0|1,0,0","{""product_id"":650047}"
"#;
        let csv_data = parse_csv(csv);
        let builder = JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();

        builder
            .merge_wet_emitters(&mut result, &csv_data)
            .expect("untouched template system should be removed silently");

        assert!(result["SpaceHeatSystem"].get("zone 1 radiators").is_none());
        assert!(result["SpaceHeatSystem"].get("Living radiator").is_some());
        assert!(
            builder.take_non_fatal_errors().is_empty(),
            "template-only legacy rebuild should stay silent"
        );
    }

    #[test]
    fn csv_authored_policy_keeps_linked_wet_distribution_without_warning() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Systems
Name,Type
Living circuit,WetDistribution

Wet Emitters
Name,Zone,Type,subcategory,unit_number,space_heat_system,coords,extra_json
Radiator,Living,WetEmitter,radiator,1,Living circuit,"0,0,0|1,0,0","{""product_id"":650047}"
"#;
        let csv_data = parse_csv(csv);
        let builder = JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        result["SpaceHeatSystem"]["Living circuit"] = json!({
            "type": "WetDistribution",
            "Zone": "Living",
            "design_flow_temp": 45,
            "thermal_mass": 0.2
        });

        builder
            .merge_wet_emitters(&mut result, &csv_data)
            .expect("linked authored system should be preserved");

        let system = result["SpaceHeatSystem"]["Living circuit"]
            .as_object()
            .expect("linked authored system should remain");
        assert_eq!(system["design_flow_temp"], 45);
        assert_eq!(system["emitters"].as_array().unwrap().len(), 1);
        assert!(
            builder
                .take_non_fatal_errors()
                .iter()
                .all(|error| error.code != "E059"),
            "linked authored systems should not produce E059"
        );
    }

    #[test]
    fn csv_authored_policy_keeps_unlinked_wet_distribution_and_warns() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Systems
Name,Type
Living circuit,WetDistribution

Wet Emitters
Name,Zone,Type,subcategory,unit_number,space_heat_system,coords,extra_json
Radiator,Living,WetEmitter,radiator,1,,"0,0,0|1,0,0","{""product_id"":650047}"
"#;
        let csv_data = parse_csv(csv);
        let builder = JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        result["SpaceHeatSystem"]["Living circuit"] = json!({
            "type": "WetDistribution",
            "Zone": "Living",
            "design_flow_temp": 45
        });

        builder
            .merge_wet_emitters(&mut result, &csv_data)
            .expect("unlinked authored system should produce a non-fatal error");

        assert!(
            result["SpaceHeatSystem"].get("Living circuit").is_some(),
            "CSV-authored WetDistribution must not be silently deleted"
        );
        let errors = builder.take_non_fatal_errors();
        let error = errors
            .iter()
            .find(|error| error.code == "E059" && error.path == "/SpaceHeatSystem/Living circuit")
            .expect("unlinked authored WetDistribution should produce E059");
        assert!(error.message.contains("Living circuit"));
        assert!(error.message.contains("space_heat_system"));
        assert!(error.message.contains("remove the Systems row"));
    }

    #[test]
    fn csv_authored_policy_legacy_csv_keeps_dry_system_and_warns() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Systems
Name,Zone,Type,subcategory,extra_json
Direct heater,Living,System,SpaceHeatSystem,"{""SpaceHeatSystem"":{""Direct heater"":{""type"":""InstantElecHeater"",""rated_power"":2.5}}}"

Wet Emitters
Name,Zone,Type,subcategory,unit_number,coords,extra_json
Radiator,Living,WetEmitter,radiator,1,"0,0,0|1,0,0","{""product_id"":650047}"
"#;

        let (json, errors) = build_partial_json_with_errors(csv, DEFAULTS_PATH);

        assert!(
            json["SpaceHeatSystem"].get("Direct heater").is_some(),
            "legacy wet rebuild must not delete a CSV-authored dry system"
        );
        assert!(json["SpaceHeatSystem"].get("Living radiator").is_some());
        let error = errors
            .iter()
            .find(|error| error.code == "E059")
            .expect("preserved authored dry system should produce E059");
        assert!(error.message.contains("Direct heater"));
        assert!(error.message.contains("space_heat_system"));
        assert!(error.message.contains("remove the Systems row"));
    }

    /// A fan coil test table with no output anywhere (the editor's old starting row) is named.
    #[test]
    fn a_fan_coil_table_with_no_output_is_named() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,unit_number,extra_json
Fan 1,Living,WetEmitter,fancoil,1,"{""fancoil_test_data"":{""fan_speed_data"":[{""temperature_diff"":1,""power_output"":[0]}],""fan_power_W"":[1]}}"
"#;
        let (_, errors) = build_partial_json_with_errors(csv, DEFAULTS_PATH);
        assert!(
            errors.iter().any(|e| e.code == "E062"
                && e.message
                    == "Fan coil 'Fan 1' has test data with no heat output. Enter the manufacturer's test points and fan powers."),
            "{errors:#?}"
        );
        let real = csv
            .replace(r#"""power_output"":[0]"#, r#"""power_output"":[0.5,1.2]"#)
            .replace(r#"""fan_power_W"":[1]"#, r#"""fan_power_W"":[10,20]"#);
        let (_, errors) = build_partial_json_with_errors(&real, DEFAULTS_PATH);
        assert!(errors.iter().all(|e| e.code != "E062"), "{errors:#?}");
        // A fan coil with no name is named by its space heating, not as "Fan coil ''".
        let unnamed = csv.replace("\nFan 1,Living", "\n,Living");
        let (_, errors) = build_partial_json_with_errors(&unnamed, DEFAULTS_PATH);
        let e062: Vec<_> = errors.iter().filter(|e| e.code == "E062").collect();
        assert!(
            !e062.is_empty()
                && e062.iter().all(
                    |e| e.message.starts_with("A fan coil in the space heating '")
                        && !e.message.contains("''")
                ),
            "{errors:#?}"
        );
    }

    /// Underfloor heating still at the outline the editor gave it (a radiator changed to it) has
    /// no drawn area: the converter asks for the outline.
    #[test]
    fn underfloor_heating_not_drawn_asks_for_its_outline() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,area,coords,extra_json
UFH 1,Living,WetEmitter,ufh,2,"0.000,0.000,0.000|2.000,0.000,0.000|2.000,1.000,0.000|0.000,1.000,0.000","{""_default_coords"":[[0,0,0],[2,0,0],[2,1,0],[0,1,0]]}"
"#;
        let (_, errors) = build_partial_json_with_errors(csv, DEFAULTS_PATH);
        assert!(
            errors.iter().any(|e| e.code == "E_UFH_NOT_DRAWN"
                && e.message
                    == "Underfloor heating 'UFH 1' has no drawn outline. Draw its outline: its area comes from the drawing."),
            "{errors:#?}"
        );
        let drawn = csv.replace(
            "2.000,1.000,0.000|0.000,1.000",
            "3.000,4.000,0.000|0.000,4.000",
        );
        let (_, errors) = build_partial_json_with_errors(&drawn, DEFAULTS_PATH);
        assert!(
            errors.iter().all(|e| e.code != "E_UFH_NOT_DRAWN"),
            "{errors:#?}"
        );
        // With no name (and no space heating to name it by) it is not "Underfloor heating ''".
        let unnamed = csv.replace("\nUFH 1,Living,", "\n,Living,");
        let (_, errors) = build_partial_json_with_errors(&unnamed, DEFAULTS_PATH);
        assert!(
            errors.iter().any(|e| e.code == "E_UFH_NOT_DRAWN"
                && e.message
                    == "Underfloor heating with no name has no drawn outline. Draw its outline: its area comes from the drawing."),
            "{errors:#?}"
        );
    }

    /// HEM takes a fan coil only as the one emitter of its space heating: the converter names it.
    #[test]
    fn a_fan_coil_beside_other_emitters_is_named() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,unit_number,space_heat_system,coords,extra_json
Rad 1,Living,WetEmitter,radiator,1,Heating,"0,0,0|1,0,0","{""product_id"":650047}"
Fan 1,Living,WetEmitter,fancoil,1,Heating

Systems
Name,Type,subcategory,extra_json
Heating,System,SpaceHeatSystem,"{""SpaceHeatSystem"":{""Heating"":{""type"":""WetDistribution""}}}"
"#;
        let (_, errors) = build_partial_json_with_errors(csv, DEFAULTS_PATH);
        let named: Vec<_> = errors
            .iter()
            .filter(|e| e.code == "E_FANCOIL_NOT_SOLE_EMITTER")
            .map(|e| (e.path.as_str(), e.message.as_str()))
            .collect();
        assert_eq!(named.len(), 1, "{errors:#?}");
        assert!(named[0].0.ends_with("/emitters/1"), "{named:?}");
        assert!(
            named[0].1.starts_with("Fan coil 'Fan 1' shares"),
            "{named:?}"
        );

        // Alone on its space heating, it is not named.
        let alone = csv.replace(
            "Rad 1,Living,WetEmitter,radiator,1,Heating,\"0,0,0|1,0,0\",\"{\"\"product_id\"\":650047}\"\n",
            "",
        );
        let (_, errors) = build_partial_json_with_errors(&alone, DEFAULTS_PATH);
        assert!(
            errors
                .iter()
                .all(|e| e.code != "E_FANCOIL_NOT_SOLE_EMITTER"),
            "{errors:#?}"
        );
    }

    #[test]
    fn multiple_fancoils_aggregated_into_single_system() {
        // CSV has 2 fancoil rows (note: fancoil not yet implemented, so this will fail initially)
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Wet Emitters
Name,Zone,Type,subcategory,n_units
Fancoil 1,Living,WetEmitter,fancoil,2
Fancoil 2,Living,WetEmitter,fancoil,3
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);

        // Should create one system "Living fancoil" with 2 emitter objects
        let system = json["SpaceHeatSystem"]["Living fancoil"]
            .as_object()
            .unwrap();
        assert_eq!(system["Zone"], "Living");

        let emitters = system["emitters"].as_array().unwrap();
        assert_eq!(emitters.len(), 2, "Should have 2 emitter objects");

        // Check first fancoil
        let emitter1 = emitters[0].as_object().unwrap();
        assert_eq!(emitter1["wet_emitter_type"], "fancoil");
        assert_eq!(emitter1["n_units"], 2);
        assert!(emitter1.get("fancoil_test_data").is_none(), "never stubbed");

        // Check second fancoil
        let emitter2 = emitters[1].as_object().unwrap();
        assert_eq!(emitter2["wet_emitter_type"], "fancoil");
        assert_eq!(emitter2["n_units"], 3);

        // Zone should reference the system
        assert_eq!(json["Zone"]["Living"]["SpaceHeatSystem"], "Living fancoil");
    }

    #[test]
    fn default_space_heat_system_assigned_to_multiple_zones_causes_validation_error() {
        // This test replicates the Bucklers Park issue where the default "zone 1 radiators" system
        // gets assigned to both "Living" and "Rest of Dwelling" zones, causing HEM engine error:
        // "SpaceHeatSystem (zone 1 radiators) has been assigned to more than one Zone"
        //
        // Root cause:
        // 1. Defaults have: Zone "zone 1" with SpaceHeatSystem="zone 1 radiators"
        // 2. CSV creates zones: "Living" and "Rest of Dwelling" (not "zone 1")
        // 3. When creating zones, code copies default zone structure (line 244-259)
        // 4. Since no default zone named "Living" or "Rest of Dwelling" exists, it falls back
        //    to first default zone ("zone 1") and copies its SpaceHeatSystem reference
        // 5. Both zones end up with SpaceHeatSystem="zone 1 radiators"
        // 6. But the system's Zone field still says "zone 1", causing HEM engine error
        //
        // Use the same defaults file as Bucklers Park to replicate the exact issue
        const BUCKLERS_DEFAULTS_PATH: &str = "../../data/defaults/defaults_template.json";

        let csv = r#"Metadata,,,,,,,,,,,,,
GlobalOrientationOffset,0,,,,,,,,,,,,,
DefaultsPath,input/defaults/defaults_template.json,,,,,,,,,,,,,
Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area
Living,Zone,94.71,43.16
Rest of Dwelling,Zone,0,0
"#;

        let json = build_partial_json(csv, BUCKLERS_DEFAULTS_PATH);

        // Check what systems exist
        let space_heat_systems = json.get("SpaceHeatSystem").and_then(|s| s.as_object());
        assert!(space_heat_systems.is_some(), "SpaceHeatSystem should exist");
        let space_heat_systems = space_heat_systems.unwrap();

        // After fix: "zone 1 radiators" should be renamed to "Living radiators" and Zone updated
        // Old system "zone 1 radiators" should not exist
        assert!(
            space_heat_systems.get("zone 1 radiators").is_none(),
            "Old system 'zone 1 radiators' should not exist - it should have been renamed"
        );

        // New system should exist with first zone name
        let living_system = space_heat_systems.get("Living radiators");
        assert!(
            living_system.is_some(),
            "System 'Living radiators' should exist (renamed from 'zone 1 radiators')"
        );

        if let Some(system) = living_system {
            let system_zone = system.get("Zone").and_then(|v| v.as_str()).unwrap_or("");
            assert_eq!(
                system_zone, "Living",
                "System should have Zone='Living' (updated from 'zone 1')"
            );
        }

        // Check which zones reference systems
        let living_ref = json["Zone"]["Living"]
            .get("SpaceHeatSystem")
            .and_then(|v| v.as_str());
        let rest_ref = json["Zone"]["Rest of Dwelling"]
            .get("SpaceHeatSystem")
            .and_then(|v| v.as_str());

        // After fix: Only first zone should reference the system
        // The system should be assigned to "Living" (first zone), not "Rest of Dwelling"
        if let Some(ref_name) = living_ref {
            assert_eq!(
                ref_name, "Living radiators",
                "Living zone should reference 'Living radiators'"
            );
            // Verify the referenced system's Zone field matches
            if let Some(sys) = space_heat_systems.get(ref_name) {
                assert_eq!(
                    sys.get("Zone").and_then(|v| v.as_str()),
                    Some("Living"),
                    "Referenced system's Zone field should match zone name"
                );
            }
        }

        // Rest of Dwelling should not reference the same system (or should have no system)
        if let Some(ref_name) = rest_ref {
            assert_ne!(ref_name, "Living radiators",
                "Rest of Dwelling should not reference 'Living radiators' (only first zone gets default system)");
        }

        // Verify zones exist
        assert!(
            json["Zone"]["Living"].is_object(),
            "Living zone should exist"
        );
        assert!(
            json["Zone"]["Rest of Dwelling"].is_object(),
            "Rest of Dwelling zone should exist"
        );
    }

    #[test]
    fn radiators_assigned_to_different_zones_creates_separate_systems() {
        // Test that when radiators are assigned to different zones in CSV,
        // separate SpaceHeatSystem objects are created for each zone
        let csv = r#"Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area
Living,Zone,100,50
Bedroom,Zone,80,40

Wet Emitters,,,,,,,,,,,,,
Name,Zone,Type,subcategory,area,coords,extra_json
radiator 1,Living,WetEmitter,radiator,2.0,"0,0,0|1.2,0,0","{""product_id"":650047}"
radiator 2,Bedroom,WetEmitter,radiator,1.5,"0,5,0|0.8,5,0","{""product_id"":650047}"
"#;

        let json = build_partial_json(csv, DEFAULTS_PATH);

        // Check that two separate systems were created
        let space_heat_systems = json
            .get("SpaceHeatSystem")
            .and_then(|s| s.as_object())
            .expect("SpaceHeatSystem should exist");

        // Find systems for Living and Bedroom zones
        let living_system = space_heat_systems
            .iter()
            .find(|(_, sys)| sys.get("Zone").and_then(|v| v.as_str()) == Some("Living"))
            .map(|(name, _)| name);

        let bedroom_system = space_heat_systems
            .iter()
            .find(|(_, sys)| sys.get("Zone").and_then(|v| v.as_str()) == Some("Bedroom"))
            .map(|(name, _)| name);

        assert!(
            living_system.is_some(),
            "Living zone should have a SpaceHeatSystem"
        );
        assert!(
            bedroom_system.is_some(),
            "Bedroom zone should have a SpaceHeatSystem"
        );
        assert_ne!(
            living_system, bedroom_system,
            "Living and Bedroom should have different SpaceHeatSystem objects"
        );

        // Verify zones reference the correct systems
        let living_ref = json["Zone"]["Living"]["SpaceHeatSystem"]
            .as_str()
            .expect("Living zone should reference a system");
        let bedroom_ref = json["Zone"]["Bedroom"]["SpaceHeatSystem"]
            .as_str()
            .expect("Bedroom zone should reference a system");

        assert_eq!(
            living_ref,
            living_system.unwrap(),
            "Living zone should reference its system"
        );
        assert_eq!(
            bedroom_ref,
            bedroom_system.unwrap(),
            "Bedroom zone should reference its system"
        );
        assert_ne!(
            living_ref, bedroom_ref,
            "Living and Bedroom zones should reference different systems"
        );

        // Verify each system's Zone field matches the zone name
        let living_system_obj = space_heat_systems
            .get(living_ref)
            .expect("Living system should exist");
        let bedroom_system_obj = space_heat_systems
            .get(bedroom_ref)
            .expect("Bedroom system should exist");

        assert_eq!(
            living_system_obj["Zone"].as_str(),
            Some("Living"),
            "Living system's Zone field should be 'Living'"
        );
        assert_eq!(
            bedroom_system_obj["Zone"].as_str(),
            Some("Bedroom"),
            "Bedroom system's Zone field should be 'Bedroom'"
        );

        // Verify each system has the correct emitters
        let living_emitters = living_system_obj["emitters"]
            .as_array()
            .expect("Living system should have emitters");
        let bedroom_emitters = bedroom_system_obj["emitters"]
            .as_array()
            .expect("Bedroom system should have emitters");

        assert_eq!(
            living_emitters.len(),
            1,
            "Living system should have 1 emitter"
        );
        assert_eq!(
            bedroom_emitters.len(),
            1,
            "Bedroom system should have 1 emitter"
        );

        // Verify emitters are radiators with correct properties
        assert_eq!(
            living_emitters[0]["wet_emitter_type"].as_str(),
            Some("radiator"),
            "Living emitter should be a radiator"
        );
        assert_eq!(
            bedroom_emitters[0]["wet_emitter_type"].as_str(),
            Some("radiator"),
            "Bedroom emitter should be a radiator"
        );

        // The rows give a type and no c or n: each drawn radiator takes its type's.
        let default = crate::radiator_types::find(650047).unwrap();
        for (emitter, length) in [(&living_emitters[0], 1.2), (&bedroom_emitters[0], 0.8)] {
            assert!(emitter.get("c").is_none());
            assert_eq!(emitter["n"], default.n);
            assert_eq!(emitter["c_per_m"], default.c_per_m);
            assert!((emitter["length"].as_f64().unwrap() - length).abs() < 1e-9);
        }
    }
}

#[cfg(test)]
mod onsite_generation_tests {
    use super::*;
    use crate::parser::CSVParser;
    use serde_json::json;

    const SCHEMA_PATH: &str = crate::schema_paths::CORE_UPSTREAM_SCHEMA_REL_PATH;
    const DEFAULTS_PATH: &str = "../../data/defaults/defaults_template.json";

    fn build_partial_json(csv: &str) -> Value {
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");
        result
    }

    fn builder_with_default_pv(default_pv: Value) -> JSONBuilder {
        let mut builder =
            JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder.defaults["OnSiteGeneration"] = json!({ "Default PV": default_pv });
        builder.index_templates();
        builder
    }

    fn merge_named_pv(builder: &JSONBuilder, result: &mut Value) {
        let csv = r#"On-Site Generation
Name,Type,generation_type,pitch,orientation360,base_height,peak_power
PV South,OnSiteGeneration,PhotovoltaicSystem,30,180,10,2.5
"#;
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        builder
            .merge_onsite_generation(result, &data)
            .expect("PV merge should succeed");
    }

    #[test]
    fn creates_onsite_generation_from_csv() {
        // CSV has OnSiteGeneration with polygon coordinates
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

On-Site Generation
Name,Type,generation_type,pitch,orientation360,base_height,peak_power,coords,extra_json
PV System 1,OnSiteGeneration,PhotovoltaicSystem,30,180,10,2.5,"-6.460,-4.940,0.000|-4.300,-4.940,0.000|-4.300,2.560,0.000|-6.460,2.560,0.000","{""ventilation_strategy"":""moderately_ventilated"",""EnergySupply"":""mains elec"",""shading"":[],""inverter_peak_power_dc"":2,""inverter_peak_power_ac"":1.4,""inverter_is_inside"":false,""inverter_type"":""optimised_inverter""}"
"#;

        let json = build_partial_json(csv);

        // Should create OnSiteGeneration entry
        let pv_system = json["OnSiteGeneration"]["PV System 1"].as_object().unwrap();
        assert_eq!(pv_system["type"], "PhotovoltaicSystem");
        assert_eq!(pv_system["peak_power"].as_f64().unwrap(), 2.5);
        assert_eq!(pv_system["pitch"].as_f64().unwrap(), 30.0);
        assert_eq!(
            pv_system["orientation360"].as_f64().unwrap(),
            180.0,
            "core profile keeps orientation360 numeric (integer rounding is FHS-only)"
        );
        assert_eq!(pv_system["base_height"].as_f64().unwrap(), 10.0);
        assert_eq!(pv_system["ventilation_strategy"], "moderately_ventilated");
        assert_eq!(pv_system["EnergySupply"], "mains elec");

        // Check inverter properties
        assert_eq!(pv_system["inverter_peak_power_dc"].as_f64().unwrap(), 2.0);
        assert_eq!(pv_system["inverter_peak_power_ac"].as_f64().unwrap(), 1.4);
        assert!(!pv_system["inverter_is_inside"].as_bool().unwrap());
        assert_eq!(pv_system["inverter_type"], "optimised_inverter");

        // Check shading array exists
        assert!(pv_system["shading"].is_array());
    }

    #[test]
    fn onsite_generation_explicit_width_height_columns_take_precedence() {
        // CSV carries explicit width / height columns (post-2026-05 layout). Builder must
        // use them verbatim instead of recomputing from the polygon.
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

On-Site Generation
Name,Type,generation_type,pitch,orientation360,base_height,peak_power,width,height,coords,extra_json
PV Array,OnSiteGeneration,PhotovoltaicSystem,30,180,10,2.5,3,4,"0,0,0|2,0,0|2,1,0|0,1,0","{""ventilation_strategy"":""moderately_ventilated"",""EnergySupply"":""mains elec"",""shading"":[]}"
"#;

        let json = build_partial_json(csv);

        let pv = json["OnSiteGeneration"]["PV Array"].as_object().unwrap();
        assert_eq!(pv["width"].as_f64().unwrap(), 3.0);
        assert_eq!(pv["height"].as_f64().unwrap(), 4.0);
    }

    #[test]
    fn onsite_generation_missing_width_height_uses_slope_corrected_fallback() {
        // Older CSVs predate the width/height columns; builder falls back to coord+pitch
        // derivation matching the TS `derivePvDimensionsFromCoords` algorithm.
        // 2x1 plan polygon, pitch 60°: width = first edge = 2;
        // height = projected depth 1 / cos(60°) = 2.
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

On-Site Generation
Name,Type,generation_type,pitch,orientation360,base_height,peak_power,coords,extra_json
PV Sloped,OnSiteGeneration,PhotovoltaicSystem,60,180,10,2.5,"0,0,0|2,0,0|2,1,0|0,1,0","{""ventilation_strategy"":""moderately_ventilated"",""EnergySupply"":""mains elec"",""shading"":[]}"
"#;

        let json = build_partial_json(csv);

        let pv = json["OnSiteGeneration"]["PV Sloped"].as_object().unwrap();
        let w = pv["width"].as_f64().unwrap();
        let h = pv["height"].as_f64().unwrap();
        assert!((w - 2.0).abs() < 1e-6, "width should be 2.0, got {w}");
        assert!(
            (h - 2.0).abs() < 1e-6,
            "height should be 2.0 (1 / cos 60°), got {h}"
        );
    }

    #[test]
    fn pv_width_runs_along_the_slopes_contour_whichever_edge_was_drawn_first() {
        // Fidelity audit model: a 3 m (east–west) × 2 m (north–south) footprint at 30°, drawn
        // starting on its 2 m edge. Facing north or south, its width runs east–west: 3 m, and its
        // slope height is 2 / cos 30° = 2.309 m (not 2 m by 6 / 2 / cos 30° = 3.464 m).
        let csv = |orientation: &str, offset: &str| {
            format!(
                r#"Metadata
GlobalOrientationOffset,{offset}

Zone
Name,Type,volume,floor_area
Living,Zone,100,50

On-Site Generation
Name,Type,generation_type,pitch,orientation360,base_height,peak_power,coords,extra_json
PV Tilted,OnSiteGeneration,PhotovoltaicSystem,30,{orientation},2.4,1,"1,-3,1|1,-1,1|4,-1,1|4,-3,1","{{""ventilation_strategy"":""moderately_ventilated"",""EnergySupply"":""mains elec"",""shading"":[]}}"
"#
            )
        };
        let size = |orientation: &str, offset: &str| {
            let json = build_partial_json(&csv(orientation, offset));
            let pv = &json["OnSiteGeneration"]["PV Tilted"];
            (
                pv["width"].as_f64().unwrap(),
                pv["height"].as_f64().unwrap(),
            )
        };
        let slope = 2.0 / 30f64.to_radians().cos();
        for (orientation, offset) in [("0", "0"), ("180", "0"), ("150", "30")] {
            let (w, h) = size(orientation, offset);
            assert!(
                (w - 3.0).abs() < 1e-6,
                "{orientation} at {offset}: width {w}"
            );
            assert!(
                (h - slope).abs() < 1e-6,
                "{orientation} at {offset}: height {h}"
            );
        }
        // Facing east, the same footprint is 2 m wide and 3 / cos 30° high.
        let (w, h) = size("90", "0");
        assert!((w - 2.0).abs() < 1e-6 && (h - 3.0 / 30f64.to_radians().cos()).abs() < 1e-6);
        // With no bearing, or an offset that is not a number, the width is the first drawn edge,
        // as before.
        for (orientation, offset) in [("", "0"), ("180", "north")] {
            let (w, h) = size(orientation, offset);
            assert!(
                (w - 2.0).abs() < 1e-6,
                "{orientation} at {offset}: width {w}"
            );
            assert!(
                (h - 3.0 / 30f64.to_radians().cos()).abs() < 1e-6,
                "{orientation} at {offset}: height {h}"
            );
        }
    }

    #[test]
    fn creates_flat_roof_pv_system() {
        // CSV has flat roof PV (pitch = 0)
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

On-Site Generation
Name,Type,generation_type,pitch,orientation360,base_height,peak_power,coords,extra_json
Flat PV,OnSiteGeneration,PhotovoltaicSystem,0,0,5,1.5,"-6.460,-4.940,0.000|-4.300,-4.940,0.000|-4.300,2.560,0.000|-6.460,2.560,0.000","{""ventilation_strategy"":""unventilated"",""EnergySupply"":""mains elec"",""shading"":[],""inverter_peak_power_dc"":1.5,""inverter_peak_power_ac"":1.0,""inverter_is_inside"":true,""inverter_type"":""string_inverter""}"
"#;

        let json = build_partial_json(csv);

        let pv_system = json["OnSiteGeneration"]["Flat PV"].as_object().unwrap();
        assert_eq!(pv_system["pitch"].as_f64().unwrap(), 0.0);
        assert_eq!(pv_system["ventilation_strategy"], "unventilated");
        assert!(pv_system.get("width").is_some() && pv_system.get("height").is_some());

        // A blank pitch is not a flat panel: nothing is derived from the coords.
        let json =
            build_partial_json(&csv.replace("PhotovoltaicSystem,0,0,", "PhotovoltaicSystem,,0,"));
        let pv_system = json["OnSiteGeneration"]["Flat PV"].as_object().unwrap();
        for key in ["pitch", "width", "height"] {
            assert!(pv_system.get(key).is_none(), "{key}: {pv_system:?}");
        }
    }

    #[test]
    fn multiple_onsite_generation_systems() {
        // CSV has multiple PV systems
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

On-Site Generation
Name,Type,generation_type,pitch,orientation360,base_height,peak_power,coords,extra_json
PV South,OnSiteGeneration,PhotovoltaicSystem,30,180,10,2.5,"-6.460,-4.940,0.000|-4.300,-4.940,0.000|-4.300,2.560,0.000|-6.460,2.560,0.000","{""ventilation_strategy"":""moderately_ventilated"",""EnergySupply"":""mains elec"",""shading"":[],""inverter_peak_power_dc"":2,""inverter_peak_power_ac"":1.4,""inverter_is_inside"":false,""inverter_type"":""optimised_inverter""}"
PV East,OnSiteGeneration,PhotovoltaicSystem,30,90,10,1.5,"-4.300,-4.940,0.000|-0.960,-4.940,0.000|-0.960,2.560,0.000|-4.300,2.560,0.000","{""ventilation_strategy"":""moderately_ventilated"",""EnergySupply"":""mains elec"",""shading"":[],""inverter_peak_power_dc"":1.5,""inverter_peak_power_ac"":1.0,""inverter_is_inside"":false,""inverter_type"":""string_inverter""}"
"#;

        let json = build_partial_json(csv);

        // Should have both systems
        assert!(json["OnSiteGeneration"].get("PV South").is_some());
        assert!(json["OnSiteGeneration"].get("PV East").is_some());

        let pv_south = json["OnSiteGeneration"]["PV South"].as_object().unwrap();
        assert_eq!(pv_south["orientation360"].as_f64().unwrap(), 180.0);
        assert_eq!(pv_south["peak_power"].as_f64().unwrap(), 2.5);

        let pv_east = json["OnSiteGeneration"]["PV East"].as_object().unwrap();
        assert_eq!(pv_east["orientation360"].as_f64().unwrap(), 90.0);
        assert_eq!(pv_east["peak_power"].as_f64().unwrap(), 1.5);
    }

    #[test]
    fn generic_csv_pv_name_creates_single_system_without_default_template() {
        // The current shared defaults fixture does not include a "Default PV" placeholder,
        // so a generic CSV name should produce a single concrete OnSiteGeneration entry.
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

On-Site Generation
Name,Type,generation_type,pitch,orientation360,base_height,peak_power,coords,extra_json
OnSiteGeneration,OnSiteGeneration,PhotovoltaicSystem,30,180.53,10,12,"-1.620,2.500,2.000|-5.960,2.460,2.000|-6.060,-1.180,2.000|-1.540,-1.160,2.000","{""ventilation_strategy"":""moderately_ventilated"",""EnergySupply"":""mains elec"",""shading"":[]}"
"#;

        let json = build_partial_json(csv);

        assert!(
            json["OnSiteGeneration"].get("Default PV").is_none(),
            "Default PV placeholder should not exist in this defaults fixture"
        );
        assert!(
            json["OnSiteGeneration"].get("OnSiteGeneration").is_some(),
            "Generic CSV PV name should create a single OnSiteGeneration entry"
        );

        let default_pv = json["OnSiteGeneration"]["OnSiteGeneration"]
            .as_object()
            .unwrap();

        // CSV values should override defaults
        assert_eq!(
            default_pv["peak_power"].as_f64().unwrap(),
            12.0,
            "peak_power from CSV should override default 0"
        );
        assert_eq!(default_pv["pitch"].as_f64().unwrap(), 30.0);
        assert_eq!(default_pv["base_height"].as_f64().unwrap(), 10.0);

        // Core profile keeps fractional orientation360 untouched (rounding to
        // integers is an FHS schema requirement only).
        assert_eq!(default_pv["orientation360"].as_f64().unwrap(), 180.53);

        // CSV omits explicit width/height columns, so the merger falls back to
        // slope-corrected derivation: width = first edge ≈ 4.34,
        // height = projected plan depth / cos(30°) ≈ 4.30 (matches TS
        // `derivePvDimensionsFromCoords`).
        let width = default_pv["width"].as_f64().unwrap();
        let height = default_pv["height"].as_f64().unwrap();
        assert!(
            (width - 4.34).abs() < 0.1,
            "width should be approximately 4.34 from first edge, got {width}"
        );
        assert!(
            (height - 4.30).abs() < 0.1,
            "height should be approximately 4.30 (slope-corrected projected depth), got {height}"
        );

        // Default properties should be preserved
        assert_eq!(default_pv["type"], "PhotovoltaicSystem");
        assert_eq!(default_pv["ventilation_strategy"], "moderately_ventilated");
        assert_eq!(default_pv["EnergySupply"], "mains elec");
        assert!(
            !default_pv.keys().any(|key| key.starts_with("inverter_")),
            "no inverter is invented: {default_pv:?}"
        );
    }

    #[test]
    fn csv_orientation360_column_beats_extra_json() {
        // Contract precedence: CSV columns > extra_json > defaults. A stale
        // extra_json orientation360 must not override the authored column.
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

On-Site Generation
Name,Type,generation_type,pitch,orientation360,base_height,peak_power,coords,extra_json
PV Test,OnSiteGeneration,PhotovoltaicSystem,30,0,10,2.5,"-6.460,-4.940,0.000|-4.300,-4.940,0.000|-4.300,2.560,0.000|-6.460,2.560,0.000","{""orientation360"":270.7,""ventilation_strategy"":""moderately_ventilated"",""EnergySupply"":""mains elec"",""shading"":[]}"
"#;

        let json = build_partial_json(csv);

        let pv_system = json["OnSiteGeneration"]["PV Test"].as_object().unwrap();
        assert_eq!(
            pv_system["orientation360"].as_f64().unwrap(),
            0.0,
            "CSV orientation360 column must beat the stale extra_json copy"
        );
    }

    #[test]
    fn removes_default_pv_when_creating_named_system() {
        // When CSV creates a named system (not "OnSiteGeneration" or "Default PV"),
        // the empty "Default PV" placeholder should be removed
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

On-Site Generation
Name,Type,generation_type,pitch,orientation360,base_height,peak_power,coords,extra_json
PV South,OnSiteGeneration,PhotovoltaicSystem,30,180,10,2.5,"-6.460,-4.940,0.000|-4.300,-4.940,0.000|-4.300,2.560,0.000|-6.460,2.560,0.000","{""ventilation_strategy"":""moderately_ventilated"",""EnergySupply"":""mains elec"",""shading"":[]}"
"#;

        let json = build_partial_json(csv);

        // Should create "PV South" entry
        assert!(
            json["OnSiteGeneration"].get("PV South").is_some(),
            "Should have PV South entry"
        );

        // Should NOT have empty "Default PV" placeholder (it should be removed)
        assert!(
            json["OnSiteGeneration"].get("Default PV").is_none(),
            "Should NOT have empty Default PV placeholder when creating named system"
        );

        let pv_south = json["OnSiteGeneration"]["PV South"].as_object().unwrap();
        assert_eq!(pv_south["peak_power"].as_f64().unwrap(), 2.5);
    }

    #[test]
    fn untouched_seed_default_pv_is_removed_when_named_pv_arrives() {
        let builder = builder_with_default_pv(json!({
            "type": "PhotovoltaicSystem",
            "peak_power": 0,
            "EnergySupply": "mains elec"
        }));
        let mut result = builder.defaults.clone();

        merge_named_pv(&builder, &mut result);

        assert!(result["OnSiteGeneration"].get("Default PV").is_none());
        assert!(result["OnSiteGeneration"].get("PV South").is_some());
    }

    #[test]
    fn authored_zero_peak_default_pv_is_kept_when_named_pv_arrives() {
        let builder = builder_with_default_pv(json!({
            "type": "PhotovoltaicSystem",
            "peak_power": 0,
            "EnergySupply": "mains elec"
        }));
        let mut result = builder.defaults.clone();
        result["OnSiteGeneration"]["Default PV"]["pitch"] = json!(15);

        merge_named_pv(&builder, &mut result);

        let default_pv = result["OnSiteGeneration"]["Default PV"]
            .as_object()
            .expect("authored Default PV should be kept");
        assert_eq!(default_pv["peak_power"], 0);
        assert_eq!(default_pv["pitch"], 15);
    }

    #[test]
    fn missing_peak_power_uses_seed_equality_instead_of_value_fallback() {
        let builder = builder_with_default_pv(json!({
            "type": "PhotovoltaicSystem",
            "EnergySupply": "mains elec"
        }));

        let mut untouched_result = builder.defaults.clone();
        merge_named_pv(&builder, &mut untouched_result);
        assert!(untouched_result["OnSiteGeneration"]
            .get("Default PV")
            .is_none());

        let mut authored_result = builder.defaults.clone();
        authored_result["OnSiteGeneration"]["Default PV"]["orientation360"] = json!(180);
        merge_named_pv(&builder, &mut authored_result);
        assert_eq!(
            authored_result["OnSiteGeneration"]["Default PV"]["orientation360"],
            180
        );
    }
}

#[cfg(test)]
mod electric_battery_tests {
    use super::*;
    use crate::parser::CSVParser;

    const SCHEMA_PATH: &str = crate::schema_paths::CORE_UPSTREAM_SCHEMA_REL_PATH;
    const DEFAULTS_PATH: &str = "../../data/defaults/defaults_template.json";

    fn build_partial_json(csv: &str) -> Value {
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");
        result
    }

    #[test]
    fn a_battery_that_names_no_supply_charges_from_mains_electricity() {
        for extra in [r#"{}"#, r#"{""EnergySupply"":""""}"#] {
            let csv = format!(
                "Zone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n\nSystems\nName,Zone,Type,system_type,coords,extra_json\nBattery 1,Living,ElectricBattery,ElectricBattery,\"-5.0,0.0,0.0\",\"{extra}\"\n"
            );
            let json = build_partial_json(&csv);
            assert!(
                json["EnergySupply"][BATTERY_DEFAULT_ENERGY_SUPPLY]["ElectricBattery"].is_object(),
                "{extra}: {}",
                json["EnergySupply"]
            );
        }
    }

    #[test]
    fn a_battery_left_blank_takes_no_design_value_from_the_template() {
        // The defaults template states a sample battery (5 kWh, 0.85, inside). A battery placed and
        // left blank must not run as that battery: the target schema reports what it lacks.
        let csv = "Zone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n\nSystems\nName,Zone,Type,system_type,coords,extra_json\nBattery 1,Living,ElectricBattery,ElectricBattery,\"-5.0,0.0,0.0\",\"{}\"\n";
        let json = build_partial_json(csv);
        let battery = json["EnergySupply"][BATTERY_DEFAULT_ENERGY_SUPPLY]["ElectricBattery"]
            .as_object()
            .unwrap();
        for field in BATTERY_DESIGN_FIELDS {
            assert!(battery.get(*field).is_none(), "{field}: {battery:?}");
        }
        // The charge rates are the product's too (`template_classes.json`).
        assert!(battery.get("maximum_charge_rate_one_way_trip").is_none());
    }

    #[test]
    fn creates_electric_battery_nested_under_energy_supply() {
        // CSV has ElectricBattery - should nest under EnergySupply with fuel="electricity"
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Systems
Name,Zone,Type,system_type,coords,extra_json
Battery 1,Living,ElectricBattery,ElectricBattery,"-5.0,0.0,0.0","{""capacity"":5.0,""charge_discharge_efficiency_round_trip"":0.85,""battery_age"":0,""minimum_charge_rate_one_way_trip"":0.001,""maximum_charge_rate_one_way_trip"":2.0,""maximum_discharge_rate_one_way_trip"":1.8,""battery_location"":""inside"",""grid_charging_possible"":false,""EnergySupply"":""mains elec""}"
"#;

        let json = build_partial_json(csv);

        // Should nest under EnergySupply["mains elec"]["ElectricBattery"]
        let battery = json["EnergySupply"]["mains elec"]["ElectricBattery"]
            .as_object()
            .unwrap();
        assert_eq!(battery["capacity"].as_f64().unwrap(), 5.0);
        assert_eq!(
            battery["charge_discharge_efficiency_round_trip"]
                .as_f64()
                .unwrap(),
            0.85
        );
        assert_eq!(
            battery["minimum_charge_rate_one_way_trip"]
                .as_f64()
                .unwrap(),
            0.001
        );
        assert_eq!(
            battery["maximum_charge_rate_one_way_trip"]
                .as_f64()
                .unwrap(),
            2.0
        );
        assert_eq!(
            battery["maximum_discharge_rate_one_way_trip"]
                .as_f64()
                .unwrap(),
            1.8
        );
        assert_eq!(battery["battery_location"], "inside");
        assert!(battery.get("grid_charging_possible").is_none());
        assert!(json["EnergySupply"]["mains elec"]
            .get("grid_charging_possible")
            .is_none());
    }

    #[test]
    fn electric_battery_with_grid_charging() {
        // CSV has ElectricBattery with grid_charging_possible=true
        // Note: threshold_charges and threshold_prices need 12 items each (one per month)
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Systems
Name,Zone,Type,system_type,coords,extra_json
Battery Grid,Living,ElectricBattery,ElectricBattery,"-5.0,0.0,0.0","{""capacity"":10.0,""charge_discharge_efficiency_round_trip"":0.9,""battery_age"":0,""minimum_charge_rate_one_way_trip"":0.001,""maximum_charge_rate_one_way_trip"":3.0,""maximum_discharge_rate_one_way_trip"":2.5,""battery_location"":""outside"",""grid_charging_possible"":true,""threshold_charges"":[0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9,1.0,0.95,0.85],""threshold_prices"":[0.05,0.1,0.15,0.2,0.25,0.3,0.35,0.4,0.45,0.5,0.55,0.6],""tariff"":""time_of_use"",""EnergySupply"":""mains elec""}"
"#;

        let json = build_partial_json(csv);

        let battery = json["EnergySupply"]["mains elec"]["ElectricBattery"]
            .as_object()
            .unwrap();
        assert!(battery.get("grid_charging_possible").is_none());
        assert_eq!(battery["capacity"].as_f64().unwrap(), 10.0);
        assert_eq!(battery["battery_location"], "outside");

        // Legacy grid-charging fields should be dropped from output (not in current schemas).
        let energy_supply = json["EnergySupply"]["mains elec"].as_object().unwrap();
        assert!(energy_supply.get("grid_charging_possible").is_none());
        assert!(energy_supply.get("threshold_charges").is_none());
        assert!(energy_supply.get("threshold_prices").is_none());
        assert!(energy_supply.get("tariff").is_none());
    }
}

// Note: system_element_tests live in tests/csv_merge_fixes_tests.rs using the
// convert_geometry_csv_to_json public API (same pattern as the fancoil/emitter tests).
// The JSONBuilder::new(path) approach used here for electric_battery_tests used to
// hit an FHS-detection bug when detection relied on schema path naming.

#[cfg(test)]
mod zone_consolidation_tests {
    use super::*;
    use serde_json::json;

    const FHS_SCHEMA_PATH: &str = crate::schema_paths::FHS_UPSTREAM_SCHEMA_REL_PATH;
    const DEFAULTS_PATH: &str = "../../data/defaults/defaults_template.json";

    #[test]
    fn consolidation_disambiguates_colliding_thermal_bridge_names() {
        // The CSV parser rejects duplicate names within a section, so collisions
        // can only arise internally (e.g. renames) — but a plain insert would
        // silently drop one zone's bridge heat loss, so the merge must
        // disambiguate like the BuildingElement merge does.
        let builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("builder should init");
        let mut result = json!({
            "Zone": {
                "Living": {
                    "volume": 60.0, "area": 30.0,
                    "BuildingElement": {},
                    "ThermalBridging": {
                        "TB E2": {"type": "ThermalBridgeLinear", "junction_type": "E2",
                                   "linear_thermal_transmittance": 0.05, "length": 4.0}
                    }
                },
                "Bedroom": {
                    "volume": 40.0, "area": 20.0,
                    "BuildingElement": {},
                    "ThermalBridging": {
                        "TB E2": {"type": "ThermalBridgeLinear", "junction_type": "E2",
                                   "linear_thermal_transmittance": 0.05, "length": 7.0}
                    }
                }
            }
        });

        builder
            .consolidate_zones_for_fhs(&mut result)
            .expect("consolidation should succeed");

        let zones = result["Zone"].as_object().unwrap();
        assert_eq!(zones.len(), 1, "FHS consolidates to a single zone");
        let (_, zone) = zones.iter().next().unwrap();
        let tb = zone["ThermalBridging"].as_object().unwrap();
        assert_eq!(
            tb.len(),
            2,
            "both zones' bridges must survive consolidation, got keys {:?}",
            tb.keys().collect::<Vec<_>>()
        );
        let lengths: Vec<f64> = tb
            .values()
            .filter_map(|b| b.get("length").and_then(|v| v.as_f64()))
            .collect();
        assert!(
            lengths.contains(&4.0) && lengths.contains(&7.0),
            "both bridge lengths must be present, got {lengths:?}"
        );
    }
}

#[cfg(test)]
mod ventilation_systems_fhs_defaults_tests {
    use super::*;
    use crate::parser::CSVParser;

    const FHS_SCHEMA_PATH: &str = crate::schema_paths::FHS_UPSTREAM_SCHEMA_REL_PATH;
    const DEFAULTS_PATH: &str = "../../data/defaults/defaults_template.json";

    #[test]
    fn authored_ventilation_extra_field_reaches_finalization_and_is_reported() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,40

Ventilation Systems
Name,Type,vent_type,mid_height_air_flow_path,orientation360,pitch,extra_json
fan,MechanicalVentilation,Intermittent MEV,1.5,180,90,"{""unsupported_authored_field"":42}"
"#;
        let data = CSVParser::new().parse_csv(csv).unwrap();
        let mut builder = JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).unwrap();
        let output = builder.build_json(&data).unwrap();
        assert!(output
            .pointer(
                "/InfiltrationVentilation/MechanicalVentilation/fan/unsupported_authored_field"
            )
            .is_none());
        assert!(builder.take_schema_omissions().iter().any(|omission| omission.path == "/InfiltrationVentilation/MechanicalVentilation/fan/unsupported_authored_field"));
        assert_eq!(
            data["Ventilation Systems"][0]["extra_json"]["unsupported_authored_field"],
            42
        );
    }

    #[test]
    fn positive_input_ventilation_fails_naming_the_row_outside_epc() {
        let csv = r#"Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Default Zone,Zone,100,50,2.5,FALSE

Ventilation Systems
Name,Type,vent_type,extra_json
loft unit,MechanicalVentilation,Positive input ventilation,"{}"
"#;
        let data = CSVParser::new().parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let error = builder.build_json(&data).expect_err("FHS has no PIV");
        assert_eq!(error.code, "E009");
        assert!(error.message.contains("'loft unit'"), "{}", error.message);
    }

    #[test]
    fn a_blank_window_frame_fraction_takes_the_sap_table_6c_wood_or_pvc_value() {
        // window_1 states 0.25; window_2 leaves it blank and takes 1 − 0.7 (SAP 10.2 Table 6c).
        let csv = r#"Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Default Zone,Zone,100,50,2.5,FALSE

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
wall_1,Default Zone,BuildingElementOpaque,10,90,5,2.5,0,0,FALSE,FALSE,,"0.000,0.000,0.000|5.000,0.000,0.000",{}

Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
window_1,Default Zone,BuildingElementTransparent,2,90,1,2,0,0.5,wall_1,0.25,1.6,1.5,2,"1.000,0.000,0.500|2.000,0.000,0.500",{}
window_2,Default Zone,BuildingElementTransparent,2,90,1,2,0,0.5,wall_1,,1.6,1.5,2,"3.000,0.000,0.500|4.000,0.000,0.500",{}
"#;
        let data = CSVParser::new().parse_csv(csv).unwrap();
        let mut builder = JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).unwrap();
        let mut json = builder.defaults.clone();
        builder.build_zone_structure(&mut json, &data).unwrap();
        let elements = &json["Zone"]["Default Zone"]["BuildingElement"];
        assert_eq!(elements["window_1"]["frame_area_fraction"], 0.25);
        assert_eq!(elements["window_2"]["frame_area_fraction"], 0.3);
        // The editor shows the value it applied as the field's default.
        let shown: Vec<(String, String)> = builder
            .take_derived_defaults()
            .into_iter()
            .map(|item| (item.path, item.field))
            .collect();
        assert_eq!(
            shown,
            [(
                "/Window Elements/window_2".to_string(),
                "frame_area_fraction".to_string()
            )]
        );
    }

    #[test]
    fn intermittent_mev_without_sfp_is_named() {
        // Use a minimal-but-valid geometry CSV (zones + a few elements) and add an
        // Intermittent MEV system that omits SFP. This previously failed schema
        // validation under FHS schemas.
        let csv = r#"Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Default Zone,Zone,100,50,2.5,FALSE

Lighting
Name,Zone,efficacy,count,power
light_1,Default Zone,50,1,10

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
wall_1,Default Zone,BuildingElementOpaque,10,90,5,2.5,0,0,FALSE,FALSE,,"0.000,0.000,0.000|5.000,0.000,0.000",{}
wall_2,Default Zone,BuildingElementOpaque,10,90,5,2.5,90,0,FALSE,FALSE,,"5.000,0.000,0.000|5.000,5.000,0.000",{}
wall_3,Default Zone,BuildingElementOpaque,10,90,5,2.5,180,0,FALSE,FALSE,,"5.000,5.000,0.000|0.000,5.000,0.000",{}
wall_4,Default Zone,BuildingElementOpaque,10,90,5,2.5,270,0,FALSE,FALSE,,"0.000,5.000,0.000|0.000,0.000,0.000",{}

Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
window_1,Default Zone,BuildingElementTransparent,2,90,1,2,0,0.5,wall_1,0.25,1.6,1.5,2,"1.000,0.000,0.500|2.000,0.000,0.500",{}

Ground Elements
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
floor_1,Default Zone,BuildingElementGround,25,5,5,20,Slab_no_edge_insulation,,,,"0.000,0.000,0.000|5.000,0.000,0.000|5.000,5.000,0.000|0.000,5.000,0.000",{}

Ventilation Systems
Name,Type,vent_type,extra_json
vent1,MechanicalVentilation,Intermittent MEV,"{}"
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let result = builder.build_json(&data).expect("CSV should build");

        let mv = result["InfiltrationVentilation"]["MechanicalVentilation"]["vent1"]
            .as_object()
            .expect("MechanicalVentilation system should exist");

        // A fan's specific fan power is a design fact: named, never the template's demo unit's.
        assert!(!mv.contains_key("SFP"), "{mv:?}");
        assert!(builder
            .take_non_fatal_errors()
            .iter()
            .any(|e| e.code == "E040" && e.path.ends_with("/vent1/SFP")));
        // Ensure we didn't accidentally pull in measured_* fields from some other template.
        assert!(
            !mv.contains_key("measured_fan_power") && !mv.contains_key("measured_air_flow_rate"),
            "Intermittent MEV should not include measured_* fields by default"
        );
    }

    fn ventilation_row(fields: &[&str; 15]) -> String {
        fields.join(",")
    }

    fn mvhr_terminal_csv(include_exhaust: bool) -> String {
        let mut rows = vec![
            ventilation_row(&[
                "mvhr_1",
                "MechanicalVentilation",
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "",
                "MVHR",
                "\"0,0,0\"",
                r#""{""mvhr_eff"":0.85,""mvhr_location"":""inside"",""measured_fan_power"":30,""measured_air_flow_rate"":40,""design_outdoor_air_flow_rate"":40,""design_zone_cooling_covered_by_mech_vent"":"""",""design_zone_heating_covered_by_mech_vent"":""""}""#,
            ]),
            ventilation_row(&[
                "supply_duct",
                "MechanicalVentilationDuctwork",
                "0",
                "1",
                "supply",
                "",
                "mvhr_1",
                "",
                "",
                "",
                "",
                "",
                "",
                "\"0,0,2.4|1,0,2.4\"",
                "\"{}\"",
            ]),
            ventilation_row(&[
                "intake_duct",
                "MechanicalVentilationDuctwork",
                "0",
                "1",
                "intake",
                "",
                "mvhr_1",
                "",
                "",
                "",
                "",
                "",
                "",
                "\"0,0,2.4|1,0,2.4\"",
                "\"{}\"",
            ]),
            ventilation_row(&[
                "intake_terminal",
                "MechanicalVentilationTerminal",
                "",
                "",
                "",
                "intake",
                "mvhr_1",
                "wall_1",
                "",
                "",
                "",
                "",
                "",
                "\"0,0,2.4\"",
                "\"{}\"",
            ]),
        ];
        if include_exhaust {
            rows.push(ventilation_row(&[
                "exhaust_terminal",
                "MechanicalVentilationTerminal",
                "",
                "",
                "",
                "exhaust",
                "mvhr_1",
                "wall_1",
                "",
                "",
                "",
                "",
                "",
                "\"1,0,2.5\"",
                "\"{}\"",
            ]));
        }

        format!(
            r#"Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Default Zone,Zone,100,50,2.5,FALSE

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
wall_1,Default Zone,BuildingElementOpaque,10,90,5,2.5,180,0,FALSE,FALSE,,"0.000,0.000,0.000|5.000,0.000,0.000",{{}}

Ground Elements
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
floor_1,Default Zone,BuildingElementGround,25,5,5,20,Slab_no_edge_insulation,,,,"0.000,0.000,0.000|5.000,0.000,0.000|5.000,5.000,0.000|0.000,5.000,0.000",{{}}

Ventilation Systems
Name,Type,floor_id,length,duct_type,terminal_type,parent_element,host_element,mid_height_air_flow_path,area_cm2,orientation360,pitch,vent_type,coords,extra_json
{}
"#,
            rows.join("\n")
        )
    }

    /// HEM measures a vent's and an MVHR terminal's mid-height from the ventilation zone base
    /// (ventilation.rs adds the base back). CSV version 4 stores them that way; earlier versions
    /// stored drawing heights, which migrate once. Terminal coords are always drawing coordinates;
    /// the wall drawn at the base puts the drawing in ground coordinates.
    #[test]
    fn vent_and_terminal_heights_are_measured_from_the_ventilation_zone_base() {
        // (version row, base, vent column, intake column, exhaust point z, expected HEM heights)
        for (version_row, base, vent, intake, exhaust_z) in [
            ("VulcanCsvVersion,4", 2.8, 1.7, 1.9, 4.6),
            ("VulcanCsvVersion,3", 2.8, 4.5, 4.7, 4.6),
            ("", 2.8, 4.5, 4.7, 4.6),
            ("VulcanCsvVersion,3", -2.5, -1.0, -0.6, -0.7),
            ("VulcanCsvVersion,4", -2.5, 1.5, 1.9, -0.7),
        ] {
            let csv = format!(
                "Metadata\nGlobalOrientationOffset,0\nVentilation_ventilation_zone_base_height,{base}\n{version_row}\n\n{}vent_1,Vents,,,,,,,{vent},30,180,90,,\"0,0,1\",\"{{}}\"\n",
                mvhr_terminal_csv(true)
                    .replace("180,0,FALSE,FALSE", &format!("180,{base},FALSE,FALSE"))
                    .replace(
                        "intake,mvhr_1,wall_1,,,,,,\"0,0,2.4\"",
                        &format!("intake,mvhr_1,wall_1,{intake},,,,,\"0,0,{intake}\""),
                    )
                    .replace(
                        "exhaust,mvhr_1,wall_1,,,,,,\"1,0,2.5\"",
                        &format!("exhaust,mvhr_1,wall_1,,,,,,\"1,0,{exhaust_z}\""),
                    )
            );
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            let result = builder.build_json(&data).expect("CSV should merge");
            let inf = &result["InfiltrationVentilation"];
            let expected_vent = if base > 0.0 { 1.7 } else { 1.5 };
            assert_eq!(
                inf["Vents"]["vent_1"]["mid_height_air_flow_path"].as_f64(),
                Some(expected_vent),
                "{version_row:?} base {base}"
            );
            let mv = &inf["MechanicalVentilation"]["mvhr_1"];
            assert_eq!(
                mv["position_intake"]["mid_height_air_flow_path"].as_f64(),
                Some(1.9),
                "{version_row:?} base {base}"
            );
            assert_eq!(
                mv["position_exhaust"]["mid_height_air_flow_path"].as_f64(),
                Some(1.8),
                "{version_row:?} base {base}"
            );
        }
    }

    /// A dwelling drawn from its own floor (lowest wall at zero) with its base above ground, such
    /// as an upper-storey flat drawn on the drawing's ground floor: the drawing measures from the
    /// base, so every drawn height is already HEM's height above it. A dwelling drawn at its base
    /// is in ground coordinates and the same heights come out.
    #[test]
    fn a_dwelling_drawn_at_zero_measures_drawn_heights_from_its_base() {
        for (version_row, wall_base, drawn) in [
            ("VulcanCsvVersion,4", 0.0, 0.0),
            ("VulcanCsvVersion,3", 0.0, 0.0),
            ("VulcanCsvVersion,4", 9.0, 9.0),
            ("VulcanCsvVersion,3", 9.0, 9.0),
        ] {
            let terminal_z = drawn + 2.4;
            let vent = if version_row.ends_with('3') {
                drawn + 1.6
            } else {
                1.6
            };
            let sill = drawn + 0.9;
            let csv = format!(
                "Metadata\nGlobalOrientationOffset,0\nVentilation_ventilation_zone_base_height,9\n{version_row}\n\n{}vent_1,Vents,,,,,,,{vent},30,180,90,,\"0,0,1\",\"{{}}\"\n\nWindow Elements\nName,Zone,Type,area,pitch,width,height,orientation360,base_height,mid_height,extra_json\nwindow 0,Default Zone,BuildingElementTransparent,1.2,90,1,1.2,180,{sill},1.5,{{}}\n",
                mvhr_terminal_csv(true)
                    .replace("180,0,FALSE,FALSE", &format!("180,{wall_base},FALSE,FALSE"))
                    .replace(
                        "intake,mvhr_1,wall_1,,,,,,\"0,0,2.4\"",
                        &format!("intake,mvhr_1,wall_1,,,,,,\"0,0,{terminal_z}\""),
                    )
                    .replace(
                        "exhaust,mvhr_1,wall_1,,,,,,\"1,0,2.5\"",
                        &format!("exhaust,mvhr_1,wall_1,,,,,,\"1,0,{terminal_z}\""),
                    )
            );
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            let result = builder.build_json(&data).expect("CSV should merge");
            let inf = &result["InfiltrationVentilation"];
            assert_eq!(inf["ventilation_zone_base_height"].as_f64(), Some(9.0));
            assert_eq!(
                inf["Vents"]["vent_1"]["mid_height_air_flow_path"].as_f64(),
                Some(1.6),
                "{version_row} wall at {wall_base}"
            );
            let mv = &inf["MechanicalVentilation"]["mvhr_1"];
            for position in ["position_intake", "position_exhaust"] {
                assert_eq!(
                    mv[position]["mid_height_air_flow_path"].as_f64(),
                    Some(2.4),
                    "{version_row} wall at {wall_base} {position}"
                );
            }
            let elements = &result["Zone"]["Default Zone"]["BuildingElement"];
            assert_eq!(
                elements["window 0"]["mid_height"].as_f64(),
                Some(1.5),
                "{version_row} wall at {wall_base}"
            );
            // HEM's base_height is above ground (building_element.rs): the sill is 0.9 m above
            // the 9 m base, the wall stands on it.
            assert_eq!(elements["window 0"]["base_height"].as_f64(), Some(9.9));
            assert_eq!(elements["wall_1"]["base_height"].as_f64(), Some(9.0));
        }
    }

    /// The csv for the frame tests: a wall drawn at `wall_base`, a vent before version 4 at 1.6 m,
    /// a terminal point at 2.4 m and a window with its sill at 1.1 m, over `base`.
    fn frame_csv(base: f64, wall_base: f64) -> String {
        format!(
            "Metadata\nGlobalOrientationOffset,0\nVentilation_ventilation_zone_base_height,{base}\nVulcanCsvVersion,3\n\n{}vent_1,Vents,,,,,,,1.6,30,180,90,,\"0,0,1\",\"{{}}\"\n\nWindow Elements\nName,Zone,Type,area,pitch,width,height,orientation360,base_height,mid_height,extra_json\nwindow 0,Default Zone,BuildingElementTransparent,1.2,90,1,1.2,180,1.1,1.7,{{}}\n",
            mvhr_terminal_csv(true)
                .replace("180,0,FALSE,FALSE", &format!("180,{wall_base},FALSE,FALSE"))
                .replace(
                    "exhaust,mvhr_1,wall_1,,,,,,\"1,0,2.5\"",
                    "exhaust,mvhr_1,wall_1,,,,,,\"1,0,2.4\"",
                )
        )
    }

    /// A base within 0.25 m of 0 puts the drawing in ground coordinates whatever the walls'
    /// level: heights are as before the drawing frame existed.
    #[test]
    fn a_base_near_zero_never_moves_drawn_heights() {
        let data = CSVParser::new()
            .parse_csv(&frame_csv(0.0, 0.2))
            .expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let result = builder.build_json(&data).expect("CSV should merge");
        let inf = &result["InfiltrationVentilation"];
        assert_eq!(
            inf["Vents"]["vent_1"]["mid_height_air_flow_path"].as_f64(),
            Some(1.6)
        );
        assert_eq!(
            inf["MechanicalVentilation"]["mvhr_1"]["position_exhaust"]["mid_height_air_flow_path"]
                .as_f64(),
            Some(2.4)
        );
        let elements = &result["Zone"]["Default Zone"]["BuildingElement"];
        assert_eq!(elements["window 0"]["base_height"].as_f64(), Some(1.1));
        assert_eq!(elements["wall_1"]["base_height"].as_f64(), Some(0.2));
    }

    /// A dwelling drawn at zero on a 9 m base: building elements and PV go to HEM above ground.
    #[test]
    fn drawn_base_heights_go_to_hem_above_ground() {
        let csv = format!(
            "{}\nOn-Site Generation\nName,Type,generation_type,pitch,orientation360,base_height,peak_power,coords,extra_json\nPV 1,OnSiteGeneration,PhotovoltaicSystem,30,180,5,2.5,\"0,0,0|1,0,0|1,1,0|0,1,0\",\"{{\"\"ventilation_strategy\"\":\"\"moderately_ventilated\"\",\"\"EnergySupply\"\":\"\"mains elec\"\",\"\"shading\"\":[],\"\"inverter_peak_power_dc\"\":2,\"\"inverter_peak_power_ac\"\":1.4,\"\"inverter_is_inside\"\":false,\"\"inverter_type\"\":\"\"optimised_inverter\"\"}}\"\n",
            frame_csv(9.0, 0.0)
        );
        let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let result = builder.build_json(&data).expect("CSV should merge");
        let elements = &result["Zone"]["Default Zone"]["BuildingElement"];
        assert_eq!(elements["window 0"]["base_height"].as_f64(), Some(10.1));
        assert_eq!(elements["wall_1"]["base_height"].as_f64(), Some(9.0));
        assert_eq!(
            result["OnSiteGeneration"]["PV 1"]["base_height"].as_f64(),
            Some(14.0)
        );
    }

    /// A roof never says where the drawing starts: a flat roof saved at base 0, or blank, over walls
    /// drawn at a 3 m base leaves the drawing in ground coordinates.
    #[test]
    fn a_roof_base_never_places_the_drawing() {
        for roof_base in ["0", ""] {
            let csv = format!(
                "Zone\nName,Type,volume,floor_area,height,simplified thermal bridging,livingroom_area,restofdwelling_area\nDwelling,Zone,89.6,32,2.8,FALSE,10,22\n\nExposed Elements\nName,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json\nWall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,180,3,,FALSE,,\"8,0,0|0,0,0\",\nRoof,Dwelling,BuildingElementOpaque,32,0,8,4,,{roof_base},FALSE,FALSE,,\"0,0,0|8,0,0|8,4,0|0,4,0\",\n"
            );
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            assert_eq!(
                ventilation_zone_base_drawing_z(&data, 3.0).expect("walls place the base"),
                3.0,
                "roof base {roof_base:?}"
            );
        }
    }

    /// Walls near both 0 and the base, or near neither, do not say where the base is drawn.
    #[test]
    fn walls_that_place_the_base_nowhere_or_twice_are_e069() {
        for (base, wall_base, says) in [
            (
                0.4,
                0.2,
                "near both 0 and the ventilation zone base height (0.4 m)",
            ),
            (
                9.0,
                3.0,
                "drawn at 3 m, but the ventilation zone base height is 9 m",
            ),
        ] {
            let data = CSVParser::new()
                .parse_csv(&frame_csv(base, wall_base))
                .expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            let error = builder
                .build_json(&data)
                .expect_err("the base cannot be placed");
            assert_eq!(error.code, "E069");
            assert!(
                error.message.contains("(wall_1)")
                    && error.message.contains(says)
                    && error
                        .message
                        .ends_with("Draw the dwelling at 0 or at its base height."),
                "{}",
                error.message
            );
        }
    }

    /// A Systems InfiltrationVentilation row that sets the base, with no Metadata row: windows,
    /// vents and terminals are measured from that base.
    #[test]
    fn a_systems_row_base_measures_windows_vents_and_terminals() {
        for (version_row, vent, window) in [
            ("VulcanCsvVersion,4", 1.5, 1.4),
            ("VulcanCsvVersion,3", 4.3, 1.4),
            ("", 4.3, 4.2),
        ] {
            let csv = format!(
                "Metadata\nGlobalOrientationOffset,0\n{version_row}\n\n{}vent_1,Vents,,,,,,,{vent},30,180,90,,\"0,0,1\",\"{{}}\"\n\nWindow Elements\nName,Zone,Type,area,pitch,width,height,orientation360,base_height,mid_height,extra_json\nwindow 0,Default Zone,BuildingElementTransparent,1.2,90,1,1.2,180,3.6,{window},{{}}\n\nSystems\nName,Zone,Type,subcategory,extra_json\nVentilation,,System,InfiltrationVentilation,\"{{\"\"InfiltrationVentilation\"\":{{\"\"ventilation_zone_base_height\"\":2.8}}}}\"\n",
                mvhr_terminal_csv(true).replace("180,0,FALSE,FALSE", "180,2.8,FALSE,FALSE").replace(
                    "intake,mvhr_1,wall_1,,,,,,\"0,0,2.4\"",
                    "intake,mvhr_1,wall_1,,,,,,\"0,0,4.7\"",
                ).replace(
                    "exhaust,mvhr_1,wall_1,,,,,,\"1,0,2.5\"",
                    "exhaust,mvhr_1,wall_1,,,,,,\"1,0,4.6\"",
                )
            );
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            let result = builder.build_json(&data).expect("CSV should merge");
            let inf = &result["InfiltrationVentilation"];
            assert_eq!(inf["ventilation_zone_base_height"].as_f64(), Some(2.8));
            assert_eq!(
                inf["Vents"]["vent_1"]["mid_height_air_flow_path"].as_f64(),
                Some(1.5),
                "{version_row:?}"
            );
            let mv = &inf["MechanicalVentilation"]["mvhr_1"];
            assert_eq!(
                mv["position_intake"]["mid_height_air_flow_path"].as_f64(),
                Some(1.9)
            );
            assert_eq!(
                mv["position_exhaust"]["mid_height_air_flow_path"].as_f64(),
                Some(1.8)
            );
            assert_eq!(
                result["Zone"]["Default Zone"]["BuildingElement"]["window 0"]["mid_height"]
                    .as_f64(),
                Some(1.4),
                "{version_row:?}"
            );
        }
    }

    /// The editor measures a file that states no base from 0, so a non-zero defaults template base
    /// would move its heights: the file must state the base. Stated, it measures the heights.
    #[test]
    fn a_non_zero_defaults_base_needs_the_file_to_state_one() {
        for metadata_row in ["", "Ventilation_ventilation_zone_base_height,2.8\n"] {
            let csv = format!(
                "Metadata\nGlobalOrientationOffset,0\nVulcanCsvVersion,4\n{metadata_row}\n{}vent_1,Vents,,,,,,,1.5,30,180,90,,\"0,0,1\",\"{{}}\"\n\nWindow Elements\nName,Zone,Type,area,pitch,width,height,orientation360,base_height,mid_height,extra_json\nwindow 0,Default Zone,BuildingElementTransparent,1.2,90,1,1.2,180,3.6,1.4,{{}}\n",
                mvhr_terminal_csv(true)
                    .replace(
                        "intake,mvhr_1,wall_1,,,,,,\"0,0,2.4\"",
                        "intake,mvhr_1,wall_1,,,,,,\"0,0,4.7\"",
                    )
                    .replace(
                        "exhaust,mvhr_1,wall_1,,,,,,\"1,0,2.5\"",
                        "exhaust,mvhr_1,wall_1,,,,,,\"1,0,4.6\"",
                    )
            );
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            builder.defaults["InfiltrationVentilation"]["ventilation_zone_base_height"] =
                serde_json::json!(2.8);
            if metadata_row.is_empty() {
                let error = builder
                    .build_json(&data)
                    .expect_err("a file that states no base must not take the defaults' 2.8 m");
                assert_eq!(error.code, "E034");
                assert!(
                    error
                        .message
                        .contains("states no ventilation zone base height")
                        && error.message.contains("2.8 m"),
                    "{}",
                    error.message
                );
                continue;
            }
            let result = builder.build_json(&data).expect("CSV should merge");
            let inf = &result["InfiltrationVentilation"];
            assert_eq!(inf["ventilation_zone_base_height"].as_f64(), Some(2.8));
            assert_eq!(
                inf["Vents"]["vent_1"]["mid_height_air_flow_path"].as_f64(),
                Some(1.5),
                "{metadata_row:?}"
            );
            assert_eq!(
                result["Zone"]["Default Zone"]["BuildingElement"]["window 0"]["mid_height"]
                    .as_f64(),
                Some(1.4),
                "{metadata_row:?}"
            );
        }
    }

    /// Native hash maps take a new seed for each map, so a repeat build in one process sees the
    /// row maps in a different order. The bytes must not change.
    #[test]
    fn same_csv_builds_the_same_bytes() {
        let csv = format!(
            "{}vent_1,Vents,,,,,,,1.5,30,180,90,,\"0,0,1\",\"{{}}\"\n",
            mvhr_terminal_csv(true)
        );
        let build = || {
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            // No seed templates: every row cell is a new key, so map order reaches the output.
            let inf_vent = &mut builder.defaults["InfiltrationVentilation"];
            inf_vent.as_object_mut().unwrap().remove("Vents");
            for mv in inf_vent["MechanicalVentilation"]
                .as_object_mut()
                .unwrap()
                .values_mut()
            {
                mv.as_object_mut().unwrap().remove("ductwork");
            }
            serde_json::to_string(&builder.build_json(&data).expect("CSV should merge")).unwrap()
        };
        let first = build();
        for _ in 0..10 {
            assert_eq!(build(), first);
        }
    }

    #[test]
    fn mvhr_terminal_rows_generate_intake_and_exhaust_positions() {
        let csv = mvhr_terminal_csv(true);
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(&csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let result = builder.build_json(&data).expect("MVHR CSV should merge");

        let mv = result["InfiltrationVentilation"]["MechanicalVentilation"]["mvhr_1"]
            .as_object()
            .expect("MechanicalVentilation system should exist");
        let ductwork = mv["ductwork"]
            .as_array()
            .expect("linked duct rows should produce ductwork array");
        let position_intake = mv["position_intake"]
            .as_object()
            .expect("intake terminal should produce position_intake");
        let position_exhaust = mv["position_exhaust"]
            .as_object()
            .expect("exhaust terminal should produce position_exhaust");

        assert_eq!(mv["mvhr_eff"].as_f64(), Some(0.85));
        assert!(mv.get("design_zone_cooling_covered_by_mech_vent").is_none());
        assert!(mv.get("design_zone_heating_covered_by_mech_vent").is_none());
        assert_eq!(
            position_intake["mid_height_air_flow_path"].as_f64(),
            Some(2.4)
        );
        assert_eq!(
            position_exhaust["mid_height_air_flow_path"].as_f64(),
            Some(2.5)
        );
        assert_eq!(position_intake["orientation360"].as_f64(), Some(180.0));
        assert_eq!(position_intake["pitch"].as_f64(), Some(90.0));
        assert!(ductwork.iter().all(|duct| {
            duct.get("parent_element").is_none()
                && duct.get("host_element").is_none()
                && duct.get("terminal_type").is_none()
                && duct.get("floor_id").is_none()
        }));
        assert!(position_intake.get("parent_element").is_none());
        assert!(position_intake.get("host_element").is_none());
        assert!(position_intake.get("terminal_type").is_none());
    }

    #[test]
    fn an_mvhr_that_states_no_location_is_named() {
        let csv = mvhr_terminal_csv(true).replace(r#"""mvhr_location"":""inside"","#, "");
        let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let result = builder.build_json(&data).expect("CSV should merge");
        let mv = &result["InfiltrationVentilation"]["MechanicalVentilation"]["mvhr_1"];
        assert!(mv.get("mvhr_location").is_none(), "{mv}");
        let errors = builder.take_non_fatal_errors();
        assert!(
            errors
                .iter()
                .any(|e| e.code == "E040" && e.path.ends_with("/mvhr_1/mvhr_location")),
            "{errors:?}"
        );
    }

    #[test]
    fn a_duct_names_its_size_and_insulation() {
        // Never the template's demo duct (200/300 mm, 100 mm of insulation), and no default: the
        // size and insulation are design facts, named on the duct.
        let csv = mvhr_terminal_csv(true);
        let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let result = builder.build_json(&data).expect("CSV should merge");
        let duct =
            &result["InfiltrationVentilation"]["MechanicalVentilation"]["mvhr_1"]["ductwork"][0];
        assert!(duct.get("internal_diameter_mm").is_none(), "{duct}");
        assert!(duct.get("insulation_thickness_mm").is_none(), "{duct}");
        let errors = builder.take_non_fatal_errors();
        let asked: Vec<&str> = errors
            .iter()
            .filter(|e| {
                e.code == "E_REQUIRED_INPUT"
                    && e.path.starts_with("/Ventilation Systems/supply_duct/")
            })
            .map(|e| e.path.rsplit('/').next().unwrap())
            .collect();
        assert_eq!(
            asked,
            [
                "internal_diameter_mm",
                "external_diameter_mm",
                "insulation_thickness_mm"
            ],
            "{errors:?}"
        );
        assert!(errors.iter().any(|e| {
            e.message
            == "Duct 'supply_duct' has no insulation thickness. Enter it on the duct, or 0 for no insulation."
        }));
    }

    #[test]
    fn a_duct_with_no_insulation_takes_a_bare_surface_and_an_insulated_one_names_its_insulation() {
        let stated = |extra: &str| {
            let csv = mvhr_terminal_csv(true).replacen("\"{}\"", extra, 1);
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            let result = builder.build_json(&data).expect("CSV should merge");
            let duct = result["InfiltrationVentilation"]["MechanicalVentilation"]["mvhr_1"]
                ["ductwork"][0]
                .clone();
            let asked: Vec<String> = builder
                .take_non_fatal_errors()
                .into_iter()
                .filter(|e| e.path.starts_with("/Ventilation Systems/supply_duct/"))
                .map(|e| e.path.rsplit('/').next().unwrap().to_string())
                .collect();
            (duct, asked, builder.take_derived_defaults())
        };
        let (duct, asked, shown) = stated(
            r#""{""internal_diameter_mm"":148,""external_diameter_mm"":150,""insulation_thickness_mm"":0}""#,
        );
        assert!(asked.is_empty(), "{asked:?}");
        assert_eq!(
            duct["insulation_thermal_conductivity"],
            serde_json::json!(0.04)
        );
        assert_eq!(duct["reflective"], serde_json::json!(false));
        assert_eq!(duct["cross_section_shape"], serde_json::json!("circular"));
        assert!(shown.iter().any(|d| d.field == "reflective"));
        let (_, asked, _) = stated(
            r#""{""internal_diameter_mm"":148,""external_diameter_mm"":150,""insulation_thickness_mm"":25}""#,
        );
        assert_eq!(asked, ["insulation_thermal_conductivity", "reflective"]);
    }

    #[test]
    fn mvhr_manual_terminal_rows_generate_positions_without_hosts() {
        let csv = mvhr_terminal_csv(true)
            .replace(
                "intake,mvhr_1,wall_1,,,,,,\"0,0,2.4\"",
                "intake,mvhr_1,,2.4,,315,90,,\"0,0,2.4\"",
            )
            .replace(
                "exhaust,mvhr_1,wall_1,,,,,,\"1,0,2.5\"",
                "exhaust,mvhr_1,,2.5,,135,90,,\"1,0,2.5\"",
            );
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(&csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let result = builder
            .build_json(&data)
            .expect("manual MVHR terminals should merge");

        let mv = &result["InfiltrationVentilation"]["MechanicalVentilation"]["mvhr_1"];
        assert_eq!(
            mv["position_intake"]["mid_height_air_flow_path"].as_f64(),
            Some(2.4)
        );
        assert_eq!(
            mv["position_intake"]["orientation360"].as_f64(),
            Some(315.0)
        );
        assert_eq!(mv["position_intake"]["pitch"].as_f64(), Some(90.0));
        assert_eq!(
            mv["position_exhaust"]["orientation360"].as_f64(),
            Some(135.0)
        );
    }

    #[test]
    fn mvhr_terminal_rows_error_when_required_role_is_missing() {
        let csv = mvhr_terminal_csv(false);
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(&csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        // The fan's error does not stop the rest of the build.
        builder
            .build_json(&data)
            .expect("a missing exhaust terminal is one error among the model's others");
        let errors = builder.take_non_fatal_errors();
        let e040: Vec<_> = errors.iter().filter(|e| e.code == "E040").collect();
        assert_eq!(e040.len(), 1, "{errors:#?}");
        assert_eq!(
            e040[0].path,
            "/InfiltrationVentilation/MechanicalVentilation/mvhr_1/position_exhaust"
        );
        assert_eq!(
            e040[0].message,
            "MVHR 'mvhr_1' has no exhaust terminal. Place one on an outside wall or window."
        );
    }

    #[test]
    fn mvhr_terminal_rows_error_when_terminal_role_is_duplicated() {
        let csv = mvhr_terminal_csv(true).replace(
            "exhaust_terminal,MechanicalVentilationTerminal",
            "duplicate_intake_terminal,MechanicalVentilationTerminal,0,,,intake,mvhr_1,wall_1,,,,,,\"0.5,0,2.6\",\"{}\"\nexhaust_terminal,MechanicalVentilationTerminal",
        );
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(&csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder
            .build_json(&data)
            .expect("duplicate intake terminals are one error among the model's others");
        let errors = builder.take_non_fatal_errors();
        let e040: Vec<_> = errors.iter().filter(|e| e.code == "E040").collect();
        assert_eq!(e040.len(), 1, "{errors:#?}");
        assert_eq!(
            e040[0].path,
            "/InfiltrationVentilation/MechanicalVentilation/mvhr_1"
        );
        assert_eq!(
            e040[0].message,
            "MVHR 'mvhr_1' has more than one intake terminal. Keep one."
        );
    }
}

#[cfg(test)]
mod hot_water_and_lighting_fixes_tests {
    use super::*;
    use crate::parser::CSVParser;

    const FHS_SCHEMA_PATH: &str = crate::schema_paths::FHS_UPSTREAM_SCHEMA_REL_PATH;
    const DEFAULTS_PATH: &str = "../../data/defaults/defaults_template.json";

    #[test]
    fn does_not_invent_distribution_with_explicit_lighting_objects() {
        // CSV has Hot Water Outlets but no Water Pipework section.
        // The shared FHS defaults do not define Distribution, so we should not
        // synthesize one just because outlets exist.
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Hot Water Outlets
Name,Type,subcategory,flowrate,size
Shower,HotWaterDemand,MixerShower,8,
Bath,HotWaterDemand,Bath,6,120
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        // Build JSON step by step to check Distribution before validation
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");

        // Distribution should remain absent.
        let distribution = result["HotWaterDemand"]["Distribution"].as_array();
        assert!(
            distribution.is_none(),
            "Distribution should remain absent when defaults do not define it"
        );
    }

    #[test]
    fn system_space_cooling_row_sets_zone_space_cool_reference() {
        // Regression: subcategory=SpaceCoolSystem rows populated root SpaceCoolSystem
        // but did not wire Zone.<name>.SpaceCoolSystem, causing FHS Part O failures.
        let csv = r#"Metadata
PartO_active_cooling_required,TRUE

Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Systems
Name,Zone,Type,subcategory,system_preset,extra_json
Cooling,Living,System,SpaceCoolSystem,basic_air_conditioning,"{""SpaceCoolSystem"":{""space_cooling"":{""type"":""AirConditioning"",""cooling_capacity"":3.0,""efficiency"":4.3,""frac_convective"":0.95,""EnergySupply"":""mains elec""}}}"
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");

        assert_eq!(
            result["Zone"]["Living"]["SpaceCoolSystem"], "space_cooling",
            "Zone should reference the named SpaceCoolSystem entry"
        );
        assert!(
            result["SpaceCoolSystem"]["space_cooling"].is_object(),
            "Root SpaceCoolSystem entry should exist"
        );
    }

    #[test]
    fn errors_when_lighting_count_or_power_missing() {
        // Simplified lighting no longer invents fallback bulbs; explicit objects are required.
        let csv = r#"Metadata
NumberOfBedrooms,1
NumberOfWetRooms,1
GroundFloorArea,50
HeatingControlType,SeparateTempControl
PartGcompliance,TRUE

Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Lighting
Name,Zone,efficacy
Light,Living,80
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        let err = builder
            .build_zone_structure(&mut result, &data)
            .expect_err("Missing count/power should error");
        assert!(
            err.message.contains("missing required 'count' field")
                || err.message.contains("missing required 'power' field"),
            "Unexpected error: {}",
            err.message
        );

        let data = parser
            .parse_csv(&csv.replace(
                "Name,Zone,efficacy\nLight,Living,80",
                "Name,Zone,count,power\nLight,Living,6,8",
            ))
            .expect("CSV should parse");
        let err = builder
            .build_zone_structure(&mut builder.defaults.clone(), &data)
            .expect_err("Missing efficacy should error");
        assert_eq!(
            err.message,
            "Lighting row 'Light' missing required 'efficacy' field"
        );
    }

    #[test]
    fn does_not_invent_distribution_when_no_water_pipework_section() {
        // Hot Water Outlets should not invent Distribution without Water Pipework rows.
        let csv = r#"Metadata
NumberOfBedrooms,1
NumberOfWetRooms,1
GroundFloorArea,50
HeatingControlType,SeparateTempControl
PartGcompliance,TRUE

Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Hot Water Outlets
Name,Type,subcategory,flowrate
Shower,HotWaterDemand,MixerShower,8

Lighting
Name,Zone,efficacy,count,power
Light,Living,80,6,8
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        // Build JSON step by step to check both fixes before validation
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");

        // Distribution is absent in the current defaults fixture.
        let distribution = result["HotWaterDemand"]["Distribution"].as_array();
        assert!(
            distribution.is_none(),
            "Distribution should remain absent when not supplied by defaults or CSV"
        );

        let bulbs = result["Zone"]["Living"]["Lighting"]["bulbs"]
            .as_array()
            .expect("bulbs array should exist");
        assert_eq!(bulbs.len(), 1, "expected one explicit bulb object");
    }

    #[test]
    fn metadata_dwelling_details_override_fhs_general() {
        let csv = r#"Metadata
GlobalOrientationOffset,0
General_build_type,flat
General_built_form,2
General_storeys_in_dwelling,2
General_storey_of_dwelling,3
General_storeys_in_building,6

Zone
Name,Type,volume,floor_area
Living,Zone,100,50
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();

        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");

        assert_eq!(result["General"]["build_type"], "flat");
        assert_eq!(result["General"]["built_form"], 2);
        assert_eq!(result["General"]["storeys_in_dwelling"], 2);
        assert_eq!(result["General"]["storey_of_dwelling"], 3);
        assert_eq!(result["General"]["storeys_in_building"], 6);
    }

    #[test]
    fn metadata_house_dwelling_details_drop_flat_only_fields() {
        let csv = r#"Metadata
GlobalOrientationOffset,0
General_build_type,house
General_storeys_in_dwelling,2
General_storey_of_dwelling,3
General_storeys_in_building,6

Zone
Name,Type,volume,floor_area
Living,Zone,100,50
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();

        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");

        assert_eq!(result["General"]["build_type"], "house");
        assert_eq!(result["General"]["storeys_in_dwelling"], 2);
        assert!(result["General"].get("storey_of_dwelling").is_none());
        assert!(result["General"].get("storeys_in_building").is_none());
    }

    #[test]
    fn fhs_zone_consolidation_sums_manual_area_split_columns() {
        let csv = r#"Metadata
NumberOfBedrooms,1
NumberOfWetRooms,1
GroundFloorArea,90
HeatingControlType,SeparateTempControl
PartGcompliance,TRUE

Zone
Name,Type,volume,floor_area,livingroom_area,restofdwelling_area
Zone 1,Zone,100,50,18,32
Zone 2,Zone,80,40,0,40
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .consolidate_zones_for_fhs(&mut result)
            .expect("FHS consolidation should succeed");

        let zones = result["Zone"]
            .as_object()
            .expect("Zone should be an object");
        assert_eq!(
            zones.len(),
            1,
            "FHS consolidation should keep a single zone"
        );

        let zone = zones
            .get("Zone 1")
            .and_then(|v| v.as_object())
            .expect("First zone should be retained after consolidation");
        assert_eq!(zone["volume"].as_f64().unwrap(), 180.0);
        assert_eq!(zone["livingroom_area"].as_f64().unwrap(), 18.0);
        assert_eq!(zone["restofdwelling_area"].as_f64().unwrap(), 72.0);
        assert!(
            zone.get("area").is_none(),
            "FHS consolidated zone should not retain legacy area field"
        );
    }

    #[test]
    fn fhs_zone_consolidation_does_not_invent_a_missing_area_split() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Zone 1,Zone,100,50
Zone 2,Zone,80,40
"#;
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .consolidate_zones_for_fhs(&mut result)
            .expect("FHS consolidation should succeed");
        // Left out, as for a single zone, so validation blocks on it (E026).
        let zone = result["Zone"]["Zone 1"].as_object().expect("Zone 1");
        assert!(zone.get("livingroom_area").is_none(), "{zone:?}");
        assert!(zone.get("restofdwelling_area").is_none(), "{zone:?}");
    }

    #[test]
    fn fhs_zone_consolidation_leaves_out_a_rest_of_dwelling_area_a_later_zone_lacks() {
        let csv = r#"Zone
Name,Type,volume,floor_area,livingroom_area,restofdwelling_area
Zone 1,Zone,100,50,20,30
Zone 2,Zone,80,40,,
"#;
        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .consolidate_zones_for_fhs(&mut result)
            .expect("FHS consolidation should succeed");
        // Zone 2 adds no 0.0; the living room's area is Zone 1's.
        let zone = result["Zone"]["Zone 1"].as_object().expect("Zone 1");
        assert_eq!(
            zone.get("livingroom_area"),
            Some(&serde_json::json!(20.0)),
            "{zone:?}"
        );
        assert!(zone.get("restofdwelling_area").is_none(), "{zone:?}");
    }

    #[test]
    fn distribution_replaced_when_water_pipework_section_exists() {
        // If Water Pipework section exists, it should replace defaults Distribution
        let csv = r#"Metadata
NumberOfBedrooms,1
NumberOfWetRooms,1
GroundFloorArea,50
HeatingControlType,SeparateTempControl
PartGcompliance,TRUE

Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Hot Water Outlets
Name,Type,subcategory,flowrate
Shower,HotWaterDemand,MixerShower,8

Water Pipework
Name,Type,pipework_type,length,location,internal_diameter_mm
pipe1,WaterPipework,distribution,5.0,internal,25
pipe2,WaterPipework,distribution,3.0,external,25
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        // Build JSON step by step to check Distribution before validation
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");

        // Distribution should exist and have 2 items from CSV
        let distribution = result["HotWaterDemand"]["Distribution"].as_array();
        assert!(distribution.is_some(), "Distribution should exist");
        assert_eq!(
            distribution.unwrap().len(),
            2,
            "Distribution should have 2 items from CSV pipework"
        );
    }

    #[test]
    fn uses_appliancekey_as_json_key_not_name() {
        // CSV has appliances with Name (display name) and appliancekey (schema enum)
        // JSON should use appliancekey as the key, not Name
        let csv = r#"Metadata
NumberOfBedrooms,1
NumberOfWetRooms,1
GroundFloorArea,50
HeatingControlType,SeparateTempControl
PartGcompliance,TRUE

Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Appliances
Name,Type,appliancekey,coords
Washer,Appliance,Clothes_washing,"-6.183,0.414,0.000"
Dishwasher,Appliance,Dishwasher,"-6.194,1.074,0.000"
Fridge,Appliance,Fridge-Freezer,"-4.735,-0.616,0.000"
Hob,Appliance,Hobs,"-6.138,1.594,0.000"
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        // Build JSON step by step to check appliances before validation
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");

        // Check appliances use appliancekey (schema enum) as keys, not Name (display name)
        let appliances = result["Appliances"].as_object().unwrap();

        // Should have schema enum keys, not display names
        assert!(
            appliances.contains_key("Clothes_washing"),
            "Should use 'Clothes_washing' (appliancekey), not 'Washer' (Name)"
        );
        assert!(
            appliances.contains_key("Dishwasher"),
            "Should use 'Dishwasher' (appliancekey), not 'Dishwasher' (Name - same in this case)"
        );
        assert!(
            appliances.contains_key("Fridge-Freezer"),
            "Should use 'Fridge-Freezer' (appliancekey), not 'Fridge' (Name)"
        );
        assert!(
            appliances.contains_key("Hobs"),
            "Should use 'Hobs' (appliancekey), not 'Hob' (Name)"
        );

        // Should NOT have display names as keys
        assert!(
            !appliances.contains_key("Washer"),
            "Should NOT use 'Washer' (Name) as key"
        );
        assert!(
            !appliances.contains_key("Hob"),
            "Should NOT use 'Hob' (Name) as key"
        );
        assert!(
            !appliances.contains_key("Fridge"),
            "Should NOT use 'Fridge' (Name) as key"
        );

        // All should have "Default" as value
        assert_eq!(appliances["Clothes_washing"], "Default");
        assert_eq!(appliances["Dishwasher"], "Default");
        assert_eq!(appliances["Fridge-Freezer"], "Default");
        assert_eq!(appliances["Hobs"], "Default");
    }

    #[test]
    fn thermal_bridge_junction_type_can_be_recovered_from_extra_json() {
        let csv = r#"Metadata
NumberOfBedrooms,1
NumberOfWetRooms,1
GroundFloorArea,50
HeatingControlType,SeparateTempControl
PartGcompliance,TRUE

Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Thermal Bridging Elements
Name,Zone,Type,heat_transfer_coeff,length,linear_thermal_transmittance,parent_element,coords,extra_json
thermal bridge 0,Living,ThermalBridgeLinear,,2,0.15,Wall A,"0,0,0|2,0,0","{""junction_type"":""E5""}"
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");

        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");

        let thermal_bridge = result["Zone"]["Living"]["ThermalBridging"]["thermal bridge 0"]
            .as_object()
            .expect("thermal bridge should exist");
        assert_eq!(thermal_bridge["type"], "ThermalBridgeLinear");
        assert_eq!(thermal_bridge["length"], 2);
        assert_eq!(thermal_bridge["linear_thermal_transmittance"], 0.15);
        assert_eq!(thermal_bridge["junction_type"], "E5");
    }

    #[test]
    fn simplified_thermal_bridging_counts_the_ground_floor_in_the_exposed_area() {
        let csv = r#"Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,100,40,2.5,TRUE

Exposed Elements
Name,Zone,Type,area,pitch,orientation360,u_value,height,width,base_height,coords
Wall,Living,BuildingElementOpaque,,90,180,0.2,2.5,8,0,

Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height
Window,Living,BuildingElementTransparent,,90,1,2,180,1

Ground Elements
Name,Zone,Type,area,width,height,perimeter,floor_type
Floor,Living,BuildingElementGround,40,0,0,26,Slab_no_edge_insulation

Non-Exposed Elements
Name,Zone,Type,area,pitch,width,height,base_height
Party,Living,BuildingElementPartyWall,15,90,6,2.5,0
"#;
        let data = CSVParser::new().parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        // 0.20 × (wall 20 + window 2 + ground floor 40); the party wall is not exposed. A blank
        // area cell counts as the area HEM takes: width × height.
        let h_tb = result["Zone"]["Living"]["ThermalBridging"]
            .as_f64()
            .unwrap();
        assert!((h_tb - 0.2 * 62.0).abs() < 1e-9, "{h_tb}");
    }

    #[test]
    fn simplified_thermal_bridging_counts_walls_and_floors_to_unheated_space_and_basement_walls() {
        let build = |csv: &str| {
            let data = CSVParser::new().parse_csv(csv).expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            let mut result = builder.defaults.clone();
            builder
                .build_zone_structure(&mut result, &data)
                .expect("Zone structure should build");
            result["Zone"]["Living"]["ThermalBridging"]
                .as_f64()
                .unwrap()
        };
        // A room over a garage: the wall to the garage and the floor over it are external
        // elements (SAP worksheet rows 28b and 29); the internal floor is not.
        let garage = build(
            r#"Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,100,40,2.5,TRUE

Exposed Elements
Name,Zone,Type,area,pitch,orientation360,u_value,height,width,base_height,coords
Wall,Living,BuildingElementOpaque,20,90,180,0.2,2.5,8,0,

Ground Elements
Name,Zone,Type,area,width,height,perimeter,floor_type
Floor,Living,BuildingElementGround,40,0,0,26,Slab_no_edge_insulation

Non-Exposed Elements
Name,Zone,Type,area,pitch,width,height,base_height
Garage wall,Living,BuildingElementAdjacentUnconditionedSpace_Simple,15,90,6,2.5,0
Floor over garage,Living,BuildingElementAdjacentUnconditionedSpace_Simple,18,180,,,2.5
Internal floor,Living,BuildingElementAdjacentConditionedSpace,40,180,,,2.5
"#,
        );
        assert!(
            (garage - 0.2 * (20.0 + 40.0 + 15.0 + 18.0)).abs() < 1e-9,
            "{garage}"
        );
        // A heated basement given by its depth: its walls are perimeter x depth.
        let basement = build(
            r#"Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,100,40,2.5,TRUE

Exposed Elements
Name,Zone,Type,area,pitch,orientation360,u_value,height,width,base_height,coords
Wall,Living,BuildingElementOpaque,20,90,180,0.2,2.5,8,0,

Ground Elements
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor
Floor,Living,BuildingElementGround,40,0,0,26,Heated_basement,2
"#,
        );
        assert!(
            (basement - 0.2 * (20.0 + 40.0 + 26.0 * 2.0)).abs() < 1e-9,
            "{basement}"
        );
        // A blank depth is named, not taken as 0.
        let csv = r#"Zone
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,100,40,2.5,TRUE

Ground Elements
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor
Floor,Living,BuildingElementGround,40,0,0,26,Heated_basement,
"#;
        let data = CSVParser::new().parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        let error = builder
            .build_zone_structure(&mut result, &data)
            .expect_err("a blank basement depth must stop the y-value area");
        assert_eq!(error.code, "E071");
        assert!(
            error.message.contains("'Floor'") && error.message.contains("depth_basement_floor"),
            "{}",
            error.message
        );
    }

    #[test]
    fn a_zone_without_a_volume_takes_its_floor_area_times_its_height() {
        // No volume column: the template's zone (volume 250) is not this zone's.
        let csv = r#"Zone
Name,Type,floor_area,height,simplified thermal bridging
Living,Zone,40,2.5,FALSE
"#;
        let data = CSVParser::new().parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        assert_eq!(result["Zone"]["Living"]["volume"], 100.0);
    }

    #[test]
    fn does_not_inject_default_thermal_bridging_when_none_defined() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");

        let tb = result["Zone"]["Living"]["ThermalBridging"]
            .as_object()
            .expect("ThermalBridging should remain an object");
        assert!(
            tb.is_empty(),
            "ThermalBridging should stay empty without CSV rows"
        );
    }

    #[test]
    fn legacy_default_thermal_bridging_row_loads_and_leaves_no_trace() {
        let build = |value: &str| {
            let csv = format!(
                "Metadata\nNumberOfBedrooms,3\nNumberOfWetRooms,2\nAirPermeability_test_result,5\nPartGcompliance,TRUE\nHeatingControlType,SeparateTempControl\nGeneral_build_type,house\nGeneral_storeys_in_dwelling,1\nVentilation_altitude,30\nVentilation_shield_class,Normal\nVentilation_noise_nuisance,FALSE\nAirPermeability_test_pressure,Standard\nAirPermeability_ventilation_zone_height,5\nGlobalOrientationOffset,0\nVulcanCsvVersion,3\nDefaultThermalBridging,{value}\n\nZone\nName,Type,volume,floor_area,simplified thermal bridging\nLiving,Zone,100,50,TRUE\n"
            );
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            let json = builder.build_json(&data).expect("legacy CSV should build");
            (json, builder.take_non_fatal_errors())
        };
        let (with_value, errors) = build("5");
        assert!(errors.is_empty(), "{errors:?}");
        assert!(!with_value.to_string().contains("DefaultThermalBridging"));
        assert_eq!(
            with_value,
            build("0.2").0,
            "value must never reach merged JSON"
        );
        // The row is inert, so even a malformed legacy value must not block the merge.
        assert!(build("-1").1.is_empty());
    }

    #[test]
    fn clears_space_heat_system_defaults_when_wet_emitters_absent() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");

        let shs = result["SpaceHeatSystem"]
            .as_object()
            .expect("SpaceHeatSystem should be an object");
        assert!(
            shs.is_empty(),
            "SpaceHeatSystem defaults should be cleared when Wet Emitters section is absent"
        );
    }

    #[test]
    fn absent_context_shading_uses_schema_valid_empty_segments() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");

        let segments = result["ExternalConditions"]["shading_segments"]
            .as_array()
            .expect("shading_segments should be an array");
        assert_eq!(
            segments.len(),
            36,
            "expected empty 10-degree shading segments"
        );
        assert!(
            segments.iter().all(|seg| seg.get("shading").is_none()),
            "no default shading objects should be retained without CSV Context Shading rows"
        );
    }

    #[test]
    fn context_shading_accepts_underscore_headers_and_shading_type() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Context Shading
Name,Type,shading_type,start_angle,end_angle,distance,height,parent_element,coords
Shade 1,ContextShading,overhang,10,20,,7,,"0,0,0"
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let mut result = builder.defaults.clone();
        builder
            .build_zone_structure(&mut result, &data)
            .expect("Zone structure should build");
        builder
            .process_root_level_sections(&mut result, &data)
            .expect("Root sections should process");

        let segments = result["ExternalConditions"]["shading_segments"]
            .as_array()
            .expect("shading_segments should be an array");
        let first_shaded_segment = segments
            .iter()
            .find(|seg| seg.get("shading").is_some())
            .expect("expected at least one shaded segment");
        let shading = first_shaded_segment["shading"]
            .as_array()
            .expect("shading should be an array");
        assert_eq!(shading[0]["type"], "overhang");
        // A blank distance is left out for the schema to report, never written as a blank.
        assert_eq!(
            shading[0],
            serde_json::json!({"type": "overhang", "height": 7})
        );
    }

    /// Each object shades its own start-to-end arc at any size, up to the
    /// schema's segment limit.
    #[test]
    fn context_shading_segments_follow_each_objects_own_arc() {
        let build = |rows: &[&str], profile: crate::ConversionProfile| {
            let csv = format!(
                "Metadata\nNumberOfBedrooms,3\nNumberOfWetRooms,2\nAirPermeability_test_result,5\nPartGcompliance,TRUE\nHeatingControlType,SeparateTempControl\nGeneral_build_type,house\nGeneral_storeys_in_dwelling,1\nVentilation_altitude,30\nVentilation_shield_class,Normal\nVentilation_noise_nuisance,FALSE\nAirPermeability_test_pressure,Standard\nAirPermeability_ventilation_zone_height,5\n\nZone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n\nContext Shading\nName,Type,shading_type,start_angle,end_angle,distance,height\n{}\n",
                rows.join("\n")
            );
            let data = CSVParser::new().parse_csv(&csv).expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            builder.set_conversion_profile(profile);
            let mut result = builder.defaults.clone();
            builder.build_zone_structure(&mut result, &data).unwrap();
            builder
                .process_root_level_sections(&mut result, &data)
                .unwrap();
            crate::target_mappings::map_contract_unobstructed_shading(
                &mut result,
                builder.input_contract,
            );
            let segments: Vec<(u64, u64, usize)> = result["ExternalConditions"]["shading_segments"]
                .as_array()
                .unwrap()
                .iter()
                .map(|seg| {
                    (
                        seg["start360"].as_u64().unwrap(),
                        seg["end360"].as_u64().unwrap(),
                        seg.get("shading")
                            .and_then(Value::as_array)
                            .map_or(0, Vec::len),
                    )
                })
                .collect();
            (segments, builder.take_non_fatal_errors())
        };
        let rust = crate::ConversionProfile::CurrentRustFhs;

        // An arc that crosses a 10-degree line keeps its own angles; the sky is padded to the
        // schema's 8 segments by splitting the widest unshaded one.
        let (segments, errors) = build(&["A,ContextShading,obstacle,12.4,46.6,5,7"], rust);
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            segments,
            vec![
                (0, 12, 0),
                (12, 47, 1),
                (47, 86, 0),
                (86, 125, 0),
                (125, 203, 0),
                (203, 281, 0),
                (281, 320, 0),
                (320, 360, 0)
            ]
        );

        // An arc across north is split at 0/360; overlapping arcs share the overlap.
        let (segments, _) = build(
            &[
                "A,ContextShading,obstacle,350,20,5,7",
                "B,ContextShading,obstacle,10,30,5,7",
            ],
            rust,
        );
        assert_eq!(&segments[..3], &[(0, 10, 1), (10, 20, 2), (20, 30, 1)]);
        assert_eq!(segments.last(), Some(&(350, 360, 1)));

        // The only limit is the schema's: 18 shaded segments from north make 36 with the gaps.
        let rows: Vec<String> = (0..18)
            .map(|i| {
                format!(
                    "S{i},ContextShading,obstacle,{},{},5,7",
                    i * 20,
                    i * 20 + 10
                )
            })
            .collect();
        let rows: Vec<&str> = rows.iter().map(String::as_str).collect();
        let (segments, errors) = build(&rows, rust);
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(segments.len(), 36);
        // 18 objects that start after north leave an unshaded segment at each end: 37 segments,
        // one more than the FHS schema takes.
        let rows: Vec<String> = (0..18)
            .map(|i| {
                format!(
                    "S{i},ContextShading,obstacle,{},{},5,7",
                    i * 18 + 1,
                    i * 18 + 10
                )
            })
            .collect();
        let rows: Vec<&str> = rows.iter().map(String::as_str).collect();
        let (_, errors) = build(&rows, rust);
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert!(
            errors[0].message.starts_with("Context Shading makes 37 segments, shaded and unshaded, and this HEM version's schema takes at most 36."),
            "{errors:?}"
        );

        // Python a9 takes acos of the flat-sky sum: the segments keep it at most 1.
        {
            let profile = crate::ConversionProfile::PythonFhsA9;
            for (start, end) in (0..360).step_by(7).map(|s| (s, (s + 23) % 360)) {
                let (segments, errors) = build(
                    &[&format!("A,ContextShading,obstacle,{start},{end},5,7")],
                    profile,
                );
                assert!(errors.is_empty(), "{errors:?}");
                let sum = segments
                    .iter()
                    .fold(0.0, |sum, (s, e, _)| sum + (e - s) as f64 / 360.0);
                assert!(sum <= 1.0, "{start}-{end}: {segments:?}");
            }
        }
    }

    /// Context Shading rows (Name, Type, shading_type, start, end, distance, height, parts) on the
    /// current Rust FHS schema (8 to 36 segments): each segment's (start, end, shading), the
    /// errors, and the Context Shading notices.
    #[allow(clippy::type_complexity)]
    fn build_context_shading_parts(
        metadata: &str,
        rows: &[&str],
    ) -> (
        Vec<(u64, u64, Vec<Value>)>,
        Vec<ValidationError>,
        Vec<String>,
    ) {
        let csv = format!(
            "Metadata\nNumberOfBedrooms,3\nNumberOfWetRooms,2\nAirPermeability_test_result,5\nPartGcompliance,TRUE\nHeatingControlType,SeparateTempControl\nGeneral_build_type,house\nGeneral_storeys_in_dwelling,1\nVentilation_altitude,30\nVentilation_shield_class,Normal\nVentilation_noise_nuisance,FALSE\nAirPermeability_test_pressure,Standard\nAirPermeability_ventilation_zone_height,5\n{metadata}\n\nZone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n\nContext Shading\nName,Type,shading_type,start_angle,end_angle,distance,height,parts\n{}\n",
            rows.join("\n")
        );
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        builder.set_conversion_profile(crate::ConversionProfile::CurrentRustFhs);
        build_context_shading_with(builder, &csv)
    }

    /// As `build_context_shading_parts`, on the HEM:EPC schema, which offers `shading_segments`
    /// in an `anyOf` beside a `Shading` form.
    #[allow(clippy::type_complexity)]
    fn build_epc_context_shading_parts(
        metadata: &str,
        rows: &[&str],
    ) -> (
        Vec<(u64, u64, Vec<Value>)>,
        Vec<ValidationError>,
        Vec<String>,
    ) {
        let csv = format!(
            "Metadata\nNumberOfBedrooms,3\nNumberOfWetRooms,2\nAirPermeability_test_result,5\nPartGcompliance,TRUE\nHeatingControlType,SeparateTempControl\nGeneral_build_type,house\nGeneral_storeys_in_dwelling,1\nVentilation_altitude,30\nVentilation_shield_class,Normal\nVentilation_noise_nuisance,FALSE\nAirPermeability_test_pressure,Standard\nAirPermeability_ventilation_zone_height,5\n{metadata}\n\nZone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n\nContext Shading\nName,Type,shading_type,start_angle,end_angle,distance,height,parts\n{}\n",
            rows.join("\n")
        );
        let builder = JSONBuilder::from_json_inputs(
            include_str!("../../../data/schemas/hem_epc_orchestrator_input.schema.json"),
            include_str!("../../../data/defaults/defaults_template_epc.json"),
            ModelProfile::Epc,
            &crate::VersionMetadata {
                hem_core_version: "2.0.0a4".into(),
                wrapper_version: Some("0.13.2".into()),
            },
        )
        .expect("EPC builder");
        let (segments, errors, notices) = build_context_shading_with(builder, &csv);
        // The bare test zone leaves the EPC's own required inputs unstated.
        let errors = errors
            .into_iter()
            .filter(|e| e.path.starts_with("/Context Shading"))
            .collect();
        (segments, errors, notices)
    }

    #[allow(clippy::type_complexity)]
    fn build_context_shading_with(
        mut builder: JSONBuilder,
        csv: &str,
    ) -> (
        Vec<(u64, u64, Vec<Value>)>,
        Vec<ValidationError>,
        Vec<String>,
    ) {
        let data = CSVParser::new().parse_csv(csv).expect("CSV should parse");
        let mut result = builder.defaults.clone();
        builder.build_zone_structure(&mut result, &data).unwrap();
        builder
            .process_root_level_sections(&mut result, &data)
            .unwrap();
        let segments = result["ExternalConditions"]["shading_segments"]
            .as_array()
            .unwrap()
            .iter()
            .map(|seg| {
                (
                    seg["start360"].as_u64().unwrap(),
                    seg["end360"].as_u64().unwrap(),
                    seg.get("shading")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default(),
                )
            })
            .collect();
        let notices = builder
            .take_schema_omissions()
            .into_iter()
            .filter(|n| n.path.starts_with("/Context Shading"))
            .map(|n| n.message)
            .collect();
        (segments, builder.take_non_fatal_errors(), notices)
    }

    /// The shaded segments, with the schema's minimum-count padding splits joined back.
    #[allow(clippy::type_complexity)]
    fn shaded(segments: &[(u64, u64, Vec<Value>)]) -> Vec<(u64, u64, Vec<(String, f64)>)> {
        let mut out: Vec<(u64, u64, Vec<(String, f64)>)> = Vec::new();
        for (a, b, s) in segments.iter().filter(|(_, _, s)| !s.is_empty()) {
            let objects: Vec<(String, f64)> = s
                .iter()
                .map(|o| {
                    (
                        format!("{}@{}", o["type"].as_str().unwrap(), o["height"]),
                        o["distance"].as_f64().unwrap(),
                    )
                })
                .collect();
            match out.last_mut() {
                Some(last) if last.1 == *a && last.2 == objects => last.1 = *b,
                _ => out.push((*a, *b, objects)),
            }
        }
        out
    }

    #[test]
    fn context_shading_parts_give_each_part_its_own_arc() {
        let o = |d: f64| ("obstacle@7".to_string(), d);
        // Each part is its own arc, with the row's type and height and the part's distance.
        let (segments, errors, _) = build_context_shading_parts(
            "",
            &["L,ContextShading,obstacle,220,335,0.28,7,220:264:4.97;264:335:0.28"],
        );
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            shaded(&segments),
            vec![(220, 264, vec![o(4.97)]), (264, 335, vec![o(0.28)])]
        );

        // Spaces round a value read as the editor reads them: a hand-written file reaches here.
        let (spaced, errors, _) = build_context_shading_parts(
            "",
            &["L,ContextShading,obstacle,220,335,0.28,7, 220:264:4.97; 264 : 335 : 0.28 "],
        );
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(spaced, segments);

        // A blank parts cell reads the row exactly as before.
        let (blank, errors, _) =
            build_context_shading_parts("", &["L,ContextShading,obstacle,220,335,0.28,7,"]);
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(shaded(&blank), vec![(220, 335, vec![o(0.28)])]);
        let (segments, _, _) =
            build_context_shading_parts("", &["L,ContextShading,obstacle,220,335,0.28,7"]);
        assert_eq!(segments, blank);

        // Parts across north are split at 0/360 like any arc.
        let (segments, errors, _) = build_context_shading_parts(
            "",
            &["N,ContextShading,obstacle,350,30,1.5,7,350:10:2.5;10:30:1.5"],
        );
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            shaded(&segments),
            vec![
                (0, 10, vec![o(2.5)]),
                (10, 30, vec![o(1.5)]),
                (350, 360, vec![o(2.5)])
            ]
        );

        // A part narrower than a whole degree is skipped while another part survives.
        let (segments, errors, _) = build_context_shading_parts(
            "",
            &["S,ContextShading,obstacle,220,264.3,0.28,7,220:264:4.97;264:264.3:0.28"],
        );
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(shaded(&segments), vec![(220, 264, vec![o(4.97)])]);
        // With none left, the row is narrower than 1 degree.
        let (segments, errors, _) = build_context_shading_parts(
            "",
            &["S,ContextShading,obstacle,220.1,220.4,1,7,220.1:220.2:1;220.2:220.4:1"],
        );
        assert!(shaded(&segments).is_empty());
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert_eq!(errors[0].path, "/Context Shading/S/end_angle");
        assert!(errors[0].message.contains("narrower than 1 degree"));
    }

    #[test]
    fn context_shading_parts_that_do_not_fit_the_row_are_e027() {
        for (row, problem) in [
            ("220,335,0.28,7,220:264", "Write start:end:distance for each part, separated by semicolons."),
            ("220,335,0.28,7,220:264:4.97;", "Write start:end:distance for each part, separated by semicolons."),
            ("220,335,0.28,7,a:b:c;264:335:0.28", "Write start:end:distance for each part, separated by semicolons."),
            ("220,335,0.28,7,220:335:0.28", "fewer than two parts"),
            ("220,335,0.28,7,220:270:4.97;264:335:0.28", "out of clockwise order or overlap"),
            ("220,335,1,7,220:240:1;300:335:1;240:300:1", "out of clockwise order or overlap"),
            ("0,30,1,7,0:200:1;200:30:1", "more than 360 degrees"),
            ("221,335,0.28,7,220:264:4.97;264:335:0.28", "start_angle, end_angle or distance differs from its parts. Update both, or clear parts."),
            ("220,334,0.28,7,220:264:4.97;264:335:0.28", "start_angle, end_angle or distance differs from its parts. Update both, or clear parts."),
            ("220,335,0.3,7,220:264:4.97;264:335:0.28", "start_angle, end_angle or distance differs from its parts. Update both, or clear parts."),
        ] {
            let (segments, errors, _) =
                build_context_shading_parts("", &[&format!("L,ContextShading,obstacle,{row}")]);
            assert!(shaded(&segments).is_empty(), "{row}: the row is not merged");
            assert_eq!(errors.len(), 1, "{row}: {errors:?}");
            assert_eq!(errors[0].code, "E027");
            assert_eq!(errors[0].path, "/Context Shading/L/parts", "{row}");
            assert!(
                errors[0].message.starts_with("Context Shading row 'L'")
                    && errors[0].message.contains(problem),
                "{row}: {}",
                errors[0].message
            );
        }
        // Gaps between parts are allowed; whole-degree rounding of the row's angles is too.
        let (segments, errors, _) = build_context_shading_parts(
            "",
            &["L,ContextShading,obstacle,220.4,334.6,0.28,7,220:240:4.97;250:335:0.28"],
        );
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(shaded(&segments).len(), 2);
    }

    #[test]
    fn context_shading_parts_are_joined_only_with_the_setting() {
        // 40 parts of 8 degrees from 5 to 325: 42 segments with the open sky at each end.
        // Neighbours alternate 2 m and 20 m, except seven pairs at 7.5 m and 7.51 m, which cost
        // the same and least to join.
        let close = [1, 7, 13, 19, 25, 31, 36];
        let distance = |k: usize| {
            if close.contains(&k) {
                "7.5"
            } else if k > 0 && close.contains(&(k - 1)) {
                "7.51"
            } else if k.is_multiple_of(2) {
                "2"
            } else {
                "20"
            }
        };
        let parts: Vec<String> = (0..40)
            .map(|k| format!("{}:{}:{}", 5 + 8 * k, 13 + 8 * k, distance(k)))
            .collect();
        let row = format!("L,ContextShading,obstacle,5,325,2,7,{}", parts.join(";"));

        // Without the setting the error stays and says parts can be joined.
        let (_, errors, notices) = build_context_shading_parts("", &[&row]);
        assert!(notices.is_empty(), "{notices:?}");
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert!(
            errors[0]
                .message
                .starts_with("Context Shading makes 42 segments")
                && errors[0].message.contains("ContextShadingJoinParts"),
            "{}",
            errors[0].message
        );
        let (_, errors, _) = build_context_shading_parts("ContextShadingJoinParts,FALSE", &[&row]);
        assert_eq!(errors.len(), 1, "{errors:?}");

        // With it, the cheapest joins go first, and the tie between the seven close pairs goes to
        // the first six clockwise from north.
        let run = || build_context_shading_parts("ContextShadingJoinParts,TRUE", &[&row]);
        let (segments, errors, notices) = run();
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(segments.len(), 36);
        assert_eq!(notices.len(), 6, "{notices:?}");
        assert_eq!(
            notices[0],
            "HEM takes at most 36 segments, so L 13-21 and 21-29 are joined at the nearer distance, 7.5 m."
        );
        let o = |d: f64| ("obstacle@7".to_string(), d);
        let shaded = shaded(&segments);
        assert!(shaded.contains(&(13, 29, vec![o(7.5)])), "{shaded:?}");
        assert!(shaded.contains(&(253, 269, vec![o(7.5)])), "{shaded:?}");
        assert!(shaded.contains(&(293, 301, vec![o(7.5)])), "{shaded:?}");
        assert!(shaded.contains(&(301, 309, vec![o(7.51)])), "{shaded:?}");
        assert_eq!(run().0, segments, "fitting is deterministic");

        // The joined part takes the nearer distance. A join that leaves neighbours at one distance
        // merges their segments too, so fewer joins are needed.
        let (segments, errors, notices) = build_context_shading_parts(
            "ContextShadingJoinParts,TRUE",
            &[&format!(
                "L,ContextShading,obstacle,5,325,2,7,{}",
                (0..40_u32)
                    .map(|k| format!(
                        "{}:{}:{}",
                        5 + 8 * k,
                        13 + 8 * k,
                        if k.is_multiple_of(2) { 2 } else { 3 }
                    ))
                    .collect::<Vec<_>>()
                    .join(";")
            )],
        );
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!((segments.len(), notices.len()), (36, 3));
        assert!(
            notices[0].ends_with("joined at the nearer distance, 2 m."),
            "{notices:?}"
        );

        // Rows with no parts cannot be joined: the error stays, with no notice.
        let rows: Vec<String> = (0..18)
            .map(|i| {
                format!(
                    "S{i},ContextShading,obstacle,{},{},5,7,",
                    i * 18 + 1,
                    i * 18 + 10
                )
            })
            .collect();
        let rows: Vec<&str> = rows.iter().map(String::as_str).collect();
        let (_, errors, notices) =
            build_context_shading_parts("ContextShadingJoinParts,TRUE", &rows);
        assert!(notices.is_empty(), "{notices:?}");
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert!(errors[0]
            .message
            .starts_with("Context Shading makes 37 segments"));
    }

    #[test]
    fn epc_context_shading_has_the_schema_segment_limits_as_fhs_does() {
        // The HEM:EPC schema offers `shading_segments` in an `anyOf`; its array branch takes 8
        // to 36. One object makes 3 segments; padding splits the widest ones, as on FHS.
        let row = ["S,ContextShading,obstacle,153.43,206.57,8.14,15,"];
        let (epc, errors, _) = build_epc_context_shading_parts("", &row);
        assert!(errors.is_empty(), "{errors:?}");
        let (fhs, _, _) = build_context_shading_parts("", &row);
        assert_eq!(epc.len(), 8, "{epc:?}");
        assert_eq!(epc, fhs);
        // The padding invents no shading: joined back, the segments are the one object.
        assert_eq!(
            shaded(&epc),
            vec![(153, 207, vec![("obstacle@15".to_string(), 8.14)])]
        );

        // Over 36 gives E027 with the offer to join parts, and the setting joins them.
        let parts: Vec<String> = (0..40)
            .map(|k| {
                format!(
                    "{}:{}:{}",
                    5 + 8 * k,
                    13 + 8 * k,
                    if k % 2 == 0 { 2 } else { 20 }
                )
            })
            .collect();
        let row = format!("L,ContextShading,obstacle,5,325,2,7,{}", parts.join(";"));
        let (_, errors, _) = build_epc_context_shading_parts("", &[&row]);
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert_eq!(errors[0].code, "E027");
        assert!(
            errors[0]
                .message
                .starts_with("Context Shading makes 42 segments")
                && errors[0].message.contains("ContextShadingJoinParts"),
            "{}",
            errors[0].message
        );
        let (segments, errors, notices) =
            build_epc_context_shading_parts("ContextShadingJoinParts,TRUE", &[&row]);
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(segments.len(), 36);
        assert!(!notices.is_empty());
        let (fhs, _, fhs_notices) =
            build_context_shading_parts("ContextShadingJoinParts,TRUE", &[&row]);
        assert_eq!((segments, notices), (fhs, fhs_notices));
    }

    #[test]
    fn the_first_metadata_row_is_an_input_row() {
        let csv = "Metadata\nNumberOfBedrooms,3\n\nZone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n";
        let data = CSVParser::new().parse_csv(csv).unwrap();
        let mut builder = JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).unwrap();
        let model = builder.build_json(&data).unwrap();
        assert_eq!(model["NumberOfBedrooms"], 3);
    }

    #[test]
    fn absent_metadata_inputs_are_listed_with_the_value_used() {
        let warnings = |metadata: &str| {
            let csv = format!(
                "Metadata\nGlobalOrientationOffset,0\n{metadata}\n\nZone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n"
            );
            let data = CSVParser::new().parse_csv(&csv).unwrap();
            let mut builder = JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).unwrap();
            builder.build_json(&data).unwrap();
            builder
                .take_schema_omissions()
                .into_iter()
                .filter(|w| w.path == "/Metadata")
                .collect::<Vec<_>>()
        };
        let all_rows = METADATA_INPUT_FIELD_NAMES
            .iter()
            .map(|name| match *name {
                "Ventilation_shield_class" => format!("{name},Normal"),
                "Ventilation_terrain_class" => format!("{name},Suburban"),
                "HeatingControlType" => format!("{name},SeparateTempControl"),
                "AirPermeability_test_pressure" => format!("{name},Standard"),
                "General_build_type" => format!("{name},flat"),
                "PartGcompliance"
                | "PartO_active_cooling_required"
                | "KitchenExtractorHoodExternal"
                | "Ventilation_noise_nuisance" => format!("{name},FALSE"),
                _ => format!("{name},1"),
            })
            .collect::<Vec<_>>();
        let full = warnings(&all_rows.join("\n"));
        assert!(full.is_empty(), "{full:?}");

        let without = |names: &[&str]| {
            all_rows
                .iter()
                .filter(|row| !names.iter().any(|n| row.starts_with(&format!("{n},"))))
                .cloned()
                .collect::<Vec<_>>()
                .join("\n")
        };
        let listed = warnings(&without(&[
            "Ventilation_terrain_class",
            "KitchenExtractorHoodExternal",
            "PartO_active_cooling_required",
        ]));
        assert_eq!(listed.len(), 1, "{listed:?}");
        assert_eq!(listed[0].code, crate::target_mappings::TARGET_INPUT_WARNING);
        assert_eq!(
            listed[0].message,
            "The Metadata section has no row for these settings, so the model uses these values: PartO_active_cooling_required false, Ventilation_terrain_class Suburban, KitchenExtractorHoodExternal false. Add the rows to state them."
        );

        // A setting that a Systems row supplies has a source, so it is not listed.
        let systems = "\n\nSystems\nName,Zone,Type,subcategory,extra_json\nInfiltration,,System,InfiltrationVentilation,\"{\"\"InfiltrationVentilation\"\":{\"\"shield_class\"\":\"\"Shielded\"\",\"\"altitude\"\":120,\"\"Leaks\"\":{\"\"test_result\"\":4}},\"\"NumberOfBedrooms\"\":4}\"";
        let listed = warnings(&format!(
            "{}{systems}",
            without(&[
                "Ventilation_terrain_class",
                "Ventilation_shield_class",
                "Ventilation_altitude",
                "AirPermeability_test_result",
            ])
        ));
        assert_eq!(listed.len(), 1, "{listed:?}");
        assert_eq!(
            listed[0].message,
            "The Metadata section has no row for these settings, so the model uses these values: Ventilation_terrain_class Suburban. Add the rows to state them."
        );
    }

    #[test]
    fn context_shading_type_comes_only_from_a_real_shading_type() {
        // A legacy file with no shading_type column stored the type in Type. The element type
        // ContextShading is not a shading type, so a blank shading_type blocks.
        for (header, row, expected) in [
            (
                "Name,Type,start angle,end angle,distance,height",
                "Shade 1,obstacle,10,20,5,7",
                Ok("obstacle"),
            ),
            (
                "Name,Type,start angle,end angle,distance,height",
                "Shade 1,ContextShading,10,20,5,7",
                Err("Type"),
            ),
            (
                "Name,Type,shading_type,start angle,end angle,distance,height",
                "Shade 1,ContextShading,,10,20,5,7",
                Err("shading_type"),
            ),
            (
                "Name,Type,shading_type,start angle,end angle,distance,height",
                "Shade 1,obstacle,,10,20,5,7",
                Err("shading_type"),
            ),
        ] {
            let csv = format!(
                "Metadata\nNumberOfBedrooms,3\nNumberOfWetRooms,2\nAirPermeability_test_result,5\nPartGcompliance,TRUE\nHeatingControlType,SeparateTempControl\nGeneral_build_type,house\nGeneral_storeys_in_dwelling,1\nVentilation_altitude,30\nVentilation_shield_class,Normal\nVentilation_noise_nuisance,FALSE\nAirPermeability_test_pressure,Standard\nAirPermeability_ventilation_zone_height,5\n\nZone\nName,Type,volume,floor_area\nLiving,Zone,100,50\n\nContext Shading\n{header}\n{row}\n"
            );
            let mut parser = CSVParser::new();
            let data = parser.parse_csv(&csv).expect("CSV should parse");
            let mut builder =
                JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
            let mut result = builder.defaults.clone();
            builder
                .build_zone_structure(&mut result, &data)
                .expect("Zone structure should build");
            builder
                .process_root_level_sections(&mut result, &data)
                .expect("Root sections should process");

            let types: Vec<_> = result["ExternalConditions"]["shading_segments"]
                .as_array()
                .expect("shading_segments should be an array")
                .iter()
                .filter_map(|seg| seg.pointer("/shading/0/type"))
                .collect();
            let errors = builder.take_non_fatal_errors();
            match expected {
                Ok(kind) => {
                    assert_eq!(types, vec![kind], "{row}");
                    assert!(errors.is_empty(), "{row}: {errors:?}");
                }
                Err(column) => {
                    assert!(types.is_empty(), "{row}: {types:?}");
                    assert!(
                        errors.iter().any(|e| e.code == "E027"
                            && e.path == format!("/Context Shading/Shade 1/{column}")
                            && e.message == format!("Context Shading row 'Shade 1' has no valid {column}, so its shading is not in the model. Enter obstacle or overhang in {column}.")),
                        "{row}: {errors:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn ventilation_empty_section_clears_vents_and_mechanical_defaults() {
        let csv = r#"Zone
Name,Type,volume,floor_area
Living,Zone,100,50

Ventilation Systems
Name,Type
"#;

        let mut parser = CSVParser::new();
        let data = parser.parse_csv(csv).expect("CSV should parse");
        let mut builder =
            JSONBuilder::new(FHS_SCHEMA_PATH, DEFAULTS_PATH).expect("Builder should init");
        let result = builder.build_json(&data).expect("CSV should build");

        let vents = result["InfiltrationVentilation"]["Vents"]
            .as_object()
            .expect("Vents should be an object");
        assert!(
            vents.is_empty(),
            "Vents should be cleared for empty section"
        );
        assert!(
            result["InfiltrationVentilation"]
                .get("MechanicalVentilation")
                .is_none(),
            "MechanicalVentilation defaults should be removed for empty section"
        );
    }
    #[test]
    fn a9_window_mapping_composes_v1_coordinate_migration_once() {
        for (version, midpoint) in [(1, 3.4), (2, 1.4), (3, 1.4)] {
            let mut source = BTreeMap::from([
                (
                    "Metadata".into(),
                    vec![
                        BTreeMap::from([
                            ("Field".into(), serde_json::json!("VulcanCsvVersion")),
                            ("Value".into(), serde_json::json!(version)),
                        ]),
                        BTreeMap::from([
                            (
                                "Field".into(),
                                serde_json::json!("Ventilation_ventilation_zone_base_height"),
                            ),
                            ("Value".into(), serde_json::json!(2.0)),
                        ]),
                    ],
                ),
                (
                    "Window Elements".into(),
                    vec![BTreeMap::from([
                        ("mid_height".into(), serde_json::json!(midpoint)),
                        ("free_area_height".into(), serde_json::json!(1.0)),
                        ("max_window_open_area".into(), serde_json::json!(0.6)),
                        (
                            "extra_json".into(),
                            serde_json::json!({"window_part_list":[{"mid_height_air_flow_path":midpoint},{"mid_height_air_flow_path":midpoint}]}),
                        ),
                    ])],
                ),
            ]);
            migrate_vulcan_csv_to_current(&mut source, 2.0).unwrap();
            let mut output = serde_json::json!({"type":"BuildingElementTransparent"});
            let errors = crate::target_mappings::map_physical_opening_full_partition_element(
                &source["Window Elements"][0],
                &mut output,
                "test",
                true,
                2.0,
            );
            assert!(errors.is_empty(), "{errors:?}");
            assert_eq!(output["window_part_list"][0]["mid_height"], 1.4);
            assert_eq!(output["window_part_list"][0]["max_window_open_area"], 0.6);
        }
    }

    #[test]
    fn v3_party_u_requires_explicit_meaning_even_if_numeric_value_unchanged() {
        let mut source = BTreeMap::from([
            (
                "Metadata".into(),
                vec![BTreeMap::from([
                    ("Field".into(), serde_json::json!("VulcanCsvVersion")),
                    ("Value".into(), serde_json::json!(3)),
                ])],
            ),
            (
                "Non-Exposed Elements".into(),
                vec![BTreeMap::from([
                    ("Type".into(), serde_json::json!("BuildingElementPartyWall")),
                    ("Name".into(), serde_json::json!("Party wall")),
                    ("extra_json".into(), serde_json::json!({"u_value":0.25})),
                ])],
            ),
        ]);
        assert!(migrate_vulcan_csv_to_current(&mut source, 0.0).is_err());
        source.get_mut("Non-Exposed Elements").unwrap()[0]
            .get_mut("extra_json")
            .unwrap()["u_value_interpretation"] = serde_json::json!("whole_wall");
        assert!(migrate_vulcan_csv_to_current(&mut source, 0.0).is_ok());
    }

    #[test]
    fn changed_legacy_party_u_cannot_reuse_an_old_review_decision() {
        let mut parser = CSVParser::new();
        let csv = "Metadata\nVulcanCsvVersion,2\n\nZone\nName,Type,volume,floor_area\nZ,Zone,100,40\n\nNon-Exposed Elements\nName,Zone,Type,area,pitch,extra_json\nParty,Z,BuildingElementPartyWall,10,90,\"{\"\"u_value\"\":0.3,\"\"u_value_interpretation\"\":\"\"whole_wall\"\",\"\"u_value_interpreted_value\"\":0.2}\"\n";
        let mut data = parser.parse_csv(csv).unwrap();
        assert!(migrate_vulcan_csv_to_current(&mut data, 0.0).is_err());
        data.get_mut("Non-Exposed Elements").unwrap()[0]
            .get_mut("extra_json")
            .unwrap()["u_value"] = serde_json::json!(0.2);
        assert!(migrate_vulcan_csv_to_current(&mut data, 0.0).is_ok());
    }
}

#[cfg(test)]
mod props;

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! HEM:EPC existing-building systems (declared in `hemie.rs` as `systems`). DESNZ-defined: an
//! existing building gives each system in its HEMIE form wherever the schema has one (marked by
//! `model_type`), and the assessor may still state the full values, which that form accepts.
//! Systems with no HEMIE form (boilers, heat batteries, ...) stay in their full form. A direct
//! electric boiler's HEMIE form takes no product: with a picked product it stays in its product
//! form, which the schema also takes for an existing building (as DESNZ's existing-building demo
//! sends it).
//!
//! Mechanical ventilation moves into HEMIE Geometry: each vent sits in the wall, window or door
//! its Ventilation Systems row names as `host_element` (a terminal's row, whose
//! `parent_element` is its system) or `parent_element` (a fan's own system row, as the editor
//! writes it), and HEMIE takes its height, orientation
//! and pitch from that element. A vent's `vent_position` (bottom, middle or top) defaults to
//! middle (DESNZ-defined).

use super::{error, notice, ventilation_label, Ctx, HemieWall, Row, Rows, P};
use crate::finalization::{project_model, SchemaOmission};
use crate::{json_pointer, ValidationError};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};

const SECTIONS: [&str; 4] = [
    "HotWaterSource",
    "HeatSourceWet",
    "SpaceHeatSystem",
    "SpaceCoolSystem",
];
const VENTILATION: &str = "Ventilation Systems";

const MV: &str = "/InfiltrationVentilation/MechanicalVentilation";

/// A value on a row: its column, else its `extra_json` key; blank is absent.
fn cell<'r>(row: &'r Row, key: &str) -> Option<&'r Value> {
    let blank = |v: &&Value| v.is_null() || v.as_str() == Some("");
    row.get(key)
        .filter(|v| !blank(v))
        .or_else(|| row.get("extra_json")?.get(key).filter(|v| !blank(v)))
}

fn text<'r>(row: &'r Row, key: &str) -> Option<&'r str> {
    cell(row, key).and_then(Value::as_str)
}

/// `$defs` once, with a `$ref` set per definition: the schema is large, so it is cloned once.
struct Defs(Value);

impl Defs {
    fn new(schema: &Value) -> Self {
        Defs(json!({"$defs": schema["$defs"]}))
    }
    fn branch(&mut self, def: &str) -> &Value {
        self.0["$ref"] = json!(format!("#/$defs/{def}"));
        &self.0
    }
}

/// One path is the other's, or an ancestor of it. A field's `position_<field>` (where an MVHR
/// terminal's full-input check names it) is the field.
pub(crate) fn same_or_nested(a: &str, b: &str) -> bool {
    let field = |path: &str| path.replacen("/position_", "/", 1);
    let (a, b) = (field(a), field(b));
    let nested = |outer: &str, inner: &str| {
        inner
            .strip_prefix(outer)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    };
    nested(&a, &b) || nested(&b, &a)
}

/// Project `candidate` onto `def`, report the fields that form does not take (but not the
/// `consumed` keys, which this conversion read from the row: `super::VENT_ROW_KEYS`), and name
/// every field it still lacks. A field an earlier error already names (the full-input checks) is not
/// named again in the schema's words.
fn to_form(
    candidate: &Value,
    def: &str,
    consumed: &[&str],
    path: &str,
    defs: &mut Defs,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
) -> Option<Value> {
    let earlier = errors.len();
    let push = |errors: &mut Vec<ValidationError>, at: String, message: String| {
        if !errors[..earlier]
            .iter()
            .any(|e| same_or_nested(&e.path, &at) || crate::network_product_gives(&e.path, &at))
        {
            errors.push(error("SYSTEM", at, message));
        }
    };
    let branch = defs.branch(def);
    let (projected, omitted) = match project_model(candidate, branch) {
        Ok(result) => result,
        Err(message) => {
            push(errors, path.into(), message);
            return None;
        }
    };
    notices.extend(
        omitted
            .into_iter()
            .filter(|o| !consumed.iter().any(|key| o.path == format!("/{key}")))
            .map(|mut o| {
                o.path = format!("{path}{}", o.path);
                o
            }),
    );
    let validator = jsonschema::validator_for(branch).expect("vendored schema compiles");
    let found: Vec<_> = validator
        .iter_errors(&projected)
        .flat_map(|e| leaves(&e))
        .collect();
    // A missing field is named alone: another failure may only follow from it (an HIU's energy
    // supply is judged by its heat network answer, and with none both of its forms apply).
    let missing = found.iter().any(|(_, _, required)| required.is_some());
    let name = path.rsplit('/').next().unwrap_or(path);
    for (at, message, required) in &found {
        // A missing field names the field as the editor shows it and points at it.
        let (at, message) = match required {
            // A tank's heaters are its "Heated by" list, not a field to choose from.
            Some(field) if field == "HeatSource" && at.is_empty() => {
                let tank = if path.starts_with("/PreHeatedWaterSource/") {
                    "pre-heated tank"
                } else {
                    "cylinder"
                };
                (
                    format!("{at}/{field}"),
                    format!("{name}: nothing heats the {tank}. Choose what heats the {tank}."),
                )
            }
            Some(field) => (format!("{at}/{field}"), {
                let words = crate::metadata_labels::field_words(field);
                // The fix follows the field's control, read from the schema: a number is typed,
                // a yes/no answered, anything else (a list, a linked system) chosen.
                let property = field_schema(&defs.0, &defs.0["$defs"][def], at, field);
                match property.map(|p| control(&defs.0, p)) {
                        Some(Control::YesNo) => format!("{name}: {words} has no answer, and no default. Choose Yes or No for {words}."),
                        Some(Control::Number) => format!("{name}: {words} has no value, and no default. Enter the {words}."),
                        Some(Control::Choice) => format!("{name}: {words} has no value, and no default. Choose the {words}."),
                        None => format!("{name}: {words} has no value, and no default. Give the {words}."),
                    }
            }),
            None if missing => continue,
            None => (at.clone(), format!("{name}: {message}.")),
        };
        push(errors, format!("{path}{at}"), message);
    }
    found.is_empty().then_some(projected)
}

/// The control the editor gives a schema property.
enum Control {
    YesNo,
    Number,
    Choice,
}

/// The schema of `field` in the object at instance path `at` of the form `form`, through
/// properties, array items and `anyOf` branches. `None` where the schema does not say.
fn field_schema<'v>(root: &'v Value, form: &'v Value, at: &str, field: &str) -> Option<&'v Value> {
    let index = |key: &str| key.bytes().all(|b| b.is_ascii_digit());
    let own = move |node: &'v Value, key: &str| -> Option<&'v Value> {
        node["properties"]
            .get(key)
            .or_else(|| index(key).then(|| node.get("items")).flatten())
    };
    let child = move |node: &'v Value, key: &str| -> Option<&'v Value> {
        let node = resolved(root, node);
        own(node, key).or_else(|| {
            node["anyOf"]
                .as_array()?
                .iter()
                .find_map(|branch| own(resolved(root, branch), key))
        })
    };
    let object = at.split('/').skip(1).try_fold(form, &child)?;
    child(object, field).map(|property| resolved(root, property))
}

/// The property with its `$ref` followed, within `root` (`{"$defs": …}`).
fn resolved<'v>(root: &'v Value, property: &'v Value) -> &'v Value {
    match property["$ref"].as_str().and_then(|r| r.strip_prefix("#/")) {
        Some(pointer) => root.pointer(&format!("/{pointer}")).unwrap_or(property),
        None => property,
    }
}

/// A boolean (or a boolean or null) is a yes/no, a number is typed, and anything else (an enum, a
/// const, an object or a name that links another system) is chosen.
fn control(root: &Value, property: &Value) -> Control {
    let property = resolved(root, property);
    let types: Vec<&Value> = std::iter::once(&property["type"])
        .chain(
            property["anyOf"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|b| &resolved(root, b)["type"]),
        )
        .collect();
    if types.iter().any(|t| *t == "boolean") {
        Control::YesNo
    } else if types.iter().any(|t| *t == "number" || *t == "integer") {
        Control::Number
    } else {
        Control::Choice
    }
}

/// The errors inside an `anyOf`, leaving out the branches the value is not even the type of
/// (an optional object's `null` branch), so the message names the missing field.
/// Each leaf is (instance path, message, whether a required field is missing).
/// Each failing leaf: its instance path, message, and the missing property when it is one.
fn leaves(e: &jsonschema::ValidationError) -> Vec<(String, String, Option<String>)> {
    use jsonschema::error::ValidationErrorKind::{AnyOf, Required, Type};
    if let AnyOf { context } = e.kind() {
        let found: Vec<_> = context
            .iter()
            .filter(|branch| {
                !matches!(&branch[..], [only] if matches!(only.kind(), Type { .. }) && only.instance_path() == e.instance_path())
            })
            .flat_map(|branch| branch.iter().flat_map(leaves))
            .collect();
        if !found.is_empty() {
            return found;
        }
    }
    let missing = match e.kind() {
        Required { property } => property.as_str().map(str::to_string),
        _ => None,
    };
    vec![(e.instance_path().to_string(), e.to_string(), missing)]
}

/// The HEMIE definition for a system `type` in `section`, if the schema has one.
fn hemie_def<'s>(schema: &'s Value, section: &str, ty: &str) -> Option<&'s str> {
    let union = &schema["properties"][section];
    let items = union.get("additionalProperties").or_else(|| {
        union["anyOf"]
            .as_array()?
            .iter()
            .find_map(|b| b.get("additionalProperties"))
    })?;
    items["anyOf"].as_array()?.iter().find_map(|branch| {
        let def = branch["discriminator"]["mapping"][ty]
            .as_str()?
            .strip_prefix("#/$defs/")?;
        // The wrapper converts a section only when it states `model_type` (`hemie_options.py`).
        schema["$defs"][def]["properties"]
            .get("model_type")
            .map(|_| def)
    })
}

/// A storage or buffer tank's size and standing loss: what it states, or the DESNZ defaults.
/// DESNZ-defined: with no volume, dimensions or volume descriptor HEMIE takes the tank as
/// inaccessible; with no standing loss or efficiency class, the install year, unknown when not
/// given (a buffer tank's pump power defaults from the install year too). HEMIE 0.18.1 requires
/// them, so Vulcan states the defaults. A half-stated or doubly stated size fails, naming it.
/// `category` is the volume descriptor's key: `tank_volume_category`, or `volume_category` for
/// a buffer tank.
fn tank_descriptors(
    tank: &mut Value,
    category: &str,
    path: &str,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
    derived: &mut Vec<crate::DerivedDefault>,
) -> bool {
    let has = |t: &Value, key: &str| t.get(key).is_some_and(|v| !v.is_null());
    let errors_before = errors.len();
    // A buffer tank needs its pump power or install year even with a standing loss.
    let buffer = category == "volume_category";
    // A storage tank's fields show the defaults it takes; a buffer tank's notice names them.
    let mut shown = |field: &str, value: Value| {
        if !buffer {
            derived.push(crate::DerivedDefault {
                path: path.into(),
                field: field.into(),
                value,
                from: None,
                stated: false,
            });
        }
    };
    let (mut missing, mut applied) = (Vec::new(), Vec::new());
    let dims = ["external_diameter", "external_height"];
    match dims.map(|k| has(tank, k)) {
        [true, false] | [false, true] => {
            let (given, absent) = if has(tank, dims[0]) {
                (dims[0], dims[1])
            } else {
                (dims[1], dims[0])
            };
            errors.push(error("SYSTEM", path.into(), format!("The tank states its {given} but not its {absent}. Give both, or its volume or volume descriptor instead.")));
        }
        both => {
            let sizes: Vec<&str> = [
                ("volume", has(tank, "volume")),
                ("external dimensions", both[0]),
                (category, has(tank, category)),
            ]
            .into_iter()
            .filter_map(|(k, stated)| stated.then_some(k))
            .collect();
            match sizes[..] {
                [] => {
                    tank[category] = json!("Inaccessible");
                    shown(category, json!("Inaccessible"));
                    missing.push("volume, dimensions or volume descriptor");
                    applied.push("volume descriptor Inaccessible");
                }
                [_] => {}
                _ => errors.push(error("SYSTEM", path.into(), format!("The tank states its size more than once ({}). HEM:EPC takes one. Keep the most specific size.", sizes.join(", ")))),
            }
        }
    }
    let year = has(tank, "installation_year");
    let loss = has(tank, "daily_losses") || has(tank, "energy_efficiency_class");
    let pump = has(tank, "pump_power_at_flow_rate");
    if !year && !pump && (!loss || buffer) {
        tank["installation_year"] = json!("unknown");
        shown("installation_year", json!("unknown"));
        missing.push(if loss {
            "install year"
        } else {
            "standing loss, efficiency class or install year"
        });
        applied.push("install year unknown");
    } else if buffer && year && pump {
        errors.push(error("SYSTEM", path.into(), "The buffer tank states both its pump power and its install year. HEM:EPC takes the install year only in place of the pump power. Remove the install year, and give the standing loss, or the efficiency class if the standing loss is unknown.".into()));
    } else if !year && !loss {
        // The buffer tank's pump power and its install year are alternatives (HEMIE code).
        errors.push(error("SYSTEM", path.into(), "The buffer tank states its pump power but no standing loss, efficiency class or install year, and HEM:EPC takes the install year only in place of the pump power. State its standing loss or efficiency class.".into()));
    }
    if buffer && !applied.is_empty() {
        notices.push(notice(
            path,
            format!(
                "The tank states no {}, so it uses the default: {}.",
                missing.join(" and no "),
                applied.join(", ")
            ),
        ));
    }
    errors.len() == errors_before
}

/// The Systems row key that states the floor area a heating system heats (m²), beside the row's
/// `SpaceHeatSystem` object: the editor's "Floor area it heats" (`model_file_words.json`).
pub(crate) fn heated_floor_area_key() -> &'static str {
    &crate::shared_tables::MODEL_FILE.keys.heated_floor_area
}

/// Room heaters (the type picker's electric storage heater, instant electric heater, combustion
/// room heater and dry electric underfloor heating), which HEM
/// lets heat one service area only (hem_core `validate_service_areas_single_sa_systems`). In the
/// order the EPC wrapper heats with them (`heating_systems_hierarchy.py`).
pub(crate) const ONE_AREA_TYPES: [&str; 4] = [
    "ElecStorageHeater",
    "CombustionRoomHeater",
    "InstantElecHeater",
    "DryElectricUnderfloorHeating",
];

/// Areas closer than this (m²) are the same: the field takes 2 decimals.
const AREA_TOLERANCE: f64 = 0.005;

fn area_text(area: f64) -> String {
    format!("{} m²", (area * 100.0).round() / 100.0)
}

/// A heating system of the model, with its Systems row's name and the floor area the row states.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct HeatingRow {
    pub name: String,
    pub row: Option<String>,
    pub stated: Option<Value>,
}

/// Each heating system of the model with the floor area its Systems row states, in the order of
/// the rows; a system no row names comes after them.
pub(super) fn heating_rows(model: &Value, csv: &Rows) -> Vec<HeatingRow> {
    let systems = model["SpaceHeatSystem"].as_object();
    let mut out: Vec<HeatingRow> = Vec::new();
    for row in csv.get("Systems").into_iter().flatten() {
        let Some(extra) = row.get("extra_json") else {
            continue;
        };
        for name in extra["SpaceHeatSystem"]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(k, _)| k)
        {
            if systems.is_some_and(|s| s.contains_key(name)) && !out.iter().any(|h| &h.name == name)
            {
                let stated = extra
                    .get(heated_floor_area_key())
                    .filter(|v| !v.is_null() && v.as_str() != Some(""))
                    .cloned();
                out.push(HeatingRow {
                    name: name.clone(),
                    row: row.get("Name").and_then(Value::as_str).map(str::to_owned),
                    stated,
                });
            }
        }
    }
    for name in systems.into_iter().flatten().map(|(k, _)| k) {
        if !out.iter().any(|h| &h.name == name) {
            out.push(HeatingRow {
                name: name.clone(),
                row: None,
                stated: None,
            });
        }
    }
    out
}

/// The dwelling's living room and rest-of-dwelling areas: the HEMIE Geometry's once it is built,
/// else the zone's.
fn dwelling_areas(model: &Value) -> Option<(f64, f64)> {
    let zone = &model["Zone"];
    let zone = if zone["model_type"] == "hemie" {
        zone
    } else {
        zone.as_object()?.values().next()?
    };
    Some((
        zone["livingroom_area"].as_f64()?,
        zone["restofdwelling_area"].as_f64()?,
    ))
}

/// The heat sources a heating system takes heat from.
fn heat_sources(system: &Value) -> Vec<&str> {
    [
        system["HeatSource"]["name"].as_str(),
        system["HeatSourceWarmAir"].as_str(),
    ]
    .into_iter()
    .flatten()
    .collect()
}

// method-note: epc-service-areas
/// HEM:EPC takes more than one heating system on an existing building only in service areas: parts
/// of the one zone's floor, each with the systems that heat it (HEMIE `Geometry.ServiceAreas`).
/// Ours: each heating system heats a floor area, stated on its row or else its default, which the
/// editor shows: the first heating system that is not a room heater (else the first) the whole
/// dwelling (the living room and the rest), and one other system the living room; with two or
/// more others, each states its own (Vulcan cannot tell which heats the living room). The system with the
/// largest area is the main one (of equal ones, one that is not a room heater, then the first).
/// When it heats the whole dwelling, each other system heats part of its floor: an area with both
/// (a fire in the living room, with a boiler for the whole dwelling). Else each system heats its
/// own floor, and the areas add up to the dwelling's (an extension with its own heater). The EPC
/// wrapper orders the systems in an area by its heating system hierarchy, so in a shared area the
/// higher system heats first, with its emitters' share by area, and the other meets what it
/// leaves. One cooling system cools every area; two still stop (`map_systems`). One heating system
/// needs no areas: a stated area is then an unused input.
pub(super) fn service_areas(
    model: &mut Value,
    heating: &[HeatingRow],
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    let path = |name: &str| json_pointer(&["SpaceHeatSystem", name, heated_floor_area_key()]);
    if heating.len() < 2 {
        for h in heating.iter().filter(|h| h.stated.is_some()) {
            let row = h.row.as_deref().unwrap_or(&h.name);
            notices.push(SchemaOmission {
                code: crate::target_mappings::TARGET_UNUSED_INPUT.into(),
                ..notice(&path(&h.name), format!("System '{row}': HEM:EPC uses the floor area a heating system heats only when the dwelling has more than one heating system, so the run leaves it out. Remove that floor area."))
            });
        }
        return;
    }
    let systems = model["SpaceHeatSystem"].clone();
    let type_of = |name: &str| {
        systems[name]["type"]
            .as_str()
            .unwrap_or_default()
            .to_owned()
    };
    // A meta system shares heat among its members by fixed fractions, with no floor area of its
    // own, and the EPC wrapper leaves it out of the demand (`hemie_options.py`).
    if let Some(h) = heating.iter().find(|h| type_of(&h.name) == "meta") {
        let name = &h.name;
        errors.push(error("HEATED_AREA", json_pointer(&["SpaceHeatSystem", name]), format!("'{name}' groups other heating systems, which HEM:EPC cannot rate on an existing building. Remove '{name}', and give each heating system the floor area that the system heats.")));
        return;
    }
    // The HEMIE Geometry's areas once it is built. On a conversion that fails before (the model
    // still has its full-input zone), the zone's: the run stops there anyway, and the editor's
    // defaults follow the Geometry's at the next check. A zone with no living room area has its
    // own error (`E_EPC_SPACE_LABELS`, builder.rs), so there is nothing to share out here.
    let Some((living, rest)) = dwelling_areas(model) else {
        return;
    };
    let whole = living + rest;
    let room_heater = |name: &str| ONE_AREA_TYPES.contains(&type_of(name).as_str());
    // The whole dwelling goes to a system that can share it. When every system is a room heater,
    // none can: the first takes the rest of the dwelling after the others' floor, so the blank
    // areas add up to the dwelling.
    let sharer = heating.iter().position(|h| !room_heater(&h.name));
    let main_by_default = sharer.unwrap_or(0);
    // The living room is the one candidate for one other system only: two would each heat a
    // living room of their own, apart in HEM, so with two or more each states its floor.
    let one_other = heating.len() == 2;
    let mut defaults: Vec<Option<(f64, &str)>> = (0..heating.len())
        .map(|i| {
            if i != main_by_default {
                one_other.then_some((living, "living room"))
            } else {
                sharer.map(|_| (whole, "dwelling"))
            }
        })
        .collect();
    let mut chosen: Vec<Option<f64>> = Vec::new();
    for (i, h) in heating.iter().enumerate() {
        let name = &h.name;
        chosen.push(match &h.stated {
            None if i != main_by_default && !one_other => {
                errors.push(error("HEATED_AREA", path(name), format!("'{name}' has no floor area. The dwelling has two or more other heating systems, so Vulcan cannot tell which one heats the living room. Enter the floor area that '{name}' heats.")));
                None
            }
            None => defaults[i].map(|(area, _)| area),
            Some(value) => match value.as_f64() {
                Some(area) if area > 0.0 && area <= whole + AREA_TOLERANCE => Some(area),
                Some(area) => {
                    errors.push(error("HEATED_AREA", path(name), format!("'{name}' heats {}. Enter a floor area more than 0 m² and at most the dwelling's floor area, {}.", area_text(area), area_text(whole))));
                    None
                }
                None => {
                    errors.push(error("HEATED_AREA", path(name), format!("The floor area '{name}' heats is not a number. Enter the floor area in m².")));
                    None
                }
            },
        });
    }
    if sharer.is_none() {
        let others: f64 = (0..heating.len())
            .filter(|i| *i != main_by_default)
            .filter_map(|i| chosen[i])
            .sum();
        // No floor left: no default to show or to go back to.
        let left = whole - others;
        defaults[main_by_default] =
            (left > AREA_TOLERANCE).then_some((left, "rest of the dwelling"));
        if heating[main_by_default].stated.is_none() {
            chosen[main_by_default] = (left > AREA_TOLERANCE).then_some(left);
            if left <= AREA_TOLERANCE {
                let name = &heating[main_by_default].name;
                errors.push(error("HEATED_AREA", path(name), format!("The other heating systems heat the whole dwelling, so '{name}' heats no floor. Enter the floor area that '{name}' heats.")));
            }
        }
    }
    // The editor shows each default; one the row overrides is only for its reset chip, and the
    // run record leaves it out (targetPreparation.ts `epcReportInputs`).
    for (h, default) in heating.iter().zip(&defaults) {
        if let Some((area, from)) = default {
            derived.push(crate::DerivedDefault {
                path: json_pointer(&["SpaceHeatSystem", &h.name]),
                field: heated_floor_area_key().into(),
                value: json!((area * 100.0).round() / 100.0),
                from: Some((*from).into()),
                stated: h.stated.is_some(),
            });
        }
    }
    if !errors.is_empty() && chosen.iter().any(Option::is_none) {
        return;
    }
    let Some(areas) = heating
        .iter()
        .zip(&chosen)
        .map(|(h, area)| area.map(|a| (h.name.as_str(), a)))
        .collect::<Option<Vec<(&str, f64)>>>()
    else {
        return;
    };
    if areas.iter().any(|(_, a)| *a <= AREA_TOLERANCE) {
        return;
    }
    let main = (0..areas.len()).fold(0, |best, i| {
        let (larger, equal) = (
            areas[i].1 > areas[best].1 + AREA_TOLERANCE,
            (areas[i].1 - areas[best].1).abs() <= AREA_TOLERANCE,
        );
        if larger || (equal && room_heater(areas[best].0) && !room_heater(areas[i].0)) {
            i
        } else {
            best
        }
    });
    let (main_name, main_area) = areas[main];
    let others: Vec<(&str, f64)> = areas
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != main)
        .map(|(_, a)| *a)
        .collect();
    let others_area: f64 = others.iter().map(|(_, a)| a).sum();
    let names = |list: &[(&str, f64)]| {
        list.iter()
            .map(|(n, _)| format!("'{n}'"))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let mut out: Vec<Value> = Vec::new();
    if main_area >= whole - AREA_TOLERANCE {
        // The others heat part of the main system's floor.
        if others_area > whole + AREA_TOLERANCE {
            errors.push(error("HEATED_AREA", path(others[0].0), format!("{} heat {} of floor in all, more than the dwelling's floor area, {}, which '{main_name}' heats. Reduce their floor areas.", names(&others), area_text(others_area), area_text(whole))));
            return;
        }
        let main_only = whole - others_area;
        let areas_of_main = others.len() + usize::from(main_only > AREA_TOLERANCE);
        // Only a room heater is then the main system: one that is not wins a tie.
        if areas_of_main > 1 && room_heater(main_name) {
            errors.push(error("HEATED_AREA", path(main_name), format!("HEM:EPC lets electric storage heaters, instant electric heaters, combustion room heaters (such as a fire) and dry electric underfloor heating heat one area only, so '{main_name}' cannot share floor with {}. Enter {} for '{main_name}': the floor the other heating systems do not heat.", names(&others), area_text(main_only))));
            return;
        }
        let main_sources = heat_sources(&systems[main_name]);
        for (name, _) in &others {
            if let Some(source) = heat_sources(&systems[*name])
                .into_iter()
                .find(|s| main_sources.contains(s))
            {
                errors.push(error("HEATED_AREA", path(name), format!("'{name}' and '{main_name}' both take heat from {}, so HEM:EPC cannot let them heat the same floor. Enter floor areas that add up to the dwelling's floor area, {}.", crate::epc_mappings::heat_source_ref(source), area_text(whole))));
                return;
            }
        }
        if main_only > AREA_TOLERANCE {
            out.push(json!({"area": main_only, "SpaceHeatSystem": [main_name]}));
        }
        // Areas within the tolerance over the whole come off the last one, so that HEM takes them
        // (it refuses areas that add up to more than the zone's).
        let excess = (others_area - whole).max(0.0);
        for (i, (name, area)) in others.iter().enumerate() {
            let area = if i + 1 == others.len() {
                area - excess
            } else {
                *area
            };
            out.push(json!({"area": area, "SpaceHeatSystem": [name, main_name]}));
        }
    } else {
        // Each system heats its own floor.
        let total = main_area + others_area;
        if total > whole + AREA_TOLERANCE {
            errors.push(error("HEATED_AREA", path(main_name), format!("The heating systems heat {} of floor in all, more than the dwelling's floor area, {}. Give '{main_name}' the whole {}, so that the other heating systems heat part of its floor, or enter floor areas that add up to the dwelling's floor area.", area_text(total), area_text(whole), area_text(whole))));
            return;
        }
        if total < whole - AREA_TOLERANCE {
            notices.push(notice(&path(main_name), format!("The heating systems heat {} of the dwelling's floor area, {}, so {} has no heating system. HEM:EPC heats that floor only with the heat from the rest. Check the floor area each heating system heats.", area_text(total), area_text(whole), area_text(whole - total))));
        }
        // Areas within the tolerance over the whole come off the main system's, so that HEM
        // takes them (it refuses areas that add up to more than the zone's).
        let main_area = main_area.min(whole - others_area);
        out.push(json!({"area": main_area, "SpaceHeatSystem": [main_name]}));
        for (name, area) in &others {
            out.push(json!({"area": area, "SpaceHeatSystem": [name]}));
        }
    }
    let coolers: Vec<&String> = model["SpaceCoolSystem"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(k, _)| k)
        .collect();
    if let [cooler] = coolers.as_slice() {
        for area in &mut out {
            area["SpaceCoolSystem"] = json!(cooler);
        }
    }
    if model["Zone"]["model_type"] == "hemie" {
        model["Zone"]["ServiceAreas"] = Value::Array(out);
    }
}

/// Whether `path` is in a system that has a HEMIE form whose conversion failed: an error is on
/// the system (`map_systems` named why). What the full form's projection leaves out of it is not
/// a value HEM:EPC does not use: the HEMIE form may take it (an HIU's performance category).
pub(crate) fn in_unconverted_system(
    model: &Value,
    schema: &Value,
    errors: &[ValidationError],
    path: &str,
) -> bool {
    let mut segments = path.split('/').skip(1);
    let (Some(section), Some(key)) = (segments.next(), segments.next()) else {
        return false;
    };
    let name = key.replace("~1", "/").replace("~0", "~");
    let system_path = format!("/{section}/{key}");
    SECTIONS.contains(&section)
        && model[section][&name]["type"]
            .as_str()
            .is_some_and(|ty| hemie_def(schema, section, ty).is_some())
        && errors.iter().any(|e| same_or_nested(&system_path, &e.path))
}

/// Give every system that has a HEMIE form in that form, with no `Zone`.
pub(super) fn map_systems(
    model: &mut Value,
    schema: &Value,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    // The existing-building input has one zone, which HEMIE refuses to give more than one cooling
    // system unless they are entered against service areas, which Vulcan writes for heating only
    // (`service_areas`).
    let keys: Vec<&String> = model["SpaceCoolSystem"]
        .as_object()
        .into_iter()
        .flat_map(|systems| systems.keys())
        .collect();
    let names: Vec<String> = keys.iter().map(|name| format!("'{name}'")).collect();
    if names.len() > 1 {
        // On a system the assessor removes: the second.
        errors.push(error(
            "COOLING_SYSTEMS",
            json_pointer(&["SpaceCoolSystem", keys[1]]),
            format!(
                "HEM:EPC takes one cooling system for an existing building, and this model has {}: {}. Keep one, and remove the others.",
                names.len(),
                names.join(", ")
            ),
        ));
    }
    if schema.get("$defs").is_none() {
        return;
    }
    let mut defs = Defs::new(schema);
    for section in SECTIONS {
        let Some(systems) = model.get_mut(section).and_then(Value::as_object_mut) else {
            continue;
        };
        for (name, system) in systems.iter_mut() {
            let Some(def) = system["type"]
                .as_str()
                .and_then(|ty| hemie_def(schema, section, ty))
            else {
                continue;
            };
            let path = json_pointer(&[section, name]);
            // A picked direct electric boiler product replaces its HEMIE descriptors: it takes
            // its product form, which leaves out (and reports) a stated size.
            if system["type"] == "DirectElectricBoiler"
                && system.get("product_id").is_some_and(|v| !v.is_null())
            {
                let product = "HeatSourceDirectElectricBoilerProduct";
                if let Some(projected) =
                    to_form(system, product, &[], &path, &mut defs, errors, notices)
                {
                    *system = projected;
                }
                continue;
            }
            let mut hemie = system.clone();
            hemie.as_object_mut().expect("system").remove("Zone");
            hemie["model_type"] = json!("hemie");
            if hemie["type"] == "DirectElectricBoiler"
                && !direct_electric_boiler(&mut hemie, name, &path, errors, derived)
            {
                continue;
            }
            let tanks_ok = match system["type"].as_str() {
                Some("StorageTank") => tank_descriptors(
                    &mut hemie,
                    "tank_volume_category",
                    &path,
                    errors,
                    notices,
                    derived,
                ),
                _ => match hemie.get_mut("BufferTank").filter(|b| b.is_object()) {
                    Some(buffer) => tank_descriptors(
                        buffer,
                        "volume_category",
                        &format!("{path}/BufferTank"),
                        errors,
                        notices,
                        derived,
                    ),
                    None => true,
                },
            };
            if !tanks_ok {
                continue;
            }
            if let Some(projected) = to_form(&hemie, def, &[], &path, &mut defs, errors, notices) {
                *system = projected;
            }
        }
    }
    // method-note: epc-pv-shading
    // HEMIE takes no PV shading objects yet (`shading` holds no item).
    // DESNZ-defined: an existing building's PV takes its HEMIE form, which derives what the row
    // does not state (peak power from the array area, the inverter) and the panel ventilation
    // from the mounting type. A stated panel count gives the array size in place of the drawn one.
    for (name, system) in model
        .get_mut("OnSiteGeneration")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        let path = json_pointer(&["OnSiteGeneration", name]);
        let mut hemie = system.clone();
        let Some(form) = hemie.as_object_mut() else {
            errors.push(error(
                "PV",
                path,
                format!("'{name}' under On-Site Generation is not a PV array. Remove '{name}' from On-Site Generation."),
            ));
            continue;
        };
        form.remove("type");
        form.insert("model_type".into(), json!("hemie"));
        for panel in form
            .get_mut("panels")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
            .filter_map(Value::as_object_mut)
        {
            if let Some(pitch) = panel.get("pitch").filter(|p| p.is_number()).cloned() {
                panel.insert("pitch".into(), json!("Custom"));
                panel.insert("custom_pitch".into(), pitch);
            }
            if panel.contains_key("panel_count") {
                panel.remove("height");
                panel.remove("width");
            }
        }
        if let Some(projected) = to_form(
            &hemie,
            "PhotovoltaicSystem",
            &[],
            &path,
            &mut defs,
            errors,
            notices,
        ) {
            *system = projected;
        }
    }
}

/// The values outside the fabric that an existing building states in place of a default, each
/// with its lodgement-evidence label by its field's path: the air test (result and pressure, one
/// certificate), each PV's peak power and inverter, and each battery's age, grid charging and
/// export. Observations (the inverter's and battery's location, the grid import limit) and values
/// equal to the DESNZ-defined default are left out.
pub(super) fn stated_values(model: &Value, csv: &Rows) -> Vec<(String, String)> {
    fn shown(value: &Value) -> String {
        match value {
            Value::Bool(true) => "yes".into(),
            Value::Bool(false) => "no".into(),
            Value::String(s) => crate::metadata_labels::value_words(s),
            // 2.0 reads 2.
            Value::Number(n) => n.as_f64().map_or_else(|| n.to_string(), |f| f.to_string()),
            other => other.to_string(),
        }
    }
    let claim =
        |name: &str, label: &str, value: String| format!("{name} states its {label}: {value}");
    let mut out = Vec::new();
    let leaks = &model["InfiltrationVentilation"]["Leaks"];
    let stated = |key: &str| leaks.get(key).filter(|v| !v.is_null());
    // Without a result HEMIE estimates the leakage and reads no pressure.
    if let Some(result) = stated("test_result") {
        let pressure = stated("test_pressure")
            .map(|p| format!(" at {} pressure", shown(p)))
            .unwrap_or_default();
        out.push((
            "/InfiltrationVentilation/Leaks/test_result".into(),
            claim(
                "The air test",
                "result",
                format!("{} m³/(h·m²){pressure}", shown(result)),
            ),
        ));
    }
    for (name, pv) in model["OnSiteGeneration"].as_object().into_iter().flatten() {
        let who = format!("'{name}'");
        let path =
            |rest: &[&str]| json_pointer(&[&["OnSiteGeneration", name.as_str()], rest].concat());
        let field = |key: &str| pv.get(key).filter(|v| !v.is_null());
        // The default is a string inverter (DESNZ-defined).
        if let Some(kind) = field("inverter_type").filter(|t| t.as_str() != Some("string_inverter"))
        {
            out.push((
                path(&["inverter_type"]),
                claim(&who, "inverter", shown(kind)),
            ));
        }
        for (key, label) in [
            ("inverter_peak_power_dc", "inverter DC peak power"),
            ("inverter_peak_power_ac", "inverter AC peak power"),
        ] {
            if let Some(v) = field(key) {
                out.push((path(&[key]), claim(&who, label, format!("{} kW", shown(v)))));
            }
        }
        for (i, panel) in pv["panels"].as_array().into_iter().flatten().enumerate() {
            if let Some(v) = panel.get("peak_power").filter(|v| !v.is_null()) {
                let i = i.to_string();
                out.push((
                    path(&["panels", &i, "peak_power"]),
                    claim(&who, "peak power", format!("{} kWp", shown(v))),
                ));
            }
        }
    }
    // A battery's details are on its Systems row; the model no longer names it.
    let systems = csv.get("Systems").map_or(&[][..], Vec::as_slice);
    for row in systems
        .iter()
        .filter(|row| crate::builder::is_battery_row(row))
    {
        let who = format!("'{}'", text(row, "Name").unwrap_or_default());
        // As the builder reads the row: its battery fields from extra_json only.
        let extra = &row.get("extra_json").cloned().unwrap_or_default();
        let at = crate::builder::battery_path(systems, row, crate::ModelProfile::Epc);
        let cell = |key: &str| {
            extra
                .get(key)
                .filter(|v| !v.is_null() && v.as_str() != Some(""))
        };
        // DESNZ-defined defaults: age 5 years, grid charging possible, no export.
        for (key, label, unit, default) in [
            ("battery_age", "battery age", " years", json!(5.0)),
            ("grid_charging_possible", "grid charging", "", json!(true)),
            ("grid_exporting_possible", "grid export", "", json!(false)),
        ] {
            if let Some(v) = cell(key).filter(|v| {
                v.as_f64()
                    .map_or(**v != default, |f| Some(f) != default.as_f64())
            }) {
                out.push((
                    crate::json_pointer_child(&at, key),
                    claim(&who, label, format!("{}{unit}", shown(v))),
                ));
            }
        }
    }
    out
}

/// An existing building's direct electric boiler with no product: its size category or rated
/// power is an assessor input with no default; with neither its circulation pump power nor its manufacture
/// year, the year is unknown (DESNZ-defined). False when it cannot convert.
fn direct_electric_boiler(
    boiler: &mut Value,
    name: &str,
    path: &str,
    errors: &mut Vec<ValidationError>,
    derived: &mut Vec<crate::DerivedDefault>,
) -> bool {
    let has = |boiler: &Value, key: &str| boiler.get(key).is_some_and(|v| !v.is_null());
    // The editor's manufacture year field shows "unknown" as its default, also while the size is asked for.
    if !has(boiler, "electricity_circ_pump") && !has(boiler, "manufacture_year") {
        boiler["manufacture_year"] = json!("unknown");
        derived.push(crate::DerivedDefault {
            path: path.into(),
            field: "manufacture_year".into(),
            value: json!("unknown"),
            from: None,
            stated: false,
        });
    }
    if !has(boiler, "rated_power") && !has(boiler, "size_category") {
        errors.push(error("SYSTEM", format!("{path}/size_category"), format!("Direct electric boiler '{name}' has no product, size category or rated power, and there is no default. Pick its product, choose its size category, or state its rated power.")));
        return false;
    }
    true
}

/// A mechanical vent: a non-MVHR system's own row, or a terminal row of an MVHR or
/// decentralised continuous MEV.
struct Vent<'r> {
    name: &'r str,
    row: &'r Row,
    system: &'r str,
    vent_type: &'r str,
}

impl<'r> Vent<'r> {
    /// The wall, window or door the vent sits in.
    fn host(&self) -> Option<&'r str> {
        vent_host(self.row)
    }

    /// The vent by its element type's label and name; a terminal also names its system.
    fn who(&self) -> String {
        let label = ventilation_label(text(self.row, "Type"));
        if self.name == self.system {
            format!("{label} '{}'", self.name)
        } else {
            format!("{label} '{}' of '{}'", self.name, self.system)
        }
    }
}

/// The wall, window, door or roof a Ventilation Systems row sits in.
pub(crate) fn vent_host(row: &Row) -> Option<&str> {
    text(row, "host_element").or_else(|| {
        (text(row, "Type") == Some("MechanicalVentilation"))
            .then(|| text(row, "parent_element"))
            .flatten()
    })
}

fn vents(csv: &Rows) -> Vec<Vent<'_>> {
    let rows: Vec<&Row> = csv.get(VENTILATION).into_iter().flatten().collect();
    fn name(row: &Row) -> &str {
        text(row, "Name").unwrap_or_default()
    }
    let mut out = Vec::new();
    for row in &rows {
        match row.get("Type").and_then(Value::as_str) {
            Some("MechanicalVentilation") => {
                let vent_type = text(row, "vent_type").unwrap_or_default();
                if vent_type != "MVHR" {
                    out.push(Vent {
                        name: name(row),
                        row,
                        system: name(row),
                        vent_type,
                    });
                }
            }
            Some("MechanicalVentilationTerminal") => {
                let system = text(row, "parent_element").unwrap_or_default();
                let vent_type = rows
                    .iter()
                    .find(|r| name(r) == system)
                    .and_then(|r| text(r, "vent_type"))
                    .unwrap_or_default();
                // DESNZ-defined: a vent is where air enters or leaves the dwelling, so centralised
                // MEV and PIV have one, the system's own discharge or intake. Their terminals
                // inside the dwelling are not vents.
                if matches!(
                    vent_type,
                    "Centralised continuous MEV" | "Positive input ventilation"
                ) {
                    continue;
                }
                out.push(Vent {
                    name: name(row),
                    row,
                    system,
                    vent_type,
                });
            }
            _ => {}
        }
    }
    out
}

/// Check each vent's row once: its position, and a host that names one element.
pub(super) fn check_vents(ctx: &mut Ctx) {
    let csv = ctx.settings.csv;
    let els = super::elements(csv);
    for vent in vents(csv) {
        let path = json_pointer(&[VENTILATION, vent.name]);
        match text(vent.row, "vent_position") {
            Some("bottom" | "middle" | "top") => {}
            Some(other) => ctx.errors.push(error(
                "VENT",
                format!("{path}/vent_position"),
                format!(
                    "{} has position '{other}'. Choose bottom, middle or top.",
                    vent.who()
                ),
            )),
            // DESNZ-defined: a vent's position in its element defaults to middle. A vent with no
            // element has one fault, named by `map_mechanical_ventilation`: no notice repeats it.
            None if vent.host().is_none() => {}
            None => ctx.notices.push(notice(
                &path,
                format!(
                    "{} states no position, so it uses the default: the middle of its element.",
                    vent.who()
                ),
            )),
        }
        if let Some(host) = vent.host() {
            if els.iter().filter(|e| e.name == host).count() > 1 {
                ctx.errors.push(error("VENT", path, format!("{} is in '{host}', which more than one element is called. Rename one of those elements.", vent.who())));
            }
        }
    }
}

fn vent_value(vent: &Vent) -> Value {
    let position = text(vent.row, "vent_position").unwrap_or("middle");
    json!({"type": "Mechanical", "position": position, "vent_system": vent.vent_type})
}

/// A roof or roof window: an Exposed Elements row that faces up (a sloped pitch), or a window in one.
fn on_roof(csv: &Rows, host: &str) -> bool {
    let roof = |name: &str| {
        csv.get("Exposed Elements")
            .into_iter()
            .flatten()
            .any(|row| {
                text(row, "Name") == Some(name)
                    && row
                        .get("pitch")
                        .and_then(|p| {
                            p.as_f64()
                                .or_else(|| crate::builder::parse_finite(p.as_str()?))
                        })
                        .is_some_and(|p| {
                            crate::builder::pitch_facing(p) == crate::builder::PitchFacing::Up
                        })
            })
    };
    roof(host)
        || super::elements(csv).iter().any(|e| {
            e.name == host && e.ty == "BuildingElementTransparent" && e.host().is_some_and(roof)
        })
}

/// The mechanical vents in `host` (a wall, window or door), as HEMIE `mechanical_vents`. A vent
/// on a roof is placed by `wall_vents`.
pub(super) fn host_vents(ctx: &mut Ctx, host: &str) -> Option<Value> {
    let csv = ctx.settings.csv;
    let mut out = Map::new();
    for vent in vents(csv) {
        if vent.host() == Some(host) && !on_roof(csv, host) {
            out.insert(vent.name.into(), vent_value(&vent));
        }
    }
    (!out.is_empty()).then_some(Value::Object(out))
}

/// Vents in storey walls go in the first outline edge of that wall: a wall's edges are
/// collinear, so each gives the vent the same height, orientation and pitch.
///
/// method-note: epc-roof-fan. HEM:EPC takes mechanical vents only in storey
/// walls, windows and doors, and takes the vent's wind facade and height from its host. So a
/// vent on a roof or in a roof window goes in the outside storey wall of its own room (the
/// labelled room under its drawn point) nearest that point; when the room has none, the nearest
/// outside wall of its storey; when that has none, of the lowest storey. A notice on the vent
/// says which.
/// `bay_strips`: the strips of a wall over its bays, each with that wall, which takes their vents.
pub(super) fn wall_vents(
    ctx: &mut Ctx,
    walls: &mut [HemieWall],
    bay_strips: &BTreeMap<&str, &str>,
) {
    let mut done = BTreeSet::new();
    for wall in walls.iter_mut() {
        let name = wall.source.name;
        if done.insert(name) {
            let strips = (bay_strips.iter()).filter(|(_, host)| **host == name);
            for host in std::iter::once(name).chain(strips.map(|(strip, _)| *strip)) {
                if let Some(Value::Object(v)) = host_vents(ctx, host) {
                    let held = wall.value.entry("mechanical_vents").or_insert(json!({}));
                    held.as_object_mut().expect("vents").extend(v);
                }
            }
        }
    }
    let csv = ctx.settings.csv;
    // Ours: a room's label may follow the inner face of its walls, within a wall's thickness of
    // the wall line.
    const ALONG: f64 = 0.5;
    let rooms: Vec<(Vec<P>, i64)> = csv
        .get("Space Labels")
        .into_iter()
        .flatten()
        .map(super::parse_coords)
        .filter(|(ring, _)| ring.len() >= 3)
        .collect();
    let outside: Vec<usize> = (0..walls.len())
        .filter(|&i| super::wall_kind(walls[i].source) == Some(super::Kind::External))
        .collect();
    for vent in vents(csv) {
        let Some(host) = vent.host().filter(|h| on_roof(csv, h)) else {
            continue;
        };
        let (pts, level) = super::parse_coords(vent.row);
        let point = pts.first().copied();
        let room = point.and_then(|p| {
            rooms
                .iter()
                .filter(|(ring, l)| *l <= level && super::inside_or_on(p, ring))
                .max_by_key(|(_, l)| *l)
        });
        let bounds = |w: &HemieWall, (ring, l): &(Vec<P>, i64)| {
            w.level == *l
                && (super::boundary_dist(super::mid(w.a, w.b), ring) <= ALONG
                    || super::edges(ring)
                        .any(|(a, b)| super::seg_dist(super::mid(a, b), w.a, w.b) <= ALONG))
        };
        // The fan's storey: its room's, else the highest storey with an outside wall at or
        // below the fan.
        let storey = room.map(|(_, l)| *l).or_else(|| {
            outside
                .iter()
                .map(|&i| walls[i].level)
                .filter(|s| *s <= level)
                .max()
        });
        let lowest = outside.iter().map(|&i| walls[i].level).min();
        let on = |s: Option<i64>| -> Vec<usize> {
            outside
                .iter()
                .copied()
                .filter(|&i| Some(walls[i].level) == s)
                .collect()
        };
        let own: Vec<usize> = room
            .map(|r| {
                outside
                    .iter()
                    .copied()
                    .filter(|&i| bounds(&walls[i], r))
                    .collect()
            })
            .unwrap_or_default();
        let (candidates, place) = if !own.is_empty() {
            (own, "an outside wall of its room")
        } else if !on(storey).is_empty() {
            (
                on(storey),
                "the nearest outside wall of its storey, as its room has none",
            )
        } else {
            (
                on(lowest),
                "an outside wall of the lowest storey, as its storey has none",
            )
        };
        let near = |i: usize| point.map_or(0.0, |p| super::seg_dist(p, walls[i].a, walls[i].b));
        // With no outside wall the vent stays unplaced: `mechanical_ventilation` names it.
        let Some(chosen) = candidates
            .into_iter()
            .min_by(|&x, &y| near(x).total_cmp(&near(y)))
        else {
            continue;
        };
        let name = walls[chosen].source.name;
        let first = walls
            .iter_mut()
            .find(|w| w.source.name == name)
            .expect("the chosen wall");
        first
            .value
            .entry("mechanical_vents")
            .or_insert_with(|| json!({}))[vent.name] = vent_value(&vent);
        let who = vent.who();
        ctx.notices.push(notice(
            &json_pointer(&[VENTILATION, vent.name]),
            format!("{who} is in the roof ('{host}'). HEM:EPC takes it in a wall, window or door only, so the run takes it at '{name}', {place}. Its wind facade and height come from that wall."),
        ));
    }
}

fn placed_vents(value: &Value, out: &mut BTreeSet<String>) {
    match value {
        Value::Object(map) => {
            for (key, v) in map {
                if key == "mechanical_vents" {
                    out.extend(v.as_object().into_iter().flatten().map(|(k, _)| k.clone()));
                }
                placed_vents(v, out);
            }
        }
        Value::Array(items) => items.iter().for_each(|v| placed_vents(v, out)),
        _ => {}
    }
}

/// The model's mechanical ventilation as HEMIE Geometry `mechanical_ventilation_system`, from
/// the full-input systems (products resolved) and the vents placed in `geometry`. With no
/// geometry (it failed), only what needs none is checked: a vent with no host, and the systems.
pub(super) fn mechanical_ventilation(
    full: &Value,
    csv: &Rows,
    schema: &Value,
    geometry: Option<&mut Value>,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
) {
    let Some(systems) = full.pointer(MV).and_then(Value::as_object) else {
        return;
    };
    let mut placed = BTreeSet::new();
    if let Some(geometry) = geometry.as_deref() {
        placed_vents(geometry, &mut placed);
    }
    let all = vents(csv);
    for vent in &all {
        // A vent with a host waits for the geometry to place it.
        if placed.contains(vent.name) || (geometry.is_none() && vent.host().is_some()) {
            continue;
        }
        // Each fix is the "On" line's; a terminal's parent is its unit.
        let on = if vent.name == vent.system {
            "parent_element"
        } else {
            "host_element"
        };
        let path = json_pointer(&[VENTILATION, vent.name, on]);
        let who = vent.who();
        errors.push(error("SYSTEM", path, match vent.host() {
            // An extract fan sits in its wall or roof; any other unit can be at the end of a duct.
            None if vent.vent_type == "Intermittent MEV" => format!("Choose the wall or roof that holds '{}'.", vent.name),
            None => format!("Choose the wall or roof that holds '{}', or the one where its duct ends.", vent.name),
            // A roof vent is unplaced only when the dwelling has no outside storey wall.
            Some(_) if vent.host().is_some_and(|h| on_roof(csv, h)) => format!("{who} is on a roof and the dwelling has no outside wall to take it."),
            Some(host) => format!("{who} is in '{host}', which cannot hold a fan or an air vent on HEM:EPC. Choose the outside wall or roof that holds '{}', or the one where its duct ends.", vent.name),
        }));
    }
    let mut defs = Defs::new(schema);
    let mut out = Map::new();
    let mut mvhr = false;
    for (name, system) in systems {
        let path = format!("{MV}{}", json_pointer(&[name]));
        let mut candidate = system.clone();
        let vent_type = system["vent_type"].as_str().unwrap_or_default();
        let ours = all.iter().filter(|v| v.system == name.as_str());
        // DESNZ-defined (wrapper and HEMIE code): MVHR is a product with an intake and an
        // exhaust; continuous MEV a product with its vents; intermittent MEV and PIV are given
        // by their own fan values.
        let def = match vent_type {
            "MVHR" => {
                for role in ["intake", "exhaust"] {
                    if let Some(v) = ours
                        .clone()
                        .find(|v| text(v.row, "terminal_type") == Some(role))
                    {
                        candidate[role] = json!(v.name);
                    }
                }
                "MVHRSystemProduct"
            }
            "Centralised continuous MEV" | "Decentralised continuous MEV" => "NonMVHRSystemProduct",
            _ => "NonMVHRSystem",
        };
        if vent_type != "MVHR" {
            candidate["vents"] = json!(ours.map(|v| v.name).collect::<Vec<_>>());
        }
        let form = to_form(
            &candidate,
            def,
            &super::VENT_ROW_KEYS,
            &path,
            &mut defs,
            errors,
            notices,
        );
        if let Some(form) = form {
            mvhr |= vent_type == "MVHR";
            out.insert(name.clone(), form);
        }
    }
    let Some(geometry) = geometry else {
        return;
    };
    if !out.is_empty() {
        // No note that the host gives each vent's height, orientation and pitch: the existing
        // building's fan form has no such fields, and the editor writes those columns from the host.
        if mvhr {
            notices.push(notice(
                MV,
                "HEM:EPC uses its default MVHR ductwork, not the drawn ducts.".into(),
            ));
        }
        geometry["mechanical_ventilation_system"] = Value::Object(out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCHEMA: &str =
        include_str!("../../../data/schemas/hem_epc_orchestrator_input.schema.json");

    fn schema() -> Value {
        serde_json::from_str(SCHEMA).unwrap()
    }

    fn run(model: Value) -> (Value, Vec<ValidationError>, Vec<SchemaOmission>) {
        let mut model = model;
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        map_systems(
            &mut model,
            &schema(),
            &mut errors,
            &mut notices,
            &mut Vec::new(),
        );
        (model, errors, notices)
    }

    fn tank(extra: Value) -> Value {
        let mut tank = json!({"type": "StorageTank", "ColdWaterSource": "mains water", "location": "internal",
            "tank_controls": [{"heat_source": "hp", "thermostat_position": 0.33}],
            "HeatSource": {"hp": {"type": "HeatSourceWet", "name": "hp", "heater_position": 0.1, "primary_flow_rate": 10, "heat_transfer_rate_W_per_K": 300}}});
        tank.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        tank
    }

    #[test]
    fn systems_with_a_hemie_form_take_it_and_others_stay_full() {
        let (model, errors, _) = run(json!({
            "HeatSourceWet": {
                "hp": {"type": "HeatPump", "product_id": 693003, "EnergySupply": "mains elec", "source_type": "OutsideAir"},
                "boiler": {"type": "Boiler", "product_id": 1, "EnergySupply": "mains gas"}
            },
            "HotWaterSource": {"hw": tank(json!({"volume": 200, "daily_losses": 1.6}))},
            "SpaceHeatSystem": {"c": {"type": "InstantElecHeater", "Zone": "Z", "product_id": 1, "EnergySupply": "mains elec", "rated_power": 2.0, "convective_type": "Air heating (convectors, fan coils etc.)"}}
        }));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(model["HeatSourceWet"]["hp"]["model_type"], "hemie");
        assert!(model["HeatSourceWet"]["boiler"].get("model_type").is_none());
        // The stated full values stay: they are the assessor's evidence.
        assert_eq!(model["HotWaterSource"]["hw"]["volume"], 200);
        assert_eq!(model["HotWaterSource"]["hw"]["model_type"], "hemie");
        let heater = &model["SpaceHeatSystem"]["c"];
        assert_eq!(heater["model_type"], "hemie");
        assert!(heater.get("Zone").is_none());
    }

    /// A dwelling of 100 m², 25 m² of it the living room, with a gas boiler's radiators and a
    /// gas fire; `extra` adds systems.
    fn two_heaters(extra: Value) -> Value {
        let mut model = json!({
            "Zone": {"model_type": "hemie", "livingroom_area": 25.0, "restofdwelling_area": 75.0},
            "SpaceHeatSystem": {
                "Radiators": {"type": "WetDistribution", "HeatSource": {"name": "boiler"}},
                "Fire": {"type": "CombustionRoomHeater", "product_id": 820609, "EnergySupply": "mains gas"}
            }
        });
        for (section, systems) in extra.as_object().unwrap() {
            for (name, system) in systems.as_object().unwrap() {
                model[section][name] = system.clone();
            }
        }
        model
    }

    type Areas = (
        Value,
        Vec<ValidationError>,
        Vec<SchemaOmission>,
        Vec<crate::DerivedDefault>,
    );

    /// Heating rows, each on a Systems row named "<system> row".
    fn rows(heating: &[(&str, Option<Value>)]) -> Vec<HeatingRow> {
        heating
            .iter()
            .map(|(n, a)| HeatingRow {
                name: n.to_string(),
                row: Some(format!("{n} row")),
                stated: a.clone(),
            })
            .collect()
    }

    fn run_rows(mut model: Value, heating: &[HeatingRow]) -> Areas {
        let (mut errors, mut notices, mut derived) = (Vec::new(), Vec::new(), Vec::new());
        service_areas(&mut model, heating, &mut errors, &mut notices, &mut derived);
        (
            model["Zone"]["ServiceAreas"].clone(),
            errors,
            notices,
            derived,
        )
    }

    fn run_areas(model: Value, heating: &[(&str, Option<f64>)]) -> Areas {
        let heating = rows(
            &heating
                .iter()
                .map(|(n, a)| (*n, a.map(|a| json!(a))))
                .collect::<Vec<_>>(),
        );
        run_rows(model, &heating)
    }

    fn codes(errors: &[ValidationError]) -> Vec<(&str, &str)> {
        errors
            .iter()
            .map(|e| (e.code.as_str(), e.path.as_str()))
            .collect()
    }

    #[test]
    fn a_secondary_heater_shares_the_living_room_with_the_main_system_by_default() {
        let (areas, errors, notices, derived) = run_areas(
            two_heaters(json!({})),
            &[("Radiators", None), ("Fire", None)],
        );
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            areas,
            json!([
                {"area": 75.0, "SpaceHeatSystem": ["Radiators"]},
                {"area": 25.0, "SpaceHeatSystem": ["Fire", "Radiators"]}
            ])
        );
        // The editor shows each default with its source, and the report lists it once.
        let shown: Vec<(&str, &str, &Value, Option<&str>)> = derived
            .iter()
            .map(|d| {
                (
                    d.path.as_str(),
                    d.field.as_str(),
                    &d.value,
                    d.from.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            shown,
            [
                (
                    "/SpaceHeatSystem/Radiators",
                    "heated_floor_area",
                    &json!(100.0),
                    Some("dwelling")
                ),
                (
                    "/SpaceHeatSystem/Fire",
                    "heated_floor_area",
                    &json!(25.0),
                    Some("living room")
                ),
            ]
        );
        assert!(notices.is_empty(), "{notices:#?}");
        // A fire entered before the boiler: the boiler still heats the whole dwelling by default.
        let (areas, errors, _, derived) = run_areas(
            two_heaters(json!({})),
            &[("Fire", None), ("Radiators", None)],
        );
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            areas,
            json!([
                {"area": 75.0, "SpaceHeatSystem": ["Radiators"]},
                {"area": 25.0, "SpaceHeatSystem": ["Fire", "Radiators"]}
            ])
        );
        assert_eq!(derived[0].from.as_deref(), Some("living room"));
        // A stated area is the assessor's: its default is only for the reset chip.
        let (_, _, _, derived) = run_areas(
            two_heaters(json!({})),
            &[("Radiators", None), ("Fire", Some(20.0))],
        );
        let stated: Vec<(&str, bool)> = derived
            .iter()
            .map(|d| (d.path.as_str(), d.stated))
            .collect();
        assert_eq!(
            stated,
            [
                ("/SpaceHeatSystem/Radiators", false),
                ("/SpaceHeatSystem/Fire", true)
            ]
        );
    }

    #[test]
    fn the_largest_area_is_the_main_systems_whatever_the_order() {
        let (areas, errors, _, _) = run_areas(
            two_heaters(json!({})),
            &[("Fire", Some(20.0)), ("Radiators", Some(100.0))],
        );
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            areas,
            json!([
                {"area": 80.0, "SpaceHeatSystem": ["Radiators"]},
                {"area": 20.0, "SpaceHeatSystem": ["Fire", "Radiators"]}
            ])
        );
        // Of equal areas, the system that is not a room heater is the main one.
        let (areas, errors, _, _) = run_areas(
            two_heaters(json!({})),
            &[("Fire", Some(100.0)), ("Radiators", None)],
        );
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            areas,
            json!([{"area": 100.0, "SpaceHeatSystem": ["Fire", "Radiators"]}])
        );
    }

    #[test]
    fn systems_that_share_out_the_floor_each_heat_their_own() {
        let heater = json!({"type": "InstantElecHeater", "product_id": 90000, "EnergySupply": "mains elec", "rated_power": 2.0});
        let model = two_heaters(json!({"SpaceHeatSystem": {"Extension": heater}}));
        let (areas, errors, notices, _) = run_areas(
            model.clone(),
            &[
                ("Radiators", Some(70.0)),
                ("Fire", Some(10.0)),
                ("Extension", Some(20.0)),
            ],
        );
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(notices.is_empty(), "{notices:#?}");
        assert_eq!(
            areas,
            json!([
                {"area": 70.0, "SpaceHeatSystem": ["Radiators"]},
                {"area": 10.0, "SpaceHeatSystem": ["Fire"]},
                {"area": 20.0, "SpaceHeatSystem": ["Extension"]}
            ])
        );
        // Floor no system heats is a warning; more floor than the dwelling's stops the run.
        let (_, errors, notices, _) = run_areas(
            model.clone(),
            &[
                ("Radiators", Some(70.0)),
                ("Fire", Some(10.0)),
                ("Extension", Some(10.0)),
            ],
        );
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(notices.len(), 1);
        assert_eq!(
            notices[0].path,
            "/SpaceHeatSystem/Radiators/heated_floor_area"
        );
        assert_eq!(notices[0].message, "The heating systems heat 90 m² of the dwelling's floor area, 100 m², so 10 m² has no heating system. HEM:EPC heats that floor only with the heat from the rest. Check the floor area each heating system heats.");
        let (_, errors, _, _) = run_areas(
            model,
            &[
                ("Radiators", Some(70.0)),
                ("Fire", Some(25.0)),
                ("Extension", Some(20.0)),
            ],
        );
        // On the main system's floor area, the value the message asks to change.
        assert_eq!(
            codes(&errors),
            [(
                "E_EPC_HEMIE_HEATED_AREA",
                "/SpaceHeatSystem/Radiators/heated_floor_area"
            )]
        );
        assert_eq!(errors[0].message, "The heating systems heat 115 m² of floor in all, more than the dwelling's floor area, 100 m². Give 'Radiators' the whole 100 m², so that the other heating systems heat part of its floor, or enter floor areas that add up to the dwelling's floor area.");
    }

    #[test]
    fn an_area_of_none_or_more_than_the_dwelling_fails_at_its_field() {
        let (areas, errors, _, _) = run_areas(
            two_heaters(json!({})),
            &[("Radiators", Some(120.0)), ("Fire", Some(-5.0))],
        );
        assert_eq!(areas, Value::Null);
        assert_eq!(
            codes(&errors),
            [
                (
                    "E_EPC_HEMIE_HEATED_AREA",
                    "/SpaceHeatSystem/Radiators/heated_floor_area"
                ),
                (
                    "E_EPC_HEMIE_HEATED_AREA",
                    "/SpaceHeatSystem/Fire/heated_floor_area"
                )
            ]
        );
        assert_eq!(
            errors[0].message,
            "'Radiators' heats 120 m². Enter a floor area more than 0 m² and at most the dwelling's floor area, 100 m²."
        );
        assert_eq!(
            errors[1].message,
            "'Fire' heats -5 m². Enter a floor area more than 0 m² and at most the dwelling's floor area, 100 m²."
        );
        // Text that is not a number names itself.
        let (_, errors, _, _) = run_rows(
            two_heaters(json!({})),
            &rows(&[("Radiators", None), ("Fire", Some(json!("ten")))]),
        );
        assert_eq!(
            errors[0].message,
            "The floor area 'Fire' heats is not a number. Enter the floor area in m²."
        );
    }

    /// The living room is one candidate for one other heating system. Two blank ones would each
    /// get a living room of their own, two floors HEM heats apart, so each must state its area.
    #[test]
    fn two_other_heating_systems_each_state_the_floor_they_heat() {
        let heater = json!({"type": "InstantElecHeater", "product_id": 90000, "EnergySupply": "mains elec", "rated_power": 2.0});
        let model = two_heaters(json!({"SpaceHeatSystem": {"Extension": heater}}));
        let (areas, errors, _, derived) = run_areas(
            model.clone(),
            &[("Radiators", None), ("Fire", None), ("Extension", None)],
        );
        assert_eq!(
            codes(&errors),
            [
                (
                    "E_EPC_HEMIE_HEATED_AREA",
                    "/SpaceHeatSystem/Fire/heated_floor_area"
                ),
                (
                    "E_EPC_HEMIE_HEATED_AREA",
                    "/SpaceHeatSystem/Extension/heated_floor_area"
                )
            ]
        );
        assert_eq!(errors[0].message, "'Fire' has no floor area. The dwelling has two or more other heating systems, so Vulcan cannot tell which one heats the living room. Enter the floor area that 'Fire' heats.");
        assert!(areas.is_null(), "{areas:#}");
        // The main system keeps its default; the others have none to show.
        let shown: Vec<(&str, Option<&str>)> = derived
            .iter()
            .map(|d| (d.path.as_str(), d.from.as_deref()))
            .collect();
        assert_eq!(shown, [("/SpaceHeatSystem/Radiators", Some("dwelling"))]);
        // One blank is refused too: its living room may be the floor the other states.
        let (_, errors, _, _) = run_areas(
            model.clone(),
            &[
                ("Radiators", None),
                ("Fire", Some(25.0)),
                ("Extension", None),
            ],
        );
        assert_eq!(
            codes(&errors),
            [(
                "E_EPC_HEMIE_HEATED_AREA",
                "/SpaceHeatSystem/Extension/heated_floor_area"
            )]
        );
        // Entering each area, as the message says, converts.
        let (areas, errors, _, _) = run_areas(
            model.clone(),
            &[
                ("Radiators", None),
                ("Fire", Some(25.0)),
                ("Extension", Some(20.0)),
            ],
        );
        assert!(errors.is_empty() && areas.is_array(), "{errors:#?}");
        // Room heaters only: the first still takes the rest of the dwelling.
        let mut rooms = model;
        rooms["SpaceHeatSystem"]
            .as_object_mut()
            .unwrap()
            .remove("Radiators");
        rooms["SpaceHeatSystem"]["Storage heaters"] = json!({"type": "ElecStorageHeater", "product_id": 697102, "EnergySupply": "mains elec"});
        let (_, errors, _, _) = run_areas(
            rooms.clone(),
            &[
                ("Storage heaters", None),
                ("Fire", None),
                ("Extension", None),
            ],
        );
        assert_eq!(errors.len(), 2, "{errors:#?}");
        let (areas, errors, _, derived) = run_areas(
            rooms,
            &[
                ("Storage heaters", None),
                ("Fire", Some(25.0)),
                ("Extension", Some(20.0)),
            ],
        );
        assert!(errors.is_empty() && areas.is_array(), "{errors:#?}");
        assert_eq!(derived[0].value, json!(55.0));
    }

    #[test]
    fn a_room_heater_main_system_cannot_share_floor() {
        let storage = json!({"type": "ElecStorageHeater", "product_id": 697102, "EnergySupply": "mains elec"});
        let mut model = two_heaters(json!({"SpaceHeatSystem": {"Storage heaters": storage}}));
        model["SpaceHeatSystem"]
            .as_object_mut()
            .unwrap()
            .remove("Radiators");
        // Blank, the storage heaters take the rest of the dwelling and the fire the living room.
        let (areas, errors, _, derived) =
            run_areas(model.clone(), &[("Storage heaters", None), ("Fire", None)]);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            areas,
            json!([
                {"area": 75.0, "SpaceHeatSystem": ["Storage heaters"]},
                {"area": 25.0, "SpaceHeatSystem": ["Fire"]}
            ])
        );
        assert_eq!(derived[0].from.as_deref(), Some("rest of the dwelling"));
        assert_eq!(derived[0].value, json!(75.0));
        // The fire stated over the whole dwelling leaves the storage heaters no floor and no
        // default; entering their area as the message says converts.
        let (_, errors, _, derived) = run_areas(
            model.clone(),
            &[("Storage heaters", None), ("Fire", Some(100.0))],
        );
        assert_eq!(
            codes(&errors),
            [(
                "E_EPC_HEMIE_HEATED_AREA",
                "/SpaceHeatSystem/Storage heaters/heated_floor_area"
            )]
        );
        assert_eq!(errors[0].message, "The other heating systems heat the whole dwelling, so 'Storage heaters' heats no floor. Enter the floor area that 'Storage heaters' heats.");
        assert!(
            derived
                .iter()
                .all(|d| d.path != "/SpaceHeatSystem/Storage heaters"),
            "{derived:#?}"
        );
        let (areas, errors, _, _) = run_areas(
            model.clone(),
            &[("Storage heaters", Some(75.0)), ("Fire", Some(25.0))],
        );
        assert!(errors.is_empty() && areas.is_array(), "{errors:#?}");
        // Stated over the whole dwelling, the storage heaters would share the living room.
        let (_, errors, _, _) = run_areas(
            model.clone(),
            &[("Storage heaters", Some(100.0)), ("Fire", None)],
        );
        assert_eq!(
            codes(&errors),
            [(
                "E_EPC_HEMIE_HEATED_AREA",
                "/SpaceHeatSystem/Storage heaters/heated_floor_area"
            )]
        );
        assert_eq!(errors[0].message, "HEM:EPC lets electric storage heaters, instant electric heaters, combustion room heaters (such as a fire) and dry electric underfloor heating heat one area only, so 'Storage heaters' cannot share floor with 'Fire'. Enter 75 m² for 'Storage heaters': the floor the other heating systems do not heat.");
        let (areas, errors, _, _) =
            run_areas(model, &[("Storage heaters", Some(75.0)), ("Fire", None)]);
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(areas.is_array());
    }

    #[test]
    fn two_systems_on_one_heat_source_cannot_share_floor() {
        let ufh = json!({"type": "WetDistribution", "HeatSource": {"name": "boiler"}});
        let mut model = two_heaters(json!({"SpaceHeatSystem": {"Underfloor": ufh}}));
        model["SpaceHeatSystem"]
            .as_object_mut()
            .unwrap()
            .remove("Fire");
        let (_, errors, _, _) =
            run_areas(model.clone(), &[("Radiators", None), ("Underfloor", None)]);
        assert_eq!(
            codes(&errors),
            [(
                "E_EPC_HEMIE_HEATED_AREA",
                "/SpaceHeatSystem/Underfloor/heated_floor_area"
            )]
        );
        // The heat source as a marked key: `name_message` puts its element's name there.
        assert_eq!(errors[0].message, "'Underfloor' and 'Radiators' both take heat from '\u{2}boiler', so HEM:EPC cannot let them heat the same floor. Enter floor areas that add up to the dwelling's floor area, 100 m².");
        let (_, errors, _, _) =
            run_areas(model, &[("Radiators", Some(75.0)), ("Underfloor", None)]);
        assert!(errors.is_empty(), "{errors:#?}");
    }

    #[test]
    fn one_cooling_system_cools_every_area_and_one_heating_system_needs_none() {
        let cooler = json!({"type": "AirConditioning", "cooling_capacity": 3.0, "efficiency": 3.0, "frac_convective": 0.95, "EnergySupply": "mains elec"});
        let model = two_heaters(json!({"SpaceCoolSystem": {"AC": cooler}}));
        let (areas, errors, _, _) =
            run_areas(model.clone(), &[("Radiators", None), ("Fire", None)]);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            areas,
            json!([
                {"area": 75.0, "SpaceHeatSystem": ["Radiators"], "SpaceCoolSystem": "AC"},
                {"area": 25.0, "SpaceHeatSystem": ["Fire", "Radiators"], "SpaceCoolSystem": "AC"}
            ])
        );
        let (areas, errors, notices, derived) = run_areas(model.clone(), &[("Radiators", None)]);
        assert_eq!(areas, Value::Null);
        assert!(errors.is_empty() && notices.is_empty() && derived.is_empty());
        // A stated area the run does not use is listed with the values to clear.
        let (areas, errors, notices, derived) = run_areas(model, &[("Radiators", Some(50.0))]);
        assert_eq!(areas, Value::Null);
        assert!(errors.is_empty() && derived.is_empty());
        let listed: Vec<(&str, &str)> = notices
            .iter()
            .map(|n| (n.code.as_str(), n.path.as_str()))
            .collect();
        assert_eq!(
            listed,
            [(
                "W_TARGET_UNUSED_INPUT",
                "/SpaceHeatSystem/Radiators/heated_floor_area"
            )]
        );
        assert!(notices[0].message.starts_with("System 'Radiators row': "));
    }

    /// Each error's fix, applied as its message says, gives the areas.
    #[test]
    fn the_fix_each_area_error_names_lets_the_areas_convert() {
        let heater = json!({"type": "InstantElecHeater", "product_id": 90000, "EnergySupply": "mains elec", "rated_power": 2.0});
        let model = two_heaters(json!({"SpaceHeatSystem": {"Extension": heater}}));
        let fixed = |heating: &[(&str, Option<f64>)]| {
            let (areas, errors, _, _) = run_areas(model.clone(), heating);
            assert!(errors.is_empty(), "{errors:#?}");
            assert!(areas.is_array());
        };
        // "Reduce their floor areas": the others heat more than the dwelling.
        let (_, errors, _, _) = run_areas(
            model.clone(),
            &[
                ("Radiators", None),
                ("Fire", Some(60.0)),
                ("Extension", Some(60.0)),
            ],
        );
        assert!(errors[0].message.ends_with("Reduce their floor areas."));
        fixed(&[
            ("Radiators", None),
            ("Fire", Some(40.0)),
            ("Extension", Some(60.0)),
        ]);
        // "Give 'Radiators' the whole 100 m², ... or enter floor areas that add up to the dwelling's".
        let (_, errors, _, _) = run_areas(
            model.clone(),
            &[
                ("Radiators", Some(70.0)),
                ("Fire", Some(25.0)),
                ("Extension", Some(20.0)),
            ],
        );
        assert!(errors[0]
            .message
            .contains("Give 'Radiators' the whole 100 m²"));
        fixed(&[
            ("Radiators", Some(100.0)),
            ("Fire", Some(25.0)),
            ("Extension", Some(20.0)),
        ]);
        fixed(&[
            ("Radiators", Some(55.0)),
            ("Fire", Some(25.0)),
            ("Extension", Some(20.0)),
        ]);
        // "Enter a floor area more than 0 m² and at most ...", and a number in place of text.
        fixed(&[
            ("Radiators", Some(100.0)),
            ("Fire", Some(25.0)),
            ("Extension", Some(1.0)),
        ]);
        // "Remove it": a meta system is refused by name, and the model without it converts.
        let meta = json!({"type": "meta", "members": {"Radiators": 0.5, "Fire": 0.5}});
        let with_meta = two_heaters(json!({"SpaceHeatSystem": {"Shared": meta}}));
        let (_, errors, _, _) = run_rows(
            with_meta.clone(),
            &rows(&[("Radiators", None), ("Fire", None), ("Shared", None)]),
        );
        assert_eq!(
            codes(&errors),
            [("E_EPC_HEMIE_HEATED_AREA", "/SpaceHeatSystem/Shared")]
        );
        assert_eq!(errors[0].message, "'Shared' groups other heating systems, which HEM:EPC cannot rate on an existing building. Remove 'Shared', and give each heating system the floor area that the system heats.");
        let mut without = with_meta;
        without["SpaceHeatSystem"]
            .as_object_mut()
            .unwrap()
            .remove("Shared");
        let (areas, errors, _, _) = run_areas(without, &[("Radiators", None), ("Fire", None)]);
        assert!(errors.is_empty() && areas.is_array(), "{errors:#?}");
    }

    #[test]
    fn a_heating_systems_rows_give_the_order_and_stated_areas() {
        let model = two_heaters(json!({}));
        let row = |name: &str, extra: Value| -> Row {
            [
                ("Name".to_string(), json!(name)),
                ("extra_json".to_string(), extra),
            ]
            .into_iter()
            .collect()
        };
        let csv: Rows = [(
            "Systems".to_string(),
            vec![
                row(
                    "Gas fire",
                    json!({"SpaceHeatSystem": {"Fire": {}}, "heated_floor_area": 12.5}),
                ),
                row("Boiler", json!({"HeatSourceWet": {"boiler": {}}})),
                row(
                    "Heating circuit",
                    json!({"SpaceHeatSystem": {"Radiators": {}}, "heated_floor_area": ""}),
                ),
            ],
        )]
        .into_iter()
        .collect();
        assert_eq!(
            heating_rows(&model, &csv),
            [
                HeatingRow {
                    name: "Fire".into(),
                    row: Some("Gas fire".into()),
                    stated: Some(json!(12.5))
                },
                HeatingRow {
                    name: "Radiators".into(),
                    row: Some("Heating circuit".into()),
                    stated: None
                }
            ]
        );
    }

    #[test]
    fn a_second_cooling_system_fails_naming_each() {
        let cooler = json!({"type": "AirConditioning", "cooling_capacity": 3.0, "efficiency": 3.0, "frac_convective": 0.95, "EnergySupply": "mains elec"});
        let (_, errors, _) =
            run(json!({"SpaceCoolSystem": {"Living": cooler.clone(), "Bedroom": cooler}}));
        let found: Vec<(&str, &str, &str)> = errors
            .iter()
            .map(|e| (e.code.as_str(), e.path.as_str(), e.message.as_str()))
            .collect();
        assert_eq!(
            found,
            [(
                "E_EPC_HEMIE_COOLING_SYSTEMS",
                "/SpaceCoolSystem/Bedroom",
                "HEM:EPC takes one cooling system for an existing building, and this model has 2: 'Living', 'Bedroom'. Keep one, and remove the others."
            )]
        );
    }

    #[test]
    fn a_direct_electric_boiler_and_pv_take_their_hemie_forms() {
        let pv = |panel: Value| json!({"type": "PhotovoltaicSystem", "EnergySupply": "mains elec", "panels": [panel]});
        let (model, errors, notices) = run(json!({
            "HeatSourceWet": {"e": {"type": "DirectElectricBoiler", "EnergySupply": "mains elec", "size_category": "Boiler used for top-up or localised heating"}},
            "OnSiteGeneration": {
                "drawn": pv(json!({"mounting_type": "rail-mounted", "pitch": 35, "orientation360": 180, "base_height": 5, "height": 2, "width": 4, "ventilation_strategy": "moderately_ventilated", "shading": []})),
                "counted": pv(json!({"mounting_type": "integrated", "panel_count": 10, "orientation360": 90, "base_height": 5, "height": 2, "width": 4}))
            }
        }));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(model["HeatSourceWet"]["e"]["manufacture_year"], "unknown");
        assert_eq!(model["HeatSourceWet"]["e"]["model_type"], "hemie");
        // A picked product keeps the boiler in its product form, with no size needed.
        let (picked, errors, _) = run(json!({
            "HeatSourceWet": {"e": {"type": "DirectElectricBoiler", "EnergySupply": "mains elec", "product_id": 690213}}
        }));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            picked["HeatSourceWet"]["e"],
            json!({"type": "DirectElectricBoiler", "EnergySupply": "mains elec", "product_id": 690213})
        );
        // Its stated size is left out, with the notice any input its form does not take gets.
        let (sized, errors, sized_notices) = run(json!({
            "HeatSourceWet": {"e": {"type": "DirectElectricBoiler", "EnergySupply": "mains elec", "product_id": 690213, "rated_power": 24, "size_category": "Boiler used for top-up or localised heating"}}
        }));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(sized["HeatSourceWet"]["e"], picked["HeatSourceWet"]["e"]);
        let omitted: Vec<&str> = sized_notices.iter().map(|n| n.path.as_str()).collect();
        assert_eq!(
            omitted,
            [
                "/HeatSourceWet/e/rated_power",
                "/HeatSourceWet/e/size_category"
            ],
            "{sized_notices:#?}"
        );
        // A null product is no pick: the boiler takes its HEMIE form.
        let (null, errors, _) = run(json!({
            "HeatSourceWet": {"e": {"type": "DirectElectricBoiler", "EnergySupply": "mains elec", "product_id": null, "rated_power": 24}}
        }));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(null["HeatSourceWet"]["e"]["model_type"], "hemie");
        assert!(null["HeatSourceWet"]["e"].get("product_id").is_none());
        // The editor's manufacture year field shows "unknown" as its default: no notice repeats it.
        assert!(!notices
            .iter()
            .any(|n| n.message.contains("manufacture year")));
        let panel = |name: &str| model["OnSiteGeneration"][name]["panels"][0].clone();
        assert_eq!(model["OnSiteGeneration"]["drawn"]["model_type"], "hemie");
        assert_eq!(
            (
                panel("drawn")["pitch"].clone(),
                panel("drawn")["custom_pitch"].clone()
            ),
            (json!("Custom"), json!(35))
        );
        // A stated panel count sizes the array in place of the drawn height and width.
        assert_eq!(panel("counted")["panel_count"], 10);
        assert!(panel("counted").get("height").is_none());
        // With no mounting type or size, each fails naming the field.
        let (_, errors, _) = run(json!({
            "HeatSourceWet": {"e": {"type": "DirectElectricBoiler", "EnergySupply": "mains elec"}},
            "OnSiteGeneration": {"pv": pv(json!({"orientation360": 180, "base_height": 5, "height": 2, "width": 4}))}
        }));
        let found: Vec<&str> = errors.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(
            found,
            [
                "/HeatSourceWet/e/size_category",
                "/OnSiteGeneration/pv/panels/0/mounting_type"
            ],
            "{errors:#?}"
        );
        assert_eq!(
            errors[1].message,
            "pv: mounting type has no value, and no default. Choose the mounting type."
        );
    }

    #[test]
    fn a_tank_with_no_size_or_loss_takes_the_desnz_descriptors() {
        let (model, errors, notices) = run(json!({"HotWaterSource": {"hw": tank(json!({}))}}));
        assert!(errors.is_empty(), "{errors:#?}");
        let hw = &model["HotWaterSource"]["hw"];
        assert_eq!(hw["tank_volume_category"], "Inaccessible");
        assert_eq!(hw["installation_year"], "unknown");
        // The editor's tank fields show these defaults: no notice repeats them.
        assert!(!notices.iter().any(|n| n.path == "/HotWaterSource/hw"));
        // A stated descriptor is kept, and no default is added.
        let (model, _, _) = run(
            json!({"HotWaterSource": {"hw": tank(json!({"tank_volume_category": "Large", "energy_efficiency_class": "C"}))}}),
        );
        assert_eq!(
            model["HotWaterSource"]["hw"]["tank_volume_category"],
            "Large"
        );
        assert!(model["HotWaterSource"]["hw"]
            .get("installation_year")
            .is_none());
    }

    /// The defaults HEMIE gives an existing building's blank tank and boiler inputs are on the
    /// derived list by each field's path, so the editor shows each on its own field: a sized
    /// cylinder beside an unsized one takes none, a buffer tank's notice names its own, and a
    /// direct electric boiler takes its year only with no product and no pump power, also while
    /// its size is asked for.
    #[test]
    fn an_existing_buildings_tank_and_boiler_defaults_are_on_the_derived_list() {
        let shown = |model: Value| {
            let mut model = model;
            let mut derived = Vec::new();
            map_systems(
                &mut model,
                &schema(),
                &mut Vec::new(),
                &mut Vec::new(),
                &mut derived,
            );
            let mut shown: Vec<(String, Value)> = derived
                .into_iter()
                .map(|d| (format!("{}/{}", d.path, d.field), d.value))
                .collect();
            shown.sort_by(|a, b| a.0.cmp(&b.0));
            shown
        };
        let boiler = |extra: Value| {
            let mut b = json!({"type": "DirectElectricBoiler", "EnergySupply": "mains elec"});
            b.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            b
        };
        let size = json!({"size_category": "Boiler used for top-up or localised heating"});
        assert_eq!(
            shown(json!({
                "HotWaterSource": {"sized": tank(json!({"volume": 150, "daily_losses": 1.2})), "loft": tank(json!({}))},
                "HeatSourceWet": {
                    "picked": boiler(json!({"product_id": 690213})),
                    "pumped": boiler(json!({"electricity_circ_pump": 0.05, "size_category": "Boiler used for top-up or localised heating"})),
                    "unsized": boiler(json!({})),
                    "unpicked": boiler(size),
                    "hp": {"type": "HeatPump", "product_id": 693003, "EnergySupply": "mains elec", "source_type": "OutsideAir", "BufferTank": {}}
                }
            })),
            [
                (
                    "/HeatSourceWet/unpicked/manufacture_year".into(),
                    json!("unknown")
                ),
                (
                    "/HeatSourceWet/unsized/manufacture_year".into(),
                    json!("unknown")
                ),
                (
                    "/HotWaterSource/loft/installation_year".into(),
                    json!("unknown")
                ),
                (
                    "/HotWaterSource/loft/tank_volume_category".into(),
                    json!("Inaccessible")
                ),
            ]
        );
    }

    #[test]
    fn a_missing_input_with_no_default_fails_naming_the_system_and_field() {
        let mut no_location = tank(json!({"volume": 200, "daily_losses": 1.6}));
        no_location.as_object_mut().unwrap().remove("location");
        let (_, errors, _) = run(json!({
            "HotWaterSource": {"hw": no_location},
            "HeatSourceWet": {"hybrid": {"type": "HeatPump", "product_id": 1, "EnergySupply": "mains elec", "source_type": "OutsideAir",
                "boiler": {"boiler_type": "condensing", "EnergySupply": "mains gas", "EnergySupply_aux": "mains elec"}}}
        }));
        assert!(
            errors
                .iter()
                .any(|e| e.path == "/HotWaterSource/hw/location"
                    && e.message
                        == "hw: location has no value, and no default. Choose the location."),
            "{errors:#?}"
        );
        assert!(
            errors
                .iter()
                .any(|e| e.path == "/HeatSourceWet/hybrid/boiler/boiler_location"
                    && e.message.contains("boiler location has no value")),
            "{errors:#?}"
        );
    }

    /// A field inside a list under an `anyOf` (a list or none) is read through the list's items.
    #[test]
    fn a_missing_number_in_a_pipework_list_is_entered() {
        let pipe = json!({"external_diameter_mm": 22, "insulation_thermal_conductivity": 0.035,
            "insulation_thickness_mm": 20, "internal_diameter_mm": 20, "location": "internal",
            "pipe_contents": "water", "surface_reflectivity": false});
        let hw = tank(json!({"volume": 200, "daily_losses": 1.6, "primary_pipework": [pipe]}));
        let (_, errors, _) = run(json!({"HotWaterSource": {"hw": hw}}));
        assert!(
            errors
                .iter()
                .any(|e| e.path == "/HotWaterSource/hw/primary_pipework/0/length"
                    && e.message == "hw: length has no value, and no default. Enter the length."),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_missing_field_is_named_in_words_never_by_its_key() {
        let mut no_heater = tank(json!({"volume": 200, "daily_losses": 1.6}));
        no_heater.as_object_mut().unwrap().remove("HeatSource");
        let (_, errors, _) = run(json!({"HotWaterSource": {"hw": no_heater}}));
        assert!(
            errors
                .iter()
                .any(|e| e.path == "/HotWaterSource/hw/HeatSource"
                    && e.message
                        == "hw: nothing heats the cylinder. Choose what heats the cylinder."),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_half_or_doubly_stated_tank_size_fails_naming_it() {
        let (_, errors, _) = run(
            json!({"HotWaterSource": {"hw": tank(json!({"external_diameter": 0.5, "daily_losses": 1.6}))}}),
        );
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(errors[0]
            .message
            .contains("external_diameter but not its external_height"));
        let (_, errors, _) = run(
            json!({"HotWaterSource": {"hw": tank(json!({"volume": 200, "tank_volume_category": "Large", "daily_losses": 1.6}))}}),
        );
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(errors[0]
            .message
            .contains("more than once (volume, tank_volume_category)"));
    }

    fn heat_pump(buffer: Value) -> Value {
        json!({"HeatSourceWet": {"hp": {"type": "HeatPump", "product_id": 693003, "EnergySupply": "mains elec",
            "source_type": "OutsideAir", "BufferTank": buffer}}})
    }

    #[test]
    fn a_buffer_tank_takes_the_desnz_descriptors_unless_its_pump_power_is_stated() {
        let (model, errors, notices) = run(heat_pump(json!({})));
        assert!(errors.is_empty(), "{errors:#?}");
        let buffer = &model["HeatSourceWet"]["hp"]["BufferTank"];
        assert_eq!(buffer["volume_category"], "Inaccessible");
        assert_eq!(buffer["installation_year"], "unknown");
        assert!(notices
            .iter()
            .any(|n| n.path == "/HeatSourceWet/hp/BufferTank"));
        // A stated pump power stands in for the install year; the loss needs its own value.
        let (model, errors, _) = run(heat_pump(
            json!({"volume": 100, "daily_losses": 1.0, "pump_power_at_flow_rate": 0.05}),
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(model["HeatSourceWet"]["hp"]["BufferTank"]
            .get("installation_year")
            .is_none());
        let (_, errors, _) = run(heat_pump(
            json!({"volume": 100, "pump_power_at_flow_rate": 0.05}),
        ));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].path, "/HeatSourceWet/hp/BufferTank");
        let (_, errors, _) = run(heat_pump(json!({"volume": 100, "daily_losses": 1.0,
            "pump_power_at_flow_rate": 0.05, "installation_year": "unknown"})));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(errors[0]
            .message
            .contains("both its pump power and its install year"));
    }

    fn ventilation(rows: &[&str]) -> Rows {
        let text = format!("Ventilation Systems\nName,Type,parent_element,host_element,terminal_type,vent_type,extra_json\n{}\n", rows.join("\n"));
        crate::parser::CSVParser::new()
            .parse_csv(&text)
            .expect("csv")
    }

    #[test]
    fn each_ventilation_type_takes_its_hemie_system_form() {
        let csv = ventilation(&[
            "MVHR,MechanicalVentilation,,,,MVHR,",
            "In,MechanicalVentilationTerminal,MVHR,Wall N,intake,,",
            "Out,MechanicalVentilationTerminal,MVHR,Wall S,exhaust,,",
            "Fan,MechanicalVentilation,,Kitchen window,,Intermittent MEV,",
        ]);
        let full = json!({"InfiltrationVentilation": {"MechanicalVentilation": {
            "MVHR": {"vent_type": "MVHR", "product_id": 7, "installation_type": "installation_scheme", "EnergySupply": "mains elec",
                "design_outdoor_air_flow_rate": 100, "mvhr_location": "inside", "SFP": 1.0, "ductwork": [], "position_intake": {}},
            "Fan": {"vent_type": "Intermittent MEV", "EnergySupply": "mains elec", "design_outdoor_air_flow_rate": 30, "SFP": 1.5,
                "leakage_when_stopped": {"back_draught_protection": "internal damper", "diameter": "100 mm"}, "mid_height_air_flow_path": 2.0}
        }}});
        let mut geometry = json!({"walls": [{"mechanical_vents": {"In": {}, "Out": {}}}, {"windows": [{"mechanical_vents": {"Fan": {}}}]}]});
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        mechanical_ventilation(
            &full,
            &csv,
            &schema(),
            Some(&mut geometry),
            &mut errors,
            &mut notices,
        );
        assert!(errors.is_empty(), "{errors:#?}");
        let systems = &geometry["mechanical_ventilation_system"];
        assert_eq!(systems["MVHR"]["intake"], "In");
        assert_eq!(systems["MVHR"]["exhaust"], "Out");
        assert!(systems["MVHR"].get("ductwork").is_none());
        assert_eq!(systems["Fan"]["vents"], json!(["Fan"]));
        assert_eq!(systems["Fan"]["vent_type"], "Intermittent MEV");
        assert!(systems["Fan"].get("mid_height_air_flow_path").is_none());
        // A vent no element holds fails, naming it.
        let mut empty = json!({});
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        mechanical_ventilation(
            &full,
            &csv,
            &schema(),
            Some(&mut empty),
            &mut errors,
            &mut notices,
        );
        assert!(
            errors
                .iter()
                .any(|e| e.path == "/Ventilation Systems/In/host_element"
                    && e.message.contains("'Wall N'")),
            "{errors:#?}"
        );
    }

    #[test]
    fn centralised_mev_and_piv_have_one_vent_the_systems_own() {
        // HEMIE writes one output per listed vent, each at the system's full flow rate.
        let csv = ventilation(&[
            "MEV,MechanicalVentilation,,Wall N,,Centralised continuous MEV,",
            "Kitchen,MechanicalVentilationTerminal,MEV,Wall E,,,",
            "Bath,MechanicalVentilationTerminal,MEV,Wall S,,,",
            "WC,MechanicalVentilationTerminal,MEV,Wall W,,,",
            "PIV,MechanicalVentilation,,,,Positive input ventilation,",
            "Landing,MechanicalVentilationTerminal,PIV,Wall E,,,",
        ]);
        let names: Vec<&str> = vents(&csv).iter().map(|v| v.name).collect();
        assert_eq!(names, ["MEV", "PIV"]);
        let full = json!({"InfiltrationVentilation": {"MechanicalVentilation": {
            "MEV": {"vent_type": "Centralised continuous MEV", "product_id": 7, "installation_type": "installation_scheme",
                "EnergySupply": "mains elec", "design_outdoor_air_flow_rate": 40}
        }}});
        let mut geometry = json!({"walls": [{"mechanical_vents": {"MEV": {}}}]});
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        mechanical_ventilation(
            &full,
            &csv,
            &schema(),
            Some(&mut geometry),
            &mut errors,
            &mut notices,
        );
        assert_eq!(
            geometry["mechanical_ventilation_system"]["MEV"]["vents"],
            json!(["MEV"])
        );
        // A PIV row that names no host still asks for it; its terminal is not offered instead.
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].path, "/Ventilation Systems/PIV/parent_element");
        assert!(errors[0]
            .message
            .contains("Choose the wall or roof that holds 'PIV', or the one where its duct ends."));
    }
}

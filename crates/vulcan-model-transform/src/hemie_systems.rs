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

use super::{error, notice, Ctx, HemieWall, Row, Rows, P};
use crate::finalization::{project_model, SchemaOmission};
use crate::{json_pointer, ValidationError};
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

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

/// One path is the other's, or an ancestor of it.
fn same_or_nested(a: &str, b: &str) -> bool {
    let nested = |outer: &str, inner: &str| {
        inner
            .strip_prefix(outer)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    };
    nested(a, b) || nested(b, a)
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
            .any(|e| same_or_nested(&e.path, &at))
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
    let mut valid = true;
    for e in validator.iter_errors(&projected) {
        valid = false;
        let name = path.rsplit('/').next().unwrap_or(path);
        for (at, message, required) in leaves(&e) {
            // A missing field names the field as the editor shows it and points at it.
            let (at, message) = match required {
                Some(field) => (
                    format!("{at}/{field}"),
                    format!(
                        "{name}: {} is required. There is no default.",
                        field.replace('_', " ")
                    ),
                ),
                None => (at, format!("{name}: {message}.")),
            };
            push(errors, format!("{path}{at}"), message);
        }
    }
    valid.then_some(projected)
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
) -> bool {
    let has = |t: &Value, key: &str| t.get(key).is_some_and(|v| !v.is_null());
    let errors_before = errors.len();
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
                    missing.push("volume, dimensions or volume descriptor");
                    applied.push("volume descriptor Inaccessible");
                }
                [_] => {}
                _ => errors.push(error("SYSTEM", path.into(), format!("The tank states its size more than once ({}). The existing-building EPC takes one: keep the most specific.", sizes.join(", ")))),
            }
        }
    }
    let year = has(tank, "installation_year");
    let loss = has(tank, "daily_losses") || has(tank, "energy_efficiency_class");
    let pump = has(tank, "pump_power_at_flow_rate");
    // A buffer tank needs its pump power or install year even with a standing loss.
    let buffer = category == "volume_category";
    if !year && !pump && (!loss || buffer) {
        tank["installation_year"] = json!("unknown");
        missing.push(if loss {
            "install year"
        } else {
            "standing loss, efficiency class or install year"
        });
        applied.push("install year unknown");
    } else if buffer && year && pump {
        errors.push(error("SYSTEM", path.into(), "The buffer tank states both its pump power and its install year. The existing-building EPC takes the install year only in place of the pump power: remove the install year, and give the standing loss or efficiency class if it is unknown.".into()));
    } else if !year && !loss {
        // The buffer tank's pump power and its install year are alternatives (HEMIE code).
        errors.push(error("SYSTEM", path.into(), "The buffer tank states its pump power but no standing loss, efficiency class or install year, and the existing-building EPC takes the install year only in place of the pump power. State its standing loss or efficiency class.".into()));
    }
    // A storage tank's fields show these defaults (`systemFieldDefaults`); a buffer tank's do not.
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

/// Give every system that has a HEMIE form in that form, with no `Zone`.
pub(super) fn map_systems(
    model: &mut Value,
    schema: &Value,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
) {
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
                && !direct_electric_boiler(&mut hemie, name, &path, errors)
            {
                continue;
            }
            let tanks_ok = match system["type"].as_str() {
                Some("StorageTank") => {
                    tank_descriptors(&mut hemie, "tank_volume_category", &path, errors, notices)
                }
                _ => match hemie.get_mut("BufferTank").filter(|b| b.is_object()) {
                    Some(buffer) => tank_descriptors(
                        buffer,
                        "volume_category",
                        &format!("{path}/BufferTank"),
                        errors,
                        notices,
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
    // DESNZ-defined: an existing building's PV takes its HEMIE form, which derives what the row
    // does not state (peak power from the array area, the inverter) and the panel ventilation
    // from the mounting type. A stated panel count gives the array size in place of the drawn one.
    for (name, system) in model
        .get_mut("OnSiteGeneration")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        let mut hemie = system.clone();
        let form = hemie.as_object_mut().expect("system");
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
        let path = json_pointer(&["OnSiteGeneration", name]);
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
            Value::String(s) => s.replace('_', " "),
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
    for row in csv.get("Systems").into_iter().flatten() {
        let routed = ["Type", "system_type", "subcategory"]
            .into_iter()
            .find_map(|key| row.get(key)?.as_str());
        if routed != Some("ElectricBattery") {
            continue;
        }
        let who = format!("'{}'", text(row, "Name").unwrap_or_default());
        // As the builder reads the row: its battery fields and supply from extra_json only.
        let extra = &row.get("extra_json").cloned().unwrap_or_default();
        let supply = extra["EnergySupply"].as_str().unwrap_or("mains elec");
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
                    json_pointer(&["EnergySupply", supply, "ElectricBattery", key]),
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
) -> bool {
    let has = |key: &str| boiler.get(key).is_some_and(|v| !v.is_null());
    if !has("rated_power") && !has("size_category") {
        errors.push(error("SYSTEM", format!("{path}/size_category"), format!("Direct electric boiler '{name}': pick its product, choose its size category, or state its rated power. There is no default.")));
        return false;
    }
    // The editor's manufacture year field shows "unknown" as its default.
    if !has("electricity_circ_pump") && !has("manufacture_year") {
        boiler["manufacture_year"] = json!("unknown");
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
        text(self.row, "host_element").or_else(|| {
            (text(self.row, "Type") == Some("MechanicalVentilation"))
                .then(|| text(self.row, "parent_element"))
                .flatten()
        })
    }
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
            Some(other) => ctx.errors.push(error("VENT", path.clone(), format!("Vent '{}' has position '{other}'. Choose bottom, middle or top.", vent.name))),
            // DESNZ-defined: a vent's position in its element defaults to middle.
            None => ctx.notices.push(notice(&path, format!("Vent '{}' states no position, so it uses the default: the middle of its element.", vent.name))),
        }
        if let Some(host) = vent.host() {
            if els.iter().filter(|e| e.name == host).count() > 1 {
                ctx.errors.push(error("VENT", path, format!("Vent '{}' is in '{host}', which more than one element is called. Rename one so the vent's element is unambiguous.", vent.name)));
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
/// method-note: epc-roof-fan. The existing-building EPC takes mechanical vents only in storey
/// walls, windows and doors, and takes the vent's wind facade and height from its host. So a
/// vent on a roof or in a roof window goes in the outside storey wall of its own room (the
/// labelled room under its drawn point) nearest that point; when the room has none, the nearest
/// outside wall of its storey; when that has none, of the lowest storey. A notice on the vent
/// says which.
pub(super) fn wall_vents(ctx: &mut Ctx, walls: &mut [HemieWall]) {
    let mut done = BTreeSet::new();
    for wall in walls.iter_mut() {
        if done.insert(wall.source.name) {
            if let Some(v) = host_vents(ctx, wall.source.name) {
                wall.value.insert("mechanical_vents".into(), v);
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
        let who = if vent.name == vent.system {
            format!("'{}'", vent.name)
        } else {
            format!("Vent '{}' of '{}'", vent.name, vent.system)
        };
        ctx.notices.push(notice(
            &json_pointer(&[VENTILATION, vent.name]),
            format!("{who} is in the roof ('{host}'). The existing-building EPC takes mechanical vents in walls, windows and doors only, so the run takes it at '{name}', {place}. Its wind facade and height come from that wall."),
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
        let path = json_pointer(&[VENTILATION, vent.name]);
        // A fan is its own system: its name once.
        let who = if vent.name == vent.system {
            format!("'{}'", vent.name)
        } else {
            format!("Vent '{}' of '{}'", vent.name, vent.system)
        };
        errors.push(error("SYSTEM", path, match vent.host() {
            None => format!("{who} does not name the wall, window or door it sits in. An existing-building EPC places each mechanical vent in one, and takes its height, orientation and pitch from it: name that element."),
            // A roof vent is unplaced only when the dwelling has no outside storey wall.
            Some(_) if vent.host().is_some_and(|h| on_roof(csv, h)) => format!("{who} is on a roof and the dwelling has no outside wall to take its vent."),
            Some(host) => format!("{who} is in '{host}', which is not a storey wall, window or door of the existing-building model. Name the wall, window or door it sits in."),
        }));
    }
    let mut defs = Defs::new(schema);
    let mut out = Map::new();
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
            out.insert(name.clone(), form);
        }
    }
    let Some(geometry) = geometry else {
        return;
    };
    if !out.is_empty() {
        notices.push(notice(MV, "The existing-building EPC places each mechanical vent in its host element and takes the vent's height, orientation and pitch from it; the heights and directions stated on the Ventilation Systems rows are not used. It also takes MVHR ductwork as its default; drawn ducts are not used.".into()));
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
        map_systems(&mut model, &schema(), &mut errors, &mut notices);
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
            "pv: mounting type is required. There is no default."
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
                    && e.message == "hw: location is required. There is no default."),
            "{errors:#?}"
        );
        assert!(
            errors
                .iter()
                .any(|e| e.path == "/HeatSourceWet/hybrid/boiler/boiler_location"
                    && e.message.contains("boiler location is required")),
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
                .any(|e| e.path == "/Ventilation Systems/In" && e.message.contains("'Wall N'")),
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
        assert_eq!(errors[0].path, "/Ventilation Systems/PIV");
        assert!(errors[0]
            .message
            .contains("does not name the wall, window or door"));
    }
}

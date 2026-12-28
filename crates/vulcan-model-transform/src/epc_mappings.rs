// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Field shapes of the HEM:EPC full input (Orchestrator 0.13.2a0 schema) that no FHS
//! target uses. The builder calls each mapping only when the model profile answers the
//! matching capability question. A value with a Vulcan source is mapped from it; a value
//! without one comes from the target's defaults and is reported; nothing is a code default.

use crate::finalization::SchemaOmission;
use crate::target_mappings::TARGET_INPUT_WARNING;
use crate::{json_pointer, IssueFix, ModelProfile, ValidationError};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

type Rows = BTreeMap<String, Vec<BTreeMap<String, Value>>>;

fn error(code: &str, path: String, message: String) -> ValidationError {
    ValidationError {
        row_path: None,
        code: code.into(),
        path,
        message,
        schema_path: None,
        keyword: None,
        setting: None,
        alternatives: Vec::new(),
        fix: None,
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

/// Cavity types that take a lining type; every other cavity type must not state one
/// (HEM Core 2.0.0a4 `BuildingElementPartyWall.validate_party_wall_lining_type`). The same
/// cavities let heat through the wall, so only they take its U-value (`name_missing_fabric`).
pub(crate) const LINED_PARTY_WALL_CAVITIES: [&str; 3] =
    ["filled_unsealed", "unfilled_sealed", "unfilled_unsealed"];

/// A party wall's lining type must be stated for a lined cavity type and absent otherwise.
/// Either mismatch is an error naming the wall; nothing is dropped.
pub(crate) fn check_party_wall_lining(model: &Value, errors: &mut Vec<ValidationError>) {
    for (zone, zone_value) in model["Zone"].as_object().into_iter().flatten() {
        for (name, element) in zone_value["BuildingElement"]
            .as_object()
            .into_iter()
            .flatten()
        {
            if element["type"] != "BuildingElementPartyWall" {
                continue;
            }
            let cavity = element["party_wall_cavity_type"]
                .as_str()
                .unwrap_or_default();
            let lining = element
                .get("party_wall_lining_type")
                .filter(|v| !v.is_null());
            let lined = LINED_PARTY_WALL_CAVITIES.contains(&cavity);
            let message = match (lined, lining) {
                (true, None) => format!("Party wall '{name}' has cavity type {cavity}, which needs a lining type. Choose the party wall lining type."),
                (false, Some(lining)) if cavity.is_empty() => format!("Party wall '{name}' has lining type {lining} but no cavity type. Choose the party wall cavity type."),
                (false, Some(lining)) => format!("Party wall '{name}' has lining type {lining}, but its cavity type {cavity} takes none (only {} do). Clear the lining type, or correct the cavity type.", LINED_PARTY_WALL_CAVITIES.join(", ")),
                _ => continue,
            };
            errors.push(error(
                "E_EPC_PARTY_WALL_LINING",
                json_pointer(&[
                    "Zone",
                    zone,
                    "BuildingElement",
                    name,
                    "party_wall_lining_type",
                ]),
                message,
            ));
        }
    }
}

/// A dwelling with an electricity smart meter states the meter's GUID: 16 hexadecimal
/// characters, or eight pairs of them separated by hyphens or colons (DESNZ-defined; the schema
/// takes any string). A malformed GUID is an error. method-note: epc-smart-meter-guid. With none,
/// the Orchestrator uses its default GUID (`hemie/models/dwelling.py`, `validate_electricity_smart_meter_guid`): a notice says so.
pub(crate) fn check_smart_meter_guid(
    model: &Value,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
) {
    match model["ElectricitySmartMeterGUID"].as_str() {
        None if model["HasElectricitySmartMeter"] == true => notices.push(notice(
            "/ElectricitySmartMeterGUID",
            "You did not enter a Smart meter GUID. HEM:EPC uses its default GUID, 00-00-00-00-00-00-00-00. If you have the GUID from the meter, enter it.".into(),
        )),
        Some(guid) if !smart_meter_guid_is_valid(guid) => errors.push(error(
            "E_EPC_SMART_METER_GUID",
            "/ElectricitySmartMeterGUID".into(),
            format!("Smart meter GUID '{guid}' must be 16 hexadecimal characters, or eight pairs separated by hyphens or colons. Correct the GUID in Global Settings."),
        )),
        _ => {}
    }
}

fn smart_meter_guid_is_valid(guid: &str) -> bool {
    let hex = |s: &str| s.chars().all(|c| c.is_ascii_hexdigit());
    if guid.len() == 16 {
        return hex(guid);
    }
    ['-', ':'].into_iter().any(|sep| {
        let pairs: Vec<&str> = guid.split(sep).collect();
        pairs.len() == 8 && pairs.iter().all(|p| p.len() == 2 && hex(p))
    })
}

/// DESNZ-defined colour to solar absorption map (also the FHS wrapper's
/// `COLOUR_TO_SOLAR_ABSORPTION_MAP`).
pub(crate) fn solar_absorption_coeff(colour: &str) -> Option<f64> {
    match colour {
        "Light" => Some(0.3),
        "Intermediate" => Some(0.6),
        "Dark" => Some(0.9),
        _ => None,
    }
}

/// The appliance presence fields, the Metadata row that states each, and the Appliances keys
/// that show one is drawn. Presence is a required assessor input (DESNZ-defined): a missing
/// row is an error, never "absent".
pub(crate) const APPLIANCE_PRESENCE: [(&str, &str, &[&str]); 3] = [
    ("has_dryer", "Appliances_has_dryer", &["Clothes_drying"]),
    (
        "has_dishwasher",
        "Appliances_has_dishwasher",
        &["Dishwasher"],
    ),
    (
        "has_separate_fridge_or_freezer",
        "Appliances_has_separate_fridge_or_freezer",
        &["Fridge", "Freezer"],
    ),
];

/// Appliance presence comes from Metadata rows, checked against drawn Appliances rows; `Oven` and `Hobs` take the row's `EnergySupply`, which EPC
/// requires (DESNZ-defined): a missing one is an error, never a template value.
/// `presence` holds, per `APPLIANCE_PRESENCE` row, whether its Metadata row is present and the
/// value the shared CSV boolean parser read (None for a value it already reported).
pub(crate) fn map_appliances(
    model: &mut Value,
    csv: &Rows,
    presence: [(bool, Option<bool>); 3],
    errors: &mut Vec<ValidationError>,
) {
    let rows: Vec<&BTreeMap<String, Value>> = csv.get("Appliances").into_iter().flatten().collect();
    fn key_of<'r>(row: &&'r BTreeMap<String, Value>) -> Option<&'r str> {
        row.get("appliancekey").and_then(Value::as_str)
    }
    let has = |keys: &[&str]| {
        rows.iter()
            .any(|row| key_of(row).is_some_and(|k| keys.contains(&k)))
    };
    let mut appliances = Map::new();
    for ((field, row, keys), (present, value)) in APPLIANCE_PRESENCE.into_iter().zip(presence) {
        let drawn = has(keys);
        let label = match crate::metadata_labels::label(row) {
            Ok(label) => label,
            Err(e) => {
                errors.push(error(&e.code, format!("/Appliances/{field}"), e.message));
                continue;
            }
        };
        if !present {
            errors.push(error(
                "E_EPC_APPLIANCE_PRESENCE",
                format!("/Appliances/{field}"),
                format!("Choose Yes or No for '{label}'."),
            ));
            continue;
        }
        match value {
            None => {}
            Some(false) if drawn => errors.push(error(
                "E_EPC_APPLIANCE_PRESENCE",
                format!("/Appliances/{field}"),
                format!("{label} is No in Global Settings > Rooms and services, but the plan has a {} appliance. Correct the setting or the plan.", crate::metadata_labels::value_words(&keys.join(" or ")).to_lowercase()),
            )),
            Some(present) => {
                appliances.insert(field.into(), json!(present));
            }
        }
    }
    for key in ["Oven", "Hobs"] {
        let authored = rows
            .iter()
            .filter(|row| key_of(row) == Some(key))
            .find_map(|row| row.get("extra_json")?.get("EnergySupply")?.as_str());
        match authored {
            Some(supply) => {
                appliances.insert(key.into(), json!({ "EnergySupply": supply }));
            }
            None => {
                // A drawn oven or hob with no supply is asked for its supply by name (the panel
                // shows it on that row); none drawn is asked for as the editor's To add row is.
                let drawn = rows
                    .iter()
                    .filter(|row| key_of(row) == Some(key))
                    .find_map(|row| row.get("Name")?.as_str());
                let message = match drawn {
                    Some(name) => format!("Choose the energy supply for '{name}'."),
                    // The key is HEM's ("Hobs"); the appliance is one hob.
                    None => format!(
                        "Add the {} and choose its energy supply.",
                        if key == "Hobs" { "hob" } else { "oven" }
                    ),
                };
                errors.push(error(
                    "E_EPC_COOKING_SUPPLY",
                    format!("/Appliances/{key}"),
                    message,
                ));
            }
        }
    }
    model["Appliances"] = Value::Object(appliances);
}

/// `mounting_type` and `panel_count` are read only by an existing building's PV form.
const PV_PANEL_KEYS: [&str; 10] = [
    "mounting_type",
    "panel_count",
    "peak_power",
    "ventilation_strategy",
    "pitch",
    "orientation360",
    "base_height",
    "height",
    "width",
    "shading",
];

/// A shower that states its WWHRS configuration and names no WWHRS system is served by an
/// instantaneous WWHRS for that configuration, `WWHRS <letter>`, added here on its cold water
/// source: the editor states only the configuration (A, B or C). One WWHRS per configuration,
/// so its product follows it (`epc_products`).
pub(crate) fn map_shower_wwhrs(model: &mut Value) {
    let mut added: Vec<(String, Value)> = Vec::new();
    for shower in model
        .get_mut("HotWaterDemand")
        .and_then(|demand| demand.get_mut("Shower"))
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
        .filter_map(|(_, shower)| shower.as_object_mut())
    {
        let Some(letter) = shower
            .get("WWHRS_configuration")
            .and_then(Value::as_str)
            .filter(|_| !shower.contains_key("WWHRS"))
            .map(str::to_string)
        else {
            continue;
        };
        let name = format!("WWHRS {letter}");
        shower.insert("WWHRS".into(), json!(name));
        if !added.iter().any(|(n, _)| *n == name) {
            let cold = shower
                .get("ColdWaterSource")
                .cloned()
                .unwrap_or(Value::Null);
            added.push((name, cold));
        }
    }
    if added.is_empty() {
        return;
    }
    let systems = model
        .as_object_mut()
        .expect("model")
        .entry("WWHRS")
        .or_insert_with(|| json!({}));
    if let Some(systems) = systems.as_object_mut() {
        for (name, cold) in added {
            systems
                .entry(name)
                .or_insert_with(|| json!({"type": "WWHRS_Instantaneous", "ColdWaterSource": cold}));
        }
    }
}

/// Shared PV: the dwelling's share of an array's output, a percentage (DESNZ-defined: shared PV is
/// apportioned by floor area; the assessor states the share). The whole array is entered.
const DWELLING_SHARE: &str = "dwelling_share";

/// The dwelling's share of a shared array: its peak power, stated or (by the drawn width and
/// height, with no panel count) the default for its area, times the share. An array
/// sized by its panel count needs its peak power stated.
fn share_peak_power(
    panel: &mut Map<String, Value>,
    share: f64,
    name: &str,
    errors: &mut Vec<ValidationError>,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    let whole = match panel.get("peak_power").and_then(Value::as_f64) {
        Some(peak) => Some(peak),
        None if !panel.contains_key("panel_count") => area_peak_power(panel, name, derived),
        None => None,
    };
    match whole {
        Some(whole) => {
            let peak = round4(whole * share / 100.0);
            panel.insert("peak_power".into(), json!(peak));
        }
        None => errors.push(error(
            "E_EPC_PV_SHARE",
            json_pointer(&["OnSiteGeneration", name, "peak_power"]),
            format!("PV '{name}' is shared, and this dwelling takes {share}% of its peak power. Enter the peak power of the whole array."),
        )),
    }
}

/// The On-Site Generation field naming the PV row whose inverter this row's array shares
/// (`model_file_words.json`, which the editor writes).
fn shared_inverter_key() -> &'static str {
    &crate::shared_tables::MODEL_FILE.keys.shared_inverter
}
/// A PV system's own inverter fields, which an array on another row's inverter cannot state.
const INVERTER_KEYS: [&str; 4] = [
    "inverter_type",
    "inverter_is_inside",
    "inverter_peak_power_ac",
    "inverter_peak_power_dc",
];

/// One On-Site Generation row is one PV array. A row is its own PV system, or with
/// `inverter_shared_with` one more array of the named row's system: several faces on one
/// inverter. Its panels join that system's, in row order, and it states no inverter of its own.
pub(crate) fn map_pv_panels(
    model: &mut Value,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    let existing = model["IsExistingBuilding"] == true;
    let Some(systems) = model
        .get_mut("OnSiteGeneration")
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    for (name, system) in systems
        .iter_mut()
        .filter_map(|(name, system)| Some((name, system.as_object_mut()?)))
    {
        if system.get("type").and_then(Value::as_str) != Some("PhotovoltaicSystem")
            || system.contains_key("panels")
        {
            continue;
        }
        let mut panel: Map<String, Value> = PV_PANEL_KEYS
            .iter()
            .filter_map(|key| Some((key.to_string(), system.remove(*key)?)))
            .collect();
        if let Some(stated) = system.remove(DWELLING_SHARE) {
            match stated.as_f64().filter(|share| *share > 0.0 && *share <= 100.0) {
                Some(share) => share_peak_power(&mut panel, share, name, errors, derived),
                None => errors.push(error(
                    "E_EPC_PV_SHARE",
                    json_pointer(&["OnSiteGeneration", name, DWELLING_SHARE]),
                    format!("PV '{name}': its share for this dwelling ({stated}) is not a percentage above 0, at most 100. Enter a percentage, or leave the share blank for the whole array."),
                )),
            }
        }
        // A new build's blank peak power: the default for the drawn array's area.
        if !existing && panel.get("peak_power").is_none_or(Value::is_null) {
            if let Some(peak) = area_peak_power(&panel, name, derived) {
                panel.insert("peak_power".into(), json!(round4(peak)));
            }
        }
        system.insert("panels".into(), json!([panel]));
    }
    let sharing: Vec<(String, String)> = systems
        .iter()
        .filter_map(|(name, system)| {
            Some((
                name.clone(),
                system.get(shared_inverter_key())?.as_str()?.to_string(),
            ))
        })
        .collect();
    let mut on_shared: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (name, with) in sharing {
        let path = json_pointer(&["OnSiteGeneration", &name, shared_inverter_key()]);
        let host_ok = systems.get(&with).is_some_and(|host| {
            host["type"] == "PhotovoltaicSystem" && host.get(shared_inverter_key()).is_none()
        });
        if with == name || !host_ok {
            // The editor offers the model's only PV array with its own inverter.
            errors.push(ValidationError { fix: Some(IssueFix::Link), ..error("E_EPC_PV_INVERTER", path, format!("PV '{name}' shares the inverter of '{with}', which is not a PV array with its own inverter. Choose a PV array that has one.")) });
            continue;
        }
        let mut array = systems.remove(&name).expect("listed");
        if let Some(stated) = INVERTER_KEYS.iter().find(|key| array.get(**key).is_some()) {
            errors.push(error("E_EPC_PV_INVERTER", path, format!("PV '{name}' shares the inverter of '{with}', so it cannot state its own {}. Remove the {0}, or give the array its own inverter.", crate::metadata_labels::field_words(stated))));
            systems.insert(name, array);
            continue;
        }
        let panels = array
            .get_mut("panels")
            .and_then(Value::as_array_mut)
            .map(std::mem::take)
            .unwrap_or_default();
        if let Some(host) = systems
            .get_mut(&with)
            .and_then(|h| h.get_mut("panels").and_then(Value::as_array_mut))
        {
            host.extend(panels);
        }
        on_shared.entry(with).or_default().push(name);
    }
    // A new build's blank PV inputs take their DESNZ-defined defaults.
    if !existing {
        for (name, system) in systems
            .iter_mut()
            .filter_map(|(name, system)| Some((name, system.as_object_mut()?)))
        {
            if system.get("type").and_then(Value::as_str) == Some("PhotovoltaicSystem") {
                new_build_inverter_defaults(system, name, derived);
            }
        }
    }
    // A shared inverter's stated DC rating below its arrays' peak power limits their output.
    for (host, arrays) in on_shared {
        let system = &systems[&host];
        let total: Option<f64> = system["panels"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|panel| panel["peak_power"].as_f64())
            .sum();
        if let (Some(total), Some(dc)) = (total, system["inverter_peak_power_dc"].as_f64()) {
            if total > dc {
                notices.push(notice(
                    &json_pointer(&["OnSiteGeneration", &host, "inverter_peak_power_dc"]),
                    format!("PV '{host}' and the arrays on its inverter ({}) have {} kWp, more than the inverter's DC peak power of {dc} kW, so the inverter limits their output. Check the inverter's rating.", arrays.join(", "), (total * 1e3).round() / 1e3),
                ));
            }
        }
    }
}

/// A target other than HEM:EPC takes neither a shared inverter nor a dwelling's share of a PV
/// array: they are dropped and change nothing there.
pub(crate) fn drop_epc_pv_inputs(model: &mut Value) {
    for system in model
        .get_mut("OnSiteGeneration")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
        .filter_map(|(_, system)| system.as_object_mut())
    {
        system.remove(shared_inverter_key());
        system.remove(DWELLING_SHARE);
    }
}

/// The ratio of an inverter's AC peak power to its arrays' peak power, and of its DC to its AC
/// peak power (DESNZ-defined).
const INVERTER_AC_RATIO: f64 = 0.8;
const INVERTER_DC_RATIO: f64 = 1.3;

fn round4(v: f64) -> f64 {
    (v * 1e4).round() / 1e4
}

/// The peak power of a row's array from its drawn width and height (HEMIE's peak power per m², `engine_facts` `pv_peak_power_per_area`),
/// reported as the row's peak power default (the whole array's, as the row states it).
fn area_peak_power(
    panel: &Map<String, Value>,
    name: &str,
    derived: &mut Vec<crate::DerivedDefault>,
) -> Option<f64> {
    let peak = crate::engine_facts::defaults().pv_peak_power_per_area
        * panel.get("width")?.as_f64()?
        * panel.get("height")?.as_f64()?;
    derived.push(crate::DerivedDefault {
        from: None,
        stated: false,
        path: json_pointer(&["OnSiteGeneration", name]),
        field: "peak_power".into(),
        value: json!(round4(peak)),
    });
    Some(peak)
}

/// A new build's PV inverter: each blank input with a DESNZ-defined default takes it, reported on
/// the row that states the inverter. A string inverter, inside; its AC peak power from all its
/// arrays' peak power (a shared array's is the dwelling's share) and its DC peak power from that.
/// A stated value always wins.
fn new_build_inverter_defaults(
    system: &mut Map<String, Value>,
    name: &str,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    let total: Option<f64> = system
        .get("panels")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|panel| panel.get("peak_power").and_then(Value::as_f64))
        .sum();
    let ac = total.map(|total| json!(round4(INVERTER_AC_RATIO * total)));
    let defaults = [
        ("inverter_type", Some(json!("string_inverter"))),
        ("inverter_is_inside", Some(json!(true))),
        ("inverter_peak_power_ac", ac),
    ];
    for (field, value) in defaults {
        apply_inverter_default(system, name, field, value, derived);
    }
    let dc = system
        .get("inverter_peak_power_ac")
        .and_then(Value::as_f64)
        .map(|ac| json!(round4(INVERTER_DC_RATIO * ac)));
    apply_inverter_default(system, name, "inverter_peak_power_dc", dc, derived);
}

/// A blank (absent or null) inverter input takes its default, reported on the row.
fn apply_inverter_default(
    system: &mut Map<String, Value>,
    name: &str,
    field: &str,
    value: Option<Value>,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    let Some(value) = value.filter(|_| system.get(field).is_none_or(Value::is_null)) else {
        return;
    };
    system.insert(field.into(), value.clone());
    derived.push(crate::DerivedDefault {
        from: None,
        stated: false,
        path: json_pointer(&["OnSiteGeneration", name]),
        field: field.into(),
        value,
    });
}

/// A ventilation system's inputs with no default. The supply-air controls the template fills each
/// take the only value HEM:EPC accepts (outdoor air flow, no temperature control): no choice, so
/// no notice.
pub(crate) fn check_ventilation_inputs(
    model: &mut Value,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
) {
    let Some(systems) = model
        .pointer_mut("/InfiltrationVentilation/MechanicalVentilation")
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    let fan = &crate::shared_tables::HEMIE.decentralised_fan;
    for (name, system) in systems {
        let decentralised =
            system.get("vent_type").and_then(Value::as_str) == Some(fan.vent_type.as_str());
        for field in &fan.fields {
            let path = json_pointer(&[
                "InfiltrationVentilation",
                "MechanicalVentilation",
                name,
                field,
            ]);
            if !decentralised {
                // Kept from an earlier ventilation type: the Orchestrator would look a central
                // unit up as a decentralised fan.
                if system
                    .as_object_mut()
                    .and_then(|s| s.remove(field))
                    .is_some()
                {
                    notices.push(SchemaOmission {
                        code: "TARGET_FIELD_OMITTED".into(),
                        ..notice(
                            &path,
                            format!("Only a decentralised fan takes the {field}."),
                        )
                    });
                }
            } else if system.get(field).is_none_or(Value::is_null) {
                let (code, choices) = match field.as_str() {
                    "configuration" => (
                        "E_EPC_FAN_CONFIGURATION",
                        "in-room fan, in-duct fan or through-wall",
                    ),
                    _ => ("E_EPC_FAN_LOCATION", "kitchen, other wet rooms or other"),
                };
                errors.push(error(
                    code,
                    path,
                    format!("Ventilation system '{name}' has no {field}, and there is no default. Choose its {field}: {choices}."),
                ));
            }
        }
        // A continuous system's installation type is a required assessor input (no default).
        let continuous = !matches!(
            system.get("vent_type").and_then(Value::as_str),
            Some("Intermittent MEV" | "Positive input ventilation")
        );
        if continuous
            && !system
                .as_object()
                .is_some_and(|s| s.contains_key("installation_type"))
        {
            errors.push(error(
                "E_EPC_VENTILATION_INSTALLATION",
                json_pointer(&["InfiltrationVentilation", "MechanicalVentilation", name, "installation_type"]),
                format!("Ventilation system '{name}' has no installation type, and there is no default. Choose its installation type: installation scheme or no installation scheme."),
            ));
        }
        // An MVHR's location (inside or outside the envelope) is an assessor input with no
        // default (DESNZ-defined).
        if system.get("vent_type").and_then(Value::as_str) == Some("MVHR")
            && system.get("mvhr_location").is_none_or(Value::is_null)
        {
            errors.push(error(
                "E_EPC_VENTILATION_MVHR_LOCATION",
                json_pointer(&["InfiltrationVentilation", "MechanicalVentilation", name, "mvhr_location"]),
                format!("MVHR '{name}' has no MVHR location, and there is no default. Choose its MVHR location: inside or outside the insulated envelope."),
            ));
        }
        // A stopped intermittent extract fan leaks; its back-draught protection and diameter
        // are assessor inputs with no default (DESNZ-defined).
        let intermittent =
            system.get("vent_type").and_then(Value::as_str) == Some("Intermittent MEV");
        if intermittent
            && system
                .get("leakage_when_stopped")
                .is_none_or(Value::is_null)
        {
            errors.push(error(
                "E_EPC_FAN_LEAKAGE",
                json_pointer(&["InfiltrationVentilation", "MechanicalVentilation", name, "leakage_when_stopped"]),
                format!("Intermittent extract fan '{name}' has no back draught protection or diameter, and there is no default. Choose its back draught protection (internal damper, external terminal or none) and its diameter (100 mm or 150 mm)."),
            ));
        }
    }
}

/// An MVHR's drawn ducts as the full input's ductwork descriptor (an object, not the FHS list).
/// Each descriptor field the drawing gives one value for is mapped from it; a field the system
/// states in its own `ductwork` object keeps that value; every other field takes the
/// DESNZ-defined default, and the notice names it.
/// method-note: epc-mvhr-duct-band
pub(crate) fn mvhr_ductwork(
    name: &str,
    stated: Option<&Map<String, Value>>,
    ducts: &[Value],
    location: Option<&str>,
) -> (Value, Vec<SchemaOmission>) {
    let path = json_pointer(&[
        "InfiltrationVentilation",
        "MechanicalVentilation",
        name,
        "ductwork",
    ]);
    let mut out = stated.cloned().unwrap_or_default();
    if ducts.is_empty() {
        let notice = notice(&path, format!("The MVHR '{name}' has no drawn ducts, so its ductwork uses the defaults. Draw its ducts to change the defaults."));
        return (Value::Object(out), vec![notice]);
    }
    let size_stated = out.contains_key("ductwork_size");
    // HEM counts only the intake and exhaust ducts of an MVHR inside the envelope, and only the
    // supply and extract ducts of one outside it; the full input states only those lengths.
    let counted: &[&str] = match location {
        Some("inside") => &["intake", "exhaust"],
        Some("outside") => &["supply", "extract"],
        _ => &["intake", "exhaust", "supply", "extract"],
    };
    let ducts: Vec<&Value> = ducts
        .iter()
        .filter(|d| {
            d["duct_type"]
                .as_str()
                .is_some_and(|t| counted.contains(&t))
        })
        .collect();
    let mut set = |field: &str,
                   value: Option<Value>,
                   missing: &mut Vec<&'static str>,
                   label: &'static str| {
        if out.contains_key(field) {
            return;
        }
        match value {
            Some(value) => {
                out.insert(field.into(), value);
            }
            None => missing.push(label),
        }
    };
    let one = |values: Vec<Option<Value>>| -> Option<Value> {
        let first = values.first()?.clone()?;
        values
            .iter()
            .all(|v| v.as_ref() == Some(&first))
            .then_some(first)
    };
    let mut missing = Vec::new();
    for duct_type in counted {
        // A duct with a blank length makes the sum unknown: the default, named below.
        let lengths: Option<Vec<f64>> = ducts
            .iter()
            .filter(|d| d["duct_type"] == *duct_type)
            .map(|d| d["length"].as_f64())
            .collect();
        let label = match *duct_type {
            "intake" => "intake duct length",
            "exhaust" => "exhaust duct length",
            "supply" => "supply duct length",
            _ => "extract duct length",
        };
        let length = lengths
            .filter(|l| !l.is_empty())
            .map(|l| json!(l.iter().sum::<f64>()));
        set(&format!("{duct_type}_length"), length, &mut missing, label);
    }
    let shape = one(ducts
        .iter()
        .map(|d| d.get("cross_section_shape").cloned())
        .collect());
    // DESNZ-defined: the size bands, a rectangular duct's perimeter or a circular duct's
    // external diameter in mm, as a representative size.
    // Ours: each drawn duct takes its nearest band (the larger one at a tie), and the ductwork
    // the band with the greatest length (the larger one at a tie).
    let mut band_lengths = [0.0; 3];
    let mut banded = false;
    let mut measured: Vec<String> = Vec::new();
    for d in &ducts {
        let (field, sizes, what) = match d["cross_section_shape"].as_str() {
            Some("rectangular") => ("duct_perimeter_mm", [328.0, 528.0, 620.0], "perimeter"),
            Some("circular") => ("external_diameter_mm", [100.0, 125.0, 150.0], "diameter"),
            _ => continue,
        };
        let Some(mm) = d[field].as_f64() else {
            continue;
        };
        let size = format!("{mm} mm {what}");
        if !measured.contains(&size) {
            measured.push(size);
        }
        let distance = |i: usize| (sizes[i] - mm).abs();
        let band = (0..3)
            .rev()
            .min_by(|a, b| distance(*a).total_cmp(&distance(*b)));
        band_lengths[band.unwrap_or(2)] += d["length"].as_f64().unwrap_or(0.0);
        banded = true;
    }
    let size = banded.then(|| {
        let band = (0..3)
            .max_by(|a, b| band_lengths[*a].total_cmp(&band_lengths[*b]))
            .unwrap_or(2);
        json!(["small", "medium", "large"][band])
    });
    // A blank thickness says nothing about the insulation: the default, named below.
    let insulated = one(ducts
        .iter()
        .map(|d| {
            d["insulation_thickness_mm"]
                .as_f64()
                .map(|t| json!(t > 0.0))
        })
        .collect());
    set(
        "cross_section_shape",
        shape,
        &mut missing,
        "cross-section shape",
    );
    let mut notices = Vec::new();
    if let (false, Some(band)) = (size_stated, size.as_ref().and_then(Value::as_str)) {
        notices.push(notice(&path, format!("The MVHR '{name}' ductwork takes the {band} size band, the band nearest its drawn duct sizes ({}); where they fall in more than one band, the band with the most duct length. Draw the ducts at a band size to change the band.", measured.join(", "))));
    }
    set("ductwork_size", size, &mut missing, "size");
    set("insulation_present", insulated, &mut missing, "insulation");
    let field = |key: &str| one(ducts.iter().map(|d| d.get(key).cloned()).collect());
    set(
        "insulation_thermal_conductivity",
        field("insulation_thermal_conductivity"),
        &mut missing,
        "insulation thermal conductivity",
    );
    set(
        "reflective",
        field("reflective"),
        &mut missing,
        "reflective surface",
    );
    if !missing.is_empty() {
        notices.push(notice(&path, format!("The MVHR '{name}' ductwork uses the default {}: the drawn ducts do not give one value for each. Draw the missing ducts, fill in blank values, or give the drawn ducts one value, to change the defaults.", missing.join(", "))));
    }
    (Value::Object(out), notices)
}

/// The full input's MVHR product states no `vent_type` (the product gives it), and only that
/// field tells it from a product without heat recovery. Dropped once product slots and the
/// existing-building conversion have read it, before the projection would list it as left out.
pub(crate) fn drop_mvhr_vent_type(model: &mut Value) {
    for system in model
        .pointer_mut("/InfiltrationVentilation/MechanicalVentilation")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
        .filter_map(|(_, s)| s.as_object_mut())
        .filter(|s| s.get("vent_type") == Some(&json!("MVHR")))
    {
        system.remove("vent_type");
    }
}

/// HEM:EPC fails a cylinder whose heaters share a heater position (it fires them in position
/// order), and a smart hot water tank whose heaters do not all share one (hem_core 2.0.0a4
/// `project.py`: "For SmartHotWaterTank, heater position must be the same for all heat sources").
/// A heater with no position takes its default (`apply_input_defaults`, which lists it: HEMIE's
/// for an existing building, the converter's for a new build) or has been asked for already.
/// Each clash is one error naming every heater in it: the heaters sharing a position in a
/// cylinder, or all of a smart tank's heaters when they are apart. A tank control whose thermostat sits below its heater is an error too.
fn check_heater_positions(
    model: &Value,
    defaulted: &[(String, f64)],
    errors: &mut Vec<ValidationError>,
) {
    // HEM:EPC refuses a pre-heated water source (`unsupported.rs`): that is its one message.
    let section = "HotWaterSource";
    for (source_name, source) in model[section].as_object().into_iter().flatten() {
        let smart = source["type"] == "SmartHotWaterTank";
        if !smart && source["type"] != "StorageTank" {
            continue;
        }
        // (key, position, how errors name it, whether the position is the default)
        let placed: Vec<(&str, f64, &str, bool)> = source["HeatSource"]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(name, heater)| {
                let heater = heater.as_object()?;
                let path = json_pointer(&[section, source_name, "HeatSource", name]);
                let default = defaulted
                    .iter()
                    .find(|(at, _)| *at == path)
                    .map(|(_, p)| *p);
                let position = heater
                    .get("heater_position")
                    .and_then(Value::as_f64)
                    .or(default)?;
                Some((
                    name.as_str(),
                    position,
                    heater_words(heater),
                    default.is_some(),
                ))
            })
            .collect();
        // One message per fault (DESIGN_PRINCIPLES 6): a smart tank's heaters at more than one
        // position, or a cylinder's heaters sharing one. It sits on the first defaulted heater
        // of the clash, whose field the assessor fills, else on the first.
        let mark = |d: bool| if d { " (the default)" } else { "" };
        let on = |group: &[&(&str, f64, &str, bool)]| {
            let (name, ..) = group.iter().find(|h| h.3).unwrap_or(&group[0]);
            json_pointer(&[section, source_name, "HeatSource", name, "heater_position"])
        };
        let all: Vec<_> = placed.iter().collect();
        if smart && all.iter().any(|(_, p, ..)| *p != all[0].1) {
            let at = and_list(
                &all.iter()
                    .map(|(_, p, k, d)| format!("its {k} at {p}{}", mark(*d)))
                    .collect::<Vec<_>>(),
            );
            errors.push(error("E_EPC_HEATER_POSITION", on(&all), format!("Smart hot water tank '{source_name}': its heaters sit at different heater positions: {at}. HEM:EPC needs every heater in a smart hot water tank at the same height. Enter the same heater position for each heater.")));
        } else if !smart {
            let mut seen: Vec<f64> = Vec::new();
            for (_, position, ..) in &placed {
                if seen.contains(position) {
                    continue;
                }
                seen.push(*position);
                let group: Vec<_> = placed.iter().filter(|(_, p, ..)| p == position).collect();
                if group.len() < 2 {
                    continue;
                }
                // The clash says when any of them is the default.
                let default = if group.iter().any(|h| h.3) {
                    ", the default for a heater with none"
                } else {
                    ""
                };
                let heaters = and_list(
                    &group
                        .iter()
                        .map(|(_, _, k, _)| format!("its {k}"))
                        .collect::<Vec<_>>(),
                );
                let both = if group.len() == 2 { "both" } else { "all" };
                errors.push(error("E_EPC_HEATER_POSITION", on(&group), format!("Cylinder '{source_name}': {heaters} {both} sit at heater position {position}{default}. HEM:EPC needs each heater at its own height in the cylinder. Enter a different heater position for one of the heaters.")));
            }
        }
        // HEM fails a tank control whose thermostat sits below its heater.
        for control in source["tank_controls"].as_array().into_iter().flatten() {
            let (Some(key), Some(thermostat)) = (
                control["heat_source"].as_str(),
                control["thermostat_position"].as_f64(),
            ) else {
                continue;
            };
            let Some((_, position, kind, defaulted)) =
                placed.iter().find(|(name, ..)| *name == key)
            else {
                continue;
            };
            if thermostat < *position {
                errors.push(error(
                    "E_EPC_TANK_THERMOSTAT",
                    json_pointer(&[section, source_name, "HeatSource", key, "thermostat_position"]),
                    format!(
                        "Cylinder '{source_name}': its {kind}'s thermostat position {thermostat} is below its heater position {position}{}. HEM:EPC needs the thermostat at or above its heater. Raise the thermostat position, or lower the heater position.",
                        if *defaulted { ", the default for a heater with none" } else { "" }
                    ),
                ));
            }
        }
    }
}

/// A model value in the words a message uses ("OutsideAir" is "outside air").
fn model_value_words(value: &str) -> String {
    match value {
        "HeatPump" => "heat pump".into(),
        "HIU" => "heat interface unit".into(),
        "ExhaustAirMEV" => "exhaust air (MEV)".into(),
        "ExhaustAirMVHR" => "exhaust air (MVHR)".into(),
        "ExhaustAirMixed" => "mixed exhaust air".into(),
        "WaterGround" => "ground water".into(),
        "WaterSurface" => "surface water".into(),
        "Ground" => "the ground".into(),
        "HeatNetwork" => "a heat network".into(),
        "Glycol25" => "glycol (25%)".into(),
        // Split at each lower-to-upper change; an acronym ("MVHR") keeps its capitals.
        other => {
            let mut words: Vec<String> = vec![String::new()];
            let mut previous_lower = false;
            for c in other.chars() {
                if c.is_ascii_uppercase() && previous_lower {
                    words.push(String::new());
                }
                previous_lower = c.is_ascii_lowercase();
                words.last_mut().expect("one word").push(c);
            }
            words
                .iter()
                .map(|w| {
                    if w.chars().all(|c| c.is_ascii_uppercase()) {
                        w.clone()
                    } else {
                        w.to_lowercase()
                    }
                })
                .collect::<Vec<_>>()
                .join(" ")
        }
    }
}

/// Marks a heat source's key in a message (`heat_source_ref`).
pub(crate) const KEY_MARK: char = '\u{2}';

/// Another system's heat source in a message, by its key: `name_message` puts in its element's name. The mark tells the
/// key from a name, because a heat source renamed after it was added leaves its first name as its key, and a second
/// heat source may then have that name.
pub(crate) fn heat_source_ref(key: &str) -> String {
    format!("'{KEY_MARK}{key}'")
}

/// A heat source as a message names it: "a heat pump that takes heat from outside air and heats water".
pub(crate) fn heat_source_words(kind: &str, source: Option<&str>, sink: Option<&str>) -> String {
    let what = if kind == "none" {
        "a heat source with no type".to_string()
    } else {
        format!("a {}", model_value_words(kind))
    };
    let mut does = Vec::new();
    match source {
        Some("none") => does.push("does not say where it takes heat from".to_string()),
        Some(source) => does.push(format!("takes heat from {}", model_value_words(source))),
        None => {}
    }
    match sink {
        Some("none") => does.push("does not say what it heats".to_string()),
        Some(sink) => does.push(format!("heats {}", model_value_words(sink))),
        None => {}
    }
    if does.is_empty() {
        what
    } else {
        format!("{what} that {}", does.join(" and "))
    }
}

/// A system section at the start of a sentence.
fn system_section_words(section: &str) -> String {
    let words = crate::metadata_labels::section_words(section);
    words[..1].to_uppercase() + &words[1..]
}

fn system_kind_words(kind: &str) -> String {
    match kind {
        "HeatPumpAirCooling" => "air cooling".into(),
        "HeatPumpFanCoilCooling" => "fan coil cooling".into(),
        other => model_value_words(other),
    }
}

/// A cylinder heater as its errors name it.
fn heater_words(heater: &Map<String, Value>) -> &'static str {
    match heater.get("type").and_then(Value::as_str) {
        Some("HeatSourceWet") => "coil",
        Some("ImmersionHeater") => "immersion heater",
        Some("HeatPump_HWOnly") => "hot-water-only heat pump",
        Some("SolarThermalSystem") => "solar thermal",
        _ => "heater",
    }
}

/// A cylinder heater's unstated thermostat position (a fraction of the cylinder's height): an
/// immersion heater's, and any other heater's but a solar one (a coil's), or the heater's own
/// stated position when that is higher.
/// method-note: epc-tank-thermostat
const IMMERSION_THERMOSTAT_POSITION: f64 = 0.33;
const COIL_THERMOSTAT_POSITION: f64 = 0.5;

/// Thermostat positions move into `tank_controls`, and each heater but a solar one (it keeps its
/// own thermostat on the heater, as HEM controls it) needs one, or the run fails. A tank
/// control names a heater by its key, else a coil by its heat source; one that names none of them
/// is the heater of a cylinder with one such heater (a notice says so when it names another), and
/// an error in a cylinder with two or more. One thermostat per
/// heater (HEM would OR two): a heater that states its own position keeps it, and a tank control
/// naming that heater is left out with a notice, as is a second control for a heater with no
/// position of its own; a control with no position is an error. The editor's open fix copies these rules
/// (`tankControlsOnHeaters`, geometry-editor `parseCsvToGeometry.ts`). A wet coil's unstated
/// flow and heat transfer rates take defaults (`apply_desnz_defaults`).
pub(crate) fn map_cylinder_coils(
    model: &mut Value,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    let Some(sources) = model
        .get_mut("HotWaterSource")
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    for (source_name, source) in sources.iter_mut() {
        let Some(source) = source.as_object_mut() else {
            continue;
        };
        if source.get("type").and_then(Value::as_str) != Some("StorageTank") {
            continue;
        }
        let stated_controls = match source.remove("tank_controls") {
            Some(Value::Array(controls)) => controls,
            Some(other) => vec![other],
            None => Vec::new(),
        };
        // (key, the coil's heat source name, its default thermostat position, its own position)
        let mut heaters: Vec<(String, Option<String>, f64, Option<Value>)> = Vec::new();
        // Each heater as the cylinder's "Heated by" list shows it (`DhwStorageHeatSourcePicker`).
        let mut heater_words: BTreeMap<String, String> = BTreeMap::new();
        let mut solar: Vec<String> = Vec::new();
        if let Some(heat_sources) = source.get_mut("HeatSource").and_then(Value::as_object_mut) {
            for (name, heat_source) in heat_sources.iter_mut() {
                let Some(heat_source) = heat_source.as_object_mut() else {
                    continue;
                };
                // A solar heater keeps its own thermostat: HEM never puts it on a tank control.
                if heat_source.get("type").and_then(Value::as_str) == Some("SolarThermalSystem") {
                    solar.push(name.clone());
                    continue;
                }
                let default =
                    if heat_source.get("type").and_then(Value::as_str) == Some("ImmersionHeater") {
                        IMMERSION_THERMOSTAT_POSITION
                    } else {
                        COIL_THERMOSTAT_POSITION
                    };
                // HEM fails a thermostat below its heater, and reads a tank control with no
                // thermostat at the heater: a heater stated above the default takes its own height.
                heater_words.insert(
                    name.clone(),
                    match heat_source.get("type").and_then(Value::as_str) {
                        Some("ImmersionHeater") => "the immersion heater".to_string(),
                        Some("HeatPump_HWOnly") => "the hot-water-only heat pump".to_string(),
                        Some("HeatSourceWet") => {
                            match heat_source
                                .get("name")
                                .and_then(Value::as_str)
                                .filter(|n| !n.trim().is_empty())
                            {
                                Some(source) => {
                                    format!("the coil from {}", heat_source_ref(source))
                                }
                                None => "the coil".to_string(),
                            }
                        }
                        _ => format!("the heater '{name}'"),
                    },
                );
                let default = heat_source
                    .get("heater_position")
                    .and_then(Value::as_f64)
                    .map_or(default, |at| default.max(at));
                heaters.push((
                    name.clone(),
                    heat_source
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    default,
                    heat_source.remove("thermostat_position"),
                ));
            }
        }
        let mut controls = Vec::new();
        let mut controlled = Vec::new();
        for (index, mut control) in stated_controls.into_iter().enumerate() {
            let Some(fields) = control.as_object_mut() else {
                controls.push(control);
                continue;
            };
            let named = fields
                .get("heat_source")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_string();
            // A control names a heater by its key, else a coil by its heat source. One that names
            // none of them is the cylinder's one heater, the one candidate, with a notice when it
            // names another; with two or more heaters it is an error below. A solar heater keeps
            // its own thermostat. The editor's open fix (`tankControlsOnHeaters`) reads it the same
            // way; `tank_control_cases.json` holds both to one table.
            let by_name = heaters
                .iter()
                .find(|(key, _, _, _)| *key == named)
                .or_else(|| {
                    heaters
                        .iter()
                        .find(|(_, coil, _, _)| coil.as_deref() == Some(&named))
                });
            let found = match (by_name, heaters.as_slice()) {
                (Some(heater), _) => Some(heater),
                (None, [only]) if !solar.contains(&named) => {
                    if !named.is_empty() {
                        notices.push(notice(
                            &json_pointer(&[
                                "HotWaterSource",
                                source_name,
                                "tank_controls",
                                &index.to_string(),
                                "heat_source",
                            ]),
                            format!(
                                "Cylinder '{source_name}': tank control {} names “{named}”, which is not one of its heaters, so it controls {}, the cylinder's only heater.",
                                index + 1,
                                heater_words[&only.0]
                            ),
                        ));
                    }
                    Some(only)
                }
                (None, _) => None,
            };
            // A control with no position, for a heater with none of its own, would pass through and
            // the schema would reject it later: refuse it here, on its row. (A heater's own
            // position wins and leaves the control out, with a notice.)
            if let Some((key, _, _, None)) = found {
                if fields.get("thermostat_position").is_none_or(Value::is_null) {
                    errors.push(error(
                        "E_EPC_TANK_CONTROL",
                        json_pointer(&[
                            "HotWaterSource",
                            source_name,
                            "tank_controls",
                            &index.to_string(),
                            "thermostat_position",
                        ]),
                        format!(
                            "Cylinder '{source_name}': tank control {} for heater '{key}' has no thermostat position. Enter one, or remove the tank control.",
                            index + 1
                        ),
                    ));
                    controls.push(control);
                    continue;
                }
            }
            match found {
                Some((key, _, _, Some(own))) => notices.push(notice(
                    &json_pointer(&[
                        "HotWaterSource",
                        source_name,
                        "tank_controls",
                        &index.to_string(),
                    ]),
                    format!(
                        "Cylinder '{source_name}': tank control {} ({}) is left out, because heater '{key}' states its own thermostat position ({own}).",
                        index + 1,
                        fields.get("thermostat_position").map_or_else(|| "no position".to_string(), Value::to_string),
                    ),
                )),
                // One thermostat per heater: the first control for it stays, as in the editor.
                Some((key, _, _, None)) if controlled.contains(key) => {
                    let first = controls
                        .iter()
                        .find(|kept| kept["heat_source"] == json!(key))
                        .map_or_else(String::new, |kept| kept["thermostat_position"].to_string());
                    notices.push(notice(
                        &json_pointer(&[
                            "HotWaterSource",
                            source_name,
                            "tank_controls",
                            &index.to_string(),
                        ]),
                        format!(
                            "Cylinder '{source_name}': tank control {} ({}) is left out, because another tank control already gives heater '{key}' its thermostat position ({first}).",
                            index + 1,
                            fields["thermostat_position"],
                        ),
                    ));
                }
                Some((key, _, _, None)) => {
                    fields.insert("heat_source".into(), json!(key));
                    controlled.push(key.clone());
                    controls.push(control);
                }
                None => {
                    errors.push(error(
                        "E_EPC_TANK_CONTROL",
                        json_pointer(&[
                            "HotWaterSource",
                            source_name,
                            "tank_controls",
                            &index.to_string(),
                            "heat_source",
                        ]),
                        if solar.contains(&named) {
                            format!(
                                "Cylinder '{source_name}': tank control {} names solar heater '{named}', which keeps its own thermostat. Remove the tank control.",
                                index + 1
                            )
                        } else if heaters.is_empty() {
                            format!(
                                "Cylinder '{source_name}': tank control {} has no heater to control. Remove the tank control, or add a heater to the cylinder.",
                                index + 1
                            )
                        } else if named.is_empty() {
                            format!(
                                "Cylinder '{source_name}': tank control {} names no heater. Choose one of its heaters on the tank control.",
                                index + 1
                            )
                        } else {
                            // What the assessor typed, in curly quotes: no row renames it (UI_Conventions §7).
                            format!(
                                "Cylinder '{source_name}': tank control {} names “{named}”, which is not one of its heaters ({}). Choose one of its heaters on the tank control.",
                                index + 1,
                                heaters.iter().map(|(key, _, _, _)| heater_words[key].as_str()).collect::<Vec<_>>().join(", ")
                            )
                        },
                    ));
                    controls.push(control);
                }
            }
        }
        for (key, _, _, own) in &heaters {
            if let Some(position) = own {
                controls.push(json!({"heat_source": key, "thermostat_position": position}));
                controlled.push(key.clone());
            }
        }
        // Assumption pending DESNZ (Vulcan's assumption registry lists it): a heater with no
        // thermostat position takes the value DESNZ's own example inputs use most for its type,
        // 0.33 for an immersion heater and 0.5 for a coil. If DESNZ answers differently, change
        // or delete this.
        for (key, _, default, _) in heaters
            .iter()
            .filter(|(key, _, _, _)| !controlled.contains(key))
        {
            controls.push(json!({"heat_source": key, "thermostat_position": default}));
            derived.push(crate::DerivedDefault {
                from: None,
                stated: false,
                path: json_pointer(&["HotWaterSource", source_name, "HeatSource", key]),
                field: "thermostat_position".into(),
                value: json!(default),
            });
        }
        if !controls.is_empty() {
            source.insert("tank_controls".into(), Value::Array(controls));
        }
    }
}

/// Every opaque element states `solar_absorption_coeff` (EPC requires it): its own, or the
/// DESNZ-defined coefficient for its colour (Light, Intermediate or Dark), on a new build and an
/// existing building alike. The editor shows a colour's coefficient on the field.
pub(crate) fn check_solar_absorption(model: &Value, errors: &mut Vec<ValidationError>) {
    for (zone, zone_value) in model["Zone"].as_object().into_iter().flatten() {
        for (name, element) in zone_value["BuildingElement"]
            .as_object()
            .into_iter()
            .flatten()
        {
            let path = json_pointer(&["Zone", zone, "BuildingElement", name]);
            if element["type"] == "BuildingElementOpaque"
                && element.get("solar_absorption_coeff").is_none()
            {
                errors.push(error(
                    "E_EPC_SOLAR_ABSORPTION",
                    format!("{path}/solar_absorption_coeff"),
                    format!("Choose the colour of '{name}' (Light, Intermediate or Dark), or enter its solar absorption."),
                ));
            }
        }
    }
}

/// The DESNZ-defined default a new build's blank input takes, by system type and field (`kind` is
/// empty for a buffer tank); None where there is none and the new build states it. An existing
/// building leaves these to HEMIE. Where `STATED_OR_DEFAULTED` gives a default, both take it.
pub(crate) fn new_build_default(kind: &str, field: &str) -> Option<Value> {
    Some(match (kind, field) {
        ("ImmersionHeater", "power") => json!(3.0),
        ("ImmersionHeater" | "SolarThermalSystem", "heater_position") => json!(HEATER_POSITION),
        ("SolarThermalSystem", "sol_loc") => json!("OUT"),
        ("InstantElecHeater", "rated_power") => json!(2.0),
        ("InstantElecHeater", "convective_type") => {
            json!("Air heating (convectors, fan coils etc.)")
        }
        ("AirConditioning" | "WarmAir", "frac_convective") => json!(0.95),
        ("HeatPumpFanCoilCooling" | "ElecStorageHeater", "n_units") => json!(1),
        ("HeatPumpFanCoilCooling", "chilled_water_flow_temp") => json!(7.0),
        ("HeatPumpFanCoilCooling", "chilled_water_temp_diff") => json!(5.0),
        ("", "pump_fixed_flow_rate") => json!(26.5),
        _ => return None,
    })
}

/// A new build's hot water heater position, as a fraction of the cylinder's height, when none
/// is stated (DESNZ-defined; an existing building takes HEMIE's, `hemie_default`).
const HEATER_POSITION: f64 = 0.2;

/// The default HEMIE gives an existing building's blank `field` of a `kind` system (empty: one
/// with no `type`, a buffer tank), read from the HEMIE forms of the target schema (the
/// definitions of HEMIE's models, `hemie__…`; the full forms' defaults are not HEMIE's): the one
/// default every such form of that type states for it, or None where they state none or disagree.
fn hemie_default(schema: &Value, kind: &str, field: &str) -> Option<Value> {
    let mut found = schema["$defs"]
        .as_object()?
        .iter()
        .filter(|(name, _)| name.contains("hemie__"))
        .map(|(_, def)| def)
        .filter(|def| match def["properties"].get("type") {
            Some(ty) => ty["const"] == kind,
            None => kind.is_empty(),
        })
        // Every form that has the field must give the same default: a form that asks for it
        // (no default, or null) means there is none to show.
        .filter_map(|def| def["properties"].get(field))
        .map(|prop| prop.get("default").cloned().unwrap_or(Value::Null));
    let first = found.next()?;
    (!first.is_null() && found.all(|v| v == first)).then_some(first)
}

/// Whether a stated product gives this field instead (a mixer shower's flow rate).
fn product_gives(kind: &str) -> bool {
    kind == "MixerShower"
}

/// A blank System field's default that needs only the system's type, for the editor to show
/// before a check has run: `system_field_defaults`.
#[derive(serde::Serialize)]
pub struct SystemFieldDefault {
    /// The model path of the system, `*` for any name.
    pub pattern: &'static [&'static str],
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub field: &'static str,
    pub value: Value,
    /// A field the system states that gives the value instead.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unless: Option<&'static str>,
}

/// The System defaults that need only the system's type: the engine's on every target (a wet
/// distribution recirculates no return water unless a fraction is stated: `unwrap_or(0.0)` in
/// the engine's emitters), and on HEM:EPC the ones the converter applies (`STATED_OR_DEFAULTED`'s
/// stated values). The converter's live check reports each again by path once it runs.
pub fn system_field_defaults(epc: bool) -> Vec<SystemFieldDefault> {
    let engine = SystemFieldDefault {
        pattern: &["SpaceHeatSystem", "*"],
        kind: "WetDistribution",
        field: "bypass_fraction_recirculated",
        value: json!(0),
        unless: None,
    };
    let converter = STATED_OR_DEFAULTED.into_iter().filter(|_| epc).filter_map(
        |(pattern, kind, field, default)| {
            Some(SystemFieldDefault {
                pattern,
                kind,
                field,
                value: json!(default?),
                unless: product_gives(kind).then_some("product_id"),
            })
        },
    );
    std::iter::once(engine).chain(converter).collect()
}

/// Inputs that may be left to a DESNZ-defined default: the model path, the `type` that has the
/// field (empty: a buffer tank, which has none), the field, and the default the converter applies
/// on both (direct feed maximum power 15 kW, mixer shower 9 L/min). With None, an existing
/// building takes HEMIE's default where its form states one (`hemie_default`) and HEMIE asks for
/// the rest (a tank's location, air conditioning's convective fraction, a hot-water-only heat pump's
/// thermostat position); a new build takes `new_build_default` or states it.
const STATED_OR_DEFAULTED: [(&[&str], &str, &str, Option<f64>); 21] = [
    (
        &["SpaceCoolSystem", "*"],
        "HeatPumpFanCoilCooling",
        "n_units",
        None,
    ),
    (
        &["SpaceCoolSystem", "*"],
        "HeatPumpFanCoilCooling",
        "chilled_water_flow_temp",
        None,
    ),
    (
        &["SpaceCoolSystem", "*"],
        "HeatPumpFanCoilCooling",
        "chilled_water_temp_diff",
        None,
    ),
    (&["HotWaterSource", "*"], "StorageTank", "location", None),
    (
        &["HotWaterSource", "*"],
        "SmartHotWaterTank",
        "location",
        None,
    ),
    (
        &["HeatSourceWet", "*"],
        "DirectFeed",
        "power_max",
        Some(15.0),
    ),
    (
        &["HotWaterDemand", "Shower", "*"],
        "MixerShower",
        "flowrate",
        Some(9.0),
    ),
    (
        &["SpaceCoolSystem", "*"],
        "AirConditioning",
        "frac_convective",
        None,
    ),
    (
        &["SpaceHeatSystem", "*"],
        "WarmAir",
        "frac_convective",
        None,
    ),
    (
        &["SpaceHeatSystem", "*"],
        "InstantElecHeater",
        "rated_power",
        None,
    ),
    (
        &["SpaceHeatSystem", "*"],
        "InstantElecHeater",
        "convective_type",
        None,
    ),
    (
        &["SpaceHeatSystem", "*"],
        "ElecStorageHeater",
        "n_units",
        None,
    ),
    (
        &["HotWaterSource", "*", "HeatSource", "*"],
        "ImmersionHeater",
        "power",
        None,
    ),
    (
        &["HotWaterSource", "*", "HeatSource", "*"],
        "ImmersionHeater",
        "heater_position",
        None,
    ),
    (
        &["HotWaterSource", "*", "HeatSource", "*"],
        "HeatSourceWet",
        "heater_position",
        None,
    ),
    // A hot-water-only heat pump: its own vessel's heater and thermostat, or the heater in a tank.
    (
        &["HotWaterSource", "*"],
        "HeatPump_HWOnly",
        "heater_position",
        None,
    ),
    (
        &["HotWaterSource", "*"],
        "HeatPump_HWOnly",
        "thermostat_position",
        None,
    ),
    (
        &["HotWaterSource", "*", "HeatSource", "*"],
        "HeatPump_HWOnly",
        "heater_position",
        None,
    ),
    (
        &["HotWaterSource", "*", "HeatSource", "*"],
        "SolarThermalSystem",
        "sol_loc",
        None,
    ),
    (
        &["HotWaterSource", "*", "HeatSource", "*"],
        "SolarThermalSystem",
        "heater_position",
        None,
    ),
    (
        &["HeatSourceWet", "*", "BufferTank"],
        "",
        "pump_fixed_flow_rate",
        None,
    ),
];

/// A new build's blank solar loop inputs, from the collector (DESNZ-defined; an existing
/// building leaves them to HEMIE): the mass flow rate 0.02 kg/s per m² of collector, and the loop
/// piping heat loss coefficient from the product's first and second order heat loss coefficients
/// and the overall loss 5 + A/2 W/K, A the aperture area (gross area times the collector type's
/// aperture ratio). A stated value always wins.
/// method-note: epc-solar-loop
pub(crate) fn new_build_solar_loop_defaults(
    model: &mut Value,
    db: &crate::epc_products::ProductDatabase,
    errors: &mut Vec<ValidationError>,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    if model["IsExistingBuilding"] == true {
        return;
    }
    for pattern in [
        &["HotWaterSource", "*", "HeatSource", "*"],
        &["PreHeatedWaterSource", "*", "HeatSource", "*"],
    ] {
        let mut found = Vec::new();
        collect(model, pattern, Vec::new(), &mut found);
        for (segments, heater) in found {
            let Some(heater) = heater
                .as_object_mut()
                .filter(|h| h.get("type") == Some(&json!("SolarThermalSystem")))
            else {
                continue;
            };
            let number = |f: &str| heater.get(f).and_then(Value::as_f64);
            let (Some(area), Some(modules)) = (number("area_module"), number("modules")) else {
                continue;
            };
            // An unpicked product has its own error.
            let product = heater
                .get("product_id")
                .and_then(Value::as_u64)
                .and_then(|id| db.products.get(&id));
            let field =
                |f: &str| product.and_then(|p| crate::builder::parse_finite(p.fields.get(f)?));
            let path = json_pointer(&segments.iter().map(String::as_str).collect::<Vec<_>>());
            let hlc = match product
                .map(|p| p.fields.get("collector_type").map_or("", String::as_str))
            {
                None => None,
                Some(collector) => match aperture_ratio(collector) {
                    Some(ratio) => {
                        let aperture = ratio * area;
                        match (field("first_order_hlc"), field("second_order_hlc")) {
                            (Some(first), Some(second)) => Some(
                                first
                                    + 40.0 * second
                                    + (5.0 + aperture / 2.0) / (aperture * modules),
                            ),
                            _ => None,
                        }
                    }
                    None if heater
                        .get("solar_loop_piping_hlc")
                        .is_some_and(|v| !v.is_null()) =>
                    {
                        None
                    }
                    None => {
                        errors.push(error("E_REQUIRED_INPUT", format!("{path}/solar_loop_piping_hlc"), format!("'{}' (solar thermal): Vulcan has no aperture ratio for the product's collector type '{collector}'. State its solar loop piping hlc.", segments.last().map_or("", String::as_str))));
                        None
                    }
                },
            };
            for (name, value) in [
                ("collector_mass_flow_rate", Some(0.02 * area * modules)),
                ("solar_loop_piping_hlc", hlc),
            ] {
                let Some(value) = value.filter(|_| heater.get(name).is_none_or(Value::is_null))
                else {
                    continue;
                };
                heater.insert(name.into(), json!(value));
                derived.push(crate::DerivedDefault {
                    from: None,
                    stated: false,
                    path: path.clone(),
                    field: name.into(),
                    value: json!(value),
                });
            }
        }
    }
}

/// A solar collector's ratio of aperture to gross area, HEMIE's by collector type
/// (`engine_facts` `aperture_ratio`), for the HEM Database product's collector type: the
/// Database names the two evacuated tube types more briefly than HEMIE.
fn aperture_ratio(collector_type: &str) -> Option<f64> {
    let hemie = match collector_type {
        "Evacuated tubular circular absorber" => {
            "Evacuated tubular collector with circular absorber"
        }
        "Evacuated tubular flat absorber" => "Evacuated tubular collector with flat absorber",
        other => other,
    };
    crate::engine_facts::defaults()
        .aperture_ratio
        .get(hemie)
        .copied()
}

/// DESNZ-defined values a blank system input takes, before anything reads them (the zone
/// convective fractions, the heater positions). HEMIE applies the existing-building defaults of
/// every system with a HEMIE form itself; a new build takes them here, and states the inputs that
/// have none. Each applied value is reported for the editor to show on its field.
pub(crate) fn apply_input_defaults(
    model: &mut Value,
    schema: &Value,
    errors: &mut Vec<ValidationError>,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    let existing = model["IsExistingBuilding"] == true;
    // The heaters whose position is the default, so a clash says so.
    let mut defaulted_heaters = Vec::new();
    for (pattern, kind, field, default) in STATED_OR_DEFAULTED {
        let mut found = Vec::new();
        collect(model, pattern, Vec::new(), &mut found);
        for (segments, system) in found {
            // A mixer shower's product gives its flow rate.
            let Some(system) = system.as_object_mut().filter(|s| {
                (kind.is_empty() || s.get("type") == Some(&json!(kind)))
                    && !(product_gives(kind) && s.contains_key("product_id"))
            }) else {
                continue;
            };
            if system.get(field).is_some_and(|v| !v.is_null()) {
                continue;
            }
            let segments: Vec<&str> = segments.iter().map(String::as_str).collect();
            let path = json_pointer(&segments);
            let words = crate::metadata_labels::field_words(field);
            // (the default, whether the converter sends it): HEMIE applies its own.
            let applied = match default {
                Some(value) => Some((json!(value), true)),
                None if existing => hemie_default(schema, kind, field).map(|v| (v, false)),
                None => new_build_default(kind, field).map(|v| (v, true)),
            };
            match applied {
                // The editor shows it as the field's default.
                Some((value, sent)) => {
                    if sent {
                        system.insert(field.into(), value.clone());
                    }
                    if let Some(position) = value.as_f64().filter(|_| field == "heater_position") {
                        defaulted_heaters.push((path.clone(), position));
                    }
                    derived.push(crate::DerivedDefault {
                        from: None,
                        stated: false,
                        path: path.clone(),
                        field: field.into(),
                        value,
                    });
                }
                None if existing => {}
                None => {
                    // A blank value, so the schema adds no second error for it.
                    system.remove(field);
                    let (who, place) = required_input_owner(&segments, kind, system);
                    errors.push(error("E_REQUIRED_INPUT", format!("{path}/{field}"), format!("{who} needs its {words}, and a new build has no default. Enter its {words} on the {place}.")));
                }
            }
        }
    }
    check_heater_positions(model, &defaulted_heaters, errors);
    check_heat_pump_coil_area(model, errors);
}

/// A cylinder heated by a hot-water-only heat pump states its heat exchanger surface area: the
/// pinned EPC wrapper (0.13.2, `epc_wrapper/models/hot_water.py`) and HEMIE (0.18.1,
/// `hemie/models/hot_water_source.py` `StorageTank`) both refuse one without
/// (`validate_heat_exchanger_surface_area`) unless every such heat pump is integral to its tank,
/// and a heat pump in a cylinder never is (the Orchestrator refuses an integral product there,
/// `shared_substitution.py` `_resolve_vessel_type`). Asked here, on the field, before the run
/// fails with the wrapper's own sentence. HEMIE's StorageTank form carries the field, so the
/// existing-building projection keeps it.
fn check_heat_pump_coil_area(model: &Value, errors: &mut Vec<ValidationError>) {
    for (name, tank) in model["HotWaterSource"].as_object().into_iter().flatten() {
        let heat_pump = tank["HeatSource"]
            .as_object()
            .into_iter()
            .flatten()
            .any(|(_, heater)| heater["type"] == "HeatPump_HWOnly");
        if tank["type"] == "StorageTank"
            && heat_pump
            && tank
                .get("heat_exchanger_surface_area")
                .is_none_or(Value::is_null)
        {
            errors.push(error(
                "E_REQUIRED_INPUT",
                json_pointer(&["HotWaterSource", name, "heat_exchanger_surface_area"]),
                format!("Cylinder '{name}' has no heat exchanger surface area. HEM:EPC needs it for a cylinder that a hot-water-only heat pump heats. Enter the heat exchanger surface area of the cylinder."),
            ));
        }
    }
}

/// The system a new build's required-input message names, and where its field is. A cylinder's
/// heater and a heat pump's buffer tank have keys the assessor never sees, so the message names
/// the system that holds them (whose key `name_keys` turns into its row) and the part as the
/// editor shows it ("Coil from 'Heat Pump'").
pub(crate) fn required_input_owner(
    segments: &[&str],
    kind: &str,
    system: &Map<String, Value>,
) -> (String, &'static str) {
    let part = match kind {
        "HeatPump_HWOnly" => "hot-water-only heat pump".to_string(),
        "SolarThermalSystem" => "solar thermal".to_string(),
        "HeatSourceWet" => match system.get("name").and_then(Value::as_str) {
            Some(source) => format!("coil from {}", heat_source_ref(source)),
            None => "coil".to_string(),
        },
        other => crate::metadata_labels::field_words(other),
    };
    match segments {
        [_, holder, "HeatSource", _] => (format!("'{holder}': its {part}"), "cylinder"),
        [_, holder, "BufferTank"] => (format!("'{holder}': its buffer tank"), "heat pump"),
        [.., name] => (format!("'{name}' ({part})"), "element"),
        [] => (part, "element"),
    }
}

/// method-note: epc-ground-junction-psi. A new build's ground floor with no wall-floor junction
/// psi takes it from the model's own thermal bridges. HEM's `psi_wall_floor_junc` is the linear
/// thermal transmittance of the junction between the floor and its walls: SAP Table K1's ground
/// floor junction E5 or E19, or E22 for a basement floor. HEMIE takes that junction's Table K1
/// value for an existing building, and the FHS notional dwelling states 0.16 for both the floor's
/// psi and its E5. The engine uses it only for the monthly swing of the ground temperature (BS EN
/// ISO 13370 eq. C.4 less its steady part, eq. F.2, in `building_element.rs`): the steady loss of
/// the junction stays in the thermal bridges, so it is not counted twice. The floor takes the mean
/// of its zone's junctions of its kind, weighted by length; a typed psi wins. With no such
/// junction the floor takes HEMIE's Table K1 value for its kind when its zone uses simplified
/// thermal bridging (it has no junction rows): 0.32 for a slab or suspended floor, 0.22 for a
/// basement floor. A detailed zone with no matching junction gets the one error.
// ponytail: one psi per floor kind in a zone; match junctions to each floor's own perimeter if
// pieces of one floor in a zone ever carry different junction details.
pub(crate) fn derive_ground_junction_psi(
    model: &mut Value,
    errors: &mut Vec<ValidationError>,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    if model["IsExistingBuilding"] == true {
        return;
    }
    let default_psi = |floor_type: &str| {
        if floor_type.ends_with("_basement") {
            0.22
        } else {
            0.32
        }
    };
    let codes = |floor_type: &str| -> &'static [&'static str] {
        if floor_type.ends_with("_basement") {
            &["E22"]
        } else {
            &["E5", "E19"]
        }
    };
    // Each linear thermal bridge's zone, junction, length and psi. A zone with simplified thermal
    // bridging has a number, not bridges.
    let bridges: Vec<(String, String, f64, f64)> = model["Zone"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(name, zone)| Some((name, zone["ThermalBridging"].as_object()?)))
        .flat_map(|(zone, bridges)| bridges.values().map(move |bridge| (zone, bridge)))
        .filter_map(|(zone, bridge)| {
            Some((
                zone.clone(),
                bridge["junction_type"].as_str()?.to_string(),
                bridge["length"].as_f64()?,
                bridge["linear_thermal_transmittance"].as_f64()?,
            ))
        })
        .collect();
    let floors: Vec<(String, String, &'static [&'static str], f64)> = model["Zone"]
        .as_object()
        .into_iter()
        .flatten()
        .flat_map(|(zone, value)| {
            value["BuildingElement"]
                .as_object()
                .into_iter()
                .flatten()
                .filter(|(_, e)| {
                    e["type"] == "BuildingElementGround" && e.get("psi_wall_floor_junc").is_none()
                })
                // No floor type: the schema names it.
                .filter_map(|(name, e)| {
                    let floor_type = e["floor_type"].as_str()?;
                    Some((
                        zone.clone(),
                        name.clone(),
                        codes(floor_type),
                        default_psi(floor_type),
                    ))
                })
        })
        .collect();
    for (zone, name, kinds, default) in floors {
        let (psi_length, length) = bridges
            .iter()
            .filter(|(in_zone, code, length, _)| {
                *in_zone == zone && kinds.contains(&code.as_str()) && *length > 0.0
            })
            .fold((0.0, 0.0), |(sum, total), (_, _, length, psi)| {
                (sum + length * psi, total + length)
            });
        let path = json_pointer(&[
            "Zone",
            &zone,
            "BuildingElement",
            &name,
            "psi_wall_floor_junc",
        ]);
        let simplified = model["Zone"][&zone]["ThermalBridging"].is_number();
        if length == 0.0 && !simplified {
            // Its own code: the editor shows this message, not its generic "Enter the …".
            errors.push(error(
                "E_EPC_GROUND_JUNCTION_PSI",
                path,
                format!(
                    "Ground floor '{name}' has no wall-floor junction psi. Enter the wall-floor junction psi in W/m·K, or add the junction between the floor and its walls as a thermal bridge of junction type {}.",
                    kinds.join(" or ")
                ),
            ));
            continue;
        }
        // To 0.001 W/(m·K), so the form shows the value the run takes.
        let value = if length > 0.0 {
            json!((psi_length / length * 1000.0).round() / 1000.0)
        } else {
            json!(default)
        };
        model["Zone"][&zone]["BuildingElement"][&name]["psi_wall_floor_junc"] = value.clone();
        derived.push(crate::DerivedDefault {
            from: None,
            stated: false,
            path: json_pointer(&["Ground Elements", &name]),
            field: "psi_wall_floor_junc".into(),
            value,
        });
    }
}

/// method-note: epc-combi-hot-water. A combi boiler's daily hot
/// water usage is not an assessor input but the HEM:EPC usage profile's daily average, the EPC
/// wrapper's own `hot_water_volume_daily_average` for its occupancy (from the bedrooms, and for one
/// bedroom the floor area), in whole litres because the new-build input takes an integer. The FHS
/// wrapper sets it the same way from its own profile. If DESNZ supplies it in the wrapper, delete
/// this and leave the field out.
fn combi_daily_hot_water(bedrooms: u64, floor_area: f64) -> u64 {
    let occupants = match bedrooms.min(5) {
        1 => 1.0 + 0.4373 * (1.0 - (-0.001902 * floor_area * floor_area).exp()),
        2 => 2.2472,
        3 => 2.9796,
        4 => 3.3715,
        _ => 3.8997,
    };
    // Plus the electric showers missing from the source data: 30% of homes, used half as often.
    let showers = 0.60685;
    let volume = 0.70 * 60.3 * f64::powf(occupants, 0.71) * (1.0 - showers + showers * 1.15);
    volume.round() as u64
}

/// A heat pump's unstated upper flow temperature limit (°C), by what it heats: its hot water
/// coil 60 and its heating circuit 65, as DESNZ's own standardised heat pump system sets them
/// (the FHS notional uses the same, and every DESNZ example input states 65 on a circuit). HEM
/// needs it wherever a heat pump heats and has no default. If DESNZ answers differently, change
/// or delete these; the host check then reports the field as required
/// (`E_EPC_HEAT_PUMP_FLOW_LIMIT`).
/// method-note: epc-hp-coil-flow-temp
const HEAT_PUMP_FLOW_LIMIT_HOT_WATER: u64 = 60;
const HEAT_PUMP_FLOW_LIMIT_SPACE_HEATING: u64 = 65;

/// Fills `temp_flow_limit_upper` where a heat pump heats and none is stated: a cylinder coil, or
/// a heating circuit's heat source (one, or each in a list). Assumption pending DESNZ (Vulcan's
/// assumption registry lists it).
fn default_heat_pump_flow_limits(
    model: &mut Value,
    heat_source_types: &BTreeMap<String, String>,
    derive: &mut impl FnMut(String, &str, Value),
) {
    let heat_pump = |source: &Value| {
        source["name"]
            .as_str()
            .and_then(|n| heat_source_types.get(n))
            .is_some_and(|t| t == "HeatPump")
    };
    let mut fill = |source: &mut Value, path: String, limit: u64| {
        if heat_pump(source)
            && source
                .get("temp_flow_limit_upper")
                .is_none_or(Value::is_null)
        {
            source["temp_flow_limit_upper"] = json!(limit);
            derive(path, "temp_flow_limit_upper", json!(limit));
        }
    };
    for (name, source) in model
        .get_mut("HotWaterSource")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        for (heater_name, heater) in source
            .get_mut("HeatSource")
            .and_then(Value::as_object_mut)
            .into_iter()
            .flatten()
            .filter(|(_, heater)| heater["type"] == "HeatSourceWet")
        {
            let path = json_pointer(&["HotWaterSource", name, "HeatSource", heater_name]);
            fill(heater, path, HEAT_PUMP_FLOW_LIMIT_HOT_WATER);
        }
    }
    for (name, system) in model
        .get_mut("SpaceHeatSystem")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        match system.get_mut("HeatSource") {
            Some(Value::Array(sources)) => {
                for (index, source) in sources.iter_mut().enumerate() {
                    let path =
                        json_pointer(&["SpaceHeatSystem", name, "HeatSource", &index.to_string()]);
                    fill(source, path, HEAT_PUMP_FLOW_LIMIT_SPACE_HEATING);
                }
            }
            Some(source @ Value::Object(_)) => {
                let path = json_pointer(&["SpaceHeatSystem", name, "HeatSource"]);
                fill(source, path, HEAT_PUMP_FLOW_LIMIT_SPACE_HEATING);
            }
            _ => {}
        }
    }
}

/// A cylinder coil's unstated primary flow rate (L/min) and heat transfer rate (W/K).
/// method-note: epc-coil-flow-rate
const COIL_DEFAULTS: [(&str, f64); 2] = [
    ("primary_flow_rate", 10.0),
    ("heat_transfer_rate_W_per_K", 300.0),
];
/// An existing building's radiator circuit's unstated thermal mass (kWh/K).
/// method-note: epc-circuit-thermal-mass
const CIRCUIT_THERMAL_MASS: f64 = 0.055946206;

/// An HIU's building-level distribution losses, by the dwelling's build type: each build type in
/// `required` states them (or, on HEMIE, its heat network's performance category), and each in
/// `refused` states none, because the wrapper sets them itself. A blank (null) states nothing and is
/// left out: the wrapper refuses a key that is there at all, though the field the assessor sees is
/// empty, and the schema would repeat the "state it" error as a type error. The one owner of the rule for HEM:EPC
/// (`apply_desnz_defaults`) and HEM:FHS 1.0.0a9 (`InputContract::hiu_losses_follow_build_type`).
pub(crate) fn check_hiu_distribution_losses(
    model: &mut Value,
    required: &[&str],
    refused: &[&str],
    hemie: bool,
    errors: &mut Vec<ValidationError>,
) {
    const FIELD: &str = "building_level_distribution_losses";
    let Some(build_type) = model["General"]["build_type"].as_str().map(str::to_owned) else {
        return;
    };
    let (requires, refuses) = (
        required.contains(&build_type.as_str()),
        refused.contains(&build_type.as_str()),
    );
    if !requires && !refuses {
        return;
    }
    let Some(sources) = model
        .get_mut("HeatSourceWet")
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    for (name, source) in sources.iter_mut() {
        let Some(source) = source
            .as_object_mut()
            .filter(|s| s.get("type") == Some(&json!("HIU")))
        else {
            continue;
        };
        if source.get(FIELD).is_some_and(Value::is_null) {
            source.remove(FIELD);
        }
        let stated = |field: &str| source.get(field).is_some_and(|v| !v.is_null());
        let path = json_pointer(&["HeatSourceWet", name, FIELD]);
        if refuses && stated(FIELD) {
            errors.push(error("E_HIU_DISTRIBUTION_LOSSES", path, format!("Heat interface unit '{name}': a {build_type} does not use its building level distribution losses. Clear its building level distribution losses.")));
        } else if requires && !stated(FIELD) && !(hemie && stated("performance_category")) {
            let alternative = if hemie {
                ", or its heat network performance category"
            } else {
                ""
            };
            errors.push(error("E_REQUIRED_INPUT", path, format!("Heat interface unit '{name}': a {build_type} has no default for its building level distribution losses. State its building level distribution losses (W){alternative} on the system.")));
        }
    }
}

/// DESNZ's defaults for HEM:EPC inputs, each applied only when the input is absent and
/// reported; values the converter works out from the model are reported too.
/// - Battery: location outside, age 5 years, grid charging possible, no grid export
///   (DESNZ-defined).
/// - Wet distribution: no variable flow, and then a design flow rate of 0.06 L/s
///   (DESNZ-defined), written as 3.6 because HEM reads `design_flow_rate` in L/min; the design
///   flow temperature by emitter type (the first emitter's when they differ) and temperature
///   difference by heat source type (DESNZ-defined); an existing building's radiator circuit's
///   thermal mass 0.055946206 kWh/K.
/// - Hot water: a combi's daily usage from the occupancy; a coil's primary flow rate 10 L/min and
///   heat transfer rate 300 W/K; a heat pump coil's upper flow limit 60 °C.
/// - Ventilation zone base height: 0 m for a house, bungalow or park home, or a dwelling whose
///   base storey is the ground floor (DESNZ-defined); any other built form must state it.
/// - Window shading: a window with no drawn shading has none, derived from the drawing.
pub(crate) fn apply_desnz_defaults(
    model: &mut Value,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    let hemie = crate::takes_hemie_form(ModelProfile::Epc, model["IsExistingBuilding"] == true);
    // method-note: epc-extract-fan-power. No published method gives an intermittent extract fan's
    // power where the survey has none (question E161), so an existing building's takes the limit
    // for its type. A new build states its fan's own.
    let fan = &crate::shared_tables::HEMIE.extract_fan;
    for (name, system) in model
        .pointer_mut("/InfiltrationVentilation/MechanicalVentilation")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        if system["vent_type"] != fan.vent_type.as_str()
            || system.get("SFP").is_some_and(|sfp| !sfp.is_null())
        {
            continue;
        }
        let path = json_pointer(&["InfiltrationVentilation", "MechanicalVentilation", name]);
        if !hemie {
            // The one message for it: the schema's own names no field.
            errors.push(error(
                "E040",
                format!("{path}/SFP"),
                format!("Fan '{name}' has no specific fan power. Enter its specific fan power."),
            ));
        } else {
            system["SFP"] = json!(fan.sfp_w_per_l_s);
            derived.push(crate::DerivedDefault {
                from: Some(fan.source.clone()),
                stated: false,
                path,
                field: "SFP".into(),
                value: json!(fan.sfp_w_per_l_s),
            });
        }
    }
    let mut derive = |path: String, field: &str, value: Value| {
        derived.push(crate::DerivedDefault {
            from: None,
            stated: false,
            path,
            field: field.into(),
            value,
        })
    };
    for (supply, value) in model
        .get_mut("EnergySupply")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        let Some(value) = value.as_object_mut() else {
            continue;
        };
        // Each battery states its supply's grid import limit for charging, a supply field. Not
        // stated, there is no limit: HEMIE's 18.4 kW default is in the schema, but the pinned
        // Orchestrator sends a blank on as null (the battery form shows "No limit").
        let mut limits: Vec<(String, String, Value)> = Vec::new();
        let mut charges = false;
        let mut order: Vec<Value> = Vec::new();
        for (name, path, battery) in crate::builder::supply_batteries(supply, value) {
            if let Some(limit) = battery.remove("power_limit_battery_import") {
                // The key is the battery's place and its name.
                let name = name.split_once(' ').map_or("", |(_, name)| name);
                limits.push((name.into(), path.clone(), limit));
            }
            // The battery form shows each as its field's default: no notice repeats them.
            for (field, default) in [
                ("battery_location", json!("outside")),
                ("battery_age", json!(5)),
                ("grid_charging_possible", json!(true)),
                ("grid_exporting_possible", json!(false)),
            ] {
                if !battery.contains_key(field) {
                    battery.insert(field.into(), default.clone());
                    derive(path.clone(), field, default);
                }
            }
            charges |= battery["grid_charging_possible"] != json!(false);
            if !name.is_empty() {
                order.push(name.into());
            }
        }
        // The Orchestrator fails on batteries by name with no stated order: the EPC wrapper's own order
        // (`set_priority`) reads their efficiency before their product gives it. This is that order:
        // the most efficient first (every battery has the one product, so as the rows are), then the
        // PV diverter.
        if !order.is_empty() {
            order.extend(value.contains_key("diverter").then(|| json!("diverter")));
            value.insert("priority".into(), order.into());
        }
        let Some(((first, _, limit), others)) = limits.split_first() else {
            continue;
        };
        // With no battery that charges from the grid, no limit is used and the form asks for none.
        for (_, path, other) in others
            .iter()
            .filter(|(.., v)| charges && v.as_f64() != limit.as_f64())
        {
            errors.push(error(
                "E_BATTERY_IMPORT_LIMIT",
                format!("{path}/power_limit_battery_import"),
                format!("The grid import limit for charging is {other} kW, but battery '{first}' on the same energy supply has {limit} kW. All batteries on one energy supply share one limit. Enter the same limit on each battery."),
            ));
        }
        value.insert("power_limit_battery_import".into(), limit.clone());
    }
    let heat_source_types: BTreeMap<String, String> = model["HeatSourceWet"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(name, source)| Some((name.clone(), source["type"].as_str()?.to_string())))
        .collect();
    for (name, system) in model
        .get_mut("SpaceHeatSystem")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        let Some(system) = system
            .as_object_mut()
            .filter(|s| s.get("type") == Some(&json!("WetDistribution")))
        else {
            continue;
        };
        // The system form shows each as its field's default: no notice repeats them.
        if !system.contains_key("variable_flow") {
            system.insert("variable_flow".into(), json!(false));
            derive(
                json_pointer(&["SpaceHeatSystem", name]),
                "variable_flow",
                json!(false),
            );
        }
        if system["variable_flow"] == false && !system.contains_key("design_flow_rate") {
            system.insert("design_flow_rate".into(), json!(3.6));
            derive(
                json_pointer(&["SpaceHeatSystem", name]),
                "design_flow_rate",
                json!(3.6),
            );
        }
        // DESNZ-defined: the design temperature difference by heat source type, when every heat
        // source agrees (otherwise the system states it), and the design flow temperature by
        // emitter type.
        let one = |values: Vec<Option<&str>>| -> Option<String> {
            let first = values.first().copied().flatten()?;
            values
                .iter()
                .all(|v| *v == Some(first))
                .then(|| first.to_string())
        };
        // method-note: epc-mixed-emitters-flow-temp. With emitters of
        // different types, the first emitter's type sets the design flow temperature, as HEMIE's
        // `_serialize_design_flow_temp` does. If DESNZ gives a rule for a mix, apply it here.
        let types: Vec<Option<&str>> = system
            .get("emitters")
            .unwrap_or(&Value::Null)
            .as_array()
            .into_iter()
            .flatten()
            .map(|e| e["wet_emitter_type"].as_str())
            .collect();
        let sources: Vec<Option<&str>> = match system.get("HeatSource").unwrap_or(&Value::Null) {
            Value::Array(items) => items.iter().collect(),
            other => vec![other],
        }
        .into_iter()
        .map(|s| {
            s["name"]
                .as_str()
                .and_then(|n| heat_source_types.get(n))
                .map(String::as_str)
        })
        .collect();
        let source = one(sources);
        if !system.contains_key("design_flow_temp") {
            // HEMIE's by emitter type (`engine_facts` `design_flow_temp`).
            let temp = types
                .first()
                .copied()
                .flatten()
                .and_then(|t| crate::engine_facts::defaults().design_flow_temp.get(t));
            if let Some(temp) = temp {
                system.insert("design_flow_temp".into(), json!(temp));
                derive(
                    json_pointer(&["SpaceHeatSystem", name]),
                    "design_flow_temp",
                    json!(temp),
                );
            }
        }
        if !system.contains_key("temp_diff_emit_dsgn") {
            // HEMIE's by heat source type (`engine_facts` `temp_diff_emit_dsgn`).
            let diff = source
                .as_deref()
                .and_then(|s| crate::engine_facts::defaults().temp_diff_emit_dsgn.get(s));
            if let Some(diff) = diff {
                system.insert("temp_diff_emit_dsgn".into(), json!(diff));
                derive(
                    json_pointer(&["SpaceHeatSystem", name]),
                    "temp_diff_emit_dsgn",
                    json!(diff),
                );
            }
        }
        // No DESNZ default for the rest (questions for DESNZ): each one missing is an error
        // naming the system, before the run fails on it.
        let path = json_pointer(&["SpaceHeatSystem", name]);
        let mut need = |field: &str, why: String| {
            errors.push(error("E_REQUIRED_INPUT", format!("{path}/{field}"), format!("Space heating '{name}' has no {words}. There is no default {why}. State its {words} on the system.", words = crate::metadata_labels::field_words(field))));
        };
        if !system.contains_key("design_flow_temp") {
            need(
                "design_flow_temp",
                "without an emitter whose type gives one".into(),
            );
        }
        if !system.contains_key("temp_diff_emit_dsgn") {
            need(
                "temp_diff_emit_dsgn",
                match &source {
                    Some(source) => format!("for a {source} heat source"),
                    None if system.get("HeatSource").is_none_or(Value::is_null) => {
                        "until you choose what heats it".into()
                    }
                    None => "when its heat sources differ in type".into(),
                },
            );
        }
        let radiators = system
            .get("emitters")
            .unwrap_or(&Value::Null)
            .as_array()
            .into_iter()
            .flatten()
            .any(|e| e["wet_emitter_type"] == "radiator");
        // Assumption pending DESNZ (Vulcan's assumption registry lists it): HEMIE requires the
        // circuit's thermal mass with radiators and gives no value; an unstated one takes the
        // 0.055946206 kWh/K DESNZ's own existing-building example inputs use. HEM adds it to each
        // radiator's own (from its product). If DESNZ answers differently, change or delete this.
        if hemie && radiators && system.get("thermal_mass").is_none_or(Value::is_null) {
            system.insert("thermal_mass".into(), json!(CIRCUIT_THERMAL_MASS));
            derive(path.clone(), "thermal_mass", json!(CIRCUIT_THERMAL_MASS));
        }
    }
    // DESNZ-defined: an unstated design outdoor air flow rate is the greater of 13 l/s plus
    // 6 l/s per bedroom and 0.3 l/s per m² of total floor area, in m³/h. The total floor area is
    // the EPC wrapper's: each zone's living room and rest-of-dwelling areas.
    let area: f64 = model["Zone"]
        .as_object()
        .into_iter()
        .flatten()
        .flat_map(|(_, z)| [&z["livingroom_area"], &z["restofdwelling_area"]])
        .filter_map(Value::as_f64)
        .sum();
    let by_rooms = model["NumberOfBedrooms"]
        .as_u64()
        .map(|b| 13.0 + 6.0 * b as f64);
    for (name, system) in model
        .pointer_mut("/InfiltrationVentilation/MechanicalVentilation")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        if system
            .get("design_outdoor_air_flow_rate")
            .is_some_and(|v| !v.is_null())
        {
            continue;
        }
        let path = json_pointer(&["InfiltrationVentilation", "MechanicalVentilation", name]);
        match by_rooms {
            Some(rate) => {
                let flow = rate.max(0.3 * area) * 3.6;
                system["design_outdoor_air_flow_rate"] = json!(flow);
                derive(path.clone(), "design_outdoor_air_flow_rate", json!(flow));
            }
            None => errors.push(error("E_REQUIRED_INPUT", path, format!("'{name}' does not state its design outdoor air flow rate, and the model states no number of bedrooms to estimate it from. State the flow rate on the system, or the number of bedrooms in Global Settings > Rooms and services."))),
        }
    }
    // method-note: epc-studio-one-bedroom. The EPC wrapper's
    // occupancy is defined from one bedroom up, and its one-bedroom occupancy follows the floor
    // area, so a dwelling with no bedroom (no room with a fixed bed) is sent as one bedroom.
    // The design outdoor air flow estimate above keeps the stated count. If DESNZ answers
    // differently, change or delete this.
    if model["NumberOfBedrooms"] == json!(0) {
        model["NumberOfBedrooms"] = json!(1);
        notices.push(notice("/NumberOfBedrooms", "The dwelling has no bedroom, so its occupancy is that of a one-bedroom dwelling of its floor area: HEM:EPC sets the occupancy from one bedroom up.".into()));
    }
    if let Some(bedrooms) = model["NumberOfBedrooms"].as_u64() {
        let usage = combi_daily_hot_water(bedrooms, area);
        for (name, source) in model
            .get_mut("HotWaterSource")
            .and_then(Value::as_object_mut)
            .into_iter()
            .flatten()
        {
            if source["type"] == "CombiBoiler"
                && source.get("daily_HW_usage").is_none_or(Value::is_null)
            {
                source["daily_HW_usage"] = json!(usage);
                derive(
                    json_pointer(&["HotWaterSource", name]),
                    "daily_HW_usage",
                    json!(usage),
                );
            }
        }
    }
    for (name, source) in model
        .get_mut("HotWaterSource")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        for (heater_name, heater) in source
            .get_mut("HeatSource")
            .and_then(Value::as_object_mut)
            .into_iter()
            .flatten()
        {
            // Assumption pending DESNZ (Vulcan's assumption registry lists it): a coil with no
            // primary flow rate or heat transfer rate takes 10 L/min and 300 W/K, the values
            // DESNZ's own example inputs use. If DESNZ answers differently, change or delete this.
            if heater["type"] == "HeatSourceWet" {
                let path = json_pointer(&["HotWaterSource", name, "HeatSource", heater_name]);
                for (field, value) in COIL_DEFAULTS {
                    if heater.get(field).is_none_or(Value::is_null) {
                        heater[field] = json!(value);
                        derive(path.clone(), field, json!(value));
                    }
                }
            }
        }
    }
    default_heat_pump_flow_limits(model, &heat_source_types, &mut derive);
    // A window with no drawn shading has none; the window shows "None" for its attached shading.
    for (_, zone_value) in model
        .get_mut("Zone")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        for element in zone_value
            .get_mut("BuildingElement")
            .and_then(Value::as_object_mut)
            .into_iter()
            .flat_map(|elements| elements.values_mut())
        {
            if let Some(element) = element.as_object_mut().filter(|e| {
                e.get("type") == Some(&json!("BuildingElementTransparent"))
                    && !e.contains_key("shading")
            }) {
                element.insert("shading".into(), json!([]));
            }
        }
    }
    let build_type = model["General"]["build_type"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    // DESNZ-defined: an HIU in a flat or maisonette states its building-level distribution losses,
    // or on an existing building its heat network's performance category, from which HEMIE takes
    // them. A house takes 0, which the EPC wrapper sets.
    check_hiu_distribution_losses(model, &["flat", "maisonette"], &[], hemie, errors);
    // DESNZ-defined: an existing building may give its base storey instead, and
    // HEMIE estimates the base height from it.
    let storey = crate::hemie::base_storey(model);
    let base_storey = hemie.then_some(storey).flatten();
    if let Some(ventilation) = model
        .get_mut("InfiltrationVentilation")
        .and_then(Value::as_object_mut)
    {
        // Stated by a Metadata row or a Systems InfiltrationVentilation row: both are merged
        // into the model before this runs, and the EPC template carries no value.
        if ventilation
            .get("ventilation_zone_base_height")
            .is_none_or(Value::is_null)
        {
            let path = "/InfiltrationVentilation/ventilation_zone_base_height";
            if [
                "detached",
                "semi_detached_end_terrace",
                "mid_terrace",
                "bungalow",
                "park home",
            ]
            .contains(&build_type.as_str())
            {
                ventilation.insert("ventilation_zone_base_height".into(), json!(0));
                notices.push(notice(path, format!("No ventilation zone base height is given, so this {build_type} uses 0 m, the default for a dwelling at ground level. Give the ventilation zone base height in Global Settings > Site to change the default.")));
            } else if storey == Some(0) {
                // DESNZ-defined: a ground-floor flat or maisonette also defaults to 0 m.
                ventilation.insert("ventilation_zone_base_height".into(), json!(0));
                notices.push(notice(path, format!("No ventilation zone base height is given, so this ground-floor {build_type} uses 0 m, the default. Give the ventilation zone base height in Global Settings > Site to change the default.")));
            } else if let Some(storey) = base_storey {
                notices.push(notice(path, format!("No ventilation zone base height is given, so HEM:EPC estimates it from the storey of dwelling, {}.", storey + 1)));
            } else {
                errors.push(error("E_REQUIRED_INPUT", path.into(), format!("A {} needs its ventilation zone base height. Give the height in Global Settings > Site. An existing building can give its storey of dwelling instead, in Property.", if build_type.is_empty() { "dwelling with no built form" } else { &build_type })));
            }
        }
        // Absent: the builder removed the template's value (`desnz_default_rows`). HEMIE
        // applies its own default on an existing building.
        // The field shows "No (default)".
        if !hemie && ventilation.get("noise_nuisance").is_none_or(Value::is_null) {
            ventilation.insert("noise_nuisance".into(), json!(false));
        }
    }
}

/// Each building element states every field its schema definition requires: one error per
/// missing field, on the field's own path, so the editor names it as its form labels it and marks
/// it (`buildErrorDisplay.ts`); an unmet alternative (U-value or resistance) is one error on the
/// element. There is no template value. The definition is the target schema's own
/// for the element's `type` (and `floor_type`, for ground floors).
pub(crate) fn check_element_fields(
    model: &Value,
    schema: &Value,
    errors: &mut Vec<ValidationError>,
) {
    let defs = schema["$defs"].as_object();
    for (zone, zone_value) in model["Zone"].as_object().into_iter().flatten() {
        for (name, element) in zone_value["BuildingElement"]
            .as_object()
            .into_iter()
            .flatten()
        {
            let Some(element) = element.as_object() else {
                continue;
            };
            let def = defs.into_iter().flatten().map(|(_, def)| def).find(|def| {
                let properties = def["properties"].as_object();
                properties.is_some_and(|properties| {
                    properties.get("type").and_then(|t| t.get("const")) == element.get("type")
                        && properties.iter().filter(|(key, _)| *key != "type").all(
                            |(key, property)| {
                                property
                                    .get("const")
                                    .is_none_or(|c| element.get(key).is_none_or(|v| v == c))
                            },
                        )
                }) && !def
                    .get("required")
                    .and_then(Value::as_array)
                    .is_some_and(|r| r.iter().any(|f| f == "model_type"))
            });
            let Some(def) = def else {
                continue;
            };
            let missing: Vec<String> = def["required"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|field| !element.contains_key(*field))
                // The floor calculation works out a ground floor's U-value (`ground_u_value.rs`).
                // When it cannot, the cause has its own error: no construction resistance (this
                // check), no area (E055), or inputs the calculation lacks (E068, E072).
                .filter(|field| {
                    !(*field == "u_value"
                        && element.get("type").and_then(Value::as_str)
                            == Some("BuildingElementGround"))
                })
                .map(|field| json_pointer(&["Zone", zone, "BuildingElement", name, field]))
                // A field another check already named has its own error.
                .filter(|path| !errors.iter().any(|e| e.path == *path))
                .collect();
            for path in missing {
                let field = path.rsplit('/').next().unwrap_or_default();
                let words = fields_list(&[field]);
                errors.push(error(
                    "E_REQUIRED_INPUT",
                    path,
                    format!("Element '{name}' needs its {words}, and HEM:EPC has no default. Enter its {words} on the element."),
                ));
            }
            // Alternatives (`oneOf`/`anyOf` of `required` lists), at the top or in `allOf`.
            let parts = std::iter::once(def).chain(def["allOf"].as_array().into_iter().flatten());
            for part in parts {
                for key in ["oneOf", "anyOf"] {
                    let groups: Vec<Vec<&str>> = part[key]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|group| group["required"].as_array())
                        .map(|r| r.iter().filter_map(Value::as_str).collect())
                        .collect();
                    if !groups.is_empty()
                        && !groups
                            .iter()
                            .any(|g| g.iter().all(|f| element.contains_key(*f)))
                    {
                        let mut alternatives: Vec<String> = groups
                            .iter()
                            .map(|g| match g.as_slice() {
                                ["u_value"] => "a U-value".to_string(),
                                ["thermal_resistance_construction"] => {
                                    "a thermal resistance".to_string()
                                }
                                _ => format!(
                                    "its {}",
                                    and_list(
                                        &g.iter().map(|f| fields_list(&[f])).collect::<Vec<_>>()
                                    )
                                ),
                            })
                            .collect();
                        // The U-value first, as the editor words it.
                        alternatives.sort_by_key(|a| a != "a U-value");
                        let element_path = json_pointer(&["Zone", zone, "BuildingElement", name]);
                        let message = format!(
                            "Element '{name}' needs {needs}, and HEM:EPC has no default. Enter {needs} on the element.",
                            needs = alternatives.join(" or ")
                        );
                        // The U-value-or-resistance error sits where the schema's own does and
                        // names the two, so the editor words both alike (`buildErrorDisplay.ts`).
                        errors.push(if crate::finalization::u_value_or_resistance(&part[key]) {
                            ValidationError {
                                alternatives: vec![
                                    "u_value".into(),
                                    "thermal_resistance_construction".into(),
                                ],
                                ..error(
                                    "E_REQUIRED_INPUT",
                                    element_path + crate::finalization::U_VALUE_OR_RESISTANCE_FIELD,
                                    message,
                                )
                            }
                        } else {
                            error("E_REQUIRED_INPUT", element_path, message)
                        });
                    }
                }
            }
        }
    }
}

/// Schema field names as words for a message: "internal diameter (mm)".
/// Items as a sentence lists them: "a", "a and b", "a, b and c".
pub(crate) fn and_list<S: AsRef<str>>(items: &[S]) -> String {
    match items {
        [] => String::new(),
        [only] => only.as_ref().to_owned(),
        [rest @ .., last] => format!(
            "{} and {}",
            rest.iter()
                .map(AsRef::as_ref)
                .collect::<Vec<_>>()
                .join(", "),
            last.as_ref()
        ),
    }
}

/// Fields in a message's words, as a list (each by [`crate::metadata_labels::field_words`]).
fn fields_list<S: AsRef<str>>(fields: &[S]) -> String {
    fields
        .iter()
        .map(|f| crate::metadata_labels::field_words(f.as_ref()))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Fills the primary pipe fields the pipe does not state with their DESNZ-defined values (both
/// HEM:EPC pathways, and FHS: `merge_water_pipework`): internal location, 22 mm external and 20 mm internal diameter, insulation of 0.04 W/m·K conductivity and 0 mm thickness
/// (uninsulated; an insulated pipe states 20 mm), not reflective, water. A pipe that states one
/// diameter takes the other 2 mm apart from it (Vulcan's, as the default pair). Returns the fields
/// filled.
pub(crate) fn fill_primary_pipe(pipe: &mut Map<String, Value>) -> Vec<&'static str> {
    let stated = |pipe: &Map<String, Value>, field: &str| pipe.get(field).and_then(Value::as_f64);
    let (external, internal) = match (
        stated(pipe, "external_diameter_mm"),
        stated(pipe, "internal_diameter_mm"),
    ) {
        (Some(e), Some(i)) => (e, i),
        (Some(e), None) => (e, e - 2.0),
        (None, Some(i)) => (i + 2.0, i),
        (None, None) => (22.0, 20.0),
    };
    let mut filled = Vec::new();
    for (field, value) in [
        ("location", json!("internal")),
        ("external_diameter_mm", json!(external)),
        ("internal_diameter_mm", json!(internal)),
        ("insulation_thermal_conductivity", json!(0.04)),
        ("insulation_thickness_mm", json!(0)),
        ("surface_reflectivity", json!(false)),
        ("pipe_contents", json!("water")),
    ] {
        if pipe.get(field).is_none_or(Value::is_null) {
            pipe.insert(field.into(), value);
            filled.push(field);
        }
    }
    filled
}

/// method-note: epc-primary-pipe. A cylinder heated by a separate (wet) heat source has primary
/// pipework (DESNZ-defined). With none stated or drawn, it takes one pipe of the default values
/// ([`fill_primary_pipe`]) whose length is the horizontal run plus the storey height of each
/// storey between the heat source and the cylinder (DESNZ-defined). Both are taken from where
/// their Systems rows are drawn: the horizontal run is the plan distance along x plus along y,
/// and the storeys are those between their floors. The storey count has no default, so a row
/// not placed (no coords, or still where the editor added it) is `E_EPC_PRIMARY_PIPE_NOT_PLACED`
/// naming it, and takes no pipe. One row for both, or a run of HEM's 0.05 m minimum or less, is
/// one unit: no pipe.
///
/// The one owner of whether a cylinder has primary pipework: overheating reads the converted
/// model's `primary_pipework`, not the CSV. The editor's auto-pipe (`planPrimaryPipeworkByPair`,
/// geometry-editor `lib/mvhrDuctwork.ts`) is not a second copy of this rule: it draws Water
/// Pipework rows, which are stated pipework with their own lengths, so this rule never runs for them.
pub(crate) fn derive_primary_pipework(
    model: &mut Value,
    csv: &Rows,
    notices: &mut Vec<SchemaOmission>,
    errors: &mut Vec<ValidationError>,
) {
    let heat_sources = model["HeatSourceWet"].clone();
    for (name, source) in model
        .get_mut("HotWaterSource")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        if !matches!(
            source["type"].as_str(),
            Some("StorageTank" | "SmartHotWaterTank")
        ) || source.get("primary_pipework").is_some_and(|p| !p.is_null())
        {
            continue;
        }
        let Some(heater) = source["HeatSource"]
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(_, h)| h["type"] == "HeatSourceWet")
            // A link to no heat source of the model is its own error, and has no distance.
            .find_map(|(_, h)| {
                let link = h["name"].as_str()?;
                heat_sources.get(link).map(|_| link.to_string())
            })
        else {
            continue;
        };
        let (tank_row, tank) = crate::hemie::system_position(csv, "HotWaterSource", name);
        let (heater_row, heat_source) =
            crate::hemie::system_position(csv, "HeatSourceWet", &heater);
        if tank_row.is_some() && tank_row == heater_row {
            continue;
        }
        let path = json_pointer(&["HotWaterSource", name, "primary_pipework"]);
        let (Some((a, la)), Some((b, lb))) = (tank, heat_source) else {
            // Each one to place, with why it has no place yet: no position in the file, or the editor's own.
            let to_place = |noun: &str, at: Option<_>, row: Option<&str>, entry: &str| {
                let drawn = csv.get("Systems").into_iter().flatten().any(|r| {
                    r.get("Name").and_then(Value::as_str) == row
                        && !crate::builder::coords_of(r).is_empty()
                });
                at.is_none()
                    .then(|| (format!("{noun} '{}'", row.unwrap_or(entry)), drawn))
            };
            let unplaced: Vec<(String, bool)> = [
                to_place("heat source", heat_source, heater_row, &heater),
                to_place("cylinder", tank, tank_row, name),
            ]
            .into_iter()
            .flatten()
            .collect();
            let capitalized = |words: &str| format!("{}{}", words[..1].to_uppercase(), &words[1..]);
            let why = match unplaced.as_slice() {
                [(a, true), (b, true)] => format!(
                    "{} and {b} are still where Vulcan put them.",
                    capitalized(a)
                ),
                each => each
                    .iter()
                    .map(|(what, drawn)| {
                        let state = if *drawn {
                            "is still where Vulcan put it"
                        } else {
                            "has no position yet"
                        };
                        format!("{} {state}.", capitalized(what))
                    })
                    .collect::<Vec<_>>()
                    .join(" "),
            };
            let places = if unplaced.len() == 1 {
                "it to its place"
            } else {
                "them to their places"
            };
            let message = format!("{why} Move {places} on the plan, or draw the primary pipework, so that Vulcan has the pipe length.");
            // On the plant to drag: the heat source when only it is not placed.
            let at = match (tank, heat_source) {
                (Some(_), None) => json_pointer(&["HeatSourceWet", &heater]),
                _ => json_pointer(&["HotWaterSource", name]),
            };
            errors.push(error("E_EPC_PRIMARY_PIPE_NOT_PLACED", at, message));
            continue;
        };
        let mut length = (a[0] - b[0]).abs() + (a[1] - b[1]).abs();
        for level in la.min(lb)..la.max(lb) {
            match crate::hemie::storey_height(csv, level) {
                Some(h) => length += h,
                None => notices.push(notice(&path, format!("Floor {level} has no wall with a height, so the primary pipework of cylinder '{name}' counts no height for it. Draw the floor's walls."))),
            }
        }
        let how = match (la - lb).abs() {
            0 => "on the same floor".to_string(),
            1 => "one floor apart".to_string(),
            n => format!("{n} floors apart"),
        };
        let how = format!(
            "the drawn distance from {} to the cylinder, {how}",
            heat_source_ref(&heater)
        );
        let length = (length * 100.0).round() / 100.0;
        if length <= 0.05 {
            continue;
        }
        let mut pipe = Map::new();
        pipe.insert("length".into(), json!(length));
        fill_primary_pipe(&mut pipe);
        source["primary_pipework"] = json!([pipe]);
        notices.push(notice(&path, format!("Cylinder '{name}' is heated by {} and no primary pipework is drawn, so it takes the default pipe: {length} m long ({how}), internal, 22 mm external and 20 mm internal diameter, uninsulated, carrying water. Draw the primary pipework to state its real run, size and insulation.", heat_source_ref(&heater))));
    }
}

/// Each primary pipe takes the default for each pipe field it does not state, reported, and
/// must state every other field the target schema's pipe definition requires (its length),
/// named in one error per pipe (the builder names its Water Pipework row).
pub(crate) fn check_primary_pipework(
    model: &mut Value,
    schema: &Value,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    for (cylinder, source) in model
        .get_mut("HotWaterSource")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        for (i, pipe) in source
            .get_mut("primary_pipework")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
            .enumerate()
        {
            let Some(pipe) = pipe.as_object_mut() else {
                continue;
            };
            let filled = fill_primary_pipe(pipe);
            if !filled.is_empty() {
                let path = json_pointer(&[
                    "HotWaterSource",
                    cylinder,
                    "primary_pipework",
                    &i.to_string(),
                ]);
                // Each default with its value and unit, as the pipe's fields show it.
                let values: Vec<String> = filled
                    .iter()
                    .map(|field| {
                        let value = &pipe[*field];
                        let shown = match (*field, value) {
                            ("insulation_thermal_conductivity", v) => format!("{v} W/m·K"),
                            (
                                "insulation_thickness_mm"
                                | "external_diameter_mm"
                                | "internal_diameter_mm",
                                v,
                            ) => format!("{v} mm"),
                            ("surface_reflectivity", Value::Bool(reflective)) => (if *reflective {
                                "reflective"
                            } else {
                                "not reflective"
                            })
                            .to_string(),
                            (_, Value::String(text)) => text.clone(),
                            (_, v) => v.to_string(),
                        };
                        derived.push(crate::DerivedDefault {
                            from: None,
                            stated: false,
                            path: path.clone(),
                            field: (*field).into(),
                            value: value.clone(),
                        });
                        format!("{} {shown}", fields_list(&[field]))
                    })
                    .collect();
                let names: Vec<String> = filled.iter().map(|f| fields_list(&[f])).collect();
                let stated_not = match names.split_last() {
                    Some((last, rest)) if !rest.is_empty() => {
                        format!("{} or {last}", rest.join(", "))
                    }
                    _ => names.join(""),
                };
                notices.push(notice(&path, format!("This primary pipe of cylinder '{cylinder}' states no {stated_not}, so it uses these defaults: {}. State these values on the pipe to change the defaults.", values.join(", "))));
            }
        }
    }
    let pipe_def = schema["$defs"]
        .as_object()
        .into_iter()
        .flatten()
        .find(|(name, _)| name.ends_with("input_output__input__WaterPipework"))
        .map(|(_, def)| def);
    let properties = pipe_def.map_or(&Value::Null, |def| &def["properties"]);
    let required: Vec<&str> = pipe_def
        .and_then(|def| def["required"].as_array())
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    for (cylinder, source) in model["HotWaterSource"].as_object().into_iter().flatten() {
        for (i, pipe) in source["primary_pipework"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            // Each named by its schema title ("length"), as a sentence reads it.
            let missing: Vec<String> = required
                .iter()
                .filter(|field| pipe.get(**field).is_none_or(Value::is_null))
                .map(|field| {
                    properties[*field]["title"]
                        .as_str()
                        .map_or_else(|| fields_list(&[field]), str::to_lowercase)
                })
                .collect();
            if !missing.is_empty() {
                errors.push(error(
                    "E_REQUIRED_INPUT",
                    json_pointer(&["HotWaterSource", cylinder, "primary_pipework", &i.to_string()]),
                    format!("This primary pipe of cylinder '{cylinder}' needs its {needs}, and HEM:EPC has no default. State its {needs} on the pipe.", needs = and_list(&missing)),
                ));
            }
        }
    }
}

/// A field the named entry must have: its own field, the same fact in its product's row, and
/// the value.
type Need = (&'static str, &'static str, &'static str);

/// Cooling from a heat pump: an air-to-air one for split air cooling, air-to-water for fan coils
/// (HEM Core 2.0.0a4 `cooling_heat_pump` raises for any other).
const AIR_COOLING: &[Need] = &[
    ("type", "", "HeatPump"),
    ("source_type", "sourceType", "OutsideAir"),
    ("sink_type", "sinkType", "Air"),
];
/// Warm air from a heat pump: an air-to-air one (HEM Core `heat_pump` raises for any other).
const WARM_AIR: &[Need] = &[("type", "", "HeatPump"), ("sink_type", "sinkType", "Air")];
const FAN_COIL_COOLING: &[Need] = &[
    ("type", "", "HeatPump"),
    ("source_type", "sourceType", "OutsideAir"),
    ("sink_type", "sinkType", "Water"),
];

/// References between full-input systems that the JSON schema cannot check: the referring
/// section, the referring system's type (None: any), the reference's pointer inside it, the
/// section it names, and what the named entry must be. A meta system's members are checked
/// as well.
type SystemReference = (
    &'static str,
    Option<&'static str>,
    &'static str,
    &'static str,
    &'static [Need],
);
const SYSTEM_REFERENCES: [SystemReference; 7] = [
    (
        "SpaceHeatSystem",
        None,
        "/HeatSourceWarmAir",
        "/HeatSourceWarmAir",
        &[],
    ),
    // Only what the heat source must be: a link to none is the builder's
    // (`report_unresolved_space_heat_links`).
    (
        "SpaceHeatSystem",
        Some("WarmAir"),
        "/HeatSource/name",
        "/HeatSourceWet",
        WARM_AIR,
    ),
    (
        "SpaceHeatSystem",
        None,
        "/FlueConfig/PassiveDuct",
        "/InfiltrationVentilation/PassiveDucts",
        &[],
    ),
    (
        "HeatSourceWet",
        None,
        "/integrated_space_heat_system/FlueConfig/PassiveDuct",
        "/InfiltrationVentilation/PassiveDucts",
        &[],
    ),
    (
        "SpaceCoolSystem",
        Some("HeatPumpAirCooling"),
        "/HeatSourceWet",
        "/HeatSourceWet",
        AIR_COOLING,
    ),
    (
        "SpaceCoolSystem",
        Some("HeatPumpFanCoilCooling"),
        "/HeatSourceWet",
        "/HeatSourceWet",
        FAN_COIL_COOLING,
    ),
    // A cooling system of any other type names no heat source; this catches a dangling one.
    (
        "SpaceCoolSystem",
        None,
        "/HeatSourceWet",
        "/HeatSourceWet",
        &[],
    ),
];

/// A cylinder's immersion heater that states `pv_diverter` true takes surplus PV through a
/// diverter on its electricity supply (`EnergySupply.<supply>.diverter`). Another heat source,
/// or a second diverter on one supply, is an error naming it.
pub(crate) fn map_pv_diverter(model: &mut Value, errors: &mut Vec<ValidationError>) {
    let mut diverters: Vec<(String, String, String)> = Vec::new();
    for (cylinder, source) in model
        .get_mut("HotWaterSource")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        for (name, heat_source) in source
            .get_mut("HeatSource")
            .and_then(Value::as_object_mut)
            .into_iter()
            .flatten()
        {
            let Some(heat_source) = heat_source.as_object_mut() else {
                continue;
            };
            if heat_source.remove("pv_diverter") != Some(json!(true)) {
                continue;
            }
            let path = json_pointer(&["HotWaterSource", cylinder, "HeatSource", name]);
            if heat_source.get("type") != Some(&json!("ImmersionHeater")) {
                errors.push(error("E_PV_DIVERTER", path, format!("Cylinder '{cylinder}': heat source '{name}' states a PV diverter, which only an immersion heater takes. Remove the PV diverter from the heat source.")));
                continue;
            }
            match heat_source.get("EnergySupply").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                Some(supply) => diverters.push((path, name.clone(), supply.to_string())),
                None => errors.push(error("E_PV_DIVERTER", path, format!("Cylinder '{cylinder}': immersion heater '{name}' has a PV diverter and no energy supply. Choose its energy supply."))),
            }
        }
    }
    for (path, name, supply) in diverters {
        match model
            .pointer_mut(&json_pointer(&["EnergySupply", &supply]))
            .filter(|e| e["fuel"] == "electricity" && e.get("diverter").is_none())
        {
            Some(entry) => entry["diverter"] = json!({ "HeatSource": name }),
            None => errors.push(error("E_PV_DIVERTER", path, format!("Immersion heater '{name}' states a PV diverter, but its supply '{supply}' is not an electricity supply or already has one. Give one immersion heater on an electricity supply the diverter."))),
        }
    }
}

/// The room heaters whose product gives auxiliary power fields (even 0): each takes an
/// auxiliary energy supply, as the wrapper rejects one without
/// (`validate_power_aux_needs_supply`). A back boiler's integrated room heater takes the back
/// boiler's product. Their paths, for the required-input check and the single-supply fill.
pub(crate) fn aux_room_heaters(
    model: &Value,
    db: &crate::epc_products::ProductDatabase,
) -> Vec<Vec<String>> {
    let own = model["SpaceHeatSystem"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(name, s)| (vec!["SpaceHeatSystem".to_string(), name.clone()], s));
    let integrated = model["HeatSourceWet"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, s)| s["type"] == "BackBoiler")
        .map(|(name, s)| {
            (
                vec![
                    "HeatSourceWet".to_string(),
                    name.clone(),
                    "integrated_space_heat_system".to_string(),
                ],
                s,
            )
        });
    own.chain(integrated)
        .filter(|(_, owner)| {
            owner["product_id"]
                .as_u64()
                .and_then(|id| db.products.get(&id))
                .filter(|product| product.table == "RoomHeater")
                .is_some_and(|product| {
                    [
                        "power_aux_burner_w",
                        "power_aux_blower_w",
                        "power_aux_standby_w",
                    ]
                    .iter()
                    .any(|f| {
                        product
                            .fields
                            .get(*f)
                            .is_some_and(|v| !v.is_empty() && v != "NULL")
                    })
                })
        })
        .map(|(segments, _)| segments)
        .collect()
}

/// The system catalogue's fail-loud rules: a system type the converter cannot express is an
/// error naming it, and a reference between systems must name an entry of the right type.
pub(crate) fn check_system_catalogue(
    model: &Value,
    db: &crate::epc_products::ProductDatabase,
    errors: &mut Vec<ValidationError>,
) {
    for (zone, zone_value) in model["Zone"].as_object().into_iter().flatten() {
        for (name, element) in zone_value["BuildingElement"]
            .as_object()
            .into_iter()
            .flatten()
        {
            let kind = element["type"].as_str().unwrap_or_default();
            if !kind.ends_with("AdjacentUnconditionedZone") {
                continue;
            }
            let path = json_pointer(&["Zone", zone, "BuildingElement", name]);
            let named = element["ZoneUnconditioned"].as_str().unwrap_or_default();
            // An existing building's is refused (`unsupported::check`).
            if crate::takes_hemie_form(ModelProfile::Epc, model["IsExistingBuilding"] == true) {
                continue;
            }
            if model["ZoneUnconditioned"].get(named).is_none() {
                // The editor offers the model's only unconditioned zone.
                errors.push(ValidationError {
                    fix: Some(IssueFix::Link),
                    ..error(
                        "E_EPC_SYSTEM_REFERENCE",
                        format!("{path}/ZoneUnconditioned"),
                        format!("Element '{name}' ({kind}) names unconditioned zone '{named}', which the model does not have. Add an unconditioned zone system with that name, or choose another zone."),
                    )
                });
            }
        }
    }
    // method-note: epc-unsupported-heating
    // The choices this target cannot run, with their reasons: one owner, which the editor reads too.
    crate::unsupported::check(model, db, errors);
    // A room heater whose product gives auxiliary power fields states the supply for them.
    for segments in aux_room_heaters(model, db) {
        let at: Vec<&str> = segments.iter().map(String::as_str).collect();
        if model
            .pointer(&json_pointer(&at))
            .is_some_and(|h| h["EnergySupply_aux"].as_str().is_none())
        {
            errors.push(error(
                "E_REQUIRED_INPUT",
                format!("{}/EnergySupply_aux", json_pointer(&at)),
                format!("The product of room heater '{}' gives auxiliary power fields. Choose its auxiliary energy supply.", at[1]),
            ));
        }
    }
    for (section, kind, field, target, needs) in SYSTEM_REFERENCES {
        for (name, system) in model[section].as_object().into_iter().flatten() {
            let system_kind = system["type"].as_str().unwrap_or_default();
            if kind.is_some_and(|kind| kind != system_kind) {
                continue;
            }
            let Some(reference) = system.pointer(field).and_then(Value::as_str) else {
                continue;
            };
            // The reference in words: the last named part of its path.
            let field_name = match field
                .trim_end_matches("/name")
                .rsplit('/')
                .next()
                .unwrap_or_default()
            {
                "HeatSourceWarmAir" => "warm air heat source",
                "HeatSource" | "HeatSourceWet" => "heat source",
                "PassiveDuct" => "flue duct",
                other => other,
            };
            let path = format!("{}{field}", json_pointer(&[section, name]));
            let Some(entry) = model.pointer(target).and_then(|e| e.get(reference)) else {
                if section == "SpaceHeatSystem" && field == "/HeatSource/name" {
                    continue;
                }
                // What the assessor typed, in curly quotes: no row renames it (UI_Conventions §7).
                let message = if reference.trim().is_empty() {
                    format!("'{name}' names no {field_name}. Choose the {field_name}.")
                } else {
                    format!("'{name}' names {field_name} “{reference}”, but the model has no {field_name} of that name. Add the {field_name}, or correct the name.")
                };
                errors.push(error("E_EPC_SYSTEM_REFERENCE", path, message));
                continue;
            };
            let product = entry["product_id"]
                .as_u64()
                .and_then(|id| db.products.get(&id));
            // The product's row is the fact; the authored field stands in when there is none.
            let found: Vec<&str> = needs
                .iter()
                .map(|(own, product_field, _)| {
                    product
                        .and_then(|p| p.fields.get(*product_field))
                        .map(String::as_str)
                        .or_else(|| entry[*own].as_str())
                        .unwrap_or("none")
                })
                .collect();
            if needs
                .iter()
                .zip(&found)
                .any(|(need, found)| need.2 != *found)
            {
                // A heat source of the wrong type is named by its type alone.
                let needed_type = needs
                    .iter()
                    .find(|need| need.0 == "type")
                    .map(|need| need.2);
                let words = |values: Vec<&str>| {
                    let of = |key: &str| {
                        needs
                            .iter()
                            .zip(&values)
                            .find(|(need, _)| need.0 == key)
                            .map(|(_, v)| *v)
                    };
                    let kind = of("type").unwrap_or("none");
                    if needed_type.is_some_and(|t| t != kind) {
                        return heat_source_words(kind, None, None);
                    }
                    heat_source_words(kind, of("source_type"), of("sink_type"))
                };
                let (section_words, kind_words) = (
                    system_section_words(section),
                    system_kind_words(system_kind),
                );
                errors.push(error("E_EPC_SYSTEM_REFERENCE", path, format!("{section_words} '{name}' ({kind_words}) takes its {field_name} from {}, which is {}. It needs {}. Link a heat source of that kind.", if target == "/HeatSourceWet" { heat_source_ref(reference) } else { format!("'{reference}'") }, words(found.clone()), words(needs.iter().map(|n| n.2).collect()))));
            }
        }
    }
    for section in ["SpaceHeatSystem", "SpaceCoolSystem"] {
        let systems = &model[section];
        for (name, system) in systems.as_object().into_iter().flatten() {
            for (i, member) in system["members"]
                .as_array()
                .into_iter()
                .flatten()
                .enumerate()
            {
                let reference = member[section].as_str().unwrap_or_default();
                if systems.get(reference).is_none() {
                    errors.push(error(
                        "E_EPC_SYSTEM_REFERENCE",
                        json_pointer(&[section, name, "members", &i.to_string(), section]),
                        if reference.trim().is_empty() {
                            format!(
                                "{} '{name}' has a member with no name. Choose the member, or remove the member.",
                                system_section_words(section)
                            )
                        } else {
                            format!(
                                "{} '{name}' has member “{reference}”, but the model has no {} of that name. Add the member, or correct the name.",
                                system_section_words(section),
                                crate::metadata_labels::section_words(section)
                            )
                        },
                    ));
                }
            }
        }
    }
}

/// The plan length of a row drawn as a line: the sum of its segments, or `None` for a point or a
/// line still where the editor put it ([`at_default_coords`]).
pub(crate) fn plan_length(row: &BTreeMap<String, Value>) -> Option<f64> {
    let points = plan_points(row);
    (points.len() >= 2 && !at_default_coords(row)).then(|| {
        points
            .windows(2)
            .map(|p| (p[1][0] - p[0][0]).hypot(p[1][1] - p[0][1]))
            .sum()
    })
}

/// Whether a row's coords are still the ones the editor gave it when it added the row for the
/// user (`_default_coords` in its extra_json, `[[x, y, z], ...]`). The user has not drawn or
/// placed it, so a length or position read from them is not drawn. A move or resize changes the
/// coords, and the drawing then states them.
pub(crate) fn at_default_coords(row: &BTreeMap<String, Value>) -> bool {
    let Some(default) = row
        .get("extra_json")
        .and_then(|extra| extra.get(crate::parser::DEFAULT_COORDS_MARKER))
        .and_then(Value::as_array)
    else {
        return false;
    };
    let coords: Vec<Vec<f64>> = crate::builder::coords_of(row)
        .iter()
        .map(|p| vec![p.x, p.y, p.z])
        .collect();
    // The CSV writes coords to 3 decimals.
    coords.len() == default.len()
        && coords.iter().zip(default).all(|(at, stated)| {
            let stated: Vec<f64> = stated
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_f64)
                .collect();
            at.len() == stated.len() && at.iter().zip(&stated).all(|(a, b)| (a - b).abs() < 0.0015)
        })
}

fn plan_points(row: &BTreeMap<String, Value>) -> Vec<[f64; 2]> {
    crate::builder::coords_of(row)
        .iter()
        .map(|p| [p.x, p.y])
        .collect()
}

/// `hemie`: the model takes the HEMIE form (`takes_hemie_form`), so its rooms in the roof are HEMIE's.
pub(crate) fn storeys(csv: &Rows, hemie: bool) -> Option<usize> {
    let stated = csv.get("Metadata").into_iter().flatten().find_map(|row| {
        match crate::builder::extract_metadata_field(row) {
            (Some(name), Some(value)) if name == "General_storeys_in_dwelling" => value
                .as_f64()
                .or_else(|| crate::builder::parse_finite(value.as_str()?)),
            _ => None,
        }
    });
    if let Some(n) = stated {
        return Some(n as usize);
    }
    // A space labelled in the room in the roof is not on a storey of its own.
    let (drawn, roof_rooms) = drawn_storeys(csv, hemie);
    let labels: std::collections::BTreeSet<String> = csv
        .get("Space Labels")
        .into_iter()
        .flatten()
        .filter_map(|row| row.get("storey"))
        .filter(|storey| {
            let level = storey
                .as_f64()
                .or_else(|| crate::builder::parse_finite(storey.as_str()?));
            !roof_rooms.iter().any(|r| level == Some(*r as f64))
        })
        .map(Value::to_string)
        .collect();
    let counted = labels.len().max(drawn);
    (counted > 0).then_some(counted)
}

/// The dwelling's storeys with a drawn wall line (an external, party or sheltered wall),
/// counting a basement. A gable, whose top follows the roof, belongs to the roof; a dormer's
/// or an editor part's (roof, bay, conservatory) walls belong to that part; and a top floor that
/// is a room in the roof is not a storey, so a bungalow with rooms in the roof counts one storey.
/// Which floors those are differs by form. HEMIE has no heated roof over a storey, so on an
/// existing building a floor wholly under heated slopes is a room (`hemie::roof_rooms`),
/// at any wall height. The full form takes storeys under heated slopes, so on a new build only an
/// attic is (`hemie::attic_rooms`). Returns the count and the floors that hold rooms in the roof only.
fn drawn_storeys(csv: &Rows, existing: bool) -> (usize, std::collections::BTreeSet<i64>) {
    use crate::hemie;
    let els = hemie::elements(csv);
    let (walls, room_floors) = if existing {
        let walls = hemie::room_rule_walls(&els);
        let floors = hemie::room_floors(&walls, &hemie::drawn_roof_rooms(&els, &walls));
        (walls, floors)
    } else {
        let walls: Vec<(&hemie::El, hemie::Kind)> = els
            .iter()
            .filter_map(|e| Some((e, hemie::wall_kind(e)?)))
            .filter(|(e, kind)| e.num("pitch").is_none_or(|p| hemie::wall_pitch(*kind, p)))
            .collect();
        let planes: Vec<&hemie::El> = els.iter().filter(|e| hemie::is_plane(e)).collect();
        let lowest = hemie::lowest_storey(&els, &walls);
        let floors = hemie::room_floors(&walls, &hemie::attic_rooms(&walls, &planes, lowest));
        (walls, floors)
    };
    let levels: std::collections::BTreeSet<i64> = walls
        .iter()
        .filter(|(w, _)| !w.has_profile() && w.get("hemie_bundle").is_none())
        .map(|(w, _)| w.level)
        .filter(|l| !room_floors.contains(l))
        .collect();
    (levels.len(), room_floors)
}

/// The angle (degrees) between two party walls' outward unit normals.
fn party_gap(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] * b[0] + a[1] * b[1])
        .clamp(-1.0, 1.0)
        .acos()
        .to_degrees()
}

/// Two party walls face one way, one side of the dwelling: short of `party_side_deg` (30°) apart
/// (`angle_limits`, `short_of_limit`), so a wall drawn at the limit is another side at every bearing.
pub(crate) fn party_one_side(a: [f64; 2], b: [f64; 2]) -> bool {
    let limit = crate::shared_tables::GEOMETRY.angle_limits.party_side_deg;
    crate::shared_tables::short_of_limit(party_gap(a, b), limit)
}

/// Two sides of party walls are opposite: within `party_side_deg` of opposite (`within_limit`).
pub(crate) fn party_opposite(a: [f64; 2], b: [f64; 2]) -> bool {
    let limit = crate::shared_tables::GEOMETRY.angle_limits.party_side_deg;
    crate::shared_tables::within_limit(180.0 - party_gap(a, b), limit)
}

/// Built form from party walls, by the sides of the dwelling they are on: none is detached,
/// one side is semi-detached or end terrace, two opposite sides is mid terrace. A stepped
/// party wall on one side faces the same way, so it is one side. Returns the built form and
/// the side count, or why the built form is the user's to state: party floors (flat or
/// maisonette), a single storey (bungalow, when the schema has it), sides that are neither
/// one nor opposite, or a party wall with no plan line. A park home is never derived.
pub(crate) fn build_type_from_party_walls(
    csv: &Rows,
    allowed: &[String],
    hemie: bool,
) -> Result<(&'static str, usize), String> {
    let state = |why: String| format!("{why} Choose the built form in Global Settings > Property.");
    let mut walls = Vec::new();
    let mut midpoints = Vec::new();
    for row in csv.values().flatten() {
        let points = plan_points(row);
        let ty = row.get("Type").and_then(Value::as_str).unwrap_or_default();
        if points.len() == 2 && ty == "BuildingElementOpaque" {
            midpoints.push([
                (points[0][0] + points[1][0]) / 2.0,
                (points[0][1] + points[1][1]) / 2.0,
            ]);
        }
        let party_floor = row
            .get("extra_json")
            .and_then(|extra| extra.get(crate::parser::PARTY_ELEMENT_MARKER))
            .and_then(Value::as_bool)
            == Some(true);
        let pitch = row.get("pitch").and_then(Value::as_f64);
        let horizontal = pitch.is_some_and(|p| !(60.0..=120.0).contains(&p));
        let name = row.get("Name").and_then(Value::as_str).unwrap_or_default();
        if party_floor || (ty == "BuildingElementPartyWall" && horizontal) {
            return Err(state(format!(
                "'{name}' is a party floor or ceiling, so the dwelling is a flat or maisonette."
            )));
        }
        if ty != "BuildingElementPartyWall" {
            continue;
        }
        let [a, b] = points.as_slice() else {
            return Err(state(format!(
                "Party wall '{name}' has no plan line, so the built form cannot be derived."
            )));
        };
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let length = dx.hypot(dy);
        if length == 0.0 {
            return Err(state(format!(
                "Party wall '{name}' has zero length, so the built form cannot be derived."
            )));
        }
        walls.push((
            [-dy / length, dx / length],
            [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0],
        ));
    }
    if midpoints.is_empty() && !walls.is_empty() {
        return Err(state(
            "No wall has a plan line, so the sides the party walls are on cannot be found.".into(),
        ));
    }
    let n = midpoints.len().max(1) as f64;
    let centre = midpoints
        .iter()
        .fold([0.0, 0.0], |c, m| [c[0] + m[0] / n, c[1] + m[1] / n]);
    // Outward unit normal of each party wall; walls facing one way are one side (`party_one_side`).
    let mut sides: Vec<[f64; 2]> = Vec::new();
    for (normal, mid) in walls {
        let outward = if normal[0] * (mid[0] - centre[0]) + normal[1] * (mid[1] - centre[1]) < 0.0 {
            [-normal[0], -normal[1]]
        } else {
            normal
        };
        if !sides.iter().any(|s| party_one_side(*s, outward)) {
            sides.push(outward);
        }
    }
    let built_form = match sides.as_slice() {
        [] => "detached",
        [_] => "semi_detached_end_terrace",
        [a, b] if party_opposite(*a, *b) => "mid_terrace",
        _ => {
            return Err(state(format!(
                "The party walls are on {} sides that are not opposite, so the built form is not clear.",
                sides.len()
            )))
        }
    };
    if allowed.iter().any(|v| v == "bungalow") && storeys(csv, hemie).is_none_or(|n| n <= 1) {
        return Err(state(
            "The dwelling has one storey (or none is drawn or stated), so Vulcan cannot tell a house from a bungalow."
                .into(),
        ));
    }
    Ok((built_form, sides.len()))
}

/// One place EPC requires a HEM Database product: the model path, the discriminator values
/// whose definition requires `product_id` (`None`: every object there), and the values of a
/// field that select an inline definition with no product instead.
pub(crate) struct SlotRule {
    pub path: &'static [&'static str],
    pub requires: Option<(&'static str, &'static [&'static str])>,
    pub inline: Option<(&'static str, &'static [&'static str])>,
}

const fn slot(
    path: &'static [&'static str],
    requires: Option<(&'static str, &'static [&'static str])>,
) -> SlotRule {
    SlotRule {
        path,
        requires,
        inline: None,
    }
}

/// Every full-input (`epc`) definition of the Orchestrator 0.13.2a0 schema whose `required`
/// lists `product_id`, at the model path that reaches it. `slot_table_matches_the_schema`
/// fails when the vendored schema and this table differ. A `MixerShower` stays inline
/// (`ShowerMixerProduct` is an alternative, not a requirement) unless it is an air pressure shower
/// (`allow_low_flowrate`), which is the database's air powered shower (`epc_products`).
pub(crate) const PRODUCT_SLOTS: &[SlotRule] = &[
    slot(
        &["HeatSourceWet", "*"],
        Some((
            "type",
            &[
                "BackBoiler",
                "Boiler",
                "DirectElectricBoiler",
                "HIU",
                "HeatBattery",
                "HeatPump",
                "PrimaryThermalStore",
                "SolidFuelBoiler",
            ],
        )),
    ),
    // A heat network supply given as an object (a string names an EnergySupply instead).
    slot(&["HeatSourceWet", "*", "EnergySupply"], None),
    slot(&["HeatSourceWet", "*", "EnergySupply_heat_network"], None),
    slot(
        &["HeatSourceWet", "*", "HeatSource", "*"],
        Some(("type", &["HeatPump_HWOnly"])),
    ),
    slot(
        &["HeatSourceWarmAir", "*"],
        Some(("type", &["WarmAirCombustion", "WarmAirElectric"])),
    ),
    slot(
        &["SpaceHeatSystem", "*"],
        Some((
            "type",
            &[
                "CombustionRoomHeater",
                "ElecStorageHeater",
                "InstantElecHeater",
            ],
        )),
    ),
    slot(
        &["SpaceHeatSystem", "*", "emitters", "*"],
        Some(("wet_emitter_type", &["fancoil", "radiator", "ufh"])),
    ),
    // Intermittent MEV and PIV stay inline (`$defs/MechanicalVentilationWithoutHeatRecovery`).
    SlotRule {
        path: &["InfiltrationVentilation", "MechanicalVentilation", "*"],
        requires: None,
        inline: Some((
            "vent_type",
            &["Intermittent MEV", "Positive input ventilation"],
        )),
    },
    slot(
        &["HotWaterSource", "*"],
        Some(("type", &["HeatPump_HWOnly", "SmartHotWaterTank"])),
    ),
    slot(
        &["HotWaterSource", "*", "HeatSource", "*"],
        Some(("type", &["HeatPump_HWOnly", "SolarThermalSystem"])),
    ),
    slot(&["HotWaterSource", "*", "flue_gas_heat_recovery"], None),
    slot(
        &["PreHeatedWaterSource", "preheated tank", "HeatSource", "*"],
        Some(("type", &["HeatPump_HWOnly", "SolarThermalSystem"])),
    ),
    slot(&["WWHRS", "*"], Some(("type", &["WWHRS_Instantaneous"]))),
    slot(
        &["HotWaterDemand", "Shower", "*"],
        Some(("type", &["MixerShower"])),
    ),
    slot(
        &["EnergySupply", "*", "ElectricBattery"],
        Some(("type", &["stationary"])),
    ),
    slot(
        &["EnergySupply", "*", "ElectricBattery", "*"],
        Some(("type", &["stationary"])),
    ),
    slot(
        &["Zone", "*", "BuildingElement", "*", "has_smart_air_brick"],
        None,
    ),
    slot(
        &["Zone", "*", "BuildingElement", "*", "treatment", "*"],
        None,
    ),
];

pub(crate) fn collect<'a>(
    value: &'a mut Value,
    pattern: &[&str],
    path: Vec<String>,
    out: &mut Vec<(Vec<String>, &'a mut Value)>,
) {
    let Some((head, rest)) = pattern.split_first() else {
        out.push((path, value));
        return;
    };
    let children: Vec<(String, &mut Value)> = match (value, *head) {
        (Value::Object(map), "*") => map.iter_mut().map(|(k, v)| (k.clone(), v)).collect(),
        (Value::Object(map), key) => map
            .get_mut(key)
            .map(|v| vec![(key.to_string(), v)])
            .unwrap_or_default(),
        (Value::Array(items), "*") => items
            .iter_mut()
            .enumerate()
            .map(|(i, v)| (i.to_string(), v))
            .collect(),
        _ => Vec::new(),
    };
    for (key, child) in children {
        let mut next = path.clone();
        next.push(key);
        collect(child, rest, next, out);
    }
}

#[cfg(test)]
mod tests {
    /// A cylinder that a hot-water-only heat pump heats asks for its heat exchanger surface area
    /// on its field, so the wrapper's refusal (with its model keys) never reaches the assessor.
    #[test]
    fn a_heat_pump_cylinder_asks_for_its_coil_area() {
        let mut model = json!({"HotWaterSource": {
            "hw": {"type": "StorageTank", "HeatSource": {"hwo_hp": {"type": "HeatPump_HWOnly"}}},
            "stated": {"type": "StorageTank", "heat_exchanger_surface_area": 1.5, "HeatSource": {"hwo_hp_2": {"type": "HeatPump_HWOnly"}}},
            "immersion": {"type": "StorageTank", "HeatSource": {"immersion": {"type": "ImmersionHeater"}}}
        }});
        let mut errors = Vec::new();
        check_heat_pump_coil_area(&model, &mut errors);
        // HEMIE (an existing building) refuses the same cylinder: the same error.
        let mut existing = Vec::new();
        model["IsExistingBuilding"] = json!(true);
        check_heat_pump_coil_area(&model, &mut existing);
        assert_eq!(existing.len(), 1, "{existing:?}");
        let got: Vec<(&str, &str)> = errors
            .iter()
            .map(|e| (e.path.as_str(), e.message.as_str()))
            .collect();
        assert_eq!(got, [(
            "/HotWaterSource/hw/heat_exchanger_surface_area",
            "Cylinder 'hw' has no heat exchanger surface area. HEM:EPC needs it for a cylinder that a hot-water-only heat pump heats. Enter the heat exchanger surface area of the cylinder.",
        )]);
    }

    /// Both defaults passes, in the builder's order.
    fn all_defaults(
        model: &mut Value,
        errors: &mut Vec<ValidationError>,
        notices: &mut Vec<SchemaOmission>,
        derived: &mut Vec<crate::DerivedDefault>,
    ) {
        apply_input_defaults(model, schema(), errors, derived);
        apply_desnz_defaults(model, errors, notices, derived);
    }

    /// The HEM:EPC target schema the converter loads, whose HEMIE forms give an existing
    /// building's defaults (`hemie_default`).
    fn schema() -> &'static Value {
        static SCHEMA: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
        SCHEMA.get_or_init(|| {
            serde_json::from_str(include_str!(
                "../../../data/schemas/hem_epc_orchestrator_input.schema.json"
            ))
            .unwrap()
        })
    }

    /// An element that states neither its U-value nor a thermal resistance gets one error, in plain words.
    #[test]
    fn an_element_without_u_value_or_resistance_says_so_plainly() {
        // As the HEM:EPC schema writes them: each alternative also refuses null.
        let schema = json!({"$defs": {"wall": {
            "properties": {"type": {"const": "BuildingElementOpaque"}},
            "oneOf": [
                {"properties": {"thermal_resistance_construction": {"not": {"type": "null"}}}, "required": ["thermal_resistance_construction"]},
                {"properties": {"u_value": {"not": {"type": "null"}}}, "required": ["u_value"]}]}}});
        let model = json!({"Zone": {"Z": {"BuildingElement": {"Wall": {"type": "BuildingElementOpaque"}}}}});
        let mut errors = Vec::new();
        check_element_fields(&model, &schema, &mut errors);
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].message, "Element 'Wall' needs a U-value or a thermal resistance, and HEM:EPC has no default. Enter a U-value or a thermal resistance on the element.");
        // On the U-value, where the schema's own error on them sits, naming the two: a converter
        // error carries no schema keyword.
        assert_eq!(errors[0].keyword, None);
        assert_eq!(
            errors[0].alternatives,
            ["u_value", "thermal_resistance_construction"]
        );
        assert_eq!(errors[0].path, "/Zone/Z/BuildingElement/Wall/u_value");
        // Other alternatives stay on the element, in the converter's words.
        let schema = json!({"$defs": {"wall": {
            "properties": {"type": {"const": "BuildingElementOpaque"}},
            "oneOf": [{"required": ["pitch"]}, {"required": ["orientation360"]}]}}});
        let mut errors = Vec::new();
        check_element_fields(&model, &schema, &mut errors);
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].path, "/Zone/Z/BuildingElement/Wall");
        assert!(errors[0].alternatives.is_empty());
    }

    /// A primary pipe without its length: the error names it as the schema titles it.
    #[test]
    fn a_primary_pipe_without_its_length_names_it_plainly() {
        let schema = json!({"$defs": {"hem_core__input_output__input__WaterPipework": {
            "required": ["length", "location"],
            "properties": {"length": {"title": "Length"}, "location": {}}}}});
        let mut model = json!({"HotWaterSource": {"hw cylinder": {"primary_pipework": [{}]}}});
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        check_primary_pipework(
            &mut model,
            &schema,
            &mut errors,
            &mut notices,
            &mut Vec::new(),
        );
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(
            errors[0].path,
            "/HotWaterSource/hw cylinder/primary_pipework/0"
        );
        assert_eq!(errors[0].message, "This primary pipe of cylinder 'hw cylinder' needs its length, and HEM:EPC has no default. State its length on the pipe.");
        // Three or more, as a list reads: "a, b and c".
        let schema = json!({"$defs": {"hem_core__input_output__input__WaterPipework": {
            "required": ["length", "velocity", "bend_count"],
            "properties": {"length": {"title": "Length"}, "velocity": {"title": "Velocity"},
                "bend_count": {"title": "Bend Count"}}}}});
        let mut model = json!({"HotWaterSource": {"hw cylinder": {"primary_pipework": [{}]}}});
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        check_primary_pipework(
            &mut model,
            &schema,
            &mut errors,
            &mut notices,
            &mut Vec::new(),
        );
        assert_eq!(errors[0].message, "This primary pipe of cylinder 'hw cylinder' needs its length, velocity and bend count, and HEM:EPC has no default. State its length, velocity and bend count on the pipe.");
    }

    /// The default-pipe notice gives each default's value, and each is reported for the pipe's fields.
    #[test]
    fn a_primary_pipe_notice_gives_the_defaults_it_uses() {
        let mut model = json!({"HotWaterSource": {"hw": {"primary_pipework": [{"length": 8.0}]}}});
        let (mut errors, mut notices, mut derived) = (Vec::new(), Vec::new(), Vec::new());
        check_primary_pipework(
            &mut model,
            &json!({}),
            &mut errors,
            &mut notices,
            &mut derived,
        );
        let message = &notices[0].message;
        assert!(
            message.starts_with("This primary pipe of cylinder 'hw' states no location, "),
            "{message}"
        );
        assert!(
            message.contains(" or pipe contents, so it uses these defaults: "),
            "{message}"
        );
        assert!(
            message.contains("insulation thermal conductivity 0.04 W/m·K"),
            "{message}"
        );
        assert!(
            message.contains("surface reflectivity not reflective"),
            "{message}"
        );
        let conductivity = derived
            .iter()
            .find(|d| d.field == "insulation_thermal_conductivity")
            .unwrap();
        assert_eq!(conductivity.value, json!(0.04));
        assert_eq!(conductivity.path, "/HotWaterSource/hw/primary_pipework/0");
        // A stated location leaves the notice for the rest.
        let mut model = json!({"HotWaterSource": {"hw": {"primary_pipework": [{"length": 8.0, "location": "internal"}]}}});
        let mut notices = Vec::new();
        check_primary_pipework(
            &mut model,
            &json!({}),
            &mut Vec::new(),
            &mut notices,
            &mut Vec::new(),
        );
        assert!(
            notices[0]
                .message
                .starts_with("This primary pipe of cylinder 'hw' states no external diameter, "),
            "{notices:#?}"
        );
    }

    /// A pipe that states one diameter takes the other 2 mm away from it, either way, so a stated
    /// internal diameter never exceeds a default external one.
    #[test]
    fn a_half_stated_primary_pipe_takes_its_other_diameter_from_the_stated_one() {
        let filled = |pipe: Value| {
            let mut pipe = pipe.as_object().unwrap().clone();
            fill_primary_pipe(&mut pipe);
            (
                pipe["external_diameter_mm"].as_f64(),
                pipe["internal_diameter_mm"].as_f64(),
            )
        };
        assert_eq!(
            filled(json!({"internal_diameter_mm": 25})),
            (Some(27.0), Some(25.0))
        );
        assert_eq!(
            filled(json!({"external_diameter_mm": 28})),
            (Some(28.0), Some(26.0))
        );
        assert_eq!(filled(json!({})), (Some(22.0), Some(20.0)));
    }

    /// A cylinder as the editor writes it: one coil under the picker's key, its rates stated.
    fn cylinder(heaters: Value, extra: Value) -> Value {
        let mut tank = json!({"type": "StorageTank", "HeatSource": heaters});
        for (k, v) in extra.as_object().unwrap() {
            tank[k] = v.clone();
        }
        json!({"HotWaterSource": {"Hot water": tank}})
    }

    fn coil(extra: Value) -> Value {
        let mut coil = json!({"type": "HeatSourceWet", "name": "Heat source wet", "primary_flow_rate": 10, "heat_transfer_rate_W_per_K": 200});
        for (k, v) in extra.as_object().unwrap() {
            coil[k] = v.clone();
        }
        coil
    }

    fn mapped(mut model: Value) -> (Value, Vec<(String, String)>) {
        let mut errors = Vec::new();
        map_cylinder_coils(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
        let errors = errors.into_iter().map(|e| (e.path, e.message)).collect();
        (model, errors)
    }

    #[test]
    fn a_heaters_thermostat_position_becomes_its_tank_control() {
        let (model, errors) = mapped(cylinder(
            json!({"linked_heat_source": coil(json!({"thermostat_position": 0.33}))}),
            json!({}),
        ));
        assert!(errors.is_empty(), "{errors:?}");
        let tank = &model["HotWaterSource"]["Hot water"];
        assert_eq!(
            tank["tank_controls"],
            json!([{"heat_source": "linked_heat_source", "thermostat_position": 0.33}])
        );
        assert!(tank["HeatSource"]["linked_heat_source"]
            .get("thermostat_position")
            .is_none());
    }

    /// The run fails on a heater no tank control names, so a heater with no thermostat position
    /// takes its type's default as its tank control (a coil 0.5, an immersion heater 0.33), shown
    /// as the default; a stated one wins.
    #[test]
    fn a_heater_with_no_thermostat_position_takes_the_default() {
        let mut model = cylinder(
            json!({"linked_heat_source": coil(json!({})), "immersion": {"type": "ImmersionHeater"},
                "stated": {"type": "ImmersionHeater", "thermostat_position": 0.8}}),
            json!({}),
        );
        let (mut errors, mut derived) = (Vec::new(), Vec::new());
        map_cylinder_coils(&mut model, &mut errors, &mut Vec::new(), &mut derived);
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            model["HotWaterSource"]["Hot water"]["tank_controls"],
            json!([
                {"heat_source": "stated", "thermostat_position": 0.8},
                {"heat_source": "linked_heat_source", "thermostat_position": 0.5},
                {"heat_source": "immersion", "thermostat_position": 0.33}
            ])
        );
        let shown: Vec<_> = derived
            .iter()
            .map(|d| (d.field.as_str(), d.value.clone()))
            .collect();
        assert_eq!(
            shown,
            [
                ("thermostat_position", json!(0.5)),
                ("thermostat_position", json!(0.33))
            ]
        );
    }

    /// HEM fails a thermostat below its heater: a heater stated above its type's default
    /// thermostat position takes a thermostat at its own height, shown as the default.
    #[test]
    fn a_high_heater_with_no_thermostat_takes_its_own_height() {
        let mut model = cylinder(
            json!({"immersion": {"type": "ImmersionHeater", "heater_position": 0.8},
                "low": {"type": "ImmersionHeater", "heater_position": 0.1}}),
            json!({}),
        );
        let (mut errors, mut derived) = (Vec::new(), Vec::new());
        map_cylinder_coils(&mut model, &mut errors, &mut Vec::new(), &mut derived);
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            model["HotWaterSource"]["Hot water"]["tank_controls"],
            json!([
                {"heat_source": "immersion", "thermostat_position": 0.8},
                {"heat_source": "low", "thermostat_position": 0.33}
            ])
        );
        assert_eq!(derived[0].value, json!(0.8));
    }

    /// A thermostat stated below its heater fails the run, so it is an error naming both
    /// positions, before the run; at the heater's height it passes.
    #[test]
    fn a_thermostat_below_its_heater_is_an_error() {
        for (existing, heater, thermostat, expected) in [
            (
                false,
                json!({"heater_position": 0.8}),
                0.5,
                Some("0.5 is below its heater position 0.8."),
            ),
            (false, json!({"heater_position": 0.8}), 0.8, None),
            (
                true,
                json!({}),
                0.1,
                Some("0.1 is below its heater position 0.2, the default"),
            ),
        ] {
            let mut immersion =
                json!({"type": "ImmersionHeater", "power": 3, "thermostat_position": thermostat});
            immersion
                .as_object_mut()
                .unwrap()
                .extend(heater.as_object().unwrap().clone());
            let mut model = json!({"IsExistingBuilding": existing,
                "HotWaterSource": {"hw": {"type": "StorageTank", "location": "internal",
                    "HeatSource": {"immersion": immersion}}}});
            let mut errors = Vec::new();
            map_cylinder_coils(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
            all_defaults(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
            let found: Vec<_> = errors
                .iter()
                .filter(|e| e.code == "E_EPC_TANK_THERMOSTAT")
                .collect();
            match expected {
                Some(text) => {
                    assert_eq!(found.len(), 1, "{errors:#?}");
                    assert_eq!(
                        found[0].path,
                        "/HotWaterSource/hw/HeatSource/immersion/thermostat_position"
                    );
                    assert!(found[0].message.contains(text), "{}", found[0].message);
                }
                None => assert!(found.is_empty(), "{found:#?}"),
            }
        }
    }

    /// The table the editor's open fix runs too (`tankControlsOnHeaters` test).
    #[test]
    fn each_tank_control_case_controls_the_heater_the_shared_table_names() {
        let table: Value =
            serde_json::from_str(include_str!("../tests/fixtures/tank_control_cases.json"))
                .expect("tank control cases");
        for case in table["cases"].as_array().expect("cases") {
            let heaters: serde_json::Map<String, Value> = case["heaters"]
                .as_array()
                .expect("heaters")
                .iter()
                .map(|key| {
                    let key = key.as_str().expect("heater key");
                    let mut heater = table["heaters"][key].clone();
                    if let Some(own) = case.pointer(&format!("/states/{key}")) {
                        heater["thermostat_position"] = own.clone();
                    }
                    (key.to_string(), heater)
                })
                .collect();
            let (model, errors) = mapped(cylinder(
                Value::Object(heaters),
                json!({"tank_controls": case["controls"]}),
            ));
            let given: Vec<&Value> = model["HotWaterSource"]["Hot water"]["tank_controls"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|c| c["thermostat_position"] == json!(0.45))
                .map(|c| &c["heat_source"])
                .collect();
            match case["gives"].as_str() {
                Some(key) => {
                    assert_eq!(given, [&json!(key)], "{}: {errors:?}", case["name"]);
                    assert!(errors.is_empty(), "{}: {errors:?}", case["name"]);
                }
                // A refused control stays in the list as written, naming no heater it controls.
                None => assert!(
                    given.iter().all(|named| {
                        let named = named.as_str().unwrap_or_default().trim();
                        !case["heaters"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|k| k == named)
                            || !errors.is_empty()
                    }),
                    "{}: {given:?}",
                    case["name"]
                ),
            }
        }
    }

    #[test]
    fn a_tank_control_in_a_cylinder_with_no_heater_says_so() {
        let (_, errors) = mapped(cylinder(
            json!({}),
            json!({"tank_controls": [{"heat_source": "coil", "thermostat_position": 0.4}]}),
        ));
        assert_eq!(
            errors,
            [(
                "/HotWaterSource/Hot water/tank_controls/0/heat_source".to_string(),
                "Cylinder 'Hot water': tank control 1 has no heater to control. Remove the tank control, or add a heater to the cylinder.".to_string()
            )]
        );
    }

    #[test]
    fn a_tank_control_naming_a_solar_heater_says_it_keeps_its_own_thermostat() {
        let (_, errors) = mapped(cylinder(
            json!({"coil": coil(json!({})), "solar": {"type": "SolarThermalSystem"}}),
            json!({"tank_controls": [{"heat_source": "solar", "thermostat_position": 0.4}]}),
        ));
        assert_eq!(
            errors,
            [(
                "/HotWaterSource/Hot water/tank_controls/0/heat_source".to_string(),
                "Cylinder 'Hot water': tank control 1 names solar heater 'solar', which keeps its own thermostat. Remove the tank control.".to_string()
            )]
        );
    }

    /// A control that names a heater the cylinder does not have controls its only heater, the one
    /// candidate, and a notice names both.
    #[test]
    fn a_tank_control_naming_another_heater_in_a_cylinder_with_one_heater_says_so() {
        let mut model = cylinder(
            json!({"linked_heat_source": coil(json!({}))}),
            json!({"tank_controls": [{"heat_source": "Boiler", "thermostat_position": 0.4}]}),
        );
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        map_cylinder_coils(&mut model, &mut errors, &mut notices, &mut Vec::new());
        assert!(errors.is_empty(), "{errors:?}");
        let said: Vec<_> = notices
            .iter()
            .map(|n| (n.code.as_str(), n.message.as_str()))
            .collect();
        assert_eq!(
            said,
            [(
                TARGET_INPUT_WARNING,
                "Cylinder 'Hot water': tank control 1 names “Boiler”, which is not one of its heaters, so it controls the coil from '\u{2}Heat source wet', the cylinder's only heater."
            )]
        );
        // A coil that names no heat source is the coil.
        let (_, errors) = mapped(cylinder(
            json!({"linked_heat_source": coil(json!({"name": ""})), "immersion": {"type": "ImmersionHeater"}}),
            json!({"tank_controls": [{"heat_source": "Boiler", "thermostat_position": 0.4}]}),
        ));
        assert_eq!(
            errors.iter().find(|(path, _)| path.ends_with("/tank_controls/0/heat_source")).map(|(_, m)| m.as_str()),
            Some("Cylinder 'Hot water': tank control 1 names “Boiler”, which is not one of its heaters (the coil, the immersion heater). Choose one of its heaters on the tank control.")
        );
    }

    /// HEM controls a solar heater by its own thermostat, never a tank control: its position
    /// stays on the heater, and only the coil's moves.
    #[test]
    fn a_solar_heaters_thermostat_position_stays_on_the_heater() {
        let solar = json!({"type": "SolarThermalSystem", "thermostat_position": 0.5});
        let (model, errors) = mapped(cylinder(
            json!({"linked_heat_source": coil(json!({"thermostat_position": 0.33})), "solar": solar}),
            json!({}),
        ));
        assert!(errors.is_empty(), "{errors:?}");
        let tank = &model["HotWaterSource"]["Hot water"];
        assert_eq!(
            tank["tank_controls"],
            json!([{"heat_source": "linked_heat_source", "thermostat_position": 0.33}])
        );
        assert_eq!(tank["HeatSource"]["solar"], solar);
    }

    #[test]
    fn a_tank_control_naming_no_heater_of_several_is_an_error() {
        let heaters = json!({
            "linked_heat_source": coil(json!({"thermostat_position": 0.33})),
            "immersion": {"type": "ImmersionHeater", "thermostat_position": 0.5},
        });
        let (_, errors) = mapped(cylinder(
            heaters.clone(),
            json!({"tank_controls": [{"heat_source": "Boiler", "thermostat_position": 0.4}]}),
        ));
        assert_eq!(
            errors,
            [(
                "/HotWaterSource/Hot water/tank_controls/0/heat_source".to_string(),
                "Cylinder 'Hot water': tank control 1 names “Boiler”, which is not one of its heaters (the coil from '\u{2}Heat source wet', the immersion heater). Choose one of its heaters on the tank control.".to_string()
            )]
        );
        // A blank name names no heater.
        let (_, errors) = mapped(cylinder(
            heaters.clone(),
            json!({"tank_controls": [{"heat_source": " ", "thermostat_position": 0.4}]}),
        ));
        assert_eq!(
            errors,
            [(
                "/HotWaterSource/Hot water/tank_controls/0/heat_source".to_string(),
                "Cylinder 'Hot water': tank control 1 names no heater. Choose one of its heaters on the tank control.".to_string()
            )]
        );
        // A coil named by its heat source is that coil.
        let (model, errors) = mapped(cylinder(
            heaters,
            json!({"tank_controls": [{"heat_source": "Heat source wet", "thermostat_position": 0.4}]}),
        ));
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            model["HotWaterSource"]["Hot water"]["tank_controls"][0]["heat_source"],
            "linked_heat_source"
        );
    }

    /// One thermostat per heater: a heater that states its own position keeps it, and a tank
    /// control naming that heater is left out with a notice (HEM would OR the two thermostats).
    /// The editor's open fix copies this rule (`tankControlsOnHeaters`).
    #[test]
    fn a_tank_control_for_a_heater_that_states_its_own_thermostat_is_left_out() {
        let mut model = cylinder(
            json!({"linked_heat_source": coil(json!({})),
                "immersion": {"type": "ImmersionHeater", "thermostat_position": 0.33}}),
            json!({"tank_controls": [
                {"heat_source": "immersion", "thermostat_position": 0.5},
                {"heat_source": "Heat source wet", "thermostat_position": 0.6}
            ]}),
        );
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        map_cylinder_coils(&mut model, &mut errors, &mut notices, &mut Vec::new());
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            model["HotWaterSource"]["Hot water"]["tank_controls"],
            json!([
                {"heat_source": "linked_heat_source", "thermostat_position": 0.6},
                {"heat_source": "immersion", "thermostat_position": 0.33}
            ])
        );
        let said: Vec<_> = notices
            .iter()
            .map(|n| (n.code.as_str(), n.path.as_str(), n.message.as_str()))
            .collect();
        assert_eq!(
            said,
            [(
                TARGET_INPUT_WARNING,
                "/HotWaterSource/Hot water/tank_controls/0",
                "Cylinder 'Hot water': tank control 1 (0.5) is left out, because heater 'immersion' states its own thermostat position (0.33)."
            )]
        );
    }

    /// Two tank controls for one heater with no position of its own: the first gives its
    /// thermostat and the second is left out with a notice (HEM would OR the two).
    #[test]
    fn a_second_tank_control_for_one_heater_is_left_out() {
        let mut model = cylinder(
            json!({"linked_heat_source": coil(json!({})),
                "immersion": {"type": "ImmersionHeater"}}),
            json!({"tank_controls": [
                {"heat_source": "immersion", "thermostat_position": 0.4},
                {"heat_source": "immersion", "thermostat_position": 0.45}
            ]}),
        );
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        map_cylinder_coils(&mut model, &mut errors, &mut notices, &mut Vec::new());
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            model["HotWaterSource"]["Hot water"]["tank_controls"],
            json!([
                {"heat_source": "immersion", "thermostat_position": 0.4},
                {"heat_source": "linked_heat_source", "thermostat_position": 0.5}
            ])
        );
        let said: Vec<_> = notices
            .iter()
            .map(|n| (n.path.as_str(), n.message.as_str()))
            .collect();
        assert_eq!(
            said,
            [(
                "/HotWaterSource/Hot water/tank_controls/1",
                "Cylinder 'Hot water': tank control 2 (0.45) is left out, because another tank control already gives heater 'immersion' its thermostat position (0.4)."
            )]
        );
    }

    /// A tank control that names a heater but states no thermostat position is an error on its
    /// row: HEM:EPC's schema would reject it later.
    #[test]
    fn a_tank_control_with_no_thermostat_position_is_an_error() {
        let (_, errors) = mapped(cylinder(
            json!({"linked_heat_source": coil(json!({}))}),
            json!({"tank_controls": [{"heat_source": "linked_heat_source"}]}),
        ));
        assert_eq!(
            errors,
            [(
                "/HotWaterSource/Hot water/tank_controls/0/thermostat_position".to_string(),
                "Cylinder 'Hot water': tank control 1 for heater 'linked_heat_source' has no thermostat position. Enter one, or remove the tank control.".to_string()
            )]
        );
    }

    /// A heater's own position wins: a tank control with no position for it is left out with a
    /// notice, not refused.
    #[test]
    fn a_position_less_tank_control_for_a_heater_with_its_own_position_is_left_out() {
        let mut model = cylinder(
            json!({"linked_heat_source": coil(json!({"thermostat_position": 0.4}))}),
            json!({"tank_controls": [{"heat_source": "linked_heat_source"}]}),
        );
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        map_cylinder_coils(&mut model, &mut errors, &mut notices, &mut Vec::new());
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(notices.len(), 1);
        assert!(
            notices[0].message.contains("no position"),
            "{}",
            notices[0].message
        );
        assert_eq!(
            model["HotWaterSource"]["Hot water"]["tank_controls"],
            json!([{"heat_source": "linked_heat_source", "thermostat_position": 0.4}])
        );
    }

    /// A tank control names a heater by its key before a coil by its heat source, as the
    /// editor's open fix matches them (`tankControlsOnHeaters`).
    #[test]
    fn a_tank_control_matches_a_heater_key_before_a_coil_name() {
        let (model, errors) = mapped(cylinder(
            json!({"a": {"type": "HeatSourceWet", "name": "b"}, "b": {"type": "ImmersionHeater"}}),
            json!({"tank_controls": [{"heat_source": "b", "thermostat_position": 0.4}]}),
        ));
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            model["HotWaterSource"]["Hot water"]["tank_controls"][0],
            json!({"heat_source": "b", "thermostat_position": 0.4})
        );
    }

    /// A solar thermal system has its own control: no tank control names it.
    #[test]
    fn a_solar_heater_needs_no_tank_control() {
        let (_, errors) = mapped(cylinder(
            json!({"solar": {"type": "SolarThermalSystem"}, "immersion": {"type": "ImmersionHeater", "thermostat_position": 0.5}}),
            json!({}),
        ));
        assert!(errors.is_empty(), "{errors:?}");
    }

    #[test]
    fn a_coil_with_no_rates_takes_10_l_per_min_and_300_w_per_k() {
        let mut model = cylinder(
            json!({
                "coil": {"type": "HeatSourceWet", "name": "Heat source wet", "thermostat_position": 0.33},
                "stated": coil(json!({"thermostat_position": 0.5}))
            }),
            json!({}),
        );
        let mut errors = Vec::new();
        let mut derived = Vec::new();
        map_cylinder_coils(&mut model, &mut errors, &mut Vec::new(), &mut derived);
        all_defaults(&mut model, &mut errors, &mut Vec::new(), &mut derived);
        assert!(
            !errors
                .iter()
                .any(|e| e.path.contains("/HeatSource/") && !e.path.ends_with("heater_position")),
            "{errors:?}"
        );
        let heaters = &model["HotWaterSource"]["Hot water"]["HeatSource"];
        assert_eq!(heaters["coil"]["primary_flow_rate"], 10.0);
        assert_eq!(heaters["coil"]["heat_transfer_rate_W_per_K"], 300.0);
        assert_eq!(heaters["stated"]["primary_flow_rate"], 10);
        assert_eq!(heaters["stated"]["heat_transfer_rate_W_per_K"], 200);
        let shown: Vec<(&str, &str)> = derived
            .iter()
            .map(|d| (d.path.as_str(), d.field.as_str()))
            .collect();
        assert_eq!(
            shown,
            [
                (
                    "/HotWaterSource/Hot water/HeatSource/coil",
                    "primary_flow_rate"
                ),
                (
                    "/HotWaterSource/Hot water/HeatSource/coil",
                    "heat_transfer_rate_W_per_K"
                ),
            ]
        );
    }

    #[test]
    fn smart_meter_guid_takes_the_default_when_missing_and_is_formatted() {
        let check = |model: Value| {
            let (mut errors, mut notices) = (Vec::new(), Vec::new());
            check_smart_meter_guid(&model, &mut errors, &mut notices);
            (errors.len(), notices.len())
        };
        assert_eq!(check(json!({"HasElectricitySmartMeter": false})).0, 0);
        // A smart meter with no GUID: HEM:EPC uses its default GUID, and a notice says so.
        assert_eq!(check(json!({"HasElectricitySmartMeter": true})), (0, 1));
        let check = |model: Value| check(model).0;
        for ok in [
            "0123456789abcDEF",
            "01-23-45-67-89-ab-cd-ef",
            "01:23:45:67:89:AB:CD:EF",
        ] {
            assert_eq!(
                check(json!({"HasElectricitySmartMeter": true, "ElectricitySmartMeterGUID": ok})),
                0,
                "{ok}"
            );
        }
        for bad in [
            "0123456789abcde",
            "0123456789abcdeg",
            "01-23:45-67-89-ab-cd-ef",
            "0123-4567-89ab-cdef",
        ] {
            assert_eq!(
                check(json!({"HasElectricitySmartMeter": true, "ElectricitySmartMeterGUID": bad})),
                1,
                "{bad}"
            );
        }
    }

    use super::*;

    /// A cylinder whose heat source is on its own Systems row (an integral unit) takes no pipe.
    #[test]
    fn a_cylinder_on_its_heat_sources_row_takes_no_primary_pipe() {
        let mut model = json!({"HeatSourceWet": {"hp": {}}, "HotWaterSource": {"hw": {"type": "StorageTank",
            "HeatSource": {"coil": {"type": "HeatSourceWet", "name": "hp"}}}}});
        let row: BTreeMap<String, Value> = [
            ("Name".to_string(), json!("Heat pump cylinder")),
            ("coords".to_string(), json!("1,2,0")),
            (
                "extra_json".to_string(),
                json!({"HeatSourceWet": {"hp": {}}, "HotWaterSource": {"hw": {}}}),
            ),
        ]
        .into();
        let csv: Rows = [("Systems".to_string(), vec![row])].into();
        let mut notices = Vec::new();
        derive_primary_pipework(&mut model, &csv, &mut notices, &mut Vec::new());
        assert!(model["HotWaterSource"]["hw"]
            .get("primary_pipework")
            .is_none());
        assert!(notices.is_empty(), "{notices:?}");
    }

    /// A cylinder heated by a wet heat source with no drawn pipe needs both rows placed: the
    /// storey count between them has no default. One not placed, or still where the editor added
    /// it, is a run blocker on that plant, naming it and the fix, and takes no pipe.
    #[test]
    fn an_unplaced_cylinder_or_heat_source_blocks_the_run_and_takes_no_primary_pipe() {
        let row = |name: &str, coords: &str, extra: Value| -> BTreeMap<String, Value> {
            [
                ("Name".to_string(), json!(name)),
                ("coords".to_string(), json!(coords)),
                ("extra_json".to_string(), extra),
            ]
            .into()
        };
        let model = || {
            json!({"HeatSourceWet": {"hp": {}}, "HotWaterSource": {"hw": {"type": "StorageTank",
                "HeatSource": {"coil": {"type": "HeatSourceWet", "name": "hp"}}}}})
        };
        let derive = |rows: Vec<BTreeMap<String, Value>>| {
            let mut model = model();
            let csv: Rows = [("Systems".to_string(), rows)].into();
            let (mut notices, mut errors) = (Vec::new(), Vec::new());
            derive_primary_pipework(&mut model, &csv, &mut notices, &mut errors);
            (model, notices, errors)
        };
        let heat_pump = || row("Heat pump", "1,2,0", json!({"HeatSourceWet": {"hp": {}}}));

        let (model, notices, errors) = derive(vec![
            heat_pump(),
            row("Cylinder", "", json!({"HotWaterSource": {"hw": {}}})),
        ]);
        assert!(
            model["HotWaterSource"]["hw"]
                .get("primary_pipework")
                .is_none(),
            "{model}"
        );
        assert!(notices.is_empty(), "{notices:?}");
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert_eq!(errors[0].code, "E_EPC_PRIMARY_PIPE_NOT_PLACED");
        assert_eq!(errors[0].path, "/HotWaterSource/hw");
        assert_eq!(
            errors[0].message,
            "Cylinder 'Cylinder' has no position yet. Move it to its place on the plan, or draw the primary pipework, so that Vulcan has the pipe length."
        );

        // Both still where the editor added them: both named.
        let added = |name: &str, extra: Value| {
            let mut extra = extra;
            extra["_default_coords"] = json!([[3.0, 4.0, 0.0]]);
            row(name, "3,4,0", extra)
        };
        let (model, _, errors) = derive(vec![
            added("Heat pump", json!({"HeatSourceWet": {"hp": {}}})),
            added("Cylinder", json!({"HotWaterSource": {"hw": {}}})),
        ]);
        assert!(
            model["HotWaterSource"]["hw"]
                .get("primary_pipework")
                .is_none(),
            "{model}"
        );
        assert_eq!(
            errors.iter().map(|e| e.message.as_str()).collect::<Vec<_>>(),
            ["Heat source 'Heat pump' and cylinder 'Cylinder' are still where Vulcan put them. Move them to their places on the plan, or draw the primary pipework, so that Vulcan has the pipe length."]
        );

        // Only the heat source not placed: the blocker is on the heat source.
        let (_, _, errors) = derive(vec![
            row("Heat pump", "", json!({"HeatSourceWet": {"hp": {}}})),
            row("Cylinder", "4,6,0", json!({"HotWaterSource": {"hw": {}}})),
        ]);
        assert_eq!(
            errors
                .iter()
                .map(|e| (e.path.as_str(), e.message.as_str()))
                .collect::<Vec<_>>(),
            [("/HeatSourceWet/hp", "Heat source 'Heat pump' has no position yet. Move it to its place on the plan, or draw the primary pipework, so that Vulcan has the pipe length.")]
        );

        // Both placed: the pipe is measured, and nothing blocks the run.
        let (model, _, errors) = derive(vec![
            heat_pump(),
            row("Cylinder", "4,6,0", json!({"HotWaterSource": {"hw": {}}})),
        ]);
        assert_eq!(
            model["HotWaterSource"]["hw"]["primary_pipework"][0]["length"],
            json!(7.0)
        );
        assert!(errors.is_empty(), "{errors:?}");
    }

    /// A stated empty list is the model's own answer: no pipe, and none derived. Overheating reads
    /// this from the converted model (`convertedPrimaryPipework` in the host's overheating input).
    #[test]
    fn a_stated_empty_primary_pipework_list_takes_no_derived_pipe() {
        let mut model = json!({"HeatSourceWet": {"hp": {}}, "HotWaterSource": {"hw": {"type": "StorageTank", "primary_pipework": [],
            "HeatSource": {"coil": {"type": "HeatSourceWet", "name": "hp"}}}}});
        let row = |name: &str, coords: &str, extra: Value| -> BTreeMap<String, Value> {
            [
                ("Name".to_string(), json!(name)),
                ("coords".to_string(), json!(coords)),
                ("extra_json".to_string(), extra),
            ]
            .into()
        };
        let csv: Rows = [(
            "Systems".to_string(),
            vec![
                row("Heat pump", "1,2,0", json!({"HeatSourceWet": {"hp": {}}})),
                row("Cylinder", "4,6,0", json!({"HotWaterSource": {"hw": {}}})),
            ],
        )]
        .into();
        let mut notices = Vec::new();
        derive_primary_pipework(&mut model, &csv, &mut notices, &mut Vec::new());
        assert_eq!(model["HotWaterSource"]["hw"]["primary_pipework"], json!([]));
        assert!(notices.is_empty(), "{notices:?}");
        model["HotWaterSource"]["hw"]
            .as_object_mut()
            .unwrap()
            .remove("primary_pipework");
        // A coil whose heat source the model lacks takes no pipe from the only one it has.
        let mut unlinked = model.clone();
        unlinked["HotWaterSource"]["hw"]["HeatSource"]["coil"]["name"] = json!("gone");
        derive_primary_pipework(&mut unlinked, &csv, &mut notices, &mut Vec::new());
        assert!(notices.is_empty(), "{notices:?}");
        // With no list stated, the same rows derive one pipe.
        derive_primary_pipework(&mut model, &csv, &mut notices, &mut Vec::new());
        assert_eq!(
            model["HotWaterSource"]["hw"]["primary_pipework"]
                .as_array()
                .map(Vec::len),
            Some(1)
        );
    }

    #[test]
    fn an_appliance_answer_the_plan_contradicts_is_on_that_answer() {
        let csv: Rows = BTreeMap::from([(
            "Appliances".into(),
            vec![BTreeMap::from([(
                "appliancekey".into(),
                json!("Dishwasher"),
            )])],
        )]);
        let mut errors = Vec::new();
        map_appliances(
            &mut json!({}),
            &csv,
            [(true, Some(true)), (true, Some(false)), (true, Some(true))],
            &mut errors,
        );
        let conflict: Vec<_> = errors
            .iter()
            .filter(|e| e.code == "E_EPC_APPLIANCE_PRESENCE")
            .collect();
        assert_eq!(conflict.len(), 1, "{errors:#?}");
        assert_eq!(conflict[0].path, "/Appliances/has_dishwasher");
    }

    /// A drawn oven with no supply is asked for its supply by name, not to be added again; a hob
    /// not drawn is asked to be added.
    #[test]
    fn a_drawn_oven_with_no_supply_is_asked_for_its_supply() {
        let csv: Rows = BTreeMap::from([(
            "Appliances".into(),
            vec![BTreeMap::from([
                ("appliancekey".into(), json!("Oven")),
                ("Name".into(), json!("Oven")),
            ])],
        )]);
        let mut errors = Vec::new();
        map_appliances(&mut json!({}), &csv, [(true, Some(false)); 3], &mut errors);
        let cooking: Vec<_> = errors
            .iter()
            .filter(|e| e.code == "E_EPC_COOKING_SUPPLY")
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(
            cooking,
            [
                "Choose the energy supply for 'Oven'.",
                "Add the hob and choose its energy supply."
            ]
        );
    }

    fn party(coords: &str) -> BTreeMap<String, Value> {
        BTreeMap::from([
            ("Type".into(), json!("BuildingElementPartyWall")),
            ("Name".into(), json!("PW")),
            ("coords".into(), json!(coords)),
        ])
    }

    #[test]
    fn built_form_counts_party_wall_sides() {
        let allowed = ["detached", "bungalow", "flat"].map(String::from);
        let exposed = |coords: &str| {
            BTreeMap::from([
                ("Type".into(), json!("BuildingElementOpaque")),
                ("coords".into(), json!(coords)),
            ])
        };
        let rows = |walls: Vec<&str>, storeys: &str| {
            let mut elements: Vec<_> = ["-29.7,-6.47,0|-25.7,-6.47,0", "-25.7,2.43,0|-29.7,2.43,0"]
                .into_iter()
                .map(exposed)
                .collect();
            elements.extend(walls.into_iter().map(party));
            Rows::from([
                ("Exposed Elements".into(), elements),
                (
                    "Metadata".into(),
                    vec![BTreeMap::from([
                        ("Field".into(), json!("General_storeys_in_dwelling")),
                        ("Value".into(), json!(storeys)),
                    ])],
                ),
            ])
        };
        assert_eq!(
            build_type_from_party_walls(&rows(vec![], "2"), &allowed, false).unwrap(),
            ("detached", 0)
        );
        // Two storeys of one side, drawn in opposite directions and stepped by 0.5 m: one side.
        assert_eq!(
            build_type_from_party_walls(
                &rows(
                    vec!["-25.7,-6.47,0|-25.7,2.43,0", "-25.2,18.1,1|-25.2,9.2,1"],
                    "2"
                ),
                &allowed,
                false
            )
            .unwrap(),
            ("semi_detached_end_terrace", 1)
        );
        assert_eq!(
            build_type_from_party_walls(
                &rows(
                    vec!["-25.7,-6.47,0|-25.7,2.43,0", "-29.7,-6.47,0|-29.7,2.43,0"],
                    "2"
                ),
                &allowed,
                false
            )
            .unwrap(),
            ("mid_terrace", 2)
        );
        // A side and an adjacent side: not a terrace the converter can name.
        assert!(build_type_from_party_walls(
            &rows(
                vec!["-25.7,-6.47,0|-25.7,2.43,0", "-25.7,2.43,0|-29.7,2.43,0"],
                "2"
            ),
            &allowed,
            false
        )
        .is_err());
        // One storey may be a bungalow.
        assert!(
            build_type_from_party_walls(&rows(vec![], "1"), &allowed, false)
                .unwrap_err()
                .contains("bungalow")
        );
        assert!(build_type_from_party_walls(&rows(vec!["1,2,0"], "2"), &allowed, false).is_err());
        // No exposed wall gives a centre, so the sides cannot be found.
        let walls_only = Rows::from([(
            "Non-Exposed Elements".into(),
            vec![party("-25.7,-6.47,0|-25.7,2.43,0")],
        )]);
        assert!(build_type_from_party_walls(&walls_only, &allowed, false)
            .unwrap_err()
            .contains("plan line"));
    }

    #[test]
    fn drawn_storeys_count_when_none_are_stated() {
        let allowed = ["detached", "bungalow", "flat"].map(String::from);
        let wall = |coords: &str, extra: Value| {
            BTreeMap::from([
                ("Name".into(), json!(coords)),
                ("Type".into(), json!("BuildingElementOpaque")),
                ("coords".into(), json!(coords)),
                ("extra_json".into(), extra),
            ])
        };
        let drawn = |levels: &[u8]| {
            let mut walls = Vec::new();
            for level in levels {
                walls.push(wall(&format!("0,0,{level}|4,0,{level}"), json!({})));
                walls.push(wall(&format!("4,0,{level}|4,4,{level}"), json!({})));
            }
            Rows::from([("Exposed Elements".into(), walls)])
        };
        // Two drawn storeys and no stated count: a house, not a possible bungalow.
        assert_eq!(storeys(&drawn(&[0, 1]), false), Some(2));
        assert_eq!(
            build_type_from_party_walls(&drawn(&[0, 1]), &allowed, false).unwrap(),
            ("detached", 0)
        );
        // One drawn storey may still be a bungalow, and the message speaks to the user.
        let one = build_type_from_party_walls(&drawn(&[0]), &allowed, false).unwrap_err();
        assert!(
            one.contains("bungalow") && !one.contains("converter"),
            "{one}"
        );
        // A gable over the top storey is the roof, not a storey of its own.
        let mut gabled = drawn(&[0]);
        gabled.get_mut("Exposed Elements").unwrap().push(wall(
            "0,0,1|4,0,1",
            json!({"geometry_face": {"top_profile": [{"d": 0, "h": 0}, {"d": 2, "h": 2}, {"d": 4, "h": 0}]}}),
        ));
        assert_eq!(storeys(&gabled, false), Some(1));
    }

    /// A dormer's walls and a room in the roof's knee walls are not storeys: a bungalow with
    /// either may still be a bungalow, while a drawn two-storey house stays a house.
    #[test]
    fn dormer_and_roof_room_walls_are_not_storeys() {
        let allowed = ["detached", "bungalow", "flat"].map(String::from);
        let row = |ty: &str, coords: &str, height: f64, pitch: Option<f64>, extra: Value| {
            let mut row = BTreeMap::from([
                ("Name".into(), json!(coords)),
                ("Type".into(), json!(ty)),
                ("coords".into(), json!(coords)),
                ("height".into(), json!(height)),
                ("extra_json".into(), extra),
            ]);
            if let Some(p) = pitch {
                row.insert("pitch".into(), json!(p));
            }
            row
        };
        let wall = |coords: &str, height: f64, extra: Value| {
            row("BuildingElementOpaque", coords, height, None, extra)
        };
        let gable = json!({"geometry_face": {"top_profile": [{"t": 0, "h": 0}, {"t": 0.5, "h": 2.2}, {"t": 1, "h": 0}]}});
        let dormer = json!({"dormer_bundle": {"kind": "dormer", "role": "front-wall-anchor"}});
        let slope = |level: u8| {
            row(
                "BuildingElementOpaque",
                &format!("0,0,{level}|8,0,{level}|8,3,{level}|0,3,{level}"),
                4.0,
                Some(40.0),
                json!({}),
            )
        };
        let bungalow = |extra: Vec<BTreeMap<String, Value>>| {
            let mut walls = vec![
                wall("0,0,0|8,0,0", 2.4, json!({})),
                wall("8,0,0|8,6,0", 2.4, json!({})),
                wall("8,6,0|0,6,0", 2.4, json!({})),
                wall("0,6,0|0,0,0", 2.4, json!({})),
            ];
            walls.extend(extra);
            Rows::from([("Exposed Elements".into(), walls)])
        };
        // A dormer on the roof over a bungalow: its front wall and cheeks are the dormer's.
        let dormered = bungalow(vec![
            slope(1),
            wall("2,1,1|4,1,1", 1.2, dormer.clone()),
            wall("2,1,1|2,2,1", 1.2, dormer.clone()),
            wall("0,0,1|0,6,1", 4.0, gable.clone()),
        ]);
        assert_eq!(storeys(&dormered, false), Some(1));
        assert!(build_type_from_party_walls(&dormered, &allowed, false)
            .unwrap_err()
            .contains("bungalow"));
        // A room in the roof over a bungalow: knee walls under 1.8 m, gables and heated slopes.
        let roof_room = bungalow(vec![
            slope(1),
            wall("0,1,1|8,1,1", 1.0, json!({})),
            wall("8,5,1|0,5,1", 1.0, json!({})),
            wall("0,1,1|0,5,1", 3.0, gable.clone()),
            wall("8,1,1|8,5,1", 3.0, gable.clone()),
        ]);
        assert_eq!(storeys(&roof_room, false), Some(1));
        let mut labelled = roof_room.clone();
        labelled.insert(
            "Space Labels".into(),
            vec![
                BTreeMap::from([("storey".into(), json!(0))]),
                BTreeMap::from([("storey".into(), json!(1))]),
            ],
        );
        assert_eq!(storeys(&labelled, false), Some(1));
        assert!(build_type_from_party_walls(&roof_room, &allowed, false)
            .unwrap_err()
            .contains("bungalow"));
        // An editor roof part's members are the roof's, whatever their shape.
        let roof_part = bungalow(vec![wall(
            "0,0,1|8,0,1",
            2.4,
            json!({"hemie_bundle": {"kind": "roof", "bundle_id": "roof-1", "role": "slope:S"}}),
        )]);
        assert_eq!(storeys(&roof_part, false), Some(1));
        // Full-height walls on the floor under the slopes make it a storey.
        let upstairs = bungalow(vec![
            slope(2),
            wall("0,0,1|8,0,1", 2.4, json!({})),
            wall("8,6,1|0,6,1", 2.4, json!({})),
            wall("0,0,1|0,6,1", 4.0, gable),
        ]);
        assert_eq!(storeys(&upstairs, false), Some(2));
        assert_eq!(
            build_type_from_party_walls(&upstairs, &allowed, false).unwrap(),
            ("detached", 0)
        );
        // In an existing building, 2.4 m walls drawn by hand over a storey, closed, with heated
        // slopes resting on their heads, are a room in the roof (`clear_room`): one storey, and
        // the built form is asked for. The fixture's F1 is widened to be under all of F2.
        let csv = include_str!("../tests/fixtures/hemie_room_over_garage.csv")
            .replace("\"0,0,0|5,0,0\"", "\"0,0,0|8,0,0\"")
            .replace("\"5,0,0|5,6,0\"", "\"8,0,0|8,6,0\"")
            .replace("\"5,6,0|0,6,0\"", "\"8,6,0|0,6,0\"");
        let room = crate::parser::CSVParser::new()
            .parse_csv(&csv)
            .expect("csv");
        assert_eq!(storeys(&room, true), Some(1));
        assert!(build_type_from_party_walls(&room, &allowed, true)
            .unwrap_err()
            .contains("cannot tell a house from a bungalow"));
    }

    /// Paths of the full-input definitions that require `product_id`, with the `type` (or
    /// `wet_emitter_type`) values selecting them; `None` when the definition has no such const.
    fn schema_product_slots() -> BTreeMap<String, Option<std::collections::BTreeSet<String>>> {
        let schema: Value = serde_json::from_str(include_str!(
            "../../../data/schemas/hem_epc_orchestrator_input.schema.json"
        ))
        .unwrap();
        let defs = schema["$defs"].as_object().unwrap();
        let mut out = BTreeMap::new();
        fn walk(
            node: &Value,
            path: &[String],
            defs: &Map<String, Value>,
            seen: &mut Vec<(String, Vec<String>)>,
            out: &mut BTreeMap<String, Option<std::collections::BTreeSet<String>>>,
        ) {
            match node {
                Value::Array(items) => items.iter().for_each(|n| walk(n, path, defs, seen, out)),
                Value::Object(map) => {
                    if let Some(name) = map.get("$ref").and_then(Value::as_str) {
                        let name = name.rsplit('/').next().unwrap().to_string();
                        let def = &defs[&name];
                        let required = |key: &str| {
                            def["required"]
                                .as_array()
                                .is_some_and(|r| r.iter().any(|k| k == key))
                        };
                        // HEMIE definitions are marked by name or by a required `model_type`.
                        if name.to_lowercase().contains("hemie")
                            || required("model_type")
                            || seen.contains(&(name.clone(), path.to_vec()))
                        {
                            return;
                        }
                        if required("product_id") {
                            let discriminator = ["type", "wet_emitter_type"]
                                .iter()
                                .find_map(|k| def["properties"][k]["const"].as_str());
                            let entry = out
                                .entry(path.join("/"))
                                .or_insert_with(|| Some(Default::default()));
                            match (discriminator, entry.as_mut()) {
                                (Some(value), Some(values)) => {
                                    values.insert(value.to_string());
                                }
                                _ => *entry = None,
                            }
                        }
                        seen.push((name, path.to_vec()));
                        walk(def, path, defs, seen, out);
                        return;
                    }
                    for key in ["anyOf", "oneOf", "allOf", "then", "else"] {
                        if let Some(child) = map.get(key) {
                            walk(child, path, defs, seen, out);
                        }
                    }
                    if let Some(properties) = map.get("properties").and_then(Value::as_object) {
                        for (key, child) in properties {
                            walk(
                                child,
                                &[path, std::slice::from_ref(key)].concat(),
                                defs,
                                seen,
                                out,
                            );
                        }
                    }
                    for key in ["additionalProperties", "items"] {
                        if let Some(child) = map.get(key).filter(|c| c.is_object()) {
                            walk(child, &[path, &["*".to_string()]].concat(), defs, seen, out);
                        }
                    }
                }
                _ => {}
            }
        }
        walk(
            &json!({"properties": schema["properties"]}),
            &[],
            defs,
            &mut Vec::new(),
            &mut out,
        );
        out
    }

    /// Shared PV: the dwelling's share of an array scales its peak power, stated or (with no
    /// panel count) the default from the array's area, 0.15 kWp per m². Without either it asks.
    #[test]
    fn a_shared_pv_arrays_peak_power_is_the_dwellings_share() {
        let shared = |extra: Value| {
            let mut row = json!({"type": "PhotovoltaicSystem", "EnergySupply": "mains elec", "width": 4.0, "height": 2.0, "dwelling_share": 25});
            row.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let mut model = json!({"OnSiteGeneration": {"Roof PV": row}});
            let mut errors = Vec::new();
            map_pv_panels(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
            (model["OnSiteGeneration"]["Roof PV"].clone(), errors)
        };
        let (pv, errors) = shared(json!({"peak_power": 10.0}));
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(pv["panels"][0]["peak_power"], 2.5);
        assert!(
            pv.get("dwelling_share").is_none() && pv["panels"][0].get("dwelling_share").is_none()
        );
        let (pv, _) = shared(json!({}));
        assert_eq!(pv["panels"][0]["peak_power"], 0.3);
        let (_, errors) = shared(json!({"panel_count": 12}));
        let found: Vec<_> = errors
            .iter()
            .map(|e| (e.path.as_str(), e.message.as_str()))
            .collect();
        assert_eq!(found, [("/OnSiteGeneration/Roof PV/peak_power", "PV 'Roof PV' is shared, and this dwelling takes 25% of its peak power. Enter the peak power of the whole array.")]);
    }

    /// A share that is not a percentage above 0, at most 100, is an error, never dropped.
    #[test]
    fn a_pv_share_outside_0_to_100_is_an_error() {
        for share in [json!(150), json!(0), json!("forty")] {
            let mut model = json!({"OnSiteGeneration": {"Roof PV": {"type": "PhotovoltaicSystem", "peak_power": 2.0, "dwelling_share": share}}});
            let mut errors = Vec::new();
            map_pv_panels(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
            let found: Vec<_> = errors
                .iter()
                .map(|e| (e.code.as_str(), e.path.as_str()))
                .collect();
            assert_eq!(
                found,
                [("E_EPC_PV_SHARE", "/OnSiteGeneration/Roof PV/dwelling_share")],
                "{share}"
            );
        }
    }

    /// Arrays on one inverter with more peak power than its stated DC rating: a notice on it.
    #[test]
    fn a_shared_inverter_below_its_arrays_peak_power_is_noticed() {
        let mut model = json!({"OnSiteGeneration": {
            "South": {"type": "PhotovoltaicSystem", "peak_power": 2.5, "inverter_peak_power_dc": 3.0},
            "North": {"type": "PhotovoltaicSystem", "peak_power": 2.5, "inverter_shared_with": "South"},
        }});
        let mut notices = Vec::new();
        map_pv_panels(&mut model, &mut Vec::new(), &mut notices, &mut Vec::new());
        let found: Vec<_> = notices
            .iter()
            .map(|n| (n.path.as_str(), n.message.as_str()))
            .collect();
        assert_eq!(found, [("/OnSiteGeneration/South/inverter_peak_power_dc", "PV 'South' and the arrays on its inverter (North) have 5 kWp, more than the inverter's DC peak power of 3 kW, so the inverter limits their output. Check the inverter's rating.")]);
    }

    /// Showers on different WWHRS configurations: one WWHRS for each configuration.
    #[test]
    fn each_wwhrs_configuration_has_its_own_wwhrs() {
        let shower = |letter: &str| json!({"type": "MixerShower", "ColdWaterSource": "mains water", "WWHRS_configuration": letter});
        let mut model = json!({"HotWaterDemand": {"Shower": {"one": shower("A"), "two": shower("B"), "three": shower("A")}}});
        map_shower_wwhrs(&mut model);
        let names: Vec<_> = model["WWHRS"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        assert_eq!(names, ["WWHRS A", "WWHRS B"]);
        assert_eq!(
            model["HotWaterDemand"]["Shower"]["three"]["WWHRS"],
            "WWHRS A"
        );
        // No shower states one: nothing is added.
        let mut none = json!({"HotWaterDemand": {}});
        map_shower_wwhrs(&mut none);
        assert_eq!(none, json!({"HotWaterDemand": {}}));
    }

    /// Another target drops a shared inverter and a dwelling share, and adds nothing.
    #[test]
    fn another_target_drops_the_epc_pv_inputs() {
        let mut model = json!({"OnSiteGeneration": {"PV": {"type": "PhotovoltaicSystem", "inverter_shared_with": "X", "dwelling_share": 40}}});
        drop_epc_pv_inputs(&mut model);
        assert_eq!(
            model,
            json!({"OnSiteGeneration": {"PV": {"type": "PhotovoltaicSystem"}}})
        );
        let mut empty = json!({});
        drop_epc_pv_inputs(&mut empty);
        assert_eq!(empty, json!({}));
    }

    /// A new build's PV takes the DESNZ-defined defaults for what it leaves blank: peak power
    /// from the array area, a string inverter inside, its AC power 80% of the arrays' peak power
    /// and its DC power 1.3 times that. A stated value wins; an existing building leaves them to
    /// its HEMIE form.
    #[test]
    fn a_new_builds_pv_takes_the_defined_defaults() {
        let pv = |extra: Value| {
            let mut row = json!({"type": "PhotovoltaicSystem", "EnergySupply": "mains elec", "width": 4.0, "height": 2.5, "pitch": 30, "orientation360": 180});
            row.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            row
        };
        let mut model = json!({"IsExistingBuilding": false, "OnSiteGeneration": {
            "South": pv(json!({})),
            "West": pv(json!({"peak_power": 1.0, "inverter_shared_with": "South"})),
            "Stated": pv(json!({"peak_power": 2.0, "inverter_type": "optimised_inverter", "inverter_is_inside": false, "inverter_peak_power_ac": 1.5})),
            "Nulls": pv(json!({"peak_power": 2.0, "inverter_type": null, "inverter_is_inside": null, "inverter_peak_power_ac": null, "inverter_peak_power_dc": null})),
        }});
        let mut errors = Vec::new();
        map_pv_panels(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
        assert!(errors.is_empty(), "{errors:?}");
        let south = &model["OnSiteGeneration"]["South"];
        assert_eq!(south["panels"][0]["peak_power"], 1.5);
        assert_eq!(
            (
                south["inverter_type"].as_str(),
                south["inverter_is_inside"].as_bool()
            ),
            (Some("string_inverter"), Some(true))
        );
        assert_eq!(
            (
                south["inverter_peak_power_ac"].as_f64(),
                south["inverter_peak_power_dc"].as_f64()
            ),
            (Some(2.0), Some(2.6))
        );
        // A stored null is blank.
        let nulls = &model["OnSiteGeneration"]["Nulls"];
        assert_eq!(
            (
                nulls["inverter_type"].as_str(),
                nulls["inverter_is_inside"].as_bool(),
                nulls["inverter_peak_power_ac"].as_f64(),
                nulls["inverter_peak_power_dc"].as_f64()
            ),
            (Some("string_inverter"), Some(true), Some(1.6), Some(2.08))
        );
        let stated = &model["OnSiteGeneration"]["Stated"];
        assert_eq!(
            (
                stated["inverter_type"].as_str(),
                stated["inverter_is_inside"].as_bool()
            ),
            (Some("optimised_inverter"), Some(false))
        );
        assert_eq!(
            (
                stated["inverter_peak_power_ac"].as_f64(),
                stated["inverter_peak_power_dc"].as_f64()
            ),
            (Some(1.5), Some(1.95))
        );
        let mut existing =
            json!({"IsExistingBuilding": true, "OnSiteGeneration": {"South": pv(json!({}))}});
        map_pv_panels(
            &mut existing,
            &mut Vec::new(),
            &mut Vec::new(),
            &mut Vec::new(),
        );
        assert!(existing["OnSiteGeneration"]["South"]
            .get("inverter_type")
            .is_none());
        assert!(existing["OnSiteGeneration"]["South"]["panels"][0]
            .get("peak_power")
            .is_none());
    }

    /// A new build reports each PV default it applies on the row whose field it fills: a blank peak
    /// power on its own row (the whole array's, for a shared array), and the inverter's on the row
    /// that states it, from every array on it, a shared array by the dwelling's share.
    #[test]
    fn a_new_builds_pv_defaults_are_reported_on_their_rows() {
        let mut model = json!({"OnSiteGeneration": {
            "South": {"type": "PhotovoltaicSystem", "peak_power": 2.0},
            "West": {"type": "PhotovoltaicSystem", "width": 4.0, "height": 2.0, "dwelling_share": 50, "inverter_shared_with": "South"},
        }});
        let (mut errors, mut derived) = (Vec::new(), Vec::new());
        map_pv_panels(&mut model, &mut errors, &mut Vec::new(), &mut derived);
        assert!(errors.is_empty(), "{errors:?}");
        let found: Vec<_> = derived
            .iter()
            .map(|d| (d.path.as_str(), d.field.as_str(), d.value.clone()))
            .collect();
        assert_eq!(
            found,
            [
                ("/OnSiteGeneration/West", "peak_power", json!(1.2)),
                (
                    "/OnSiteGeneration/South",
                    "inverter_type",
                    json!("string_inverter")
                ),
                ("/OnSiteGeneration/South", "inverter_is_inside", json!(true)),
                (
                    "/OnSiteGeneration/South",
                    "inverter_peak_power_ac",
                    json!(2.08)
                ),
                (
                    "/OnSiteGeneration/South",
                    "inverter_peak_power_dc",
                    json!(2.704)
                ),
            ]
        );
        assert_eq!(
            model["OnSiteGeneration"]["South"]["inverter_peak_power_ac"],
            2.08
        );
    }

    /// Several faces on one inverter: an array naming another row's inverter joins that system.
    #[test]
    fn a_pv_array_on_another_rows_inverter_joins_its_system() {
        let pv = |extra: Value| {
            let mut row = json!({"type": "PhotovoltaicSystem", "EnergySupply": "mains elec", "peak_power": 2.0, "pitch": 30, "orientation360": 180});
            row.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            row
        };
        let mut model = json!({"OnSiteGeneration": {
            "South": pv(json!({"inverter_type": "string_inverter"})),
            "West": pv(json!({"orientation360": 270, "inverter_shared_with": "South"})),
        }});
        let mut errors = Vec::new();
        map_pv_panels(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
        assert!(errors.is_empty(), "{errors:?}");
        let systems = model["OnSiteGeneration"].as_object().unwrap();
        assert_eq!(systems.keys().collect::<Vec<_>>(), ["South"]);
        let faces: Vec<_> = systems["South"]["panels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["orientation360"].clone())
            .collect();
        assert_eq!(faces, [json!(180), json!(270)]);
        assert_eq!(systems["South"]["inverter_type"], "string_inverter");
        // An array on a missing row, or one that also states its own inverter, is an error.
        for (west, message) in [
            (json!({"inverter_shared_with": "East"}), "PV 'West' shares the inverter of 'East', which is not a PV array with its own inverter. Choose a PV array that has one."),
            (json!({"inverter_shared_with": "South", "inverter_type": "optimised_inverter"}), "PV 'West' shares the inverter of 'South', so it cannot state its own inverter type. Remove the inverter type, or give the array its own inverter."),
        ] {
            let mut model = json!({"OnSiteGeneration": {"South": pv(json!({})), "West": pv(west)}});
            let mut errors = Vec::new();
            map_pv_panels(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
            let found: Vec<_> = errors.iter().map(|e| (e.path.as_str(), e.message.as_str())).collect();
            assert_eq!(found, [("/OnSiteGeneration/West/inverter_shared_with", message)]);
        }
    }

    /// A row with a product leaves out what its product form does not take, and keeps the rest, whatever its
    /// kind: every product row of the fixtures, each with one field its form lacks.
    #[test]
    fn every_product_row_leaves_out_only_what_its_form_does_not_take() {
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/epc_full_input");
        let mut seen = std::collections::BTreeSet::new();
        let mut wrong = Vec::new();
        for kind in ["new_build", "existing"] {
            for file in std::fs::read_dir(format!("{folder}/{kind}")).unwrap() {
                let model = crate::transform_geometry_csv(crate::TransformRequest {
                    conversion_profile: crate::ConversionProfile::EpcFullInputV1,
                    product_data: crate::epc_products::tests::pinned(),
                    csv: std::fs::read_to_string(file.unwrap().path()).unwrap(),
                    schema_json: schema().to_string(),
                    defaults_json: include_str!(
                        "../../../data/defaults/defaults_template_epc.json"
                    )
                    .into(),
                    profile: crate::ModelProfile::Epc,
                    version_metadata: crate::VersionMetadata {
                        hem_core_version: "2.0.0a4".into(),
                        wrapper_version: Some("0.13.2".into()),
                    },
                })
                .unwrap()
                .model;
                // The converter writes an emitter and a heat network's supply itself, so neither carries a typed value.
                let written = ["emitters", "EnergySupply"];
                for rule in PRODUCT_SLOTS
                    .iter()
                    .filter(|r| r.path.len() < 3 || !written.contains(&r.path[2]))
                {
                    let (mut copy, mut rows) = (model.clone(), Vec::new());
                    collect(&mut copy, rule.path, Vec::new(), &mut rows);
                    let paths: Vec<String> = rows
                        .iter()
                        .filter(|(_, row)| row.get("product_id").is_some())
                        .map(|(path, _)| {
                            json_pointer(&path.iter().map(String::as_str).collect::<Vec<_>>())
                        })
                        .collect();
                    for path in paths {
                        let mut stated = model.clone();
                        stated.pointer_mut(&path).unwrap()["typed_elsewhere"] = json!(1);
                        let label = format!(
                            "{kind} {} {}",
                            rule.path.join("/"),
                            model.pointer(&path).unwrap()["type"]
                        );
                        let out = crate::finalization::finalize_model(&stated, schema()).unwrap();
                        let left: Vec<_> = out.omissions.iter().map(|n| n.path.clone()).collect();
                        if out.model != model || left != [format!("{path}/typed_elsewhere")] {
                            wrong.push(label.clone());
                        }
                        seen.insert(label);
                    }
                }
            }
        }
        wrong.sort();
        wrong.dedup();
        assert!(seen.len() > 10, "{seen:#?}");
        assert!(wrong.is_empty(), "wrong: {wrong:#?}\nof: {seen:#?}");
    }

    #[test]
    fn slot_table_matches_the_schema() {
        let schema = schema_product_slots();
        let table: BTreeMap<String, Option<std::collections::BTreeSet<String>>> = PRODUCT_SLOTS
            .iter()
            .map(|rule| {
                (
                    rule.path.join("/"),
                    rule.requires
                        .map(|(_, values)| values.iter().map(|v| v.to_string()).collect()),
                )
            })
            .collect();
        assert_eq!(table, schema);
    }

    #[test]
    fn a_batterys_grid_import_limit_goes_on_its_supply() {
        let battery = |extra: Value| {
            let mut model = json!({"EnergySupply": {"mains elec": {"fuel": "electricity", "ElectricBattery": extra}}});
            let mut notices = Vec::new();
            all_defaults(&mut model, &mut Vec::new(), &mut notices, &mut Vec::new());
            (model["EnergySupply"]["mains elec"].clone(), notices)
        };
        let (supply, _) = battery(json!({"type": "stationary", "power_limit_battery_import": 7.2}));
        assert_eq!(supply["power_limit_battery_import"], json!(7.2));
        assert!(supply["ElectricBattery"]
            .get("power_limit_battery_import")
            .is_none());
        // Not stated: the target's own default applies, so the converter writes none.
        let (supply, _) = battery(json!({"type": "stationary"}));
        assert!(supply.get("power_limit_battery_import").is_none());
    }

    #[test]
    fn a_combi_with_no_daily_usage_takes_the_wrappers_daily_average_for_its_occupancy() {
        // The EPC wrapper's hot_water_volume_daily_average, rounded: 81.83, 99.98, 109.15,
        // 121.03 litres for 2 to 5 bedrooms; one bedroom by floor area (57.24 at 30 m², 59.57 at 60 m²).
        for (bedrooms, area, litres) in [
            (2, 80.0, 82),
            (3, 80.0, 100),
            (4, 80.0, 109),
            (5, 80.0, 121),
            (7, 80.0, 121),
            (1, 30.0, 57),
            (1, 60.0, 60),
        ] {
            assert_eq!(
                combi_daily_hot_water(bedrooms, area),
                litres,
                "{bedrooms} bedrooms"
            );
        }
        let mut model = json!({
            "NumberOfBedrooms": 3,
            "Zone": {"z": {"livingroom_area": 30.0, "restofdwelling_area": 60.0}},
            "HotWaterSource": {"combi": {"type": "CombiBoiler"}, "stated": {"type": "CombiBoiler", "daily_HW_usage": 120}}
        });
        let mut derived = Vec::new();
        all_defaults(&mut model, &mut Vec::new(), &mut Vec::new(), &mut derived);
        assert_eq!(model["HotWaterSource"]["combi"]["daily_HW_usage"], 100);
        assert_eq!(model["HotWaterSource"]["stated"]["daily_HW_usage"], 120);
        assert!(
            derived.len() == 1
                && derived[0].path == "/HotWaterSource/combi"
                && derived[0].field == "daily_HW_usage"
        );
    }

    #[test]
    fn the_pv_diverter_mapping_adds_no_heat_source_to_a_combi_boiler() {
        // Indexing a missing key mutably inserts null: a combi boiler then carried
        // `"HeatSource": null`, which the run dropped with a notice on every combi model.
        let mut model = json!({"HotWaterSource": {"hw cylinder": {"type": "CombiBoiler", "HeatSourceWet": "boiler"}}});
        let before = model.clone();
        let mut errors = Vec::new();
        map_pv_diverter(&mut model, &mut errors);
        assert_eq!(model, before);
        assert!(errors.is_empty());
        // A model with no hot water source keeps none.
        let mut model = json!({});
        map_pv_diverter(&mut model, &mut errors);
        assert_eq!(model, json!({}));
    }

    #[test]
    fn a_pv_diverter_that_cannot_be_used_names_the_fix() {
        let refused = |heat_source: Value| {
            let mut model = json!({
                "EnergySupply": {"mains elec": {"fuel": "electricity"}},
                "HotWaterSource": {"hw cylinder": {"HeatSource": {"heater": heat_source}}}
            });
            let mut errors = Vec::new();
            map_pv_diverter(&mut model, &mut errors);
            errors.into_iter().map(|e| e.message).collect::<Vec<_>>()
        };
        let blank = json!({"type": "ImmersionHeater", "pv_diverter": true});
        assert!(refused(blank.clone())[0].ends_with("Choose its energy supply."));
        // The named fix clears it.
        let mut chosen = blank;
        chosen["EnergySupply"] = json!("mains elec");
        assert!(refused(chosen).is_empty());
        let other = json!({"type": "HeatSourceWet", "pv_diverter": true});
        assert!(refused(other)[0].ends_with("Remove the PV diverter from the heat source."));
    }

    #[test]
    fn the_floor_area_for_combi_usage_and_outdoor_air_is_the_zones_living_and_rest_areas() {
        let run = |bedrooms: u64, living: f64, rest: f64| {
            let mut model = json!({
                "NumberOfBedrooms": bedrooms,
                "Zone": {"z": {"livingroom_area": living, "restofdwelling_area": rest}},
                "HotWaterSource": {"combi": {"type": "CombiBoiler"}},
                "InfiltrationVentilation": {"MechanicalVentilation": {"mv": {"vent_type": "MVHR"}}}
            });
            let mut derived = Vec::new();
            all_defaults(&mut model, &mut Vec::new(), &mut Vec::new(), &mut derived);
            (model, derived)
        };
        let flow = |model: &Value| {
            model["InfiltrationVentilation"]["MechanicalVentilation"]["mv"]
                ["design_outdoor_air_flow_rate"]
                .as_f64()
                .unwrap()
        };
        // One bedroom at 20 m²: the wrapper's 53.43 litres; 13 + 6 l/s beats 0.3 × 20 l/s.
        let (model, derived) = run(1, 8.0, 12.0);
        assert_eq!(model["HotWaterSource"]["combi"]["daily_HW_usage"], 53);
        assert!((flow(&model) - 19.0 * 3.6).abs() < 1e-9);
        // The field shows the estimate as its placeholder.
        assert!(derived
            .iter()
            .any(|d| d.field == "design_outdoor_air_flow_rate" && d.value == json!(19.0 * 3.6)));
        // Three bedrooms at 200 m²: the floor term, 0.3 × 200 = 60 l/s, beats 13 + 18 l/s.
        let (model, _) = run(3, 50.0, 150.0);
        assert!((flow(&model) - 60.0 * 3.6).abs() < 1e-9);
    }

    #[test]
    fn a_heat_pump_with_no_upper_flow_limit_takes_60_on_a_coil_and_65_on_a_circuit() {
        let mut model = json!({
            "HeatSourceWet": {"hp": {"type": "HeatPump"}, "boiler": {"type": "Boiler"}},
            "HotWaterSource": {"cyl": {"type": "StorageTank", "HeatSource": {
                "coil": {"type": "HeatSourceWet", "name": "hp"},
                "stated": {"type": "HeatSourceWet", "name": "hp", "temp_flow_limit_upper": 55},
                "boiler coil": {"type": "HeatSourceWet", "name": "boiler"}
            }}},
            "SpaceHeatSystem": {
                "hp circuit": {"type": "WetDistribution", "HeatSource": {"name": "hp"}},
                "stated circuit": {"type": "WetDistribution", "HeatSource": {"name": "hp", "temp_flow_limit_upper": 50}},
                "boiler circuit": {"type": "WetDistribution", "HeatSource": {"name": "boiler"}},
                "two sources": {"type": "WetDistribution", "HeatSource": [{"name": "boiler"}, {"name": "hp"}]}
            }
        });
        let mut derived = Vec::new();
        all_defaults(&mut model, &mut Vec::new(), &mut Vec::new(), &mut derived);
        let heaters = &model["HotWaterSource"]["cyl"]["HeatSource"];
        assert_eq!(heaters["coil"]["temp_flow_limit_upper"], 60);
        assert_eq!(heaters["stated"]["temp_flow_limit_upper"], 55);
        assert!(heaters["boiler coil"]
            .get("temp_flow_limit_upper")
            .is_none());
        let circuits = &model["SpaceHeatSystem"];
        assert_eq!(
            circuits["hp circuit"]["HeatSource"]["temp_flow_limit_upper"],
            65
        );
        assert_eq!(
            circuits["stated circuit"]["HeatSource"]["temp_flow_limit_upper"],
            50
        );
        assert!(circuits["boiler circuit"]["HeatSource"]
            .get("temp_flow_limit_upper")
            .is_none());
        assert!(circuits["two sources"]["HeatSource"][0]
            .get("temp_flow_limit_upper")
            .is_none());
        assert_eq!(
            circuits["two sources"]["HeatSource"][1]["temp_flow_limit_upper"],
            65
        );
        let shown: Vec<_> = derived
            .iter()
            .filter(|d| d.field == "temp_flow_limit_upper")
            .map(|d| (d.path.as_str(), d.value.clone()))
            .collect();
        assert_eq!(
            shown,
            [
                ("/HotWaterSource/cyl/HeatSource/coil", json!(60)),
                ("/SpaceHeatSystem/hp circuit/HeatSource", json!(65)),
                ("/SpaceHeatSystem/two sources/HeatSource/1", json!(65))
            ]
        );
    }

    #[test]
    fn a_circuit_with_mixed_emitters_takes_the_first_emitters_design_flow_temperature() {
        let run = |first: &str, second: &str| {
            let mut model = json!({
                "HeatSourceWet": {"hp": {"type": "HeatPump"}},
                "SpaceHeatSystem": {"c": {"type": "WetDistribution", "HeatSource": {"name": "hp"},
                    "emitters": [{"wet_emitter_type": first}, {"wet_emitter_type": second}]}}
            });
            let mut errors = Vec::new();
            all_defaults(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
            assert!(
                !errors
                    .iter()
                    .any(|e| e.path.starts_with("/SpaceHeatSystem")),
                "{errors:?}"
            );
            model["SpaceHeatSystem"]["c"]["design_flow_temp"].clone()
        };
        assert_eq!(run("radiator", "ufh"), 55);
        assert_eq!(run("ufh", "radiator"), 45);
    }

    #[test]
    fn a_circuit_with_no_desnz_default_is_named_for_each_missing_field() {
        let mut model = json!({
            "IsExistingBuilding": true,
            "HeatSourceWet": {"stove": {"type": "SolidFuelBoiler"}},
            "SpaceHeatSystem": {"c": {"type": "WetDistribution", "HeatSource": {"name": "stove"}, "emitters": [{"wet_emitter_type": "radiator"}]}}
        });
        let mut errors = Vec::new();
        all_defaults(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
        let found: Vec<&str> = errors
            .iter()
            .map(|e| e.path.as_str())
            .filter(|p| p.starts_with("/SpaceHeatSystem"))
            .collect();
        assert_eq!(found, ["/SpaceHeatSystem/c/temp_diff_emit_dsgn"]);
        assert!(errors[0]
            .message
            .contains("for a SolidFuelBoiler heat source"));
    }

    #[test]
    fn an_existing_radiator_circuit_with_no_thermal_mass_takes_desnzs_demo_value() {
        let run = |existing: bool, extra: Value| {
            let mut system = json!({"type": "WetDistribution", "HeatSource": {"name": "hp"}, "emitters": [{"wet_emitter_type": "radiator"}]});
            for (k, v) in extra.as_object().unwrap() {
                system[k] = v.clone();
            }
            let mut model = json!({
                "IsExistingBuilding": existing,
                "HeatSourceWet": {"hp": {"type": "HeatPump"}},
                "SpaceHeatSystem": {"c": system}
            });
            let mut derived = Vec::new();
            all_defaults(&mut model, &mut Vec::new(), &mut Vec::new(), &mut derived);
            let shown = derived.iter().any(|d| {
                d.path == "/SpaceHeatSystem/c"
                    && d.field == "thermal_mass"
                    && d.value == 0.055946206
            });
            (
                model["SpaceHeatSystem"]["c"].get("thermal_mass").cloned(),
                shown,
            )
        };
        assert_eq!(run(true, json!({})), (Some(json!(0.055946206)), true));
        assert_eq!(
            run(true, json!({"thermal_mass": 0.2})),
            (Some(json!(0.2)), false)
        );
        assert_eq!(run(false, json!({})), (None, false));
    }

    #[test]
    fn ductwork_takes_the_nearest_size_band_with_the_most_length() {
        let duct = |shape: &str, field: &str, mm: f64, length: f64| json!({"duct_type": "intake", "length": length, "cross_section_shape": shape, field: mm});
        let size = |ducts: &[Value]| {
            mvhr_ductwork("MVHR", None, ducts, Some("inside")).0["ductwork_size"].clone()
        };
        // An odd size takes the nearest band; halfway takes the larger.
        assert_eq!(
            size(&[duct("circular", "external_diameter_mm", 110.0, 1.0)]),
            "small"
        );
        // The notice names the band and the drawn sizes it came from.
        let (_, notices) = mvhr_ductwork(
            "MVHR",
            None,
            &[duct("rectangular", "duct_perimeter_mm", 400.0, 1.0)],
            Some("inside"),
        );
        assert!(notices.iter().any(|n| n.message.starts_with(
            "The MVHR 'MVHR' ductwork takes the small size band, the band nearest its drawn duct sizes (400 mm perimeter)"
        )), "{notices:#?}");
        assert_eq!(
            size(&[duct("circular", "external_diameter_mm", 112.5, 1.0)]),
            "medium"
        );
        assert_eq!(
            size(&[duct("rectangular", "duct_perimeter_mm", 600.0, 1.0)]),
            "large"
        );
        // Mixed sizes take the band with the greatest length; a tie takes the larger.
        let mixed = [
            duct("circular", "external_diameter_mm", 100.0, 2.0),
            duct("circular", "external_diameter_mm", 150.0, 1.5),
            duct("rectangular", "duct_perimeter_mm", 620.0, 0.4),
        ];
        assert_eq!(size(&mixed), "small");
        assert_eq!(
            size(
                &mixed[..2]
                    .iter()
                    .cloned()
                    .chain([duct("circular", "external_diameter_mm", 150.0, 0.5)])
                    .collect::<Vec<_>>()
            ),
            "large"
        );
        // No size drawn: the default, named in the notice.
        let (out, notices) = mvhr_ductwork(
            "MVHR",
            None,
            &[json!({"duct_type": "intake", "length": 1.0})],
            Some("inside"),
        );
        assert!(out.get("ductwork_size").is_none());
        assert!(notices[0].message.contains("size"));
    }

    /// A new build's blank inputs that have a DESNZ-defined default take it (shown on the field
    /// as its default); a stated value wins, and an input with no default is still asked for.
    #[test]
    fn a_new_build_takes_the_defined_defaults_and_states_win() {
        let mut model = json!({
            "IsExistingBuilding": false,
            "HotWaterSource": {"hw": {"type": "StorageTank", "volume": 200, "daily_losses": 1.6, "location": "internal",
                "HeatSource": {"immersion": {"type": "ImmersionHeater", "power": 3}, "coil": {"type": "HeatSourceWet", "name": "Boiler"}}}},
            "SpaceCoolSystem": {"ac": {"type": "AirConditioning"}, "stated": {"type": "AirConditioning", "frac_convective": 0.8},
                "fan coil": {"type": "HeatPumpFanCoilCooling"}},
            "SpaceHeatSystem": {"heater": {"type": "InstantElecHeater"}},
            "HeatSourceWet": {"df": {"type": "DirectFeed"}}
        });
        let mut errors = Vec::new();
        let mut derived = Vec::new();
        all_defaults(&mut model, &mut errors, &mut Vec::new(), &mut derived);
        let heater = &model["SpaceHeatSystem"]["heater"];
        assert_eq!(
            (
                heater["rated_power"].as_f64(),
                heater["convective_type"].as_str()
            ),
            (Some(2.0), Some("Air heating (convectors, fan coils etc.)"))
        );
        assert_eq!(model["HeatSourceWet"]["df"]["power_max"], 15.0);
        assert_eq!(
            model["HotWaterSource"]["hw"]["HeatSource"]["immersion"]["power"],
            3
        );
        // Each shows on its own field in the editor.
        assert!(derived
            .iter()
            .any(|d| d.path == "/HotWaterSource/hw/HeatSource/immersion"
                && d.field == "heater_position"
                && d.value == json!(0.2)));
        assert!(!derived.iter().any(|d| d.path == "/SpaceCoolSystem/stated"));
        assert_eq!(
            model["HotWaterSource"]["hw"]["HeatSource"]["immersion"]["heater_position"],
            0.2
        );
        assert_eq!(model["SpaceCoolSystem"]["ac"]["frac_convective"], 0.95);
        assert_eq!(model["SpaceCoolSystem"]["stated"]["frac_convective"], 0.8);
        let fan_coil = &model["SpaceCoolSystem"]["fan coil"];
        assert_eq!(
            (
                fan_coil["n_units"].as_f64(),
                fan_coil["chilled_water_flow_temp"].as_f64(),
                fan_coil["chilled_water_temp_diff"].as_f64()
            ),
            (Some(1.0), Some(7.0), Some(5.0))
        );
        // A coil's heater position has no defined default: still asked.
        let asked: Vec<&str> = errors
            .iter()
            .filter(|e| {
                e.code == "E_REQUIRED_INPUT" && !e.path.starts_with("/InfiltrationVentilation")
            })
            .map(|e| e.path.as_str())
            .collect();
        assert_eq!(
            asked,
            ["/HotWaterSource/hw/HeatSource/coil/heater_position"],
            "{errors:#?}"
        );
    }

    /// A new build's blank immersion and solar heater both take 0.2: the clash says it is the
    /// default, as it does for an existing building.
    #[test]
    fn a_new_builds_defaulted_heater_positions_clash_naming_the_default() {
        let mut model = json!({"IsExistingBuilding": false, "HotWaterSource": {"hw": {"type": "StorageTank", "volume": 200, "location": "internal",
            "HeatSource": {"immersion": {"type": "ImmersionHeater", "power": 3}, "solar": {"type": "SolarThermalSystem"}}}}});
        let mut errors = Vec::new();
        all_defaults(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
        let clash: Vec<_> = errors
            .iter()
            .filter(|e| e.code == "E_EPC_HEATER_POSITION")
            .collect();
        assert_eq!(clash.len(), 1, "one clash, one message: {errors:#?}");
        assert!(
            clash
                .iter()
                .all(|e| e.message.contains(", the default for a heater with none")),
            "{clash:#?}"
        );
    }

    #[test]
    fn a_new_build_tank_states_its_location_and_an_existing_one_leaves_it_to_hemie() {
        for (existing, errors_expected) in [(false, 2), (true, 0)] {
            let mut model = json!({
                "IsExistingBuilding": existing,
                "HotWaterSource": {
                    "hw": {"type": "StorageTank", "volume": 200, "daily_losses": 1.6},
                    "smart": {"type": "SmartHotWaterTank", "product_id": 1}
                }
            });
            let mut errors = Vec::new();
            all_defaults(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
            let found: Vec<&str> = errors
                .iter()
                .map(|e| e.path.as_str())
                .filter(|p| p.ends_with("/location"))
                .collect();
            assert_eq!(found.len(), errors_expected, "{errors:#?}");
            if !existing {
                assert!(errors.iter().any(|e| e.message == "'hw' (storage tank) needs its location, and a new build has no default. Enter its location on the element."), "{errors:#?}");
                assert!(
                    errors
                        .iter()
                        .any(|e| e.message.starts_with("'smart' (smart hot water tank)")),
                    "{errors:#?}"
                );
            }
            assert!(model["HotWaterSource"]["hw"].get("location").is_none());
        }
    }

    /// HEM:EPC fails a cylinder whose heaters share a heater position. An existing building's
    /// heater with none takes 0.2, so two such heaters (a coil and its immersion backup, or a coil
    /// and solar thermal) are one Build Error naming both, before the run.
    #[test]
    fn two_heaters_at_one_heater_position_are_asked_to_differ() {
        let cases = [
            (
                true,
                json!({}),
                json!({}),
                Some("0.2, the default for a heater with none"),
            ),
            (true, json!({"heater_position": 0.6}), json!({}), None),
            (
                false,
                json!({"heater_position": 0.3}),
                json!({"heater_position": 0.3}),
                Some("0.3"),
            ),
            (false, json!({}), json!({}), None),
        ];
        for (existing, coil, solar, shared) in cases {
            let mut coil_heater = json!({"type": "HeatSourceWet", "name": "Boiler"});
            coil_heater
                .as_object_mut()
                .unwrap()
                .extend(coil.as_object().unwrap().clone());
            let mut solar_heater = json!({"type": "SolarThermalSystem", "product_id": 1});
            solar_heater
                .as_object_mut()
                .unwrap()
                .extend(solar.as_object().unwrap().clone());
            let mut model = json!({
                "IsExistingBuilding": existing,
                "HotWaterSource": {"hw": {"type": "StorageTank", "location": "internal",
                    "HeatSource": {"coil": coil_heater, "solar": solar_heater}}}
            });
            let mut errors = Vec::new();
            all_defaults(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
            let found: Vec<(&str, &str)> = errors
                .iter()
                .filter(|e| e.code == "E_EPC_HEATER_POSITION")
                .map(|e| (e.path.as_str(), e.message.as_str()))
                .collect();
            // One clash, one message, on the coil (the first defaulted heater, else the first).
            let expected: Vec<(&str, String)> = shared
                .map(|at| {
                    vec![(
                        "/HotWaterSource/hw/HeatSource/coil/heater_position",
                        format!("Cylinder 'hw': its coil and its solar thermal both sit at heater position {at}. HEM:EPC needs each heater at its own height in the cylinder. Enter a different heater position for one of the heaters."),
                    )]
                })
                .unwrap_or_default();
            let expected: Vec<(&str, &str)> =
                expected.iter().map(|(p, m)| (*p, m.as_str())).collect();
            assert_eq!(found, expected, "existing {existing}: {errors:#?}");
        }
    }

    /// Each default HEMIE's forms give an existing building's blank system input is on the
    /// derived list by its path, read from the target schema, for the editor to show; the run
    /// sends none. The direct feed's maximum power is the converter's, sent on both. A stated
    /// value has none, and an input HEMIE asks for (a tank's location, a hot-water-only heat pump's
    /// thermostat) takes none.
    #[test]
    fn an_existing_buildings_hemie_defaults_are_on_the_derived_list() {
        let hp = json!({"type": "HeatPump_HWOnly", "product_id": 1, "EnergySupply": "mains elec"});
        let mut model = json!({
            "IsExistingBuilding": true,
            "HotWaterSource": {
                "cyl": {"type": "StorageTank", "volume": 200, "daily_losses": 1.6,
                    "HeatSource": {"immersion": {"type": "ImmersionHeater"}, "coil": {"type": "HeatSourceWet", "name": "Boiler", "heater_position": 0.6},
                        "solar": {"type": "SolarThermalSystem", "product_id": 1}}},
                "smart": {"type": "SmartHotWaterTank", "product_id": 1, "location": "internal", "HeatSource": {"hp": hp}},
                "vessel": hp
            },
            "SpaceHeatSystem": {"storage": {"type": "ElecStorageHeater"}, "instant": {"type": "InstantElecHeater"}, "warm air": {"type": "WarmAir"}},
            "SpaceCoolSystem": {"fan coil": {"type": "HeatPumpFanCoilCooling"}},
            "HeatSourceWet": {"df": {"type": "DirectFeed"}, "hp": {"type": "HeatPump", "BufferTank": {"volume": 100}}}
        });
        let mut sent = model.clone();
        sent["HeatSourceWet"]["df"]["power_max"] = json!(15.0);
        let mut derived = Vec::new();
        let mut errors = Vec::new();
        apply_input_defaults(&mut model, schema(), &mut errors, &mut derived);
        let mut shown: Vec<(String, Value)> = derived
            .into_iter()
            .map(|d| (format!("{}/{}", d.path, d.field), d.value))
            .collect();
        shown.sort_by(|a, b| a.0.cmp(&b.0));
        let expected: Vec<(&str, Value)> = vec![
            ("/HeatSourceWet/df/power_max", json!(15.0)),
            (
                "/HeatSourceWet/hp/BufferTank/pump_fixed_flow_rate",
                json!(26.5),
            ),
            (
                "/HotWaterSource/cyl/HeatSource/immersion/heater_position",
                json!(0.2),
            ),
            ("/HotWaterSource/cyl/HeatSource/immersion/power", json!(3.0)),
            (
                "/HotWaterSource/cyl/HeatSource/solar/heater_position",
                json!(0.2),
            ),
            ("/HotWaterSource/cyl/HeatSource/solar/sol_loc", json!("OUT")),
            (
                "/HotWaterSource/smart/HeatSource/hp/heater_position",
                json!(0.2),
            ),
            ("/HotWaterSource/vessel/heater_position", json!(0.2)),
            (
                "/SpaceCoolSystem/fan coil/chilled_water_flow_temp",
                json!(7.0),
            ),
            (
                "/SpaceCoolSystem/fan coil/chilled_water_temp_diff",
                json!(5.0),
            ),
            ("/SpaceCoolSystem/fan coil/n_units", json!(1)),
            (
                "/SpaceHeatSystem/instant/convective_type",
                json!("Air heating (convectors, fan coils etc.)"),
            ),
            ("/SpaceHeatSystem/instant/rated_power", json!(2.0)),
            ("/SpaceHeatSystem/storage/n_units", json!(1)),
            ("/SpaceHeatSystem/warm air/frac_convective", json!(0.95)),
        ];
        let expected: Vec<(String, Value)> =
            expected.into_iter().map(|(p, v)| (p.into(), v)).collect();
        assert_eq!(shown, expected);
        assert_eq!(
            model, sent,
            "HEMIE applies its own: the run sends only the converter's"
        );
        // The cylinder's immersion and solar both sit at the default: the clash says so.
        assert!(
            errors.iter().all(|e| e.code == "E_EPC_HEATER_POSITION"),
            "{errors:#?}"
        );
    }

    /// HEM fails a smart hot water tank whose heaters do not all sit at one heater position
    /// (hem_core 2.0.0a4 `project.py`), the reverse of a cylinder. A blank one is at its default
    /// 0.2, so it differs from a stated 0.5 and agrees with another blank one.
    #[test]
    fn a_smart_tanks_heaters_at_different_heater_positions_are_asked_to_match() {
        let message = |immersion: &str, solar: &str| {
            format!("Smart hot water tank 'smart': its heaters sit at different heater positions: its immersion heater at {immersion} and its solar thermal at {solar}. HEM:EPC needs every heater in a smart hot water tank at the same height. Enter the same heater position for each heater.")
        };
        for (existing, immersion, solar, clash) in [
            (true, json!({}), json!({}), None),
            (false, json!({}), json!({}), None),
            (
                true,
                json!({"heater_position": 0.5}),
                json!({}),
                Some(("0.5", "0.2 (the default)")),
            ),
            (
                false,
                json!({"heater_position": 0.5}),
                json!({"heater_position": 0.5}),
                None,
            ),
            (
                false,
                json!({"heater_position": 0.5}),
                json!({"heater_position": 0.3}),
                Some(("0.5", "0.3")),
            ),
        ] {
            let heater = |base: Value, extra: Value| {
                let mut h = base;
                h.as_object_mut()
                    .unwrap()
                    .extend(extra.as_object().unwrap().clone());
                h
            };
            let mut model = json!({
                "IsExistingBuilding": existing,
                "HotWaterSource": {"smart": {"type": "SmartHotWaterTank", "product_id": 1, "location": "internal", "HeatSource": {
                    "immersion": heater(json!({"type": "ImmersionHeater", "power": 3}), immersion),
                    "solar": heater(json!({"type": "SolarThermalSystem", "product_id": 1, "sol_loc": "OUT"}), solar)
                }}}
            });
            let mut errors = Vec::new();
            apply_input_defaults(&mut model, schema(), &mut errors, &mut Vec::new());
            let mut found: Vec<(String, String)> = errors
                .iter()
                .filter(|e| e.code == "E_EPC_HEATER_POSITION")
                .map(|e| (e.path.clone(), e.message.clone()))
                .collect();
            found.sort();
            // One message names every heater, on the defaulted one, else the first.
            let expected: Vec<(String, String)> = clash
                .map(|(at_immersion, at_solar)| {
                    let on = if at_solar.contains("default") {
                        "solar"
                    } else {
                        "immersion"
                    };
                    vec![(
                        format!("/HotWaterSource/smart/HeatSource/{on}/heater_position"),
                        message(at_immersion, at_solar),
                    )]
                })
                .unwrap_or_default();
            assert_eq!(found, expected, "existing {existing}: {errors:#?}");
        }
    }

    /// The System defaults the editor shows before a check has run: the engine's on every
    /// target, and the converter's own on HEM:EPC. `system_field_defaults.json` holds the same
    /// list for the editor's tests (`fakeSystemFieldDefaults`).
    #[test]
    fn the_system_defaults_that_need_only_a_type_are_listed() {
        let listed = |epc: bool| serde_json::to_value(system_field_defaults(epc)).unwrap();
        assert_eq!(
            listed(true),
            json!([
                {"pattern": ["SpaceHeatSystem", "*"], "type": "WetDistribution", "field": "bypass_fraction_recirculated", "value": 0},
                {"pattern": ["HeatSourceWet", "*"], "type": "DirectFeed", "field": "power_max", "value": 15.0},
                {"pattern": ["HotWaterDemand", "Shower", "*"], "type": "MixerShower", "field": "flowrate", "value": 9.0, "unless": "product_id"}
            ])
        );
        assert_eq!(listed(false), json!([listed(true)[0]]));
        // The shower's flow rate is the pinned engine's.
        assert_eq!(
            listed(true)[2]["value"].as_f64(),
            crate::engine_facts::defaults_json()["mixer_shower"]["flowrate"].as_f64()
        );
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/system_field_defaults.json"
        );
        let table = json!({"epc": listed(true), "other": listed(false)});
        if std::env::var("SYSTEM_FIELD_DEFAULTS_WRITE").as_deref() == Ok("1") {
            std::fs::write(path, serde_json::to_string_pretty(&table).unwrap() + "\n").unwrap();
        }
        let kept: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(
            kept, table,
            "SYSTEM_FIELD_DEFAULTS_WRITE=1 writes the table"
        );
    }

    #[test]
    fn a_new_build_hot_water_heat_pump_states_its_positions_and_an_existing_one_leaves_them() {
        for existing in [false, true] {
            let hp =
                json!({"type": "HeatPump_HWOnly", "product_id": 1, "EnergySupply": "mains elec"});
            let mut model = json!({
                "IsExistingBuilding": existing,
                "HotWaterSource": {
                    "vessel": hp,
                    "hw": {"type": "StorageTank", "volume": 200, "daily_losses": 1.6, "location": "internal",
                        "HeatSource": {"hp": hp}}
                },
                "PreHeatedWaterSource": {"preheated tank": {"type": "StorageTank", "HeatSource": {"hp": hp}}}
            });
            let mut errors = Vec::new();
            all_defaults(&mut model, &mut errors, &mut Vec::new(), &mut Vec::new());
            let mut found: Vec<&str> = errors
                .iter()
                .filter(|e| e.code == "E_REQUIRED_INPUT")
                .map(|e| e.path.as_str())
                .filter(|p| p.ends_with("_position"))
                .collect();
            found.sort();
            let expected: &[&str] = if existing {
                &[]
            } else {
                &[
                    "/HotWaterSource/hw/HeatSource/hp/heater_position",
                    "/HotWaterSource/vessel/heater_position",
                    "/HotWaterSource/vessel/thermostat_position",
                ]
            };
            assert_eq!(found, expected, "{errors:#?}");
            if !existing {
                assert!(errors.iter().any(|e| e.message == "'vessel' (hot-water-only heat pump) needs its thermostat position, and a new build has no default. Enter its thermostat position on the element."), "{errors:#?}");
                // A cylinder's heater has a key the assessor never sees: the message names the
                // cylinder (renamed to its row later) and the heater as "Heated by" shows it.
                assert!(errors.iter().any(|e| e.message == "'hw': its hot-water-only heat pump needs its heater position, and a new build has no default. Enter its heater position on the cylinder."), "{errors:#?}");
            }
        }
    }

    /// Every new-build required-input message names systems only by the keys their rows hold,
    /// which `name_keys` turns into row names, and fields by their words: never a nested part's
    /// key (`hwo_hp`, a heater the editor adds) or a model type (`HeatSourceWet`).
    #[test]
    fn a_required_input_message_names_no_model_key() {
        let mut errors = Vec::new();
        for (pattern, kind, _, _) in STATED_OR_DEFAULTED {
            let mut one = json!({"IsExistingBuilding": false});
            let mut at = &mut one;
            for (i, segment) in pattern.iter().enumerate() {
                // A cylinder's heater has a key like the editor's (`hwo_hp`); a system's own key
                // is its row's, a plain word here.
                let key = match *segment {
                    "*" if i > 0 && pattern[i - 1] == "HeatSource" => "nested_key",
                    "*" => "Tank",
                    other => other,
                };
                at = at.as_object_mut().unwrap().entry(key).or_insert(json!({}));
            }
            if !kind.is_empty() {
                *at = json!({"type": kind, "name": "Source"});
            }
            apply_input_defaults(&mut one, schema(), &mut errors, &mut Vec::new());
        }
        assert!(!errors.is_empty());
        let keyish: Vec<&str> = errors
            .iter()
            .map(|e| e.message.as_str())
            .filter(|m| {
                m.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                    .any(|w| {
                        w.contains('_')
                            || w.as_bytes()
                                .windows(2)
                                .any(|p| p[0].is_ascii_lowercase() && p[1].is_ascii_uppercase())
                    })
            })
            .collect();
        assert!(keyish.is_empty(), "{keyish:#?}");
    }

    #[test]
    fn a_party_wall_states_a_lining_type_exactly_when_its_cavity_takes_one() {
        let wall = |cavity: &str, lining: Option<&str>| {
            let mut wall =
                json!({"type": "BuildingElementPartyWall", "party_wall_cavity_type": cavity});
            if let Some(lining) = lining {
                wall["party_wall_lining_type"] = json!(lining);
            }
            wall
        };
        let model = json!({"Zone": {"z": {"BuildingElement": {
            "ok sealed": wall("filled_sealed", None),
            "ok lined": wall("unfilled_sealed", Some("dry_lined")),
            "extra": wall("filled_sealed", Some("dry_lined")),
            "missing": wall("filled_unsealed", None),
            "not a party wall": {"type": "BuildingElementOpaque", "party_wall_lining_type": "dry_lined"}
        }}}});
        let mut errors = Vec::new();
        check_party_wall_lining(&model, &mut errors);
        let found: Vec<_> = errors
            .iter()
            .map(|e| (e.path.as_str(), e.message.split(',').next().unwrap()))
            .collect();
        assert_eq!(
            found,
            [
                (
                    "/Zone/z/BuildingElement/extra/party_wall_lining_type",
                    "Party wall 'extra' has lining type \"dry_lined\""
                ),
                (
                    "/Zone/z/BuildingElement/missing/party_wall_lining_type",
                    "Party wall 'missing' has cavity type filled_unsealed"
                ),
            ]
        );
    }
}

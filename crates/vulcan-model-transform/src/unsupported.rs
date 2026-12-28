// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The one owner of "this choice cannot run on this target". Each refusal is a choice the
//! assessor makes in the editor (a type, a field, a value, a product) that the pinned HEM:EPC
//! engine stops on, or that the pinned HEM Database has no product for, or, on a target that
//! takes no products, that the editor has no input for yet ([`direct_choices`]). The converter reports a
//! model that holds one as an error on its element ([`check`], [`refused`]); the editor reads the
//! same list ([`target_choices`], asked for when the target loads) and disables the choice, with
//! the reason as its tooltip.
//!
//! Engine citations are against the pinned packages (hem_epc_orchestrator 0.13.2a0, epc_wrapper
//! 0.13.2, hemie 0.18.1, hem_core 2.0.0a4, HEM Database 1.0.0a10). Drop a refusal on a re-pin
//! that runs the choice.

use crate::epc_products::{rule, ProductDatabase};
use crate::{json_pointer, ValidationError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

/// A choice the target cannot run, as the editor names it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UnsupportedChoice {
    /// Where the assessor makes the choice: an element type (`Lighting`), a System
    /// row's subcategory (`HeatSourceWet`), or an existing building's construction type
    /// (`park_home_wall`).
    pub on: String,
    /// The field that makes the choice, as a `/`-separated path below the element's own object
    /// (a System row's plant); `*` stands for any key. None: placing the element at all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    /// The value that cannot run. None: stating the field at all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    /// Only while the same object states one of these values at this field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<ChoiceCondition>,
    /// Fields below the object (`/`-separated) that, all stated, lift the refusal: a room
    /// heater's flue duct, which only a CSV row can state.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unless: Vec<String>,
    /// The converter's error code on a model that holds the choice. None: the target leaves the
    /// element out of the run, with no error.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// What the editor shows at the choice, in the assessor's words.
    pub reason: String,
    /// The public method note that explains the limit.
    pub method_note: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChoiceCondition {
    pub field: String,
    pub values: Vec<Value>,
}

/// A refusal and where the converted model holds it.
struct Refusal {
    choice: UnsupportedChoice,
    /// The model path pattern of the choice's object (`*` for any key); None where the
    /// converter checks it elsewhere (an existing building's constructions, in `hemie.rs`).
    model: Option<&'static [&'static str]>,
    /// The object's `type` must be this (an element type).
    kind: Option<&'static str>,
    /// What a model that holds it does, after the reason.
    fix: String,
}

const UNSUPPORTED: &str = "E_EPC_UNSUPPORTED_SYSTEM";
const HEATING_NOTE: &str = "epc-unsupported-heating";
const REMOVE: &str = "Remove this element to run the model.";

fn choice(
    on: &str,
    field: Option<&str>,
    value: Option<Value>,
    when: Option<(&str, Vec<Value>)>,
    code: &str,
    reason: &str,
    note: &str,
) -> UnsupportedChoice {
    UnsupportedChoice {
        on: on.into(),
        field: field.map(str::to_string),
        value,
        when: when.map(|(field, values)| ChoiceCondition {
            field: field.into(),
            values,
        }),
        unless: Vec::new(),
        code: (!code.is_empty()).then(|| code.into()),
        reason: reason.into(),
        method_note: note.into(),
    }
}

/// A product rule the pinned HEM Database may leave with nothing to run: no product (a filter-free
/// rule only, so a model's own filter never reads as a database gap), or only products refused
/// above. Each names where the editor makes the choice.
struct Probe {
    /// The product slot pattern (`PRODUCT_SLOTS`) and the system type.
    slot: &'static str,
    kind: &'static str,
    /// The system fields the rule reads.
    system: &'static [(&'static str, &'static str)],
    on: &'static str,
    field: &'static str,
    value: Option<Value>,
    when: Option<(&'static str, Vec<Value>)>,
    new_build_only: bool,
    note: &'static str,
    /// What the editor shows; None: [`NO_PRODUCT_REASON`].
    reason: Option<&'static str>,
    /// Where the converted model holds the choice's object, for a probe whose products are all
    /// refused ([`check`] reports it); None: `resolve_products` reports the slot.
    model: Option<&'static [&'static str]>,
}

fn probes() -> Vec<Probe> {
    let probe = |slot, kind, on, field, value: Option<Value>, new_build_only, note| Probe {
        slot,
        kind,
        system: &[],
        on,
        field,
        value,
        when: None,
        new_build_only,
        note,
        reason: None,
        model: None,
    };
    let system_type = |slot, kind: &'static str, on| {
        probe(
            slot,
            kind,
            on,
            "type",
            Some(json!(kind)),
            false,
            HEATING_NOTE,
        )
    };
    let mut out = vec![
        probe(
            "HeatSourceWet/*",
            "DirectElectricBoiler",
            "HeatSourceWet",
            "type",
            Some(json!("DirectElectricBoiler")),
            true,
            HEATING_NOTE,
        ),
        system_type("HeatSourceWet/*", "SolidFuelBoiler", "HeatSourceWet"),
        system_type("HeatSourceWet/*", "PrimaryThermalStore", "HeatSourceWet"),
        system_type("HeatSourceWet/*", "HIU", "HeatSourceWet"),
        system_type(
            "HeatSourceWarmAir/*",
            "WarmAirCombustion",
            "HeatSourceWarmAir",
        ),
        system_type(
            "HeatSourceWarmAir/*",
            "WarmAirElectric",
            "HeatSourceWarmAir",
        ),
        system_type(
            "SpaceHeatSystem/*",
            "CombustionRoomHeater",
            "SpaceHeatSystem",
        ),
        system_type("SpaceHeatSystem/*", "ElecStorageHeater", "SpaceHeatSystem"),
        system_type("SpaceHeatSystem/*", "InstantElecHeater", "SpaceHeatSystem"),
        system_type("HotWaterSource/*", "SmartHotWaterTank", "HotWaterSource"),
        // An existing building's form has neither (`schemaCache.ts` hides them there).
        // hem_epc_orchestrator models/epc.py:1365-1366: `SmartAirBrickProduct` looks nothing up
        // (it returns True), so the engine takes any id; with no product listed, Vulcan has none
        // to give.
        Probe {
            reason: Some(
                "The HEM Database lists no smart air brick product, so Vulcan cannot give one.",
            ),
            ..probe(
                "Zone/*/BuildingElement/*/has_smart_air_brick",
                "",
                "BuildingElementGround",
                "has_smart_air_brick",
                Some(json!(true)),
                true,
                "epc-smart-air-brick",
            )
        },
        probe(
            "Zone/*/BuildingElement/*/treatment/*",
            "",
            "BuildingElementTransparent",
            "treatment",
            None,
            true,
            "epc-curtains-blinds",
        ),
    ];
    // The air-to-air heat pump rule's only products give no heating circulation pump power
    // (refused above), so the sink is refused where it is chosen.
    out.push(Probe {
        system: &[("source_type", "OutsideAir"), ("sink_type", "Air")],
        when: Some(("source_type", vec![json!("OutsideAir")])),
        model: Some(&["HeatSourceWet", "*"]),
        reason: Some("This HEM:EPC version cannot run an air-to-air heat pump: its only HEM Database product gives no heating circulation pump power."),
        ..probe(
            "HeatSourceWet/*",
            "HeatPump",
            "HeatSourceWet",
            "sink_type",
            Some(json!("Air")),
            false,
            HEATING_NOTE,
        )
    });
    out
}

/// What the editor shows on a choice whose product rule has no product in the pinned data.
pub(crate) const NO_PRODUCT_REASON: &str =
    "The HEM Database of this HEM:EPC version has no product for this choice, so it cannot run yet.";

/// The reason a filter-free product rule with no product gives, for the slot `pattern` of a
/// system of type `kind` (`resolve_products`).
pub(crate) fn no_product_reason(pattern: &str, kind: &str) -> &'static str {
    probes()
        .into_iter()
        .find(|p| p.slot == pattern && (p.kind.is_empty() || p.kind == kind) && p.system.is_empty())
        .and_then(|p| p.reason)
        .unwrap_or(NO_PRODUCT_REASON)
}

/// Whether `choices` refuse the slot `pattern` outright (not for want of a product), so the
/// converter reports the refusal ([`check`]) and not a missing product.
pub(crate) fn refuses_slot(choices: &[UnsupportedChoice], pattern: &str, kind: &str) -> bool {
    probes().iter().any(|p| {
        p.slot == pattern
            && (p.kind.is_empty() || p.kind == kind)
            && p.system.is_empty()
            && choices.iter().any(|c| {
                c.on == p.on
                    && c.field.as_deref() == Some(p.field)
                    && c.value == p.value
                    && c.code.as_deref() == Some(UNSUPPORTED)
            })
    })
}

/// Refusals that need no product data: what the pinned engine cannot run.
fn fixed(existing: bool) -> Vec<Refusal> {
    let mut out = Vec::new();
    // method-note: epc-unsupported-heating, epc-existing-unconditioned-zone
    // method-note: epc-unconditioned-zone-direct, epc-hot-water-heat-pump-store
    // method-note: epc-weather-compensation-class, epc-park-home-paint, epc-existing-left-out
    // method-note: epc-curtains-blinds, epc-smart-air-brick, epc-existing-fancoil
    // hem_epc_orchestrator models/epc.py:745-750: HeatSourceWetBackBoilerProduct
    // `_substitute_product` raises NotImplementedError; models/hemie.py:341-350 has no back
    // boiler in an existing building's HeatSourceWet.
    out.push(Refusal {
        choice: choice("HeatSourceWet", Some("type"), Some(json!("BackBoiler")), None, UNSUPPORTED,
            "This HEM:EPC version cannot run a back boiler, and there is no other way to enter one.", HEATING_NOTE),
        model: Some(&["HeatSourceWet", "*"]),
        kind: None,
        fix: REMOVE.into(),
    });
    // hemie models/building_part.py:744-746: an existing building's elements have none next to
    // an unconditioned zone.
    if existing {
        out.push(Refusal {
            choice: choice("BuildingElementAdjacentUnconditionedZone", None, None, None, UNSUPPORTED,
                "An existing building's EPC input has no element next to an unconditioned zone. Draw each element next to an unconditioned zone as one next to an unheated space, with that space's thermal resistance.", "epc-existing-unconditioned-zone"),
            model: Some(&["Zone", "*", "BuildingElement", "*"]),
            kind: Some("BuildingElementAdjacentUnconditionedZone"),
            fix: "".into(),
        });
    } else {
        // hem_epc_orchestrator models/input.py:452-461 writes coeff_ventilation_unconditioned_zone
        // as null; epc_wrapper models/zone_unconditioned.py:282-285 rejects a Direct zone that
        // states it.
        out.push(Refusal {
            choice: choice("ZoneUnconditioned", Some("method"), Some(json!("Direct")), None, UNSUPPORTED,
                "This HEM:EPC version cannot run an unconditioned zone by the direct method. Use the calculated method and state the zone's elements.", "epc-unconditioned-zone-direct"),
            model: Some(&["ZoneUnconditioned", "*"]),
            kind: None,
            fix: "".into(),
        });
    }
    // method-note: epc-pre-heated-water
    // Question E71: the HEM:EPC method has no section on a pre-heated water source, so nothing
    // says which installations it describes or what its inputs take. HEM:FHS takes one.
    out.push(Refusal {
        choice: choice("PreHeatedWaterSource", None, None, None, UNSUPPORTED,
            "The HEM:EPC method does not yet say which installations are a pre-heated water source, so Vulcan cannot send one.", "epc-pre-heated-water"),
        model: Some(&["PreHeatedWaterSource", "*"]),
        kind: None,
        fix: REMOVE.into(),
    });
    // shared_substitution.py:279-283 has no substitution for a hot-water-only heat pump in a
    // smart hot water tank or primary thermal store; the parent passes it on without its
    // product's fields (types.py:392-397, shared_substitution.py:611-612), which then fail
    // validation. A storage tank takes it (shared_substitution.py:330-342).
    for (on, host, words) in [
        (
            "HotWaterSource",
            "SmartHotWaterTank",
            "a smart hot water tank",
        ),
        (
            "HeatSourceWet",
            "PrimaryThermalStore",
            "a primary thermal store",
        ),
    ] {
        out.push(Refusal {
            choice: choice(on, Some("HeatSource/*/type"), Some(json!("HeatPump_HWOnly")), Some(("type", vec![json!(host)])), UNSUPPORTED,
                &format!("This HEM:EPC version cannot run a hot-water-only heat pump that heats {words}. Use the heat pump to heat a storage tank."), "epc-hot-water-heat-pump-store"),
            model: Some(if on == "HotWaterSource" { &["HotWaterSource", "*"] } else { &["HeatSourceWet", "*"] }),
            kind: None,
            fix: "".into(),
        });
    }
    if existing {
        // An existing building's HEMIE form has no lighting or thermal bridge input: HEMIE works
        // them out from the building, so the converter leaves these rows out.
        for (on, reason) in [
            (
                "Lighting",
                "HEM:EPC works out the lighting of an existing building: enter no lamps.",
            ),
            (
                "ThermalBridgeLinear",
                "HEM:EPC works out the thermal bridges of an existing building: enter none.",
            ),
            (
                "ThermalBridgePoint",
                "HEM:EPC works out the thermal bridges of an existing building: enter none.",
            ),
        ] {
            out.push(Refusal {
                choice: choice(on, None, None, None, "", reason, "epc-existing-left-out"),
                model: None,
                kind: None,
                fix: "".into(),
            });
        }
        // `hemie_systems.rs` `map_systems`: HEMIE takes its default MVHR ductwork, so the
        // converter leaves drawn ducts out.
        out.push(Refusal {
            choice: choice(
                "MechanicalVentilationDuctwork",
                None,
                None,
                None,
                "",
                "HEM:EPC uses its own MVHR ductwork and does not use drawn ducts.",
                "epc-existing-left-out",
            ),
            model: None,
            kind: None,
            fix: "".into(),
        });
        // hemie models/space_heat_system.py:94-100 (`validate_curves`): weather compensation is
        // only for classes II, III, VI and VII; a curve ID fills the coefficients
        // (shared_substitution.py:1482-1489), which it then rejects.
        for field in [
            "weather_comp_a",
            "weather_comp_b",
            "weather_comp_c",
            "weather_compensation_curve_id",
        ] {
            out.push(Refusal {
                choice: choice("SpaceHeatSystem", Some(&format!("ecodesign_controller/{field}")), None,
                    Some(("ecodesign_controller/ecodesign_control_class", vec![json!(1), json!(4), json!(5), json!(8)])), UNSUPPORTED,
                    "An existing building's heating control of class I, IV, V or VIII takes no weather compensation curve.", "epc-weather-compensation-class"),
                model: Some(&["SpaceHeatSystem", "*"]),
                kind: None,
                fix: "Remove the curve, or choose a class with weather compensation.".into(),
            });
        }
        // hemie models/constructions/wall_construction.py:231-236: the paint finishes (White,
        // Cream, enums.py:709-711) parse as plastic finishes first (enums.py:1149-1151), so no
        // finish matches the material.
        out.push(Refusal {
            choice: choice("park_home_wall", Some("surface_material"), Some(json!("Stucco / Aggregate paint")), None, "E_EPC_HEMIE_CONSTRUCTION",
                "HEM:EPC rejects every finish of a stucco or aggregate paint park home wall. Describe the surface by its colour.", "epc-park-home-paint"),
            model: None,
            kind: None,
            fix: "".into(),
        });
        // hemie models/space_heat_system.py:173-176: an existing building's fan coil
        // (`WetEmitterFancoil`, extra="forbid", models/base.py:24) has no n_units, and the
        // Orchestrator substitutes its product into that form (models/hemie.py:433-436); the
        // EPC wrapper it is passed to requires n_units of 1 or more
        // (epc_wrapper models/space_heat_system.py:142-146), so the run stops. The builder
        // checks the emitter row.
        out.push(Refusal {
            choice: choice("WetEmitter", Some("subcategory"), Some(json!("fancoil")), None, UNSUPPORTED,
                "This HEM:EPC version cannot run a fan coil on an existing building: its existing-building input has no number of units, which HEM:EPC needs.", "epc-existing-fancoil"),
            model: None,
            kind: None,
            fix: REMOVE.into(),
        });
        // method-note: epc-existing-hybrid-heat-pump
        // hem_epc_orchestrator models/shared_substitution.py:1157-1165 (`_substitute_boiler`)
        // always passes cost_schedule_hybrid (None) into an existing building's
        // `HeatPumpBoiler` (hemie models/heat_source_wet.py, extra="forbid"), so a heat pump
        // with a boiler stops the run (DESNZ question E124).
        out.push(Refusal {
            choice: choice(
                "HeatSourceWet",
                Some("boiler"),
                None,
                None,
                UNSUPPORTED,
                "This HEM:EPC version cannot run a hybrid heat pump on an existing building.",
                "epc-existing-hybrid-heat-pump",
            ),
            model: Some(&["HeatSourceWet", "*"]),
            kind: None,
            fix: "Remove the boiler from the heat pump to run the model.".into(),
        });
    } else {
        // hem_epc_orchestrator models/epc.py:1507-1512: `WindowTreatmentProduct._substitute_product`
        // raises NotImplementedError, so a window treatment cannot run even with a product
        // (models/input.py:99 takes only a product). Beside the empty `WindowShuttersBlinds` table
        // (the probe below).
        out.push(Refusal {
            choice: choice("BuildingElementTransparent", Some("treatment"), None, None, UNSUPPORTED,
                "This HEM:EPC version cannot run a curtain or blind: it has no window treatment product, and HEM:EPC cannot take one yet.", "epc-curtains-blinds"),
            model: Some(&["Zone", "*", "BuildingElement", "*"]),
            kind: Some("BuildingElementTransparent"),
            fix: REMOVE.into(),
        });
    }
    out
}

/// A room heater product's flue type.
fn flue_type(product: &crate::epc_products::Product) -> &str {
    product.fields.get("flue_type").map_or("", String::as_str)
}

/// Every refusal for the form, over the pinned product data.
fn refusals(existing: bool, db: &ProductDatabase) -> Vec<Refusal> {
    let mut out = fixed(existing);
    // shared_substitution.py:1014 copies powerHeatingCirculationPump as it is (null for an
    // air-to-air product, hem_db_client product_tables/heat_pump_air_source.py:170-182); Core
    // requires a number (hem_core input_output/input.py:7135-7138).
    let mut refused_ids = std::collections::BTreeSet::new();
    for product in db.products.values().filter(|p| {
        p.fields
            .get("powerHeatingCirculationPump")
            .is_some_and(|v| v.is_empty() || v == "NULL")
    }) {
        refused_ids.insert(product.id);
        out.push(Refusal {
            choice: choice("HeatSourceWet", Some("product_id"), Some(json!(product.id)), None, UNSUPPORTED,
                "This HEM:EPC version cannot run this product: it is an air-to-air heat pump that gives no heating circulation pump power.", HEATING_NOTE),
            model: Some(&["HeatSourceWet", "*"]),
            kind: None,
            fix: REMOVE.into(),
        });
    }
    // method-note: epc-room-heater-flue
    // hem_epc_orchestrator models/epc.py:664-693
    // (`SpaceHeatSystemCombustionRoomHeaterProduct._substitute_product`): an open-flue or
    // chimney product needs the system's flue duct and fuel flow factor, and the HEM Database
    // has no flue duct (DESNZ question E70); a shared open flue is copied into Core's
    // `FlueConfig`, whose flue types do not include it, so it always stops (question E120).
    let room_heaters: Vec<&crate::epc_products::Product> = db
        .products
        .values()
        .filter(|p| p.table == "RoomHeater")
        .collect();
    let fuel = |p: &crate::epc_products::Product| p.fields.get("fuel").cloned().unwrap_or_default();
    for product in &room_heaters {
        let (reason, unless): (&str, &[&str]) = match flue_type(product) {
            "open_flue_shared" => ("This HEM:EPC version cannot run a room heater with a shared open flue.", &[]),
            "open_flue" | "chimney" => ("This HEM:EPC version cannot run a room heater with an open flue or a chimney: it needs a flue duct, and the HEM Database has none.", &["FlueConfig/PassiveDuct", "FlueConfig/fuel_flow_factor"]),
            _ => continue,
        };
        // The fix follows the data: a room-sealed or flueless product of the same fuel, if
        // there is one.
        let runs = room_heaters.iter().any(|other| {
            fuel(other) == fuel(product) && matches!(flue_type(other), "room_sealed" | "flueless")
        });
        let fix = if runs {
            "Pick a room-sealed or flueless product, or remove the room heater.".to_string()
        } else {
            format!(
                "No {} room heater can run in HEM:EPC yet. Remove the room heater.",
                crate::metadata_labels::value_words(&fuel(product))
            )
        };
        let mut refused = choice(
            "SpaceHeatSystem",
            Some("product_id"),
            Some(json!(product.id)),
            None,
            UNSUPPORTED,
            reason,
            "epc-room-heater-flue",
        );
        refused.unless = unless.iter().map(|f| f.to_string()).collect();
        out.push(Refusal {
            choice: refused,
            model: Some(&["SpaceHeatSystem", "*"]),
            kind: None,
            fix,
        });
    }
    // The same function refuses a flue duct or fuel flow factor on a room-sealed product
    // (hem_epc_orchestrator models/epc.py:677-687): its flue gives no ventilation.
    let room_sealed: Vec<Value> = room_heaters
        .iter()
        .filter(|p| flue_type(p) == "room_sealed")
        .map(|p| json!(p.id))
        .collect();
    for (field, words) in [
        ("FlueConfig/PassiveDuct", "flue duct"),
        ("FlueConfig/fuel_flow_factor", "fuel flow factor"),
    ] {
        if room_sealed.is_empty() {
            break;
        }
        out.push(Refusal {
            choice: choice(
                "SpaceHeatSystem",
                Some(field),
                None,
                Some(("product_id", room_sealed.clone())),
                UNSUPPORTED,
                &format!("A room-sealed room heater takes no {words}, and HEM:EPC stops on one."),
                "epc-room-heater-flue",
            ),
            model: Some(&["SpaceHeatSystem", "*"]),
            kind: None,
            fix: format!("Remove its {words}."),
        });
    }
    for probe in probes() {
        if probe.new_build_only && existing {
            continue;
        }
        // An explicit refusal of the same choice stands (a window treatment).
        if out.iter().any(|r| {
            r.choice.on == probe.on
                && r.choice.field.as_deref() == Some(probe.field)
                && r.choice.value == probe.value
        }) {
            continue;
        }
        let system: Map<String, Value> = probe
            .system
            .iter()
            .map(|(k, v)| (k.to_string(), json!(v)))
            .collect();
        let Some(rule) = rule(probe.slot, probe.kind, "", &system, &Value::Null) else {
            continue;
        };
        let candidates = rule.candidates(db);
        let (code, model, reason) = if candidates.is_empty() {
            // A filtered rule's empty set is the model's filter, not the database's gap.
            if rule.has_filter() {
                continue;
            }
            // `resolve_products` reports the slot (`E_PRODUCT_REQUIRED`).
            (
                "E_PRODUCT_REQUIRED",
                None,
                probe.reason.unwrap_or(NO_PRODUCT_REASON),
            )
        } else if candidates.iter().all(|p| refused_ids.contains(&p.id)) {
            let Some(reason) = probe.reason else {
                continue;
            };
            (UNSUPPORTED, probe.model, reason)
        } else {
            continue;
        };
        out.push(Refusal {
            choice: choice(
                probe.on,
                Some(probe.field),
                probe.value,
                probe.when,
                code,
                reason,
                probe.note,
            ),
            model,
            kind: None,
            fix: REMOVE.into(),
        });
    }
    out
}

/// The choices that need no product data: for a check outside the model (`hemie.rs`, the
/// builder), and for the editor, which reads them first on a target that takes products so that
/// placing an element waits only for them (every refusal of an element type is one).
pub fn fixed_choices(existing: bool) -> Vec<UnsupportedChoice> {
    fixed(existing).into_iter().map(|r| r.choice).collect()
}

/// Every choice HEM:EPC cannot run for a new build or an existing building, for the editor.
pub fn choices(existing: bool, db: &ProductDatabase) -> Vec<UnsupportedChoice> {
    refusals(existing, db)
        .into_iter()
        .map(|r| r.choice)
        .collect()
}

/// The choices a target that takes no products (HEM:FHS, Core) cannot run: a choice the editor has
/// no input for yet. None today. The editor reads them when such a target loads, as it reads
/// [`target_choices`].
pub fn direct_choices() -> Vec<UnsupportedChoice> {
    Vec::new()
}

/// The choices a target cannot run, from its pinned product data alone (`existing`: the
/// existing-building form). The editor asks for them when the target loads, so they never wait
/// on a conversion.
pub fn target_choices(
    product_data: &crate::epc_products::ProductData,
    existing: bool,
) -> Result<Vec<UnsupportedChoice>, String> {
    Ok(choices(existing, &ProductDatabase::parse(product_data)?))
}

/// Whether `object` states a value at `field` (`/`-separated).
pub(crate) fn states(object: &Value, field: &str) -> bool {
    let mut found = Vec::new();
    at(object, &segments(field), Vec::new(), &mut found);
    found.iter().any(|(_, v)| !v.is_null())
}

/// Whether `object` states every field that lifts the choice's refusal (`unless`).
pub(crate) fn lifted(choice: &UnsupportedChoice, object: &Value) -> bool {
    !choice.unless.is_empty() && choice.unless.iter().all(|field| states(object, field))
}

/// A field choice that holds only for some products (`when` on `product_id`): the field.
fn product_condition_field(choice: &UnsupportedChoice) -> Option<&str> {
    choice
        .when
        .as_ref()
        .filter(|when| when.field == "product_id")
        .and(choice.field.as_deref())
}

/// The fields of `object` that change which products `choices` refuse for it: those that lift a
/// refusal, and those a product's refusal holds on (a room-sealed heater's flue duct). The
/// picker lists products apart for each set.
pub(crate) fn product_fields_stated<'a>(
    choices: &'a [UnsupportedChoice],
    object: &Value,
) -> std::collections::BTreeSet<&'a str> {
    choices
        .iter()
        .flat_map(|c| {
            c.unless
                .iter()
                .map(String::as_str)
                .chain(product_condition_field(c))
        })
        .filter(|field| states(object, field))
        .collect()
}

/// The reason a product cannot run for `object`, where it is refused: for the product itself,
/// or for a field `object` states that the product cannot take.
pub(crate) fn refused_product(
    choices: &[UnsupportedChoice],
    id: u64,
    object: &Value,
) -> Option<String> {
    let id = json!(id);
    choices
        .iter()
        .find(|c| {
            (c.field.as_deref() == Some("product_id")
                && c.value.as_ref() == Some(&id)
                && !lifted(c, object))
                || product_condition_field(c).is_some_and(|field| {
                    c.when.as_ref().is_some_and(|w| w.values.contains(&id)) && states(object, field)
                })
        })
        .map(|c| c.reason.clone())
}

/// The refusal of a choice the converter checks outside the model (`hemie.rs`).
pub(crate) fn refused<'a>(
    choices: &'a [UnsupportedChoice],
    on: &str,
    field: &str,
    value: &Value,
) -> Option<&'a UnsupportedChoice> {
    choices.iter().find(|c| {
        c.on == on
            && c.field.as_deref() == Some(field)
            && c.value.as_ref().is_none_or(|v| v == value)
    })
}

/// The values at `path` below `object` (`*` for any key), with their keys.
fn at<'a>(
    object: &'a Value,
    path: &[&str],
    keys: Vec<String>,
    out: &mut Vec<(Vec<String>, &'a Value)>,
) {
    let Some((head, rest)) = path.split_first() else {
        out.push((keys, object));
        return;
    };
    let children: Vec<(String, &Value)> = match (object, *head) {
        (Value::Object(map), "*") => map.iter().map(|(k, v)| (k.clone(), v)).collect(),
        (Value::Object(map), key) => map
            .get(key)
            .map(|v| vec![(key.to_string(), v)])
            .unwrap_or_default(),
        (Value::Array(items), "*") => items
            .iter()
            .enumerate()
            .map(|(i, v)| (i.to_string(), v))
            .collect(),
        _ => Vec::new(),
    };
    for (key, child) in children {
        let mut next = keys.clone();
        next.push(key);
        at(child, rest, next, out);
    }
}

fn segments(path: &str) -> Vec<&str> {
    path.split('/').collect()
}

/// The converted model's refused choices, each an error on its object (one per object and
/// reason).
pub(crate) fn check(model: &Value, db: &ProductDatabase, errors: &mut Vec<ValidationError>) {
    let existing = model["IsExistingBuilding"] == true;
    let mut seen = std::collections::BTreeSet::new();
    // An object refused for another choice (an air-to-air heat pump's sink) is not refused
    // again for the product that choice gives it.
    let mut refused_objects = std::collections::BTreeSet::new();
    let mut all = refusals(existing, db);
    all.sort_by_key(|r| r.choice.field.as_deref() == Some("product_id"));
    for refusal in all {
        let Some(pattern) = refusal.model else {
            continue;
        };
        let choice = &refusal.choice;
        let mut objects = Vec::new();
        at(model, pattern, Vec::new(), &mut objects);
        for (keys, object) in objects {
            if refusal.kind.is_some_and(|kind| object["type"] != kind) {
                continue;
            }
            // A stated flue duct lifts the room heater refusal (a CSV row can state one).
            if lifted(choice, object) {
                continue;
            }
            if let Some(when) = &choice.when {
                let mut found = Vec::new();
                at(object, &segments(&when.field), Vec::new(), &mut found);
                if !found.iter().any(|(_, v)| when.values.contains(v)) {
                    continue;
                }
            }
            let held: Vec<Vec<String>> = match &choice.field {
                None => vec![Vec::new()],
                Some(field) => {
                    let mut found = Vec::new();
                    at(object, &segments(field), Vec::new(), &mut found);
                    found
                        .into_iter()
                        .filter(|(_, v)| {
                            !v.is_null()
                                && *v != &json!([])
                                && choice.value.as_ref().is_none_or(|want| *v == want)
                        })
                        .map(|(k, _)| k)
                        .collect()
                }
            };
            let object_path = json_pointer(&keys.iter().map(String::as_str).collect::<Vec<_>>());
            if choice.field.as_deref() == Some("product_id")
                && refused_objects.contains(&object_path)
            {
                continue;
            }
            for field_keys in held {
                refused_objects.insert(object_path.clone());
                let mut path: Vec<&str> = keys.iter().map(String::as_str).collect();
                // A type or product names the object itself; a field below it is its field.
                if !matches!(choice.field.as_deref(), Some("type" | "product_id")) {
                    path.extend(field_keys.iter().map(String::as_str));
                    // The heater's own object, not its type field.
                    if path.last() == Some(&"type") {
                        path.pop();
                    }
                }
                let path = json_pointer(&path);
                if !seen.insert((path.clone(), choice.reason.clone())) {
                    continue;
                }
                let name = keys.last().cloned().unwrap_or_default();
                let message = format!("'{name}': {} {}", choice.reason, refusal.fix)
                    .trim_end()
                    .to_string();
                errors.push(ValidationError {
                    row_path: None,
                    code: choice.code.clone().unwrap_or_default(),
                    path,
                    message,
                    schema_path: None,
                    keyword: None,
                    setting: None,
                    alternatives: Vec::new(),
                    fix: None,
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> ProductDatabase {
        ProductDatabase::parse(&crate::epc_products::tests::pinned()).unwrap()
    }

    fn refusals_of(model: Value) -> Vec<ValidationError> {
        let mut errors = Vec::new();
        check(&model, &db(), &mut errors);
        errors
    }

    fn stove(product: u64, flue: Option<Value>) -> Value {
        let mut stove = json!({"type": "CombustionRoomHeater", "product_id": product, "EnergySupply": "mains gas"});
        if let Some(flue) = flue {
            stove["FlueConfig"] = flue;
        }
        stove
    }

    /// An open-flue or chimney room heater needs a flue duct the HEM Database does not have, and
    /// a shared open flue always stops the engine: each is refused at its product, where the
    /// assessor picks it, on either form. Room-sealed and flueless products run.
    #[test]
    fn room_heaters_the_engine_stops_on_are_refused_at_their_product() {
        let db = db();
        for existing in [false, true] {
            let list = choices(existing, &db);
            for (id, words) in [
                (820601, "an open flue or a chimney"),
                (820612, "an open flue or a chimney"),
                (820631, "an open flue or a chimney"),
                (820602, "a shared open flue"),
                (820633, "a shared open flue"),
                (820635, "a shared open flue"),
            ] {
                let reason = refused_product(&list, id, &Value::Null).unwrap_or_default();
                assert!(reason.contains(words), "{id}: {reason}");
            }
            for id in [820609, 820613, 820625, 820649, 820653] {
                assert_eq!(refused_product(&list, id, &Value::Null), None, "{id}");
            }
        }
        // 18 open-flue or chimney products and 14 on a shared open flue.
        let refused = choices(true, &db)
            .into_iter()
            .filter(|c| {
                c.method_note == "epc-room-heater-flue" && c.field.as_deref() == Some("product_id")
            })
            .count();
        assert_eq!(refused, 32);
        for existing in [false, true] {
            let errors = refusals_of(json!({
                "IsExistingBuilding": existing,
                "SpaceHeatSystem": {"open": stove(820601, None), "shared": stove(820602, None), "sealed": stove(820609, None)}
            }));
            let paths: Vec<(&str, &str)> = errors
                .iter()
                .map(|e| (e.code.as_str(), e.path.as_str()))
                .collect();
            assert_eq!(
                paths,
                [
                    (UNSUPPORTED, "/SpaceHeatSystem/open"),
                    (UNSUPPORTED, "/SpaceHeatSystem/shared")
                ]
            );
            assert!(errors[0].message.starts_with("'open': This HEM:EPC version cannot run a room heater with an open flue or a chimney: it needs a flue duct"));
            assert!(errors[1]
                .message
                .ends_with("Pick a room-sealed or flueless product, or remove the room heater."));
        }
        // The fix follows the fuel: a gas fire can be room-sealed; no coal, oil or pellet
        // room heater can run.
        let fixes = refusals_of(json!({
            "SpaceHeatSystem": {"gas": stove(820601, None), "coal": stove(820631, None), "oil": stove(820621, None), "pellets": stove(820635, None), "lpg": stove(820642, None)}
        }));
        let fix = |name: &str| {
            fixes
                .iter()
                .find(|e| e.path == format!("/SpaceHeatSystem/{name}"))
                .map(|e| e.message.rsplit(". ").next().unwrap().to_string())
                .unwrap()
        };
        assert!(fix("gas")
            .ends_with("Pick a room-sealed or flueless product, or remove the room heater."));
        assert!(fix("lpg")
            .ends_with("Pick a room-sealed or flueless product, or remove the room heater."));
        let coal = fixes
            .iter()
            .find(|e| e.path == "/SpaceHeatSystem/coal")
            .unwrap();
        assert!(
            coal.message.ends_with(
                "No house coal room heater can run in HEM:EPC yet. Remove the room heater."
            ),
            "{}",
            coal.message
        );
        assert!(fixes.iter().any(|e| e.message.ends_with(
            "No heating oil room heater can run in HEM:EPC yet. Remove the room heater."
        )));
        assert!(fixes.iter().any(|e| e.message.ends_with(
            "No wood pellets room heater can run in HEM:EPC yet. Remove the room heater."
        )));
        // A stated flue duct (a CSV row) runs an open flue, never a shared one, and the
        // picker lists the product as it runs.
        let flue = json!({"PassiveDuct": "chimney", "fuel_flow_factor": 0.5});
        let list = choices(false, &db);
        let with_flue = stove(820601, Some(flue.clone()));
        assert_eq!(refused_product(&list, 820601, &with_flue), None);
        assert!(refused_product(&list, 820602, &with_flue).is_some());
        // With a flue duct, a room-sealed product is listed refused; without one it is not.
        assert!(refused_product(&list, 820609, &with_flue)
            .unwrap()
            .contains("room-sealed"));
        assert_eq!(refused_product(&list, 820609, &stove(820609, None)), None);
        assert_eq!(
            product_fields_stated(&list, &with_flue)
                .into_iter()
                .collect::<Vec<_>>(),
            ["FlueConfig/PassiveDuct", "FlueConfig/fuel_flow_factor"]
        );
        assert!(product_fields_stated(&list, &stove(820609, None)).is_empty());
        let errors = refusals_of(json!({
            "SpaceHeatSystem": {"open": stove(820601, Some(flue.clone())), "shared": stove(820602, Some(flue))}
        }));
        let paths: Vec<&str> = errors.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(paths, ["/SpaceHeatSystem/shared"]);
        // A room-sealed product stops on a stated flue duct: refused at its flue.
        let errors = refusals_of(json!({
            "SpaceHeatSystem": {"sealed": stove(820609, Some(json!({"PassiveDuct": "chimney", "fuel_flow_factor": 0.5}))), "flueless": stove(820613, Some(json!({"PassiveDuct": "chimney"})))}
        }));
        let found: Vec<(&str, &str)> = errors
            .iter()
            .map(|e| (e.path.as_str(), e.message.as_str()))
            .collect();
        assert_eq!(
            found,
            [
                ("/SpaceHeatSystem/sealed/FlueConfig/PassiveDuct", "'sealed': A room-sealed room heater takes no flue duct, and HEM:EPC stops on one. Remove its flue duct."),
                ("/SpaceHeatSystem/sealed/FlueConfig/fuel_flow_factor", "'sealed': A room-sealed room heater takes no fuel flow factor, and HEM:EPC stops on one. Remove its fuel flow factor.")
            ]
        );
        // An empty flue config, or null values, hold nothing.
        assert!(refusals_of(json!({"SpaceHeatSystem": {"sealed": stove(820609, Some(json!({"PassiveDuct": null})))}})).is_empty());
        let half = json!({"PassiveDuct": "chimney"});
        assert_eq!(
            refusals_of(json!({"SpaceHeatSystem": {"open": stove(820601, Some(half))}})).len(),
            1
        );
    }

    /// An existing building's hybrid heat pump stops the engine at its boiler: refused at the
    /// boiler. A new build's runs.
    #[test]
    fn an_existing_buildings_hybrid_heat_pump_is_refused_at_its_boiler() {
        let hybrid = |existing: bool| {
            json!({
                "IsExistingBuilding": existing,
                "HeatSourceWet": {"hp": {"type": "HeatPump", "source_type": "OutsideAir", "product_id": 693014,
                    "boiler": {"boiler_type": "condensing", "EnergySupply": "mains gas"}}}
            })
        };
        let errors = refusals_of(hybrid(true));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].path, "/HeatSourceWet/hp/boiler");
        assert_eq!(errors[0].message, "'hp': This HEM:EPC version cannot run a hybrid heat pump on an existing building. Remove the boiler from the heat pump to run the model.");
        assert!(refusals_of(hybrid(false)).is_empty());
        let mut plain = hybrid(true);
        plain["HeatSourceWet"]["hp"]["boiler"] = Value::Null;
        assert!(refusals_of(plain).is_empty());
        // The editor reads the field's refusal, with no value, on the existing form only.
        let db = db();
        assert!(refused(&choices(true, &db), "HeatSourceWet", "boiler", &json!({})).is_some());
        assert!(refused(&choices(false, &db), "HeatSourceWet", "boiler", &json!({})).is_none());
    }
}

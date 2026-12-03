// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Field coverage against DESNZ's HEM:EPC demo inputs (`fixtures/desnz_demo_inputs/`, see its
//! PROVENANCE.md). Every field a demo sets is written by the converter for the same form (a new
//! build in the Orchestrator's full form, an existing building in the HEMIE form), or `NOT_WRITTEN`
//! names why not. A new DESNZ demo field, or a converter change that stops writing one, fails here.
//!
//! Fields are compared as key paths: an array index is `[]`, and a key the user names (a zone, an
//! element, a system, a construction, an energy supply) is `<type>` when its object states a
//! type (or construction type, or fuel), else `*`. A field counts as written when any full-input
//! model writes it, whether from the assessor's input or a fixed value the converter sets.
//!
//! `cargo test --test desnz_demo_fields -- --nocapture` also prints the fields the converter
//! writes that no demo sets (for information only).

use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformRequest, VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");
const DEMOS: &str = "tests/fixtures/desnz_demo_inputs";

/// Which form a model's sections take.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
enum Form {
    /// A new build: the Orchestrator's full form.
    NewBuild,
    /// An existing building: the HEMIE form.
    Existing,
}

/// Why the converter does not write a field a DESNZ demo sets.
#[derive(Debug)]
enum Class {
    /// The converter writes the same fact under another path.
    Elsewhere,
    /// Optional, and the default HEMIE or the Orchestrator applies is right for Vulcan.
    Default,
    /// A real gap: an assessor cannot give this input in Vulcan today. Names the DESNZ question
    /// (E-number) or the gap.
    Gap(&'static str),
}

use Class::{Default, Elsewhere, Gap};
use Form::{Existing, NewBuild};

/// (form, DESNZ field, class, reason) for each DESNZ demo field the converter does not write. A
/// row covers the fields under its field too.
const NOT_WRITTEN: &[(Form, &str, Class, &str)] = &[
    // New build: the Orchestrator's full form.
    (NewBuild, "/EnergySupply/<electricity>/ElectricBattery/threshold_charges_import", Default, "No assessor input asks for monthly charge thresholds; the Orchestrator copies them to HEM when given and leaves them out when not."),
    (NewBuild, "/EnergySupply/<electricity>/ElectricBattery/threshold_prices_import", Default, "No assessor input asks for monthly price thresholds; the Orchestrator copies them to HEM when given and leaves them out when not."),
    (NewBuild, "/HotWaterDemand/Shower/<MixerShower>/HotWaterSource", Default, "A HEM:EPC dwelling has one hot water source ('hw cylinder'), which a shower with none takes."),
    (NewBuild, "/SpaceHeatSystem/<WetDistribution>/ecodesign_controller/product_id", Elsewhere, "Vulcan writes the controller's ecodesign_control_class and its weather compensation curve, which the schema takes in place of a controller product."),
    (NewBuild, "/Zone/*/BuildingElement/<BuildingElementAdjacentConditionedSpace>/adjacent_zone", Default, "A HEM:EPC model has one zone: a partition with no adjacent zone is inside that zone."),
    (NewBuild, "/Zone/*/BuildingElement/<BuildingElementOpaque>/thermal_resistance_construction", Elsewhere, "Vulcan writes the element's u_value, which HEM takes in place of the construction resistance."),
    (NewBuild, "/Zone/*/BuildingElement/<BuildingElementTransparent>/thermal_resistance_construction", Elsewhere, "Vulcan writes the window's u_value, which HEM takes in place of the construction resistance."),
    // Existing building: the HEMIE form.
    (Existing, "/EnergySupply/<electricity>/model_type", Default, "Vulcan sends each supply in its full form, which the schema also takes for an existing building; the HEMIE form adds no assessor input."),
    (Existing, "/EnergySupply/<mains_gas>/model_type", Default, "Vulcan sends each supply in its full form, which the schema also takes for an existing building; the HEMIE form adds no assessor input."),
    (Existing, "/SpaceHeatSystem/<WetDistribution>/ecodesign_controller/product_id", Elsewhere, "Vulcan writes the controller's ecodesign_control_class and its weather compensation curve, which the schema takes in place of a controller product."),
    (Existing, "/Zone/building_parts/*/base_height", Default, "A part at the dwelling's base takes the dwelling's base height, as the demos' 0 does; Vulcan writes it for a part that starts higher (hemie.rs, building part bases)."),
    (Existing, "/Zone/building_parts/*/glazing_construction", Elsewhere, "Vulcan writes each window's own construction (windows[].construction) in place of the part's default."),
    (Existing, "/Zone/building_parts/*/walls/[]/passive_vents/[]/position", Gap("passive vent position"), "Vulcan sends a passive vent's area only (hemie.rs passive_vents), so it takes the default, middle; a vent at the top or bottom of a wall cannot be stated."),
];

/// Parents whose keys the user names: the key becomes the child's type, or `*`.
const NAMED: &[&str] = &[
    "BuildingElement",
    "Bath",
    "building_parts",
    "constructions",
    "EnergySupply",
    "HeatSource",
    "HeatSourceWet",
    "HotWaterSource",
    "MechanicalVentilation",
    "mechanical_vents",
    "mechanical_ventilation_system",
    "OnSiteGeneration",
    "Other",
    "Shower",
    "SpaceCoolSystem",
    "SpaceHeatSystem",
    "ThermalBridging",
    "Vents",
    "WWHRS",
    "Zone",
];

fn key_paths(value: &Value, path: &str, out: &mut BTreeSet<String>) {
    if !path.is_empty() {
        out.insert(path.to_string());
    }
    match value {
        Value::Object(map) => {
            let parent = path.rsplit('/').next().unwrap_or_default();
            // The HEMIE Zone is one object, and a heating circuit's HeatSource names its source.
            let named = NAMED.contains(&parent)
                && !(parent == "Zone" && map.contains_key("model_type"))
                && !(parent == "HeatSource" && map.contains_key("name"));
            for (key, child) in map {
                let kind = ["type", "construction_type", "fuel"]
                    .iter()
                    .find_map(|k| child.get(*k));
                let key = match (named, kind) {
                    (false, _) => key.clone(),
                    (true, Some(Value::String(kind))) => format!("<{kind}>"),
                    (true, _) => "*".to_string(),
                };
                key_paths(child, &format!("{path}/{key}"), out);
            }
        }
        // An item that is an object or a list has fields of its own.
        Value::Array(items) => {
            for item in items.iter().filter(|i| i.is_object() || i.is_array()) {
                key_paths(item, &format!("{path}/[]"), out);
            }
        }
        _ => {}
    }
}

fn paths_of(model: &Value) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    key_paths(model, "", &mut out);
    out
}

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap_or_else(|e| panic!("{path}: {e}"))
}

/// Each DESNZ demo field by form, with the demos that set it.
fn demo_fields() -> BTreeMap<(Form, String), Vec<String>> {
    let mut fields: BTreeMap<(Form, String), Vec<String>> = BTreeMap::new();
    for (folder, form) in [
        ("orchestrator/epc", Form::NewBuild),
        ("orchestrator/hemie", Form::Existing),
    ] {
        for name in files(&format!("{DEMOS}/{folder}")) {
            let demo: Value = serde_json::from_str(&read(&format!("{DEMOS}/{folder}/{name}")))
                .unwrap_or_else(|e| panic!("{folder}/{name}: {e}"));
            assert_eq!(
                demo["IsExistingBuilding"].as_bool(),
                Some(form == Form::Existing),
                "{folder}/{name} is in the wrong folder"
            );
            for path in paths_of(&demo) {
                fields
                    .entry((form, path))
                    .or_default()
                    .push(format!("{folder}/{name}"));
            }
        }
    }
    fields
}

/// Vulcan's full-input models, by form: test dwellings that state every HEM:EPC input, chosen so
/// that together they write the most DESNZ demo fields. Each must convert with no error. To cover a
/// field the converter can write, state it in one of them. The release gate also runs each
/// through DESNZ's Orchestrator.
const FIXTURES: [(&str, Form); 2] = [
    ("tests/fixtures/epc_full_input/new_build", Form::NewBuild),
    ("tests/fixtures/epc_full_input/existing", Form::Existing),
];

/// The file names in `dir` (under the crate), sorted.
fn files(dir: &str) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(format!("{DIR}/{dir}"))
        .unwrap_or_else(|e| panic!("{dir}: {e}"))
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert!(!names.is_empty(), "{dir} is empty");
    names
}

/// The fields the converter writes for each form: the model with its hidden dwelling inputs,
/// which the app sends beside it where the model states none, as the app runs it.
fn converted_fields() -> BTreeMap<Form, BTreeSet<String>> {
    let product_data: BTreeMap<String, String> =
        std::fs::read_dir(format!("{DIR}/../../data/hem_database/1.0.0a10"))
            .unwrap()
            .map(|entry| {
                let path = entry.unwrap().path();
                let name = path.file_name().unwrap().to_string_lossy().into_owned();
                (name, std::fs::read_to_string(&path).unwrap())
            })
            .collect();
    let mut fields: BTreeMap<Form, BTreeSet<String>> = BTreeMap::new();
    for (dir, form) in FIXTURES {
        for name in files(dir) {
            let output = transform_geometry_csv(TransformRequest {
                csv: read(&format!("{dir}/{name}")),
                schema_json: read("../../data/schemas/hem_epc_orchestrator_input.schema.json"),
                defaults_json: read("../../data/defaults/defaults_template_epc.json"),
                profile: ModelProfile::Epc,
                conversion_profile: ConversionProfile::EpcFullInputV1,
                version_metadata: VersionMetadata {
                    hem_core_version: "2.0.0a4".into(),
                    wrapper_version: Some("0.13.2".into()),
                },
                product_data: product_data.clone(),
            })
            .unwrap_or_else(|e| panic!("{name}: {e:?}"));
            assert!(
                output.validation.is_valid,
                "{name}: {:#?}",
                output.validation.errors
            );
            let model = output.job_input();
            assert_eq!(
                model["IsExistingBuilding"].as_bool(),
                Some(form == Form::Existing),
                "{dir}/{name} is in the wrong folder"
            );
            fields.entry(form).or_default().extend(paths_of(&model));
        }
    }
    fields
}

#[test]
fn every_desnz_demo_field_is_written_or_named() {
    let demos = demo_fields();
    let written = converted_fields();
    let named = |form: Form, path: &str| {
        NOT_WRITTEN.iter().any(|(f, row, _, _)| {
            *f == form
                && path
                    .strip_prefix(row)
                    .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        })
    };
    let rows: BTreeSet<(Form, &str)> = NOT_WRITTEN.iter().map(|(f, p, _, _)| (*f, *p)).collect();
    assert_eq!(rows.len(), NOT_WRITTEN.len(), "a field is named twice");

    let missing: Vec<String> = demos
        .iter()
        .filter(|((form, path), _)| !written[form].contains(path) && !named(*form, path))
        .map(|((form, path), files)| format!("{form:?} {path} (set by {})", files.join(", ")))
        .collect();
    assert!(
        missing.is_empty(),
        "DESNZ demo fields the converter does not write: write them, or name each in NOT_WRITTEN \
         with its class and reason:\n{}",
        missing.join("\n")
    );

    // A row stays only while a demo sets its field and the converter does not write it.
    let stale: Vec<String> = NOT_WRITTEN
        .iter()
        .filter(|(form, path, _, _)| {
            written[form].contains(*path) || !demos.contains_key(&(*form, path.to_string()))
        })
        .map(|(form, path, _, _)| format!("{form:?} {path}"))
        .collect();
    assert!(
        stale.is_empty(),
        "NOT_WRITTEN rows the converter now writes, or no demo sets: remove them:\n{}",
        stale.join("\n")
    );
    for (form, path, class, reason) in NOT_WRITTEN {
        assert!(!reason.is_empty(), "{form:?} {path} needs a reason");
        if let Class::Gap(id) = class {
            assert!(!id.is_empty(), "{form:?} {path} names no question or gap");
        }
    }

    // For information: what the converter writes that no demo sets.
    for (form, paths) in &written {
        let only_vulcan: Vec<&String> = paths
            .iter()
            .filter(|path| !demos.contains_key(&(*form, path.to_string())))
            .collect();
        println!(
            "{form:?}: {} fields the converter writes that no DESNZ demo sets",
            only_vulcan.len()
        );
        for path in only_vulcan {
            println!("  {path}");
        }
    }
}

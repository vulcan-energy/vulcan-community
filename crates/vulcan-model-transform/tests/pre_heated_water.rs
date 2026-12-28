// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! HEM:FHS takes one cylinder and one pre-heated water source, and Vulcan refuses a pre-heated
//! water source that feeds no cylinder: so the model's only pre-heated water source feeds the
//! cylinder, unless the cylinder names another source. The editor shows this on the cylinder's
//! Water from readout, with its source (`cylinderWaterFrom`); these tests pin the rule it
//! shows.

use serde_json::{json, Value};
use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformOutput, TransformRequest,
    VersionMetadata,
};

const FHS_SCHEMA: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../data/schemas/input_fhs.schema.json"
));
const DEFAULTS: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../data/defaults/defaults_template.json"
));

const CYLINDER: &str = "/HotWaterSource/hw cylinder/ColdWaterSource";
const PRE_HEATED: &str = "preheated tank";

fn csv_cell(value: &Value) -> String {
    format!("\"{}\"", value.to_string().replace('"', "\"\""))
}

fn tank() -> Value {
    json!({"type": "StorageTank", "volume": 150, "daily_losses": 1.5, "init_temp": 55,
        "HeatSource": {"immersion": {"type": "ImmersionHeater", "power": 3,
            "EnergySupply": "mains elec", "heater_position": 0.1, "thermostat_position": 0.33}}})
}

/// The cylinder's own `ColdWaterSource` (`None` states none) beside one pre-heated water source,
/// as the editor writes both rows.
fn csv(cold_water: Option<&str>) -> String {
    let mut cylinder = tank();
    if let Some(source) = cold_water {
        cylinder["ColdWaterSource"] = json!(source);
    }
    let cylinder =
        json!({"HotWaterSource": {"hw cylinder": cylinder}, "_system_source": "presets"});
    let pre_heated =
        json!({"PreHeatedWaterSource": {PRE_HEATED: tank()}, "_system_source": "custom"});
    format!(
        "Metadata,,\nColdWaterSource,mains water\n\n\
         Zone\nName,Type,volume,floor_area\nLiving,Zone,100,40\n\n\
         Systems\nName,Zone,Type,subcategory,system_preset,coords,extra_json\n\
         Tank,Living,System,HotWaterSource,immersion_cylinder,,{}\n\
         Pre-heated water,Living,System,PreHeatedWaterSource,,,{}\n",
        csv_cell(&cylinder),
        csv_cell(&pre_heated)
    )
}

fn convert_all(csv: &str) -> Vec<(String, TransformOutput)> {
    // Core takes no wrapper field shapes, so it never feeds a cylinder from a pre-heated source.
    [
        (ConversionProfile::CurrentRustFhs, "1.0.0a7"),
        (ConversionProfile::PythonFhsA9, "1.0.0a9"),
    ]
    .into_iter()
    .map(|(conversion_profile, version)| {
        let profile = ModelProfile::Fhs;
        let output = transform_geometry_csv(TransformRequest {
            csv: csv.into(),
            schema_json: FHS_SCHEMA.into(),
            defaults_json: DEFAULTS.into(),
            profile,
            conversion_profile,
            product_data: Default::default(),
            version_metadata: VersionMetadata {
                hem_core_version: version.into(),
                wrapper_version: Some(version.into()),
            },
        })
        .expect("conversion returns a model");
        (format!("{conversion_profile:?}"), output)
    })
    .collect()
}

fn unused(output: &TransformOutput) -> Vec<(String, String)> {
    output
        .validation
        .errors
        .iter()
        .filter(|e| e.code == "E_PRE_HEATED_WATER_UNUSED")
        .map(|e| (e.path.clone(), e.message.clone()))
        .collect()
}

#[test]
fn a_cylinder_that_states_no_cold_water_takes_the_only_pre_heated_water_source() {
    for (label, output) in convert_all(&csv(None)) {
        assert_eq!(
            output.model.pointer(CYLINDER),
            Some(&json!(PRE_HEATED)),
            "{label}"
        );
        assert_eq!(unused(&output), [], "{label}");
    }
}

#[test]
fn a_cylinder_that_names_the_pre_heated_water_source_takes_it() {
    for (label, output) in convert_all(&csv(Some(PRE_HEATED))) {
        assert_eq!(
            output.model.pointer(CYLINDER),
            Some(&json!(PRE_HEATED)),
            "{label}"
        );
        assert_eq!(unused(&output), [], "{label}");
    }
}

/// A cylinder that states the model's cold water source holds the copy a cylinder preset writes
/// (the editor never let anyone choose it): it takes the only pre-heated water source too, and the
/// editor shows that fill on the cylinder's Water from readout (`cylinderWaterFrom`).
#[test]
fn a_cylinder_that_states_the_models_cold_water_takes_the_only_pre_heated_water_source() {
    for (label, output) in convert_all(&csv(Some("mains water"))) {
        assert_eq!(
            output.model.pointer(CYLINDER),
            Some(&json!(PRE_HEATED)),
            "{label}"
        );
        assert_eq!(unused(&output), [], "{label}");
    }
}

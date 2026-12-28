// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Primary pipework has two sources: a cylinder's own `primary_pipework` on its Systems row, and
//! drawn primary Water Pipework rows. Authored data is never replaced or removed silently. Each rule
//! holds for both stores that HEM reads it on: a storage tank and a smart hot water tank.

use serde_json::{json, Value};
use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformOutput, TransformRequest,
    VersionMetadata,
};

const FHS_SCHEMA: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../data/schemas/input_fhs.schema.json"
));
const CORE_SCHEMA: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../data/schemas/core-input.schema.json"
));
const DEFAULTS: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../data/defaults/defaults_template.json"
));

const PATH: &str = "/HotWaterSource/hw cylinder/primary_pipework";

/// A pipe in the cylinder's own `primary_pipework` (length 2.5) and a drawn one (length 6).
const AUTHORED_LENGTH: f64 = 2.5;
const DRAWN_LENGTH: f64 = 6.0;

fn pipe(length: f64) -> Value {
    json!({
        "location": "internal", "internal_diameter_mm": 22, "external_diameter_mm": 24,
        "length": length, "insulation_thermal_conductivity": 0.035,
        "insulation_thickness_mm": 25, "surface_reflectivity": false, "pipe_contents": "water"
    })
}

fn csv_cell(value: &Value) -> String {
    format!("\"{}\"", value.to_string().replace('"', "\"\""))
}

/// `source` is the row's `_system_source` marker (`None` writes none) and `preset` its
/// `system_preset` cell. A row with neither is hand-written: its pipework is authored.
fn csv(authored: Option<f64>, source: Option<&str>, preset: &str, drawn: Option<f64>) -> String {
    let mut cylinder = json!({
        "type": "StorageTank", "volume": 150, "daily_losses": 1.5, "init_temp": 55,
        "ColdWaterSource": "mains water",
        "HeatSource": {"hp": {"type": "HeatSourceWet", "name": "hp", "temp_flow_limit_upper": 65,
            "heater_position": 0.1, "thermostat_position": 0.33}}
    });
    if let Some(length) = authored {
        cylinder["primary_pipework"] = json!([pipe(length)]);
    }
    let mut extra = json!({"HotWaterSource": {"hw cylinder": cylinder}});
    if let Some(source) = source {
        extra["_system_source"] = json!(source);
    }
    let mut text = format!(
        "Zone\nName,Type,volume,floor_area\nLiving,Zone,100,40\n\n\
         Systems\nName,Zone,Type,subcategory,system_preset,coords,extra_json\n\
         Tank,Living,System,HotWaterSource,{preset},,{}\n",
        csv_cell(&extra)
    );
    if let Some(length) = drawn {
        let row_extra = pipe(length);
        text.push_str(&format!(
            "\nWater Pipework\nName,Type,length,location,pipework_type,coords,extra_json\n\
             Riser,WaterPipework,{length},internal,primary,,{}\n",
            csv_cell(&row_extra)
        ));
    }
    text
}

fn profiles() -> [(ModelProfile, ConversionProfile, &'static str, &'static str); 3] {
    [
        (
            ModelProfile::Fhs,
            ConversionProfile::CurrentRustFhs,
            "1.0.0a7",
            FHS_SCHEMA,
        ),
        (
            ModelProfile::Fhs,
            ConversionProfile::PythonFhsA9,
            "1.0.0a9",
            FHS_SCHEMA,
        ),
        (
            ModelProfile::Core,
            ConversionProfile::CurrentRustFhs,
            "1.0.0a7",
            CORE_SCHEMA,
        ),
    ]
}

/// Each target's conversion of the CSV with its cylinder as a storage tank, then as a smart hot water tank.
fn convert_all(csv: &str) -> Vec<(String, TransformOutput)> {
    let smart = csv.replace("StorageTank", "SmartHotWaterTank");
    [("StorageTank", csv), ("SmartHotWaterTank", smart.as_str())]
        .into_iter()
        .flat_map(|(tank, csv)| {
            convert(csv)
                .into_iter()
                .map(move |(label, output)| (format!("{tank} {label}"), output))
        })
        .collect()
}

fn convert(csv: &str) -> Vec<(String, TransformOutput)> {
    profiles()
        .into_iter()
        .map(|(profile, conversion_profile, version, schema)| {
            let output = transform_geometry_csv(TransformRequest {
                csv: csv.into(),
                schema_json: schema.into(),
                defaults_json: DEFAULTS.into(),
                profile,
                conversion_profile,
                product_data: Default::default(),
                version_metadata: VersionMetadata {
                    hem_core_version: version.into(),
                    wrapper_version: (profile == ModelProfile::Fhs).then(|| version.into()),
                },
            })
            .expect("conversion returns a model");
            (format!("{profile:?} {conversion_profile:?}"), output)
        })
        .collect()
}

fn lengths(output: &TransformOutput) -> Option<Vec<f64>> {
    output.model.pointer(PATH).map(|pipes| {
        pipes
            .as_array()
            .expect("primary_pipework is an array")
            .iter()
            .map(|p| p["length"].as_f64().expect("length"))
            .collect()
    })
}

fn codes(output: &TransformOutput) -> Vec<String> {
    output
        .validation
        .errors
        .iter()
        .map(|e| e.code.clone())
        .collect()
}

#[test]
fn authored_primary_pipework_without_drawn_rows_is_kept() {
    for (label, output) in convert_all(&csv(Some(AUTHORED_LENGTH), None, "", None)) {
        assert_eq!(lengths(&output), Some(vec![AUTHORED_LENGTH]), "{label}");
        assert!(!codes(&output).contains(&"E067".into()), "{label}");
    }
}

#[test]
fn authored_and_drawn_primary_pipework_that_differ_fail_naming_both() {
    for (label, output) in convert_all(&csv(Some(AUTHORED_LENGTH), None, "", Some(DRAWN_LENGTH))) {
        let error = output
            .validation
            .errors
            .iter()
            .find(|e| e.code == "E067")
            .unwrap_or_else(|| panic!("{label}: no E067 in {:?}", codes(&output)));
        assert_eq!(error.path, PATH, "{label}");
        // Named by their rows, not the cylinder's model key.
        for name in ["'Tank'", "'Riser'"] {
            assert!(error.message.contains(name), "{label}: {}", error.message);
        }
        assert!(
            !error.message.contains("hw cylinder"),
            "{label}: {}",
            error.message
        );
        // The authored value is not replaced by the drawn one.
        assert_eq!(lengths(&output), Some(vec![AUTHORED_LENGTH]), "{label}");
    }
}

#[test]
fn authored_and_drawn_primary_pipework_that_agree_convert() {
    for (label, output) in convert_all(&csv(Some(DRAWN_LENGTH), None, "", Some(DRAWN_LENGTH))) {
        assert_eq!(lengths(&output), Some(vec![DRAWN_LENGTH]), "{label}");
        assert!(!codes(&output).contains(&"E067".into()), "{label}");
    }
}

#[test]
fn drawn_rows_are_the_source_when_nothing_is_authored() {
    for (label, output) in convert_all(&csv(
        None,
        Some("presets"),
        "heat_pump_cylinder",
        Some(DRAWN_LENGTH),
    )) {
        assert_eq!(lengths(&output), Some(vec![DRAWN_LENGTH]), "{label}");
        assert!(
            !output.schema_omissions.iter().any(|n| n.path == PATH),
            "{label}"
        );
    }
}

/// The editor's markings of a row it wrote. It never let anyone author the cylinder's
/// `primary_pipework`, so on any of these rows that field is a hidden preset copy (older saves):
/// `presets`, `custom` (any Advanced Fields edit), and an unmarked row with a `system_preset`
/// (saved before the marker existed).
const EDITOR_ROWS: [(Option<&str>, &str); 3] = [
    (Some("presets"), "heat_pump_cylinder"),
    (Some("custom"), ""),
    (None, "heat_pump_cylinder"),
];

fn notice(
    output: &TransformOutput,
) -> Option<&vulcan_model_transform::finalization::SchemaOmission> {
    output.schema_omissions.iter().find(|n| n.path == PATH)
}

#[test]
fn a_hidden_preset_copy_gives_way_to_drawn_rows_with_a_notice() {
    for (source, preset) in EDITOR_ROWS {
        let csv = csv(Some(AUTHORED_LENGTH), source, preset, Some(DRAWN_LENGTH));
        for (label, output) in convert_all(&csv) {
            let label = format!("{label} {source:?} '{preset}'");
            assert_eq!(lengths(&output), Some(vec![DRAWN_LENGTH]), "{label}");
            assert!(!codes(&output).contains(&"E067".into()), "{label}");
            let notice = notice(&output).unwrap_or_else(|| panic!("{label}: no notice"));
            assert_eq!(notice.code, "W_TARGET_INPUT", "{label}");
            assert!(
                notice.message.contains("'Tank'"),
                "{label}: {}",
                notice.message
            );
        }
    }
}

#[test]
fn a_hidden_preset_copy_without_drawn_rows_is_ignored_with_a_notice() {
    for (source, preset) in EDITOR_ROWS {
        for (label, output) in convert_all(&csv(Some(AUTHORED_LENGTH), source, preset, None)) {
            let label = format!("{label} {source:?} '{preset}'");
            assert_eq!(lengths(&output), None, "{label}");
            assert!(
                notice(&output).is_some(),
                "{label}: {:?}",
                output.schema_omissions
            );
        }
    }
}

#[test]
fn a_hidden_preset_copy_equal_to_the_drawn_rows_needs_no_notice() {
    for (source, preset) in EDITOR_ROWS {
        for (label, output) in
            convert_all(&csv(Some(DRAWN_LENGTH), source, preset, Some(DRAWN_LENGTH)))
        {
            assert_eq!(lengths(&output), Some(vec![DRAWN_LENGTH]), "{label}");
            assert!(notice(&output).is_none(), "{label}: {:?}", notice(&output));
        }
    }
}

#[test]
fn a_hidden_preset_copy_with_distribution_rows_only_is_ignored_with_a_notice() {
    let distribution =
        "\nWater Pipework\nName,Type,length,location,pipework_type,coords,extra_json\n\
        Branch,WaterPipework,4,internal,distribution,,\n";
    let csv = csv(
        Some(AUTHORED_LENGTH),
        Some("presets"),
        "heat_pump_cylinder",
        None,
    ) + distribution;
    for (label, output) in convert_all(&csv) {
        assert_eq!(lengths(&output), None, "{label}");
        let notice = notice(&output).unwrap_or_else(|| panic!("{label}: no notice"));
        assert!(
            notice.message.contains("and none is drawn"),
            "{label}: {}",
            notice.message
        );
    }
}

/// A HeatSourceWet row can carry its cylinder too (`systems_primary_pipework`'s second route).
#[test]
fn a_hidden_preset_copy_on_a_heat_source_rows_cylinder_gives_way_to_drawn_rows() {
    let csv = csv(Some(AUTHORED_LENGTH), Some("presets"), "hp", Some(DRAWN_LENGTH))
        .replace(
            "Tank,Living,System,HotWaterSource,",
            "Tank,Living,System,HeatSourceWet,",
        )
        .replace(
            "{\"\"HotWaterSource\"\":",
            "{\"\"HeatSourceWet\"\":{\"\"hp\"\":{\"\"type\"\":\"\"HeatPump\"\"}},\"\"HotWaterSource\"\":",
        );
    assert!(csv.contains("HeatSourceWet,hp"), "{csv}");
    for (label, output) in convert_all(&csv) {
        assert_eq!(lengths(&output), Some(vec![DRAWN_LENGTH]), "{label}");
        assert!(!codes(&output).contains(&"E067".into()), "{label}");
        assert!(notice(&output).is_some(), "{label}");
    }
}

/// Hand-written Core data can hold two tanks: each takes the drawn pipes, whatever its type.
#[test]
fn a_cylinder_and_a_smart_tank_both_take_the_drawn_rows() {
    let one = csv(None, Some("presets"), "", Some(DRAWN_LENGTH));
    let row = one.lines().find(|line| line.starts_with("Tank,")).unwrap();
    let second = row
        .replacen("Tank,", "Smart,", 1)
        .replace("hw cylinder", "smart")
        .replace("StorageTank", "SmartHotWaterTank");
    let both = convert(&one.replace(row, &format!("{row}\n{second}")));
    for (label, output) in both {
        // HEM:FHS takes the source named `hw cylinder` alone, and names the other.
        if label.starts_with("Fhs") {
            assert_eq!(lengths(&output), Some(vec![DRAWN_LENGTH]), "{label}");
            assert!(
                output
                    .schema_omissions
                    .iter()
                    .any(|n| n.path == "/HotWaterSource/smart"),
                "{label}: {:?}",
                output.schema_omissions
            );
            continue;
        }
        for name in ["hw cylinder", "smart"] {
            assert_eq!(
                output.model["HotWaterSource"][name]["primary_pipework"][0]["length"], DRAWN_LENGTH,
                "{label} {name}"
            );
        }
    }
}

/// HEM:EPC, new and existing: the drawn pipes reach the tank as drawn, and no default pipe or notice does.
#[test]
fn epc_sends_the_drawn_pipes_to_a_cylinder_and_a_smart_tank_alike() {
    let read = |path: &str| {
        std::fs::read_to_string(format!("{}/{path}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    };
    let product_data: std::collections::BTreeMap<String, String> = std::fs::read_dir(format!(
        "{}/../../data/hem_database/1.0.0a10",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
    .map(|entry| {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        (name, std::fs::read_to_string(&path).unwrap())
    })
    .collect();
    for fixture in [
        "new_build/house_two_storey_wwhrs",
        "existing/elec_boiler_product",
    ] {
        let csv = read(&format!("tests/fixtures/epc_full_input/{fixture}.csv"));
        for tank in ["StorageTank", "SmartHotWaterTank"] {
            let output = transform_geometry_csv(TransformRequest {
                csv: csv.replace("StorageTank", tank),
                schema_json: read("../../data/schemas/hem_epc_orchestrator_input.schema.json"),
                defaults_json: read("../../data/defaults/defaults_template_epc.json"),
                profile: ModelProfile::Epc,
                conversion_profile: ConversionProfile::EpcFullInputV1,
                product_data: product_data.clone(),
                version_metadata: VersionMetadata {
                    hem_core_version: "2.0.0a4".into(),
                    wrapper_version: Some("0.13.2".into()),
                },
            })
            .expect("conversion returns a model");
            let label = format!("{fixture} {tank}");
            assert_eq!(lengths(&output), Some(vec![5.08, 1.04]), "{label}");
            assert!(
                !output
                    .schema_omissions
                    .iter()
                    .any(|n| n.message.contains("no primary pipework is drawn")),
                "{label}"
            );
        }
    }
}

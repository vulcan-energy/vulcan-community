// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Build-ups through the whole conversion: a partition and a party wall take R from their layers
//! as each target reads it, and stored values the layers replace are named in a warning.

use serde_json::{json, Value};
use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformOutput, TransformRequest,
    VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
}

fn fhs(csv: String, conversion_profile: ConversionProfile, version: &str) -> TransformOutput {
    transform_geometry_csv(TransformRequest {
        csv,
        schema_json: read("../../data/schemas/input_fhs.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template.json"),
        profile: ModelProfile::Fhs,
        conversion_profile,
        version_metadata: VersionMetadata {
            hem_core_version: version.into(),
            wrapper_version: Some(version.into()),
        },
        product_data: Default::default(),
    })
    .expect("FHS transform")
}

fn epc(csv: String) -> TransformOutput {
    let product_data = std::fs::read_dir(format!("{DIR}/../../data/hem_database/1.0.0a10"))
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            (name, std::fs::read_to_string(&path).unwrap())
        })
        .collect();
    transform_geometry_csv(TransformRequest {
        conversion_profile: ConversionProfile::EpcFullInputV1,
        product_data,
        csv,
        schema_json: read("../../data/schemas/hem_epc_orchestrator_input.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template_epc.json"),
        profile: ModelProfile::Epc,
        version_metadata: VersionMetadata {
            hem_core_version: "2.0.0a4".into(),
            wrapper_version: Some("0.13.2".into()),
        },
    })
    .expect("EPC transform")
}

/// Two 0.1 m layers of λ 0.5 and 0.25: the full construction's R is 0.2 + 0.4 = 0.6.
fn build_up(mode: &str, pitch: f64) -> Value {
    let layer = |lambda: f64| {
        json!({"kind": "solid", "materialId": "m", "thickness_m": 0.1, "lambda_W_mK": lambda,
            "density_kg_m3": 1000.0, "specific_heat_J_kg_K": 1000.0})
    };
    json!({"schemaVersion": 1, "assemblySnapshot": {"layers": [layer(0.5), layer(0.25)],
        "elementMode": mode, "pitchDegrees": pitch}})
}

fn cell(value: &Value) -> String {
    format!("\"{}\"", value.to_string().replace('"', "\"\""))
}

/// The two-room house with its internal floor and a party wall layered, each with `stored` values. The party wall is
/// off the house: over a wall of it, the run stops (`doubled_walls`).
fn house(fixture: &str, stored: Value) -> String {
    let mut floor = stored.clone();
    floor["vulcan_assembly_v1"] = build_up("BuildingElementAdjacentConditionedSpace", 180.0);
    let mut party = stored;
    party["vulcan_assembly_v1"] = build_up("BuildingElementPartyWall", 90.0);
    read(&format!("tests/fixtures/building_parts/{fixture}.csv"))
        .lines()
        .map(|line| {
            if line.starts_with("Internal floor,") {
                // Its extra_json is the row's last cell: the fabric it states, or empty.
                let (row, stated) = match line.rfind(",\"{") {
                    Some(at) => (
                        &line[..at],
                        serde_json::from_str::<Value>(&line[at + 2..line.len() - 1].replace("\"\"", "\""))
                            .unwrap(),
                    ),
                    None => (line.trim_end_matches(','), json!({})),
                };
                let mut floor = floor.clone();
                for (key, value) in stated.as_object().unwrap() {
                    floor.as_object_mut().unwrap().entry(key.clone()).or_insert(value.clone());
                }
                format!(
                    "{},{}\nParty,Zone 1,BuildingElementPartyWall,10,90,4,2.5,0,,\"0,-1,0|4,-1,0\",{}",
                    row,
                    cell(&floor),
                    cell(&party)
                )
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The EPC fixture as a new dwelling: its full input, where HEM:EPC reads each element's R.
fn new_build(csv: String) -> String {
    csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE")
}

fn element<'a>(output: &'a TransformOutput, name: &str) -> &'a Value {
    &output.model["Zone"]["Zone 1"]["BuildingElement"][name]
}

fn errors_at(output: &TransformOutput, name: &str) -> Vec<String> {
    output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.contains(name))
        .map(|e| format!("{} {}: {}", e.code, e.path, e.message))
        .collect()
}

#[test]
fn a_layered_partition_reaches_hem_as_full_r_on_a9_and_epc_and_half_on_a7() {
    let a7 = fhs(
        house("A_two_rooms_fhs", json!({})),
        ConversionProfile::CurrentRustFhs,
        "1.0.0a7",
    );
    let a9 = fhs(
        house("A_two_rooms_fhs", json!({})),
        ConversionProfile::PythonFhsA9,
        "1.0.0a9",
    );
    let epc = epc(new_build(house("A_two_rooms_epc", json!({}))));
    for (output, r) in [(&a7, 0.3), (&a9, 0.6), (&epc, 0.6)] {
        let floor = element(output, "Internal floor");
        assert_eq!(
            floor["thermal_resistance_construction"],
            json!(r),
            "{floor}"
        );
        assert!(floor.get("u_value").is_none(), "{floor}");
    }
}

#[test]
fn a_layered_party_wall_with_no_u_value_meaning_converts_on_hem_epc() {
    let output = epc(new_build(house(
        "A_two_rooms_epc",
        json!({"u_value": 1.2, "mass_distribution_class": "I", "party_wall_cavity_type": "solid"}),
    )));
    assert_eq!(errors_at(&output, "Party"), Vec::<String>::new());
    let party = element(&output, "Party");
    // The party wall states half the construction: 0.6 / 2.
    assert_eq!(
        party["thermal_resistance_construction"],
        json!(0.3),
        "{party}"
    );
    assert!(party.get("u_value").is_none(), "{party}");
}

#[test]
fn stored_values_the_layers_replace_are_named_in_a_warning() {
    let stored = json!({"thermal_resistance_construction": 0.9, "areal_heat_capacity": 50000});
    // An existing building: its conversion keeps none of the zone's own notices, but this one.
    let output = epc(house("A_two_rooms_epc", stored));
    let warning = output
        .schema_omissions
        .iter()
        .find(|n| n.code == "W_TARGET_INPUT" && n.path.ends_with("/Internal floor"))
        .unwrap_or_else(|| panic!("{:#?}", output.schema_omissions));
    // Half the construction for a partition (0.3), and half its 200 000 J/(m²K).
    assert_eq!(
        warning.message,
        "Internal floor takes its values from its layers, not the stored ones: construction resistance 0.9 → 0.3, areal heat capacity 50000 → 100000. Open and save the model to store the values from the layers."
    );
}

/// A ground floor's U-value, as the run takes it: a stated one wins over the floor calculation and
/// over the layers (which still give R), so the editor opens such a floor on U-value; with no U-value
/// the layers' R goes through the floor calculation; with neither, the floor names the fault.
#[test]
fn a_stated_ground_u_value_wins_over_the_layers_and_the_floor_calculation() {
    let fixture = read("tests/fixtures/building_parts/A_two_rooms_fhs.csv");
    let with_extra = |extra: Value| {
        fixture
            .lines()
            .map(|line| match line.strip_prefix("Main floor,") {
                Some(_) => format!("{},{}", line.rsplit_once(",\"{").unwrap().0, cell(&extra)),
                None => line.to_string(),
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    let layers = build_up("BuildingElementGround", 180.0);
    // The floor's other fabric values are design facts it states.
    let stated = |mut extra: Value| {
        extra["psi_wall_floor_junc"] = json!(0.16);
        extra["mass_distribution_class"] = json!("D: Mass equally distributed");
        extra
    };
    let floor = |extra: Value| {
        let out = fhs(
            with_extra(stated(extra)),
            ConversionProfile::PythonFhsA9,
            "1.0.0a9",
        );
        assert_eq!(errors_at(&out, "Main floor"), Vec::<String>::new());
        element(&out, "Main floor").clone()
    };
    let typed = floor(json!({"u_value": 2.0, "vulcan_assembly_v1": layers}));
    assert_eq!(typed["u_value"], json!(2.0));
    assert_eq!(typed["thermal_resistance_floor_construction"], json!(0.6));
    let calculated = floor(json!({"vulcan_assembly_v1": layers}));
    let u = calculated["u_value"].as_f64().unwrap();
    assert!((u - 0.5043).abs() < 1e-3, "{calculated}");
    // With neither, the floor names the fault: the template's pair is not taken.
    let neither = fhs(
        with_extra(stated(json!({"areal_heat_capacity": "Medium"}))),
        ConversionProfile::PythonFhsA9,
        "1.0.0a9",
    );
    assert_eq!(
        errors_at(&neither, "Main floor"),
        ["E_REQUIRED_INPUT /Zone/Zone 1/BuildingElement/Main floor/u_value: 'Main floor' has no floor construction resistance or U-value. Enter one on the element."]
    );
}

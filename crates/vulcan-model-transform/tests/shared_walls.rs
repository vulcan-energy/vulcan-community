// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The house (8 x 6 m) and an extension (4 x 3 m) on its north side, ground storey 2.65 m, drawn
//! two ways: as two rooms, each with its own four walls (`A_two_rooms`), and with the extension's
//! three walls against the house's north wall (`A_shared_wall_external`). By hand the ground
//! storey's external wall is the outline, 8 + 6 + 4 + 3 + 4 + 9 = 34 m, so 34 x 2.65 = 90.1 m²
//! (as drawn, 111.3 m² and 100.7 m²). The existing-building conversion takes the same rows, so
//! its parts meet at the shared edge with no wall.

use serde_json::Value;
use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformOutput, TransformRequest,
    VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
}

fn fixture(name: &str) -> String {
    read(&format!("tests/fixtures/building_parts/{name}.csv"))
}

fn fhs(csv: String) -> TransformOutput {
    transform_geometry_csv(TransformRequest {
        csv,
        schema_json: read("../../data/schemas/input_fhs.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template.json"),
        profile: ModelProfile::Fhs,
        conversion_profile: ConversionProfile::PythonFhsA9,
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a9".into(),
            wrapper_version: Some("1.0.0a9".into()),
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

/// Ground-storey external wall area sent to HEM (walls at base height 0, doors excluded).
fn ground_storey_wall_area(output: &TransformOutput) -> f64 {
    output.model["Zone"]["Zone 1"]["BuildingElement"]
        .as_object()
        .unwrap()
        .values()
        .filter(|e| {
            e["type"] == "BuildingElementOpaque"
                && e["pitch"] == 90
                && e["base_height"] == 0
                && e.get("is_external_door") != Some(&Value::Bool(true))
                && e["area"].as_f64() != Some(2.0)
        })
        .map(|e| e["area"].as_f64().unwrap())
        .sum()
}

#[test]
fn fhs_sends_only_the_outline_of_two_rooms_drawn_side_by_side() {
    for model in ["A_two_rooms_fhs", "A_shared_wall_external_fhs"] {
        let output = fhs(fixture(model));
        let area = ground_storey_wall_area(&output);
        assert!((area - 90.1).abs() < 1e-6, "{model}: {area}");
        assert!(
            output
                .schema_omissions
                .iter()
                .any(|n| n.message.contains("inside the dwelling")),
            "{model}: {:#?}",
            output.schema_omissions
        );
    }
    let output = fhs(fixture("A_two_rooms_fhs"));
    let elements = &output.model["Zone"]["Zone 1"]["BuildingElement"];
    assert!(
        elements.get("G ext 0").is_none(),
        "wholly between the floors"
    );
    assert_eq!(elements["G main 2"]["width"], 4.0);
}

#[test]
fn an_existing_building_drawn_as_two_rooms_converts_with_the_shared_edge_wall_less() {
    for model in ["A_two_rooms_epc", "A_shared_wall_external_epc"] {
        let output = epc(fixture(model));
        let outline: Vec<&str> = output
            .validation
            .errors
            .iter()
            .filter(|e| e.message.contains("join end to end") || e.code == "E_SHARED_WALL")
            .map(|e| e.message.as_str())
            .collect();
        assert!(outline.is_empty(), "{model}: {outline:#?}");
        let parts: Vec<&str> = output
            .building_parts
            .iter()
            .map(|p| p.name.as_str())
            .collect();
        assert_eq!(parts, ["Main", "Extension 1"], "{model}");
        // Main's walls are four floorplan edges of five: the edge it shares has none.
        let main = &output.model["Zone"]["building_parts"]["Main"];
        let floorplan = main["storeys"][0]["floorplan"].as_str().unwrap();
        assert_eq!(floorplan.matches(',').count(), 5, "{model}: {floorplan}");
        let ground_walls = main["walls"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|w| w["storey_index"] == 0)
            .count();
        assert_eq!(ground_walls, 4, "{model}: {:#?}", main["walls"]);
    }
}

/// An upper bay over outside air (an oriel) on F1 0, as the editor draws it: its floor is an
/// exposed floor tagged with the bay. FHS and a HEM:EPC new build convert the drawn elements, so
/// it reaches HEM as an exposed floor and adds no error. (The EPC fixture's other elements lack
/// fabric inputs a new build needs; the oriel floor states its own.)
#[test]
fn an_oriel_floor_reaches_fhs_and_an_epc_new_build_as_an_exposed_floor() {
    const ORIEL_FLOOR: &str = "Oriel floor,Zone 1,BuildingElementOpaque,1.20,180,2.00,0.60,180,2.65,FALSE,FALSE,,\
        \"3.000,0.000,1.000|3.000,-0.600,1.000|5.000,-0.600,1.000|5.000,0.000,1.000\",\
        \"{\"\"u_value\"\": 0.25, \"\"colour\"\": \"\"Intermediate\"\", \"\"areal_heat_capacity\"\": \"\"Medium\"\", \
        \"\"mass_distribution_class\"\": \"\"IE: Mass divided over internal and external side\"\", \"\"hemie_bundle\"\": {\"\"kind\"\": \"\"bay\"\", \"\"bundle_id\"\": \"\"bay-F1 0\"\", \"\"role\"\": \"\"floor\"\"}}\"\n";
    let with_oriel = |csv: String| {
        let at = csv.find("\nRoof S,").expect("fixture has Roof S") + 1;
        format!("{}{ORIEL_FLOOR}{}", &csv[..at], &csv[at..])
    };
    let errors = |output: &TransformOutput| -> Vec<String> {
        output
            .validation
            .errors
            .iter()
            .map(|e| format!("{} {}", e.path, e.message))
            .collect()
    };
    let new_build = fixture("A_two_rooms_epc").replacen(
        "IsExistingBuilding,TRUE",
        "IsExistingBuilding,FALSE",
        1,
    );
    for (label, convert, csv) in [
        (
            "FHS",
            fhs as fn(String) -> TransformOutput,
            fixture("A_two_rooms_fhs"),
        ),
        ("HEM:EPC new build", epc, new_build),
    ] {
        let before = convert(csv.clone());
        let after = convert(with_oriel(csv));
        let floor = &after.model["Zone"]["Zone 1"]["BuildingElement"]["Oriel floor"];
        assert_eq!(floor["type"], "BuildingElementOpaque", "{label}: {floor:#}");
        assert_eq!(floor["pitch"], 180, "{label}: {floor:#}");
        assert_eq!(floor["area"], 1.2, "{label}: {floor:#}");
        let named: Vec<String> = errors(&after)
            .into_iter()
            .filter(|e| e.contains("/Oriel floor"))
            .collect();
        assert!(named.is_empty(), "{label}: {named:#?}");
        assert_eq!(errors(&after).len(), errors(&before).len(), "{label}");
    }
}

/// The wrappers set every cylinder's starting temperature, so a target without `init_temp` (HEM:EPC,
/// HEM:FHS a9) leaves a stated one out as info: a method convention, never a warning
/// that asks the user to remove it. A typo beside it is still named on the row.
#[test]
fn a_cylinder_starting_temperature_the_target_drops_is_not_a_warning() {
    // The house's cylinder states init_temp 55 already.
    let output = epc(fixture("A_two_rooms_epc").replacen(
        r#"""hw cylinder"":{"#,
        r#"""hw cylinder"":{""volume_typo"":2,"#,
        1,
    ));
    let code = |field: &str| {
        output
            .schema_omissions
            .iter()
            .find(|n| n.path.starts_with("/HotWaterSource/") && n.path.ends_with(field))
            .map(|n| n.code.as_str())
    };
    assert_eq!(
        code("/init_temp"),
        Some("TARGET_METHOD_FIELD_OMITTED"),
        "{:#?}",
        output.schema_omissions
    );
    assert_eq!(
        code("/volume_typo"),
        Some("W_TARGET_UNUSED_INPUT"),
        "{:#?}",
        output.schema_omissions
    );
}

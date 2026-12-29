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

/// The fixture with `layers` and the `stored` values on the element.
fn layered(fixture: &str, element_name: &str, layers: &Value, stored: &Value) -> String {
    read(&format!("tests/fixtures/building_parts/{fixture}.csv"))
        .lines()
        .map(|line| match line.starts_with(&format!("{element_name},")) {
            true => with_layers(line, layers, stored),
            false => line.to_string(),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn with_layers(line: &str, layers: &Value, stored: &Value) -> String {
    let row = line
        .rfind(",\"{")
        .map_or(line.trim_end_matches(','), |at| &line[..at]);
    let mut extra = json!({"colour": "Dark", "vulcan_assembly_v1": layers,
        "mass_distribution_class": "D: Mass equally distributed", "psi_wall_floor_junc": 0.16});
    extra
        .as_object_mut()
        .unwrap()
        .extend(stored.as_object().unwrap().clone());
    // A part's own wall stays its part's.
    if let Some(at) = line.rfind(",\"{") {
        let own: Value =
            serde_json::from_str(&line[at + 2..line.len() - 1].replace("\"\"", "\"")).unwrap();
        if let Some(tag) = own.get("hemie_bundle") {
            extra["hemie_bundle"] = tag.clone();
        }
    }
    format!("{row},{}", cell(&extra))
}

/// The build-up with no material in layer 2.
fn blank_layer() -> Value {
    let mut layers = build_up("BuildingElementOpaque", 90.0);
    layers["assemblySnapshot"]["layers"][1]["materialId"] = json!("");
    layers["thermalResistanceConstruction_m2K_W"] = json!(0.6);
    layers
}

/// A build-up with a layer that has no material gives its element no value. Each target says that,
/// with the layer, once, also for an existing building's roof and floor: not that the element lacks a U-value, nor by using a stored one.
#[test]
fn a_layer_with_no_material_is_named_on_every_target() {
    let with =
        |fixture: &str, name: &str, stored: Value| layered(fixture, name, &blank_layer(), &stored);
    for stored in [json!({}), json!({"u_value": 0.3})] {
        for name in ["G main 0", "Main floor", "Internal floor"] {
            let fhs_csv = with("A_two_rooms_fhs", name, stored.clone());
            let epc_csv = with("A_two_rooms_epc", name, stored.clone());
            for (target, output) in [
                (
                    "a7",
                    fhs(
                        fhs_csv.clone(),
                        ConversionProfile::CurrentRustFhs,
                        "1.0.0a7",
                    ),
                ),
                (
                    "a9",
                    fhs(fhs_csv, ConversionProfile::PythonFhsA9, "1.0.0a9"),
                ),
                ("EPC new build", epc(new_build(epc_csv))),
            ] {
                assert_eq!(
                    errors_at(&output, name),
                    [format!("E074 /Zone/Zone 1/BuildingElement/{name}: {name}: Layer 2: choose a material.")],
                    "{target} {stored}"
                );
            }
        }
        // An existing building's walls, roof and floors.
        for name in ["G main 0", "Main floor", "Ext roof", "Internal floor"] {
            for resistance in [json!(0.6), Value::Null] {
                let csv = with("A_two_rooms_epc", name, stored.clone()).replace(
                    r#"""thermalResistanceConstruction_m2K_W"":0.6"#,
                    &format!(r#"""thermalResistanceConstruction_m2K_W"":{resistance}"#),
                );
                let output = epc(csv);
                assert_eq!(
                    errors_at(&output, name),
                    [format!("E074 /Zone/Zone 1/BuildingElement/{name}: {name}: Layer 2: choose a material.")],
                    "EPC existing {stored} {resistance}"
                );
            }
        }
    }
}

/// The layers of a suspended floor also give its void height and the insulation under it. A refused
/// build-up names what is wrong in its layers (here two faults), not the values it then lacks.
#[test]
fn a_suspended_floor_names_the_faults_of_its_layers_and_no_missing_value() {
    let stated = json!({"thermal_transm_walls": 1.5, "area_per_perimeter_vent": 0.0015,
        "shield_fact_location": "Average", "thickness_walls": 0.3});
    let output = fhs(
        layered("A_two_rooms_fhs", "Main floor", &blank_layer(), &stated)
            .replace("Slab_no_edge_insulation", "Suspended_floor"),
        ConversionProfile::PythonFhsA9,
        "1.0.0a9",
    );
    assert_eq!(
        errors_at(&output, "Main floor"),
        [
            "E074 /Zone/Zone 1/BuildingElement/Main floor: Main floor: Layer 2: choose a material.",
            "E074 /Zone/Zone 1/BuildingElement/Main floor: Main floor: Suspended floors need one well ventilated cavity to mark the underfloor void.",
        ]
    );
}

/// An unfinished layer stops an existing building on each element, also where HEM:EPC reads no layers
/// (an internal floor) or could take another wall's in its place (a bay's walls take their host's).
#[test]
fn an_existing_building_refuses_a_layer_with_no_material_on_every_element() {
    let bay = ["Bay 1 left side", "Bay 1 front", "Bay 1 right side"];
    let party = json!({"_vulcan_ui_party_element": true});
    for (fixture, names, stored) in [
        (
            "epc_full_input/existing/bungalow_box_bay_split",
            &bay[..],
            json!({}),
        ),
        (
            "epc_full_input/existing/bungalow_box_bay_split",
            &bay[1..2],
            json!({"u_value": 0.3}),
        ),
        (
            "building_parts/A_two_rooms_epc",
            &["Internal floor"],
            json!({"thermal_resistance_construction": 0.6}),
        ),
        (
            "building_parts/A_two_rooms_epc",
            &["Internal floor"],
            party.clone(),
        ),
    ] {
        let run = |layers: &Value| {
            let csv = read(&format!("tests/fixtures/{fixture}.csv"))
                .lines()
                .map(|line| {
                    if !names
                        .iter()
                        .any(|name| line.starts_with(&format!("{name},")))
                    {
                        return line.to_string();
                    }
                    // A party ceiling faces up.
                    let line = match stored == party {
                        true => line.replace(",48.00,180,", ",48.00,0,"),
                        false => line.to_string(),
                    };
                    with_layers(&line, layers, &stored)
                })
                .collect::<Vec<_>>()
                .join("\n");
            errors_at(&epc(csv), "")
        };
        // What the drawing itself lacks (a party ceiling in a house) is no part of this.
        let drawing = run(&build_up("BuildingElementOpaque", 90.0));
        let mut errors = run(&blank_layer());
        errors.retain(|e| !drawing.contains(e));
        errors.sort();
        let mut expected: Vec<String> = names
            .iter()
            .map(|name| {
                format!(
                    "E074 /Zone/Zone 1/BuildingElement/{name}: {name}: Layer 2: choose a material."
                )
            })
            .collect();
        expected.sort();
        assert_eq!(errors, expected, "{names:?} {stored}");
    }
}

/// A value the user typed sets the build-up aside, so its unfinished layer stops nothing.
#[test]
fn a_typed_value_sets_a_layer_with_no_material_aside() {
    for (name, typed) in [
        (
            "Internal floor",
            json!({"thermal_resistance_construction": 0.6}),
        ),
        ("G main 0", json!({"u_value": 0.3})),
    ] {
        let csv = layered("A_two_rooms_epc", name, &blank_layer(), &typed)
            .replace("vulcan_assembly_v1", "_vulcan_assembly_v1_overridden");
        for output in [epc(csv.clone()), epc(new_build(csv))] {
            let errors = errors_at(&output, name);
            assert!(!errors.iter().any(|e| e.starts_with("E074")), "{errors:?}");
        }
    }
}

/// Two slopes HEM:EPC takes as one, one with a layer that has no material: that layer is the only
/// fault. The slopes' values are not said to differ, nor asked for, as loft slopes and as heated ones.
#[test]
fn a_slope_with_no_material_in_a_layer_is_said_once_beside_a_complete_one() {
    for heated in [false, true] {
        for stored in [
            json!({}),
            json!({"u_value": 0.3, "areal_heat_capacity": 9000}),
        ] {
            for blank in ["Roof S", "Roof N"] {
                let csv = read("tests/fixtures/building_parts/A_two_rooms_epc.csv")
                    .lines()
                    .map(|line| {
                        if !line.starts_with("Roof ") {
                            return line.to_string();
                        }
                        let line = match heated {
                            true => line.replace(",TRUE,FALSE,", ",FALSE,FALSE,"),
                            false => line.to_string(),
                        };
                        if line.starts_with(blank) {
                            with_layers(&line, &blank_layer(), &stored)
                        } else {
                            with_layers(&line, &build_up("BuildingElementOpaque", 40.0), &json!({}))
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                assert_eq!(
                    errors_at(&epc(csv), ""),
                    [format!("E074 /Zone/Zone 1/BuildingElement/{blank}: {blank}: Layer 2: choose a material.")],
                    "heated {heated}, {stored}"
                );
            }
        }
    }
}

/// A negative fastener value changes the resistance that an existing building's wall, roof and floor
/// send: it stops the run, and the message names the value.
#[test]
fn a_negative_fastener_value_stops_an_existing_building_by_name() {
    let mut layers = build_up("BuildingElementOpaque", 90.0);
    layers["annexF_v1"] = json!({"fastenerNf_per_m2": -2.0, "fastenerChi_W_per_m2K": 0.004});
    for name in ["G main 0", "Main floor", "Ext roof"] {
        assert_eq!(
            errors_at(&epc(layered("A_two_rooms_epc", name, &layers, &json!({}))), ""),
            [format!("E074 /Zone/Zone 1/BuildingElement/{name}: {name}: Fasteners per square metre is below zero. Enter 0 or more, or leave the value blank for no fasteners.")]
        );
    }
}

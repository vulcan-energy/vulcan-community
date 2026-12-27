// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! A door in a party wall or in a wall to an unheated space (a flat's front door to its corridor)
//! goes to HEM as its own element of its wall's kind, with the door's U-value, on every
//! full-input target: next to a heated space, or next to the unheated space with the wall's
//! thermal resistance of that space. Built on the two-room house in `building_parts`, whose front
//! wall becomes the host. `hosted_orientation.rs` checks a door's bearing; this file checks only
//! what a door in such a wall becomes, and glass there: a conservatory's side against a neighbour.

use serde_json::Value;
use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformOutput, TransformRequest,
    VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
}

fn convert(
    csv: &str,
    profile: ModelProfile,
    conversion_profile: ConversionProfile,
) -> TransformOutput {
    let schema = match profile {
        ModelProfile::Core => "core-input.schema.json",
        _ => "input_fhs.schema.json",
    };
    let version = match conversion_profile {
        ConversionProfile::PythonFhsA9 => "1.0.0a9",
        _ => "1.0.0a7",
    };
    transform_geometry_csv(TransformRequest {
        csv: csv.into(),
        schema_json: read(&format!("../../data/schemas/{schema}")),
        defaults_json: read("../../data/defaults/defaults_template.json"),
        profile,
        conversion_profile,
        product_data: Default::default(),
        version_metadata: VersionMetadata {
            hem_core_version: version.into(),
            wrapper_version: (profile == ModelProfile::Fhs).then(|| version.into()),
        },
    })
    .expect("transform")
}

fn epc(csv: &str) -> TransformOutput {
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
        csv: csv.into(),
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

fn replace(csv: String, from: &str, to: &str) -> String {
    assert!(csv.contains(from), "fixture has no {from}");
    csv.replacen(from, to, 1)
}

const MAIN_0: &str = r#"G main 0,Zone 1,BuildingElementOpaque,21.20,90,8.00,2.65,0,0,FALSE,FALSE,,"0.000,0.000,0.000|8.000,0.000,0.000","{""colour"":""Intermediate"",""u_value"":0.18,""areal_heat_capacity"":""Medium"",""mass_distribution_class"":""IE: Mass divided over internal and external side""}""#;

/// The two-room house with its front wall G main 0, which holds the front door, drawn as `host`
/// (its area net of the 2 m² door, as the editor writes it) with `extra` in its extra_json.
fn two_rooms_with_front_wall(host: &str, extra: &str) -> String {
    let csv = read("tests/fixtures/building_parts/A_two_rooms_fhs.csv");
    let csv = replace(csv, &format!("{MAIN_0}\n"), "");
    let header =
        "Name,Zone,Type,area,pitch,width,height,base_height,parent_element,coords,extra_json\n";
    let row = format!(
        "G main 0,Zone 1,{host},19.20,90,8.00,2.65,0,,\"0.000,0.000,0.000|8.000,0.000,0.000\",\"{{{extra},\"\"areal_heat_capacity\"\":\"\"Medium\"\",\"\"mass_distribution_class\"\":\"\"IE: Mass divided over internal and external side\"\"}}\"\n"
    );
    replace(csv, header, &format!("{header}{row}"))
}

const CORRIDOR: &str = r#"""u_value"":0.18,""thermal_resistance_unconditioned_space"":0.43"#;
const PARTY: &str = r#"""party_wall_cavity_type"":""solid"",""thermal_resistance_construction"":0.5,""u_value_whole_wall"":0"#;

fn element<'a>(output: &'a TransformOutput, name: &str) -> &'a Value {
    output
        .model
        .pointer(&format!("/Zone/Zone 1/BuildingElement/{name}"))
        .unwrap_or_else(|| panic!("no element {name}: {:#}", output.model["Zone"]))
}

/// The errors and the notices the editor lists (`W_` codes) that name `name`.
fn naming(output: &TransformOutput, name: &str) -> Vec<String> {
    let path = format!("/{name}");
    output
        .validation
        .errors
        .iter()
        .map(|e| (&e.code, &e.path, &e.message))
        .chain(
            output
                .schema_omissions
                .iter()
                .filter(|n| n.code.starts_with("W_"))
                .map(|n| (&n.code, &n.path, &n.message)),
        )
        .filter(|(_, p, m)| {
            p.ends_with(&path)
                || p.contains(&format!("{path}/"))
                || m.contains(&format!("'{name}'"))
        })
        .map(|(c, p, m)| format!("{c} {p}: {m}"))
        .collect()
}

/// The door's own fields: what an outside door has and an element next to a space has not.
const DOOR_ONLY: [&str; 7] = [
    "is_external_door",
    "orientation360",
    "base_height",
    "colour",
    "solar_absorption_coeff",
    "width",
    "height",
];

fn full_input_targets(csv: &str) -> Vec<(&'static str, TransformOutput)> {
    vec![
        (
            "FHS a9",
            convert(csv, ModelProfile::Fhs, ConversionProfile::PythonFhsA9),
        ),
        (
            "FHS a7",
            convert(csv, ModelProfile::Fhs, ConversionProfile::CurrentRustFhs),
        ),
        (
            "Core",
            convert(csv, ModelProfile::Core, ConversionProfile::CurrentRustFhs),
        ),
    ]
}

#[test]
fn a_door_to_an_unheated_corridor_goes_as_its_own_element_next_to_that_space() {
    let csv =
        two_rooms_with_front_wall("BuildingElementAdjacentUnconditionedSpace_Simple", CORRIDOR);
    for (label, output) in full_input_targets(&csv) {
        let door = element(&output, "Front");
        assert_eq!(
            door["type"], "BuildingElementAdjacentUnconditionedSpace_Simple",
            "{label}: {door:#}"
        );
        assert_eq!(door["u_value"], 1.5, "{label}: {door:#}");
        assert_eq!(door["area"], 2.0, "{label}: {door:#}");
        assert_eq!(door["pitch"], 90.0, "{label}: {door:#}");
        // The corridor's resistance is its wall's.
        assert_eq!(
            door["thermal_resistance_unconditioned_space"], 0.43,
            "{label}: {door:#}"
        );
        assert!(
            door.get("areal_heat_capacity").is_some(),
            "{label}: {door:#}"
        );
        assert!(
            door.get("mass_distribution_class").is_some(),
            "{label}: {door:#}"
        );
        for key in DOOR_ONLY {
            assert!(door.get(key).is_none(), "{label}: {key} in {door:#}");
        }
        // The wall keeps its own area, net of the door.
        assert_eq!(element(&output, "G main 0")["area"], 19.2, "{label}");
        // The fixture states heat capacity classes, which Core takes on no element.
        if label != "Core" {
            assert_eq!(naming(&output, "Front"), Vec::<String>::new(), "{label}");
        }
    }
}

#[test]
fn a_door_in_a_party_wall_goes_as_its_own_element_next_to_a_heated_space() {
    let csv = two_rooms_with_front_wall("BuildingElementPartyWall", PARTY);
    for (label, output) in full_input_targets(&csv) {
        let door = element(&output, "Front");
        assert_eq!(
            door["type"], "BuildingElementAdjacentConditionedSpace",
            "{label}: {door:#}"
        );
        if label == "FHS a9" {
            assert_eq!(door["u_value"], 1.5, "{label}: {door:#}");
        } else {
            // a7 takes an element between heated spaces as half its construction: half the
            // resistance the whole door's U-value gives (1/U less the surface resistances).
            let half = (1.0 / 1.5 - 1.0 / 7.63 - 1.0 / 24.14) / 2.0;
            let r = door["thermal_resistance_construction"].as_f64().unwrap();
            assert!((r - half).abs() < 1e-12, "{label}: {door:#}");
            assert!(door.get("u_value").is_none(), "{label}: {door:#}");
        }
        assert_eq!(door["area"], 2.0, "{label}: {door:#}");
        assert_eq!(door["pitch"], 90.0, "{label}: {door:#}");
        for key in DOOR_ONLY {
            assert!(door.get(key).is_none(), "{label}: {key} in {door:#}");
        }
        assert_eq!(element(&output, "G main 0")["area"], 19.2, "{label}");
        // The fixture states heat capacity classes, which Core takes on no element.
        if label != "Core" {
            assert_eq!(naming(&output, "Front"), Vec::<String>::new(), "{label}");
        }
    }
}

#[test]
fn a_new_build_on_hem_epc_takes_a_party_door_and_a_corridor_door() {
    let csv =
        read("tests/fixtures/epc_full_input/new_build/house_two_storey_fhs_notional_fabric.csv");
    let csv = replace(csv, ",FALSE,TRUE,Wall (N),", ",FALSE,TRUE,Party Wall (E),");
    let csv = replace(csv, ",FALSE,TRUE,Wall (S),", ",FALSE,TRUE,Corridor,");
    let party = r#"Party Wall (E),Zone 1,BuildingElementPartyWall,24.92,"#;
    let corridor = "Corridor,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,4,90,2,2,,\"-29.700,-6.470,0.000|-27.700,-6.470,0.000\",\"{\"\"u_value\"\":0.18,\"\"thermal_resistance_unconditioned_space\"\":0.43}\",Medium,D: Mass equally distributed,\n";
    let csv = replace(csv, party, &format!("{corridor}{party}"));
    let output = epc(&csv);
    let zone = &output.model["Zone"]["Zone 1"]["BuildingElement"];
    assert_eq!(
        zone["Door 1"]["type"], "BuildingElementAdjacentConditionedSpace",
        "{:#}",
        zone["Door 1"]
    );
    assert_eq!(
        zone["Door"]["type"], "BuildingElementAdjacentUnconditionedSpace_Simple",
        "{:#}",
        zone["Door"]
    );
    assert_eq!(
        zone["Door"]["thermal_resistance_unconditioned_space"], 0.43,
        "{:#}",
        zone["Door"]
    );
    assert_eq!(naming(&output, "Door 1"), Vec::<String>::new());
    assert_eq!(naming(&output, "Door"), Vec::<String>::new());
}

#[test]
fn a_new_build_on_hem_epc_takes_a_door_to_an_unconditioned_zone_as_its_wall_does() {
    let csv =
        read("tests/fixtures/epc_full_input/new_build/house_two_storey_fhs_notional_fabric.csv");
    let csv = replace(csv, ",FALSE,TRUE,Wall (S),", ",FALSE,TRUE,Garage wall,");
    let party = r#"Party Wall (E),Zone 1,BuildingElementPartyWall,24.92,"#;
    let garage = "Garage wall,Zone 1,BuildingElementAdjacentUnconditionedZone,4,90,2,2,,\"-29.700,-6.470,0.000|-27.700,-6.470,0.000\",\"{\"\"u_value\"\":0.18,\"\"ZoneUnconditioned\"\":\"\"Garage\"\"}\",Medium,D: Mass equally distributed,\n";
    let output = epc(&replace(csv, party, &format!("{garage}{party}")));
    let door = element(&output, "Door");
    assert_eq!(
        door["type"], "BuildingElementAdjacentUnconditionedZone",
        "{door:#}"
    );
    assert_eq!(door["ZoneUnconditioned"], "Garage", "{door:#}");
    assert!(door.get("is_external_door").is_none(), "{door:#}");
}

/// A wall to an unconditioned zone is an outside element for simplified thermal bridging, as a
/// wall to an unheated space is (`simplified_thermal_bridging_area`).
#[test]
fn simplified_thermal_bridging_counts_a_wall_to_an_unconditioned_zone() {
    let csv =
        read("tests/fixtures/epc_full_input/new_build/house_two_storey_fhs_notional_fabric.csv");
    let csv = replace(
        csv,
        "Zone 1,Zone,199.36,71.2,2.8,FALSE,",
        "Zone 1,Zone,199.36,71.2,2.8,TRUE,",
    );
    let party = r#"Party Wall (E),Zone 1,BuildingElementPartyWall,24.92,"#;
    let garage = "Garage wall,Zone 1,BuildingElementAdjacentUnconditionedZone,4,90,2,2,,\"-29.700,-6.470,0.000|-27.700,-6.470,0.000\",\"{\"\"u_value\"\":0.18,\"\"ZoneUnconditioned\"\":\"\"Garage\"\"}\",Medium,D: Mass equally distributed,\n";
    let y = |csv: &str| {
        let output = epc(csv);
        output.model["Zone"]["Zone 1"]["ThermalBridging"]
            .as_f64()
            .unwrap_or_else(|| panic!("no simplified bridging: {:?}", output.validation.errors))
    };
    let with_garage = y(&replace(csv.clone(), party, &format!("{garage}{party}")));
    assert!(
        (with_garage - y(&csv) - 0.2 * 4.0).abs() < 1e-9,
        "{with_garage}"
    );
}

/// Simplified thermal bridging counts only the outside area (`simplified_thermal_bridging_area`):
/// a party door adds none, as if it were not drawn; a corridor door adds its own area.
#[test]
fn simplified_thermal_bridging_counts_a_corridor_door_and_not_a_party_door() {
    let simplified = |csv: String| {
        replace(
            csv,
            "Zone 1,Zone,286.2,108,2.65,FALSE,",
            "Zone 1,Zone,286.2,108,2.65,TRUE,",
        )
    };
    let without_door = |csv: &str| {
        csv.lines()
            .filter(|line| !line.starts_with("Front,"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let y = |csv: &str| {
        let output = convert(csv, ModelProfile::Fhs, ConversionProfile::PythonFhsA9);
        output.model["Zone"]["Zone 1"]["ThermalBridging"]
            .as_f64()
            .unwrap_or_else(|| {
                panic!(
                    "no simplified bridging: {:#}",
                    output.model["Zone"]["Zone 1"]
                )
            })
    };
    let party = simplified(two_rooms_with_front_wall("BuildingElementPartyWall", PARTY));
    assert!((y(&party) - y(&without_door(&party))).abs() < 1e-9);
    let corridor = simplified(two_rooms_with_front_wall(
        "BuildingElementAdjacentUnconditionedSpace_Simple",
        CORRIDOR,
    ));
    assert!((y(&corridor) - y(&without_door(&corridor)) - 0.2 * 2.0).abs() < 1e-9);
}

/// A line set to not a door (Door: No) in a wall is a wall inside a wall: no wall's area is net
/// of it, so every target refuses it once, naming the line and its wall, with the fix.
#[test]
fn a_line_in_a_wall_that_is_not_a_door_is_refused_on_every_full_input_target() {
    let not_a_door = |csv: String| replace(csv, ",TRUE,G main 0,", ",FALSE,G main 0,");
    let outside = not_a_door(read("tests/fixtures/building_parts/A_two_rooms_fhs.csv"));
    let party = not_a_door(two_rooms_with_front_wall("BuildingElementPartyWall", PARTY));
    for csv in [outside, party] {
        for (label, output) in full_input_targets(&csv) {
            assert!(!output.validation.is_valid, "{label}");
            let refused: Vec<_> = naming(&output, "Front")
                .into_iter()
                .filter(|m| m.contains("drawn in wall"))
                .collect();
            assert_eq!(
                refused,
                ["E_WALL_IN_WALL /Zone/Zone 1/BuildingElement/Front/is_external_door: 'Front' is drawn in wall 'G main 0'. Set Door to Yes, or delete 'Front'."],
                "{label}"
            );
        }
    }
}

/// The fix E_WALL_IN_WALL names, "Set Door to Yes", applied to the refused line: it is a door
/// of its wall again, and no target names it as a line in a wall.
#[test]
fn setting_door_to_yes_on_a_line_in_a_wall_clears_the_wall_in_wall_error() {
    let not_a_door = |csv: String| replace(csv, ",TRUE,G main 0,", ",FALSE,G main 0,");
    let set_door_to_yes = |csv: String| replace(csv, ",FALSE,G main 0,", ",TRUE,G main 0,");
    let outside = not_a_door(read("tests/fixtures/building_parts/A_two_rooms_fhs.csv"));
    let party = not_a_door(two_rooms_with_front_wall("BuildingElementPartyWall", PARTY));
    for csv in [outside, party] {
        let fixed = set_door_to_yes(csv);
        for (label, output) in full_input_targets(&fixed) {
            let wall_in_wall: Vec<_> = output
                .validation
                .errors
                .iter()
                .filter(|e| e.code == "E_WALL_IN_WALL")
                .collect();
            assert!(wall_in_wall.is_empty(), "{label}: {wall_in_wall:#?}");
            let front = naming(&output, "Front");
            assert!(
                !front.iter().any(|m| m.contains("drawn in wall")),
                "{label}: {front:#?}"
            );
        }
    }
}

const CONSERVATORY: &str = r#"""hemie_bundle"": {""kind"": ""conservatory"", ""bundle_id"": ""c"", ""role"": ""front"", ""host_wall"": ""F1 0"", ""conservatory_type"": ""non-separated""}"#;

/// A conservatory's side is glazed by the editor whatever it borders. The front wall G main 0
/// (8 m by 2.65 m) holds `glass` m² of it, and `net` is the wall's area as the editor saves it.
fn with_glass(csv: String, net: &str, glass: f64) -> String {
    let csv = csv
        .lines()
        .filter(|l| !l.starts_with("Front,"))
        .collect::<Vec<_>>()
        .join("\n");
    let csv = replace(
        csv,
        ",19.20,90,8.00,2.65,",
        &format!(",{net},90,8.00,2.65,"),
    );
    // The wall is the conservatory's, as the editor tags it.
    let wall = csv.lines().find(|l| l.starts_with("G main 0,")).unwrap();
    let tagged = wall.replacen("\"{", &format!("\"{{{CONSERVATORY},"), 1);
    let csv = replace(csv.clone(), wall, &tagged);
    let row = format!("Side glazing,Zone 1,BuildingElementTransparent,{glass},90,8.00,{},180,0,G main 0,0.3,,,,\"0.000,0.000,0.000|8.000,0.000,0.000\",\"{{\"\"window_sections\"\": [{{\"\"window_type\"\": \"\"closed\"\"}}], \"\"u_value\"\": 3.1, \"\"g_value\"\": 0.76, \"\"hemie_bundle\"\": {{\"\"kind\"\": \"\"conservatory\"\", \"\"bundle_id\"\": \"\"c\"\", \"\"role\"\": \"\"front-glazing\"\", \"\"host_wall\"\": \"\"F1 0\"\", \"\"conservatory_type\"\": \"\"non-separated\"\"}}}}\"\n", glass / 8.0);
    replace(csv, "W ext,Zone 1,", &format!("{row}W ext,Zone 1,"))
}

#[test]
fn a_window_in_a_party_wall_or_beside_an_unheated_space_is_named_and_a_conservatorys_glass_is_not()
{
    for (host, extra, wall) in [
        ("BuildingElementPartyWall", PARTY, "a party wall"),
        (
            "BuildingElementAdjacentUnconditionedSpace_Simple",
            CORRIDOR,
            "a wall to an unheated space",
        ),
    ] {
        // One added by hand to a conservatory's wall has no tag of its own: the wall's says it.
        let glass = with_glass(two_rooms_with_front_wall(host, extra), "5.2", 16.0);
        let by_hand = replace(
            glass.clone(),
            &CONSERVATORY.replace("front", "front-glazing"),
            "\"\"note\"\": \"\"\"\"",
        );
        // The tag on the window alone is not a conservatory's wall: the editor refuses it too.
        let window = replace(glass.clone(), &format!("{CONSERVATORY},"), "");
        for (label, output) in full_input_targets(&window) {
            let said = format!("W_WINDOW_IN_INNER_WALL /Zone/Zone 1/BuildingElement/Side glazing: Window 'Side glazing' is in 'G main 0', {wall}, so HEM takes it as part of that wall, with no sun. If it opens to outside air, put it in an outside wall.");
            let found = naming(&output, "Side glazing");
            assert_eq!(
                found.iter().filter(|n| n.contains(&said)).count(),
                1,
                "{label}: {found:?}"
            );
        }
        for csv in [&glass, &by_hand] {
            for (label, output) in full_input_targets(csv) {
                let found = naming(&output, "Side glazing");
                assert!(
                    !found.iter().any(|n| n.contains("Window '")),
                    "{label}: {found:?}"
                );
            }
        }
    }
}

#[test]
fn a_party_wall_that_its_glass_and_its_door_cover_is_left_out() {
    // 8 m by 2.65 m: 19.2 m² of glass and the 2 m² front door are all of its 21.2 m².
    let csv = two_rooms_with_front_wall("BuildingElementPartyWall", PARTY);
    let door = csv
        .lines()
        .find(|l| l.starts_with("Front,"))
        .unwrap()
        .to_string();
    let csv = with_glass(csv, "0", 19.2);
    // `with_glass` takes the door out: put it back in its section.
    let first = csv
        .lines()
        .find(|l| l.contains(",BuildingElementOpaque,"))
        .unwrap()
        .to_string();
    let csv = replace(csv, &format!("{first}\n"), &format!("{first}\n{door}\n"));
    for (label, output) in full_input_targets(&csv) {
        let elements = output.model["Zone"]["Zone 1"]["BuildingElement"]
            .as_object()
            .unwrap();
        assert!(!elements.contains_key("G main 0"), "{label}");
        let area: f64 = ["Side glazing", "Front"]
            .iter()
            .map(|n| elements[*n]["area"].as_f64().unwrap())
            .sum();
        assert!((area - 21.2).abs() < 1e-9, "{label}: {area}");
    }
}

#[test]
fn glass_on_a_party_side_or_beside_an_unheated_space_is_not_glass_to_outside_air() {
    for (host, extra, kind) in [
        (
            "BuildingElementPartyWall",
            PARTY,
            "BuildingElementAdjacentConditionedSpace",
        ),
        (
            "BuildingElementAdjacentUnconditionedSpace_Simple",
            CORRIDOR,
            "BuildingElementAdjacentUnconditionedSpace_Simple",
        ),
    ] {
        // All glass: 8 m by 2.65 m is 21.2 m², and the wall has nothing left. Above a dwarf wall
        // of 0.65 m: 8 m by 2 m is 16 m² of glass, and 8 m by 0.65 m is 5.2 m² of wall.
        for (net, glass) in [("", 21.2), ("0", 21.2), ("5.2", 16.0)] {
            let csv = with_glass(two_rooms_with_front_wall(host, extra), net, glass);
            for (label, output) in full_input_targets(&csv) {
                let side = element(&output, "Side glazing");
                let case = format!("{label}, {glass} m²: {side:#}");
                assert_eq!(side["type"], kind, "{case}");
                assert_eq!(side["area"], glass, "{case}");
                for key in [
                    "g_value",
                    "frame_area_fraction",
                    "window_part_list",
                    "orientation360",
                    "shading",
                ] {
                    assert!(side.get(key).is_none(), "{key}: {case}");
                }
                let elements = output.model["Zone"]["Zone 1"]["BuildingElement"]
                    .as_object()
                    .unwrap();
                // The glass to outside air is the two windows' of 2 m by 1.2 m: 4.8 m².
                let outside: f64 = elements
                    .values()
                    .filter(|e| e["type"] == "BuildingElementTransparent")
                    .map(|e| e["width"].as_f64().unwrap() * e["height"].as_f64().unwrap())
                    .sum();
                assert!((outside - 4.8).abs() < 1e-9, "{outside}: {case}");
                match elements.get("G main 0") {
                    Some(wall) => assert_eq!(wall["area"], 5.2, "{case}"),
                    None => assert_eq!(glass, 21.2, "{case}"),
                }
                // The light glass of the method, as each target states it. (The a7 schema of these
                // tests has no number, which a9 takes on an element next to a space.)
                let capacity: Value = match label {
                    "FHS a7" => "Very light".into(),
                    // A party element of the first contract is half the construction.
                    "Core" if extra == PARTY => 10_000.0.into(),
                    _ => 20_000.0.into(),
                };
                assert_eq!(side["areal_heat_capacity"], capacity, "{case}");
                if label == "FHS a7" {
                    assert_eq!(
                        naming(&output, "Side glazing"),
                        Vec::<String>::new(),
                        "{case}"
                    );
                }
                // The wall that is all glass is said to be left out, and asks for nothing.
                if glass == 21.2 && label != "Core" {
                    assert_eq!(naming(&output, "G main 0"), ["W_TARGET_INPUT /Zone/Zone 1/BuildingElement/G main 0: 'G main 0' is all openings, so it is not sent to HEM as an opaque element: its openings are."], "{case}");
                }
            }
        }
    }
}

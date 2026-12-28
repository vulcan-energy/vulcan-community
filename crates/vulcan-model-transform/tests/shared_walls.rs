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

fn core(csv: String) -> TransformOutput {
    transform_geometry_csv(TransformRequest {
        csv,
        schema_json: read("../../data/schemas/core-input.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template.json"),
        profile: ModelProfile::Core,
        conversion_profile: ConversionProfile::CurrentRustFhs,
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a9".into(),
            wrapper_version: None,
        },
        product_data: Default::default(),
    })
    .expect("Core transform")
}

/// The same rows as a new build.
fn epc_new(csv: String) -> TransformOutput {
    let new = csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
    assert_ne!(new, csv);
    epc(new)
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
        // A wall taken out whole has a notice; one that keeps its outside length has none.
        assert_eq!(
            output
                .schema_omissions
                .iter()
                .any(|n| n.message.contains("inside the dwelling")),
            model == "A_two_rooms_fhs",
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
        assert_eq!(parts, ["Main", "Ext floor"], "{model}");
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

/// The extension moved to the middle of the house's north wall, as an assessor draws it: the
/// wall runs past both ends of the line the floors share. The fault has one message, which says
/// where to split; once the wall is split there, as Split wall does, the outline closes.
#[test]
fn a_mid_wall_extension_has_one_message_and_split_and_delete_clear_it() {
    let shifted = fixture("A_shared_wall_external_epc")
        .replace(
            "\"4.000,6.000,0.000|4.000,9.000,0.000\"",
            "\"6.000,6.000,0.000|6.000,9.000,0.000\"",
        )
        .replace(
            "\"4.000,9.000,0.000|0.000,9.000,0.000\"",
            "\"6.000,9.000,0.000|2.000,9.000,0.000\"",
        )
        .replace(
            "\"0.000,9.000,0.000|0.000,6.000,0.000\"",
            "\"2.000,9.000,0.000|2.000,6.000,0.000\"",
        )
        .replace(
            "\"3.000,9.000,0.000|1.000,9.000,0.000\"",
            "\"5.000,9.000,0.000|3.000,9.000,0.000\"",
        )
        .replace(
            "\"0.000,6.000,0.000|4.000,6.000,0.000|4.000,9.000,0.000|0.000,9.000,0.000\"",
            "\"2.000,6.000,0.000|6.000,6.000,0.000|6.000,9.000,0.000|2.000,9.000,0.000\"",
        )
        .replace(
            "\"0.000,6.000,1.000|4.000,6.000,1.000|4.000,9.000,1.000|0.000,9.000,1.000\"",
            "\"2.000,6.000,1.000|6.000,6.000,1.000|6.000,9.000,1.000|2.000,9.000,1.000\"",
        );
    let outline = |output: &TransformOutput| -> Vec<String> {
        output
            .validation
            .errors
            .iter()
            .filter(|e| e.message.contains("join end to end") || e.code == "E_SHARED_WALL")
            .map(|e| e.message.clone())
            .collect()
    };
    let before = outline(&epc(shifted.clone()));
    assert_eq!(before.len(), 1, "{before:#?}");
    assert!(
        before[0]
            .ends_with("Use Split wall on 'G main 2' at the end of each of 'G ext 1', 'G ext 3'."),
        "{before:#?}"
    );
    // Split wall at each end: the wall keeps the piece before the point, a new wall takes the rest.
    let split = shifted.replace(
        "G main 2,Zone 1,BuildingElementOpaque,21.20,90,8.00,2.65,0,0,FALSE,FALSE,,\"8.000,6.000,0.000|0.000,6.000,0.000\",",
        "G main 2,Zone 1,BuildingElementOpaque,5.30,90,2.00,2.65,0,0,FALSE,FALSE,,\"8.000,6.000,0.000|6.000,6.000,0.000\",\n\
         G main 2 (2),Zone 1,BuildingElementOpaque,10.60,90,4.00,2.65,0,0,FALSE,FALSE,,\"6.000,6.000,0.000|2.000,6.000,0.000\",\n\
         G main 2 (3),Zone 1,BuildingElementOpaque,5.30,90,2.00,2.65,0,0,FALSE,FALSE,,\"2.000,6.000,0.000|0.000,6.000,0.000\",",
    );
    assert_ne!(split, shifted);
    assert!(outline(&epc(split.clone())).is_empty());
    // Then delete the piece behind the extension, as the guide says: no message stays.
    let deleted = split
        .lines()
        .filter(|row| !row.starts_with("G main 2 (2),"))
        .collect::<Vec<_>>()
        .join("\n");
    assert_ne!(deleted, split);
    let errors: Vec<String> = epc(deleted)
        .validation
        .errors
        .iter()
        .map(|e| format!("{}: {}", e.code, e.message))
        .collect();
    assert!(errors.is_empty(), "{errors:#?}");
}

/// The extension drawn against the house's north wall, with both ground floors to the inner faces
/// of 0.3 m walls, 0.3 m apart. FHS gets the outline, 90.1 m² (before: 100.7 m², the 4 m between
/// the rooms counted outside); an existing building's parts meet with no wall there, as when the
/// floors are drawn to the walls' lines.
#[test]
fn floors_drawn_to_the_inner_faces_convert_as_floors_drawn_to_the_walls() {
    let inner = |csv: String| {
        let moved = csv
            .replace(
                "\"0.000,0.000,0.000|8.000,0.000,0.000|8.000,6.000,0.000|0.000,6.000,0.000\"",
                "\"0.150,0.150,0.000|7.850,0.150,0.000|7.850,5.850,0.000|0.150,5.850,0.000\"",
            )
            .replace(
                "\"0.000,6.000,0.000|4.000,6.000,0.000|4.000,9.000,0.000|0.000,9.000,0.000\"",
                "\"0.150,6.150,0.000|3.850,6.150,0.000|3.850,8.850,0.000|0.150,8.850,0.000\"",
            );
        assert_eq!(moved.matches("5.850,0.000").count(), 2);
        assert_eq!(moved.matches("6.150,0.000").count(), 2);
        moved
    };
    let area = ground_storey_wall_area(&fhs(inner(fixture("A_shared_wall_external_fhs"))));
    assert!((area - 90.1).abs() < 1e-6, "{area}");

    let drawn = epc(fixture("A_shared_wall_external_epc"));
    let output = epc(inner(fixture("A_shared_wall_external_epc")));
    let messages = |o: &TransformOutput| -> Vec<String> {
        let errors = o.validation.errors.iter();
        errors
            .map(|e| format!("{}: {}", e.code, e.message))
            .collect()
    };
    assert_eq!(messages(&output), messages(&drawn));
    let walls = |o: &TransformOutput| {
        let parts = &o.model["Zone"]["building_parts"];
        [&parts["Main"]["walls"], &parts["Ext floor"]["walls"]].map(|w| w.clone())
    };
    assert_eq!(walls(&output), walls(&drawn));
}

/// The house's floor drawn as five rooms round a hall with no outside wall: 0 m is the hall's own
/// length, and HEM gets the whole floor, 60 m² and 24 + 10 = 34 m, on each, as with the floor drawn
/// whole. With 0 m on every room, HEM would stop (its schema needs more than 0 m), so the
/// converter names each floor, once. An existing building's perimeter is HEMIE's own.
#[test]
fn a_room_with_no_outside_wall_is_a_piece_of_the_whole_floor() {
    let rooms = |csv: String, lengths: [f64; 6]| {
        let row = csv.lines().find(|l| l.starts_with("Main floor,")).unwrap();
        let (head, rest) = row.split_once("48.00,0,0,24,").unwrap();
        let (before, points) = rest.split_once('"').unwrap();
        let extra = points.split_once('"').unwrap().1;
        let floors = [
            ("Living", [0, 0, 6, 2]),
            ("Kitchen", [6, 0, 8, 4]),
            ("Dining", [2, 4, 8, 6]),
            ("Study", [0, 2, 2, 6]),
            ("Hall", [2, 2, 6, 4]),
        ];
        let rows: Vec<String> = floors
            .iter()
            .zip(lengths)
            .map(|((name, [x0, y0, x1, y1]), p)| {
                format!(
                    "{}{},0,0,{p},{before}\"{x0},{y0},0|{x1},{y0},0|{x1},{y1},0|{x0},{y1},0\"{extra}",
                    head.replace("Main floor", name),
                    (x1 - x0) * (y1 - y0),
                )
            })
            .collect();
        csv.replace(row, &rows.join("\n"))
            .replace("12.00,0,0,10,", &format!("12.00,0,0,{},", lengths[5]))
    };
    let perimeter_errors = |output: &TransformOutput| -> Vec<String> {
        let errors = output.validation.errors.iter();
        errors
            .filter(|e| {
                // A message on the floor itself, its perimeter or its U-value.
                let mut path = e
                    .path
                    .trim_start_matches("/Zone/Zone 1/BuildingElement/")
                    .split('/');
                let floors = ["Living", "Kitchen", "Dining", "Study", "Hall", "Ext floor"];
                path.next().is_some_and(|name| floors.contains(&name))
                    && matches!(path.next(), None | Some("perimeter" | "u_value"))
            })
            .inspect(|e| assert!(e.path.ends_with("/perimeter"), "{e:?}"))
            .map(|e| e.message.clone())
            .collect()
    };
    let new_build = fixture("A_shared_wall_external_epc")
        .replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
    // The floor calculation too: a floor that states no U-value says the same one thing.
    let derived = fixture("A_shared_wall_external_fhs")
        .replace("\"\"u_value\"\": 0.5, \"\"thermal_res", "\"\"thermal_res");
    type Run = fn(String) -> TransformOutput;
    let runs: [(Run, String); 3] = [
        (fhs, fixture("A_shared_wall_external_fhs")),
        (fhs, derived),
        (epc, new_build),
    ];
    for (run, csv) in runs {
        let output = run(rooms(csv.clone(), [8.0, 6.0, 6.0, 4.0, 0.0, 10.0]));
        assert_eq!(perimeter_errors(&output), [""; 0]);
        let whole = run(csv.clone());
        for name in ["Living", "Kitchen", "Dining", "Study", "Hall", "Ext floor"] {
            let floor = &output.model["Zone"]["Zone 1"]["BuildingElement"][name];
            assert_eq!(floor["perimeter"], 34.0, "{name}: {floor}");
            assert_eq!(floor["total_area"], 60.0, "{name}: {floor}");
            let as_one = &whole.model["Zone"]["Zone 1"]["BuildingElement"]["Main floor"];
            assert_eq!(floor["u_value"], as_one["u_value"], "{name}");
        }
        let messages = perimeter_errors(&run(rooms(csv, [0.0; 6])));
        assert_eq!(messages.len(), 6, "{messages:#?}");
        assert!(messages.iter().any(|m| m == "Ground floor 'Hall': the exposed perimeter of the whole floor is 0 m, and HEM needs more than 0 m. Make sure that the floor has an outside wall or a wall to an unheated space, or enter the exposed perimeter."), "{messages:#?}");
    }
    let existing = epc(rooms(fixture("A_shared_wall_external_epc"), [0.0; 6]));
    assert_eq!(perimeter_errors(&existing), [""; 0]);
}

/// The same drawing as a new build on HEM:EPC: the area the editor
/// shows in Envelope area is the one that goes to the run, without the 4 m x 2.65 m = 10.6 m² of
/// wall between the rooms. With an area typed from the test report, that goes to the run, and the
/// drawing's stays for the editor to go back to.
#[test]
fn a_new_builds_shown_envelope_area_is_the_one_the_run_takes() {
    let new_build = |csv: &str| epc_new(csv.to_string());
    let shown = |output: &TransformOutput| {
        let mut areas = output
            .derived_defaults
            .iter()
            .filter(|d| d.path == "/InfiltrationVentilation/Leaks" && d.field == "env_area");
        let found = areas.next().expect("an envelope area to show");
        assert!(areas.next().is_none());
        (found.value.as_f64().unwrap(), found.stated)
    };
    let sent = |output: &TransformOutput| {
        output.model["InfiltrationVentilation"]["Leaks"]["env_area"]
            .as_f64()
            .unwrap()
    };
    let csv = fixture("A_shared_wall_external_epc");
    let output = new_build(&csv);
    assert_eq!(shown(&output), (sent(&output), false));
    // Walls 34 x 2.65 and 28 x 2.65, the door 2, roofs 24 + 24 + 12, windows 2 x 2.4, floors 48 + 12.
    let by_hand = 90.1 + 74.2 + 2.0 + 60.0 + 4.8 + 60.0;
    assert!((sent(&output) - by_hand).abs() < 1e-6, "{}", sent(&output));

    // Areas in whole square centimetres: a wall 0.17, a window 0.03 and a roof 0.11 m² larger make
    // 291.1 + 0.31 = 291.41 m², with no last digits of the sum (291.40999999999997) in the report.
    let mut uneven = csv.clone();
    for (from, to) in [
        ("21.20,90,8.00,2.65", "21.37,90,8.00,2.65"),
        (",2.40,90", ",2.43,90"),
        (",12.00,0,1", ",12.11,0,1"),
    ] {
        assert!(uneven.contains(from));
        uneven = uneven.replacen(from, to, 1);
    }
    let uneven = new_build(&uneven);
    assert_eq!((sent(&uneven), shown(&uneven).0), (291.41, 291.41));

    let typed = new_build(&csv.replace(
        "AirPermeability_test_result,4",
        "AirPermeability_test_result,4\nAirPermeability_env_area,150",
    ));
    assert_eq!(sent(&typed), 150.0);
    assert_eq!(shown(&typed), (shown(&output).0, true));
}

/// Each error that names two walls drawn over each other: its path and message.
fn doubled(output: &TransformOutput) -> Vec<String> {
    let errors = output.validation.errors.iter();
    errors
        .filter(|e| e.message.contains("are on one line and overlap"))
        .map(|e| format!("{}: {}", e.path, e.message))
        .collect()
}

/// `fixture` with `rows` added after its row that starts with `after`.
fn with_rows(fixture: &str, after: &str, rows: &str) -> String {
    let at = fixture.find(after).expect("the row to add after");
    let end = at + fixture[at..].find('\n').unwrap() + 1;
    format!("{}{rows}\n{}", &fixture[..end], &fixture[end..])
}

/// A row for an external wall from `x[0]` to `x[1]` at `y`, along the house's south wall ('G main 0', y 0,
/// x 0 to 8), with that wall's other values.
fn south_wall(csv: &str, name: &str, x: [f64; 2], y: f64, height: f64, base: f64) -> String {
    let row = csv
        .lines()
        .find(|l| l.starts_with("G main 0,"))
        .expect("G main 0");
    let start = row.find('"').unwrap();
    let after = start + row[start + 1..].find('"').unwrap() + 2;
    let width = f64::abs(x[1] - x[0]);
    format!(
        "{name},Zone 1,BuildingElementOpaque,{},90,{width},{height},180,{base},FALSE,FALSE,,\"{},{y},0|{},{y},0\"{}",
        width * height, x[0], x[1], &row[after..]
    )
}

/// Two outside walls drawn over each other go to HEM as two, so the run stops and names both
/// (before: a copied wall's area counted twice with no message). No other test checks one storey's
/// walls against each other.
#[test]
fn a_wall_drawn_over_another_stops_the_run() {
    let house = fixture("A_two_rooms_fhs");
    assert!(doubled(&fhs(house.clone())).is_empty());
    let with = |x: [f64; 2], y: f64, height: f64, base: f64| {
        let row = south_wall(&house, "Copy", x, y, height, base);
        doubled(&fhs(with_rows(&house, "G main 0,", &row)))
    };
    let said = |length: &str| {
        vec![format!("/Zone/Zone 1/BuildingElement/Copy: Walls 'G main 0' and 'Copy' are on one line and overlap for {length} m, so HEM counts that wall area twice. Delete one wall, or end each wall where the other starts.")]
    };
    // A copy, a copy drawn the other way and 1 cm off the line, a piece, and a piece past the corner.
    assert_eq!(with([0.0, 8.0], 0.0, 2.65, 0.0), said("8"));
    assert_eq!(with([8.0, 0.0], 0.01, 2.65, 0.0), said("8"));
    assert_eq!(with([1.0, 4.0], 0.0, 2.65, 0.0), said("3"));
    assert_eq!(with([6.0, 9.0], 0.0, 2.65, 0.0), said("2"));
    // Over part of its height.
    assert_eq!(with([0.0, 8.0], 0.0, 1.0, 1.0), said("8"));
    // Above it, beside it within the rounding, and 0.1 m apart (the two faces of a wall): not over it.
    for (x, y, base) in [
        ([0.0, 8.0], 0.0, 2.65),
        ([0.0, 8.0], 0.0, 2.62),
        ([0.0, 1.0], 0.0, 2.57),
        ([8.0, 9.0], 0.0, 0.0),
        ([7.97, 9.0], 0.0, 0.0),
        ([0.0, 8.0], 0.1, 0.0),
    ] {
        assert_eq!(with(x, y, 2.65, base), [""; 0], "{x:?} {y} {base}");
    }
}

/// A sheltered or party wall over a piece of an external wall is the same fault; an internal wall
/// there goes to no outside, so it is not.
#[test]
fn each_kind_of_outside_wall_over_another_stops_the_run() {
    let house = fixture("A_two_rooms_fhs");
    for (kind, extra, stops) in [
        (
            "BuildingElementAdjacentUnconditionedSpace_Simple",
            r#"{""u_value"":0.6,""thermal_resistance_unconditioned_space"":0.5,""areal_heat_capacity"":""Medium"",""mass_distribution_class"":""I: Mass concentrated at internal side""}"#,
            true,
        ),
        (
            "BuildingElementPartyWall",
            r#"{""u_value"":0.2,""party_wall_cavity_type"":""filled_sealed"",""party_wall_lining_type"":""wet_plaster""}"#,
            true,
        ),
        (
            "BuildingElementAdjacentConditionedSpace",
            r#"{""u_value"":0.6}"#,
            false,
        ),
    ] {
        let row = format!("Piece,Zone 1,{kind},7.95,90,3,2.65,0,,\"1,0,0|4,0,0\",\"{extra}\"");
        let csv = with_rows(&house, "Internal floor,", &row);
        let found = doubled(&fhs(csv));
        assert_eq!(found.len(), usize::from(stops), "{kind}: {found:?}");
    }
}

/// `pts` turned by the angle whose cosine and sine are given, 40 m clear of the house and rounded to the centimetre, on storey `z`.
fn plan_cell(pts: &[[f64; 2]], [cos, sin]: [f64; 2], z: i64) -> String {
    let point = |[x, y]: &[f64; 2]| {
        let (x, y) = (40.0 + x * cos - y * sin, 40.0 + x * sin + y * cos);
        format!("{x:.2},{y:.2},{z}")
    };
    pts.iter().map(point).collect::<Vec<_>>().join("|")
}

fn rect(x: [f64; 2], y: [f64; 2]) -> Vec<[f64; 2]> {
    vec![[x[0], y[0]], [x[1], y[0]], [x[1], y[1]], [x[0], y[1]]]
}

/// A floor named `name` of `kind`: a ground floor type (it states no height), or an element type drawn facing down.
fn floor_row(name: &str, kind: &str, coords: &str, base: f64, extra: &str) -> String {
    let extra = format!(
        r#""{{""u_value"":0.5,""areal_heat_capacity"":""Medium"",""mass_distribution_class"":""I: Mass concentrated at internal side""{extra}}}""#
    );
    match kind {
        "BuildingElementOpaque" => {
            format!("{name},Zone 1,{kind},10,180,,,0,{base},FALSE,FALSE,,\"{coords}\",{extra}")
        }
        k if k.starts_with("BuildingElement") => {
            format!("{name},Zone 1,{kind},10,180,,,{base},,\"{coords}\",{extra}")
        }
        _ => format!(
            "{name},Zone 1,BuildingElementGround,10,0,0,10,{kind},,0.3,,\"{coords}\",{extra}"
        ),
    }
}

/// The overlap errors of the two-room house with these floors added: the same on every target.
fn doubled_floors(rows: &[(&str, String)]) -> Vec<String> {
    let said = |csv: String, run: fn(String) -> TransformOutput| {
        let csv = rows.iter().rev().fold(csv, |csv, (kind, row)| {
            let after = match *kind {
                "BuildingElementOpaque" => "G main 0,",
                k if k.starts_with("BuildingElement") => "Internal floor,",
                _ => "Ext floor,",
            };
            with_rows(&csv, after, row)
        });
        overlaps(&run(csv))
    };
    let found = said(fixture("A_two_rooms_fhs"), fhs);
    assert_eq!(said(fixture("A_two_rooms_fhs"), core), found);
    assert_eq!(said(fixture("A_two_rooms_epc"), epc), found);
    assert_eq!(said(fixture("A_two_rooms_epc"), epc_new), found);
    found
}

fn overlaps(output: &TransformOutput) -> Vec<String> {
    let errors = output.validation.errors.iter();
    let found = errors.filter(|e| e.message.starts_with("Floors '"));
    found
        .map(|e| format!("{} {}: {}", e.code, e.path, e.message))
        .collect()
}

fn overlap_of(area: &str) -> Vec<String> {
    vec![format!("E_SHARED_FLOOR /Zone/Zone 1/BuildingElement/B: Floors 'A' and 'B' overlap by {area} m², so HEM counts that floor area twice. Delete one floor, or end each floor where the other starts. If one floor is higher, enter its base height.")]
}

const SLAB: &str = "Slab_no_edge_insulation";
const EXPOSED: &str = "BuildingElementOpaque";
const TO_SPACE: &str = "BuildingElementAdjacentUnconditionedSpace_Simple";
const INTERNAL: &str = "BuildingElementAdjacentConditionedSpace";

/// Two floors over the same ground both go to HEM, so the run stops and names both (before: a copied floor doubled the
/// floor heat loss with no message). Floors that only touch run. No other test checks a storey's floors against each other.
#[test]
fn a_floor_drawn_over_another_stops_the_run() {
    let house = rect([0.0, 8.0], [0.0, 6.0]);
    // An L of 8 x 6 less 4 x 3 at its north-east corner: 36 m².
    let l = vec![
        [0.0, 0.0],
        [8.0, 0.0],
        [8.0, 3.0],
        [4.0, 3.0],
        [4.0, 6.0],
        [0.0, 6.0],
    ];
    // Square to the axes, and turned 36.87° (3-4-5), where whole metres stay whole centimetres.
    for turn in [[1.0, 0.0], [0.8, 0.6]] {
        let both = |a: &[[f64; 2]], b: &[[f64; 2]]| {
            let row = |name, pts| {
                (
                    SLAB,
                    floor_row(name, SLAB, &plan_cell(pts, turn, 0), 0.0, ""),
                )
            };
            doubled_floors(&[row("A", a), row("B", b)])
        };
        let tells = |a: &[[f64; 2]], b: &[[f64; 2]], by_hand: &str| {
            assert_eq!(both(a, b), overlap_of(by_hand), "{turn:?}: {a:?} {b:?}");
        };
        tells(&house, &house, "48");
        tells(
            &house,
            &house.iter().rev().copied().collect::<Vec<_>>(),
            "48",
        );
        // 1 m over it; inside it, clear of its edges and on one; the L and a rectangle over 1 m of its foot.
        tells(&house, &rect([7.0, 12.0], [0.0, 6.0]), "6");
        tells(&house, &rect([2.0, 4.0], [2.0, 5.0]), "6");
        tells(&rect([2.0, 4.0], [2.0, 5.0]), &house, "6");
        tells(&house, &rect([0.0, 2.0], [2.0, 5.0]), "6");
        tells(&l, &l, "36");
        tells(&l, &rect([4.0, 8.0], [2.0, 6.0]), "4");
        // Beside it, 2 cm and 0.7 m over it (both floors at `floor_reach_m`), corner to corner, in the notch of the L, and apart.
        for (a, b) in [
            (&house, rect([8.0, 12.0], [0.0, 6.0])),
            (&house, rect([7.98, 12.0], [0.0, 6.0])),
            (&house, rect([7.3, 12.0], [0.0, 6.0])),
            (&house, rect([8.0, 12.0], [6.0, 9.0])),
            (&l, rect([4.0, 8.0], [3.0, 6.0])),
            (&house, rect([20.0, 24.0], [0.0, 6.0])),
        ] {
            assert_eq!(both(a, &b), [""; 0], "{turn:?}: {b:?}");
        }
    }
}

/// Each kind of floor to the outside counts; the floor of another storey, a floor between two rooms (over an
/// outside one, or a mezzanine), and the floor of a bay, dormer or conservatory, which its part joins, do not.
#[test]
fn each_kind_of_floor_over_another_stops_the_run() {
    let pair = |(a, z): (&'static str, i64), (b, y): (&'static str, i64), extra: &str| {
        let at = |z| plan_cell(&rect([0.0, 4.0], [0.0, 3.0]), [1.0, 0.0], z);
        doubled_floors(&[
            (a, floor_row("A", a, &at(z), 2.65 * z as f64, "")),
            (b, floor_row("B", b, &at(y), 2.65 * y as f64, extra)),
        ])
    };
    let party = r#",""_vulcan_ui_party_element"":true"#;
    // The errors name the row that comes later in the file: ground floors, then exposed floors, then the others.
    for (a, b, extra) in [
        ((SLAB, 0), ("Suspended_floor", 0), ""),
        (("Heated_basement", -1), ("Heated_basement", -1), ""),
        ((EXPOSED, 1), (EXPOSED, 1), ""),
        ((TO_SPACE, 1), (TO_SPACE, 1), ""),
        ((SLAB, 0), (EXPOSED, 0), ""),
        ((EXPOSED, 1), (TO_SPACE, 1), ""),
        ((EXPOSED, 1), (INTERNAL, 1), party),
    ] {
        assert_eq!(pair(a, b, extra), overlap_of("12"), "{a:?} {b:?}");
    }
    let bay = r#",""hemie_bundle"":{""kind"":""bay"",""bundle_id"":""b"",""role"":""floor""}"#;
    for (a, b, extra) in [
        ((SLAB, 0), (SLAB, 1), ""),
        (("Heated_basement", -1), (SLAB, 0), ""),
        ((SLAB, 0), (INTERNAL, 1), ""),
        ((SLAB, 0), (INTERNAL, 0), ""),
        ((EXPOSED, 1), (INTERNAL, 1), ""),
        // A first floor with a mezzanine or a loft floor put on its storey, which can state no height.
        ((INTERNAL, 1), (INTERNAL, 1), ""),
        ((EXPOSED, 1), (EXPOSED, 1), bay),
    ] {
        assert_eq!(pair(a, b, extra), [""; 0], "{a:?} {b:?}");
    }
}

/// A floor counts another's ground only at its height: a floor raised 1.2 m that oversails the ground floor runs, and one
/// at the ground's height does not. A ceiling (pitch 0) under its floor, and a mezzanine that states its height, run too.
#[test]
fn a_floor_over_another_at_its_own_height_runs() {
    let at = |x: [f64; 2], z| plan_cell(&rect(x, [0.0, 3.0]), [1.0, 0.0], z);
    let ground = (SLAB, floor_row("A", SLAB, &at([0.0, 6.0], 0), 0.0, ""));
    let raised = |base| {
        (
            EXPOSED,
            floor_row("B", EXPOSED, &at([4.0, 9.0], 0), base, ""),
        )
    };
    assert_eq!(doubled_floors(&[ground.clone(), raised(1.2)]), [""; 0]);
    assert_eq!(doubled_floors(&[ground, raised(0.0)]), overlap_of("6"));
    let first = || {
        (
            INTERNAL,
            floor_row("A", INTERNAL, &at([0.0, 6.0], 1), 2.65, ""),
        )
    };
    let mezzanine = floor_row("B", INTERNAL, &at([0.0, 3.0], 1), 5.0, "");
    let ceiling = floor_row("B", INTERNAL, &at([0.0, 6.0], 1), 2.65, "").replace(",180,", ",0,");
    for second in [mezzanine, ceiling] {
        assert_eq!(doubled_floors(&[first(), (INTERNAL, second)]), [""; 0]);
    }
}

/// Two rooms whose floors both go past the wall between them, up to the far face of a thick wall, run.
#[test]
fn floors_drawn_to_the_far_faces_of_their_wall_run() {
    for past in [0.175, 0.3, 0.35] {
        let row = |name, y| {
            let plan = plan_cell(&rect([0.0, 40.0], y), [1.0, 0.0], 0);
            (SLAB, floor_row(name, SLAB, &plan, 0.0, ""))
        };
        let rows = [row("A", [0.0, 6.0 + past]), row("B", [6.0 - past, 9.0])];
        assert_eq!(doubled_floors(&rows), [""; 0], "{past}");
    }
}

/// A home with a bay, a dormer or a conservatory, as the editor saved it, runs.
#[test]
fn the_floors_of_a_bay_a_dormer_and_a_conservatory_run() {
    const ROOFS: &str = "../../packages/geometry-editor/src/geometry/__fixtures__/roofs";
    for (home, part) in [
        ("tests/fixtures/saved_bays/box_pitched.csv".into(), "bay"),
        (format!("{ROOFS}/bungalow_rir_dormer.csv"), "dormer_bundle"),
        (
            "tests/fixtures/conservatory_walls/whole_wall.csv".into(),
            "conservatory",
        ),
    ] {
        let csv = read(&home);
        assert!(csv.contains(part), "{home}");
        for run in [fhs, epc, core] {
            assert_eq!(overlaps(&run(csv.clone())), [""; 0], "{home}");
        }
    }
}

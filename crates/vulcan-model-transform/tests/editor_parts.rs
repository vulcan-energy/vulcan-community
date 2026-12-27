// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Parts the editor places from ordinary elements (a conservatory, a flat dormer), through the
//! full-input conversions that read no part form: FHS and a HEM:EPC new build.

use serde_json::Value;
use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformOutput, TransformRequest,
    VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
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

/// The errors that name an element of the part: only inputs the user enters on any element
/// (fabric values, colour). The existing-building fixtures leave those to the age band.
fn member_errors(output: &TransformOutput, prefix: &str) -> Vec<String> {
    output
        .validation
        .errors
        .iter()
        .filter(|e| {
            e.path
                .starts_with(&format!("/Zone/Zone 1/BuildingElement/{prefix}"))
        })
        .filter(|e| {
            !(e.code == "E_REQUIRED_INPUT"
                || e.code == "E_EPC_GROUND_JUNCTION_PSI"
                || e.code == "E_EPC_SOLAR_ABSORPTION"
                || (e.code == "E026" && e.message.ends_with("is a required property")))
        })
        .map(|e| format!("{} {}: {}", e.code, e.path, e.message))
        .collect()
}

fn elements(output: &TransformOutput) -> &serde_json::Map<String, Value> {
    output.model["Zone"]["Zone 1"]["BuildingElement"]
        .as_object()
        .unwrap()
}

/// The dual-roof conservatory the editor placed on a bungalow's south wall (`Wall (S)`, 11.08 m),
/// 3.6 m along it: its walls, glazing, roof slopes and floor are ordinary elements, entered as
/// drawn on FHS and on a HEM:EPC new build, and the span it adjoins is out of the wall.
#[test]
fn a_conservatory_converts_as_ordinary_elements_on_fhs_and_an_epc_new_build() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/bungalow_conservatory_dual.csv");
    let new_build = csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
    for (target, output) in [("FHS", fhs(csv)), ("EPC new build", epc(new_build))] {
        assert_eq!(
            member_errors(&output, "Conservatory"),
            Vec::<String>::new(),
            "{target}"
        );
        let els = elements(&output);
        for (name, kind) in [
            ("Conservatory 1 front", "BuildingElementOpaque"),
            ("Conservatory 1 left side", "BuildingElementOpaque"),
            ("Conservatory 1 right side", "BuildingElementOpaque"),
            ("Conservatory 1 roof left", "BuildingElementOpaque"),
            ("Conservatory 1 roof right", "BuildingElementOpaque"),
            ("Conservatory 1 front glazing", "BuildingElementTransparent"),
            (
                "Conservatory 1 roof glazing left",
                "BuildingElementTransparent",
            ),
            ("Conservatory 1 floor", "BuildingElementGround"),
        ] {
            assert_eq!(els[name]["type"], kind, "{target}: {name}");
        }
        assert_eq!(els["Conservatory 1 floor"]["area"], 10.8, "{target}");
        // Wall (S) less the 3.6 m span, in two pieces: 7.48 m of 2.4 m wall.
        let host = els["Wall (S)"]["area"].as_f64().unwrap()
            + els["Wall (S) (2)"]["area"].as_f64().unwrap();
        assert!((host - 7.48 * 2.4).abs() < 0.02, "{target}: {host}");
    }
}

/// On FHS a conservatory floor under 5 m² is refused with one message naming the conservatory
/// floor size rule, not the schema's size limit on each of its area fields. A HEM:EPC new build
/// keeps it.
#[test]
fn a_small_conservatory_floor_is_refused_once_with_the_size_rule() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/bungalow_conservatory_dual.csv").replace(
        "Conservatory 1 floor,Zone 1,BuildingElementGround,10.8,",
        "Conservatory 1 floor,Zone 1,BuildingElementGround,4.2,",
    );
    let new_build = csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
    let errors = |output: &TransformOutput| -> Vec<(String, String)> {
        output
            .validation
            .errors
            .iter()
            .filter(|e| {
                e.path
                    .starts_with("/Zone/Zone 1/BuildingElement/Conservatory 1 floor")
            })
            .map(|e| (e.code.clone(), e.message.clone()))
            .collect()
    };
    assert_eq!(
        errors(&fhs(csv)),
        [(
            "E_CONSERVATORY_FLOOR_SMALL".to_string(),
            "Conservatory floor 'Conservatory 1 floor' is 4.2 m². HEM takes no floor under 5 m². Make the conservatory larger.".to_string()
        )],
        "FHS"
    );
    // HEM:EPC takes any floor area above 0: the floor stays as drawn.
    let output = epc(new_build);
    assert_eq!(errors(&output), Vec::new(), "EPC new build");
    assert_eq!(elements(&output)["Conservatory 1 floor"]["area"], 4.2);
}

/// The bungalow conservatory with the internal wall the editor keeps in the span it takes out of
/// `Wall (S)` (U 0.18, capacity 190000), as the editor saves it (partRoof.test.ts checks the row).
fn with_kept_wall(csv: &str) -> String {
    format!(
        "{csv}\n{}",
        read("../../apps/cli/src/__tests__/fixtures/bungalow_conservatory_kept_wall.csv")
    )
}

/// FHS and a HEM:EPC new build take the conservatory's kept internal wall as any drawn internal
/// wall: thermal mass with the host wall's whole construction, once. Its R is the host's
/// construction resistance (1/0.18 − Rsi − Rse = 5.3831, not 10.77) and its capacity the host's
/// (190000 on the EPC, not 380000).
/// The existing building leaves it out (HEMIE sets the internal wall mass from the floor area),
/// with one notice and no other change.
#[test]
fn a_conservatorys_kept_internal_wall_is_thermal_mass_off_the_existing_building() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/bungalow_conservatory_dual.csv");
    let new_build = csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
    // FHS a9 states areal heat capacity as a class: the row with the host wall's class.
    let class = |csv: String| {
        csv.replace(
            r#""areal_heat_capacity"":190000"#,
            r#""areal_heat_capacity"":""Medium"""#,
        )
    };
    for (target, without, with, capacity) in [
        (
            "FHS",
            fhs(csv.clone()),
            fhs(class(with_kept_wall(&csv))),
            serde_json::json!("Medium"),
        ),
        (
            "EPC new build",
            epc(new_build.clone()),
            epc(with_kept_wall(&new_build)),
            serde_json::json!(190000),
        ),
    ] {
        assert_eq!(
            member_errors(&with, "Conservatory"),
            Vec::<String>::new(),
            "{target}"
        );
        let (before, after) = (elements(&without), elements(&with));
        let added: Vec<&String> = after.keys().filter(|k| !before.contains_key(*k)).collect();
        assert_eq!(added, ["Conservatory 1 internal wall"], "{target}");
        let wall = &after["Conservatory 1 internal wall"];
        assert_eq!(
            wall["type"], "BuildingElementAdjacentConditionedSpace",
            "{target}"
        );
        assert_eq!(wall["area"], 8.64, "{target}");
        assert_eq!(wall["pitch"], 90, "{target}");
        assert_eq!(wall["thermal_resistance_construction"], 5.3831, "{target}");
        assert_eq!(wall["areal_heat_capacity"], capacity, "{target}");
        assert!(wall.get("u_value").is_none(), "{target}: {wall}");
        assert_eq!(
            wall["mass_distribution_class"], before["Wall (S)"]["mass_distribution_class"],
            "{target}"
        );
        // Every other element is as it was.
        for (name, element) in before {
            assert_eq!(&after[name], element, "{target}: {name}");
        }
    }
    // The existing building, with the window fabric the base model leaves to each window.
    let existing = csv.replacen(
        "IsExistingBuilding,TRUE",
        "HEMIE_construction_window,\"{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"double\"\",\"\"glazing_gap\"\":16}\"\nIsExistingBuilding,TRUE",
        1,
    );
    let (without, with) = (epc(existing.clone()), epc(with_kept_wall(&existing)));
    let errors = |o: &TransformOutput| -> Vec<String> {
        o.validation
            .errors
            .iter()
            .map(|e| e.message.clone())
            .collect()
    };
    assert_eq!(errors(&with), errors(&without));
    assert!(without.model.as_object().is_some_and(|m| !m.is_empty()));
    assert_eq!(with.model, without.model);
    let notices = |o: &TransformOutput| -> Vec<String> {
        o.schema_omissions
            .iter()
            .map(|n| n.message.clone())
            .collect()
    };
    let added: Vec<String> = notices(&with)
        .into_iter()
        .filter(|n| !notices(&without).contains(n))
        .collect();
    assert_eq!(added, ["HEM:EPC does not use the internal wall. It sets the internal wall mass from the floor area."]);
}

/// A conservatory open to the home with 2.0 m eaves on the bungalow's 2.4 m south wall, as the editor saves it: over its
/// 3 m, the outside wall above the eaves is 3 × 0.4 less a 1 × 0.3 m window, and the internal wall is 3 × 2.0. One across
/// the whole 11.08 m wall leaves 11.08 × 0.4 outside.
#[test]
fn the_wall_above_a_conservatory_open_to_the_home_is_an_outside_wall_off_the_existing_building() {
    for (fixture, above, inside) in [("high_window", 0.9, 6.0), ("whole_wall", 4.43, 22.16)] {
        let csv = read(&format!("tests/fixtures/conservatory_walls/{fixture}.csv"));
        let new_build = csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
        for (target, output) in [("FHS", fhs(csv)), ("EPC new build", epc(new_build))] {
            // The editor's tags of a part, and the thermal bridge lines it holds in one, stay out of HEM's input.
            let said = serde_json::to_string(&output).unwrap();
            for tag in ["hemie_bundle", "hemie_host_split"] {
                assert!(!said.contains(tag), "{fixture} {target}: {tag}");
            }
            let elements = elements(&output);
            for member in ["Conservatory 1 internal wall", "Wall (S)"] {
                assert_eq!(
                    member_errors(&output, member),
                    Vec::<String>::new(),
                    "{fixture} {target}"
                );
            }
            let strip = &elements["Wall (S) over the conservatory"];
            assert_eq!(strip["type"], "BuildingElementOpaque", "{fixture} {target}");
            let area = strip["area"].as_f64().unwrap();
            assert!((area - above).abs() < 0.006, "{fixture} {target}: {area}");
            assert_eq!(
                elements["Conservatory 1 internal wall"]["area"], inside,
                "{fixture} {target}"
            );
        }
    }
}

/// The flat dormer the dormer tool placed on the vaulted bungalow roof (pitch 30°): a front wall,
/// two cheeks, a flat roof and a window, entered as drawn on FHS and on a HEM:EPC new build.
#[test]
fn a_flat_dormer_converts_as_ordinary_elements_on_fhs_and_an_epc_new_build() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/bungalow_flat_dormer.csv");
    let new_build = csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
    for (target, output) in [("FHS", fhs(csv)), ("EPC new build", epc(new_build))] {
        let dormer = "Roof 1 Wall (S) slope Flat Dormer";
        assert_eq!(
            member_errors(&output, dormer),
            Vec::<String>::new(),
            "{target}"
        );
        let els = elements(&output);
        for part in ["Front Wall", "Left Cheek", "Right Cheek", "Roof"] {
            assert_eq!(
                els[&format!("{dormer} {part}")]["type"],
                "BuildingElementOpaque",
                "{target}: {part}"
            );
        }
        assert_eq!(
            els[&format!("{dormer} Window")]["type"],
            "BuildingElementTransparent",
            "{target}"
        );
        assert_eq!(els[&format!("{dormer} Roof")]["pitch"], 0, "{target}");
        // The slope less the dormer's 2.0 × 2.08 m footprint, on the 30° slope.
        let slope = els["Roof 1 Wall (S) slope"]["area"].as_f64().unwrap();
        assert!((slope - 40.75).abs() < 0.02, "{target}: {slope}");
    }
}

/// The six footprints the editor draws a conservatory over, each with the roof the roof owner
/// draws: its default (a lean-to with gable ends), hipped, and over the rectangle dual and flat.
/// Saved by the editor (`tests/fixtures/conservatory_roofs`).
const ROOFED: [(&str, &str); 14] = [
    ("rectangle", "lean_to"),
    ("victorian", "lean_to"),
    ("bow", "lean_to"),
    ("l_shape", "lean_to"),
    ("p_shape", "lean_to"),
    ("t_shape", "lean_to"),
    ("rectangle", "hipped"),
    ("victorian", "hipped"),
    ("bow", "hipped"),
    ("l_shape", "hipped"),
    ("p_shape", "hipped"),
    ("t_shape", "hipped"),
    ("rectangle", "dual"),
    ("rectangle", "flat"),
];

/// Off the existing building, a conservatory's roof part is ordinary elements: no member is
/// refused, and every slope and rooflight is entered.
#[test]
fn a_conservatory_roof_part_converts_as_ordinary_elements_on_fhs_and_an_epc_new_build() {
    for (shape, roof) in ROOFED {
        let csv = read(&format!(
            "tests/fixtures/conservatory_roofs/{shape}_{roof}.csv"
        ));
        let slopes = csv
            .lines()
            .filter(|l| l.contains(r#"""kind"":""roof"""#))
            .count();
        let new_build = csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
        for (target, output) in [("FHS", fhs(csv)), ("EPC new build", epc(new_build))] {
            assert_eq!(
                member_errors(&output, "Conservatory"),
                Vec::<String>::new(),
                "{shape} {roof} {target}"
            );
            let entered = elements(&output)
                .keys()
                .filter(|k| k.starts_with("Conservatory 1 roof"))
                .count();
            assert_eq!(entered, slopes, "{shape} {roof} {target}");
        }
    }
}

/// On the existing building, HEM:EPC takes a conservatory roof as flat, one slope or two opposite
/// slopes: those map straight across; any other is entered as the nearest, with a notice.
#[test]
fn a_conservatory_roof_part_takes_the_hemie_form_on_an_existing_building() {
    for (shape, roof) in ROOFED {
        // The base model leaves its window fabric to each window; the glazing takes the default.
        let csv = read(&format!("tests/fixtures/conservatory_roofs/{shape}_{roof}.csv")).replacen(
            "IsExistingBuilding,TRUE",
            "HEMIE_construction_window,\"{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"double\"\",\"\"glazing_gap\"\":16}\"\nIsExistingBuilding,TRUE",
            1,
        );
        let output = epc(csv);
        let errors: Vec<String> = output
            .validation
            .errors
            .iter()
            .filter(|e| e.message.contains("onservatory"))
            .map(|e| e.message.clone())
            .collect();
        assert_eq!(errors, Vec::<String>::new(), "{shape} {roof}");
        let model: Value = output.model.clone();
        let part = model
            .pointer("/Zone/building_parts/Conservatory 1")
            .or_else(|| model.pointer("/hemie/Zone/building_parts/Conservatory 1"))
            .cloned();
        let approximated: Vec<&str> = output
            .schema_omissions
            .iter()
            .map(|n| n.message.as_str())
            .filter(|m| m.starts_with("Conservatory") && m.contains("HEM:EPC takes the roof of"))
            .collect();
        // One slope, two opposite or flat: as drawn. Any other: the nearest, said once.
        let taken = matches!((shape, roof), ("rectangle", "lean_to" | "dual" | "flat"));
        assert_eq!(
            approximated.len(),
            usize::from(!taken),
            "{shape} {roof}: {approximated:#?}"
        );
        let part = part.unwrap_or_else(|| {
            panic!(
                "{shape} {roof}: no conservatory part in {}",
                serde_json::to_string(&model)
                    .unwrap()
                    .chars()
                    .take(400)
                    .collect::<String>()
            )
        });
        {
            let form = (
                part["roof"]["roof_type"].as_str(),
                part["roof"]["pitch_type"].as_str(),
            );
            // Two opposite slopes where a plane faces away from the largest (a hipped roof's back
            // hips, a T's or bow's slopes falling back towards the house), else one.
            let pitch_type = match (shape, roof) {
                (_, "flat") => None,
                ("rectangle" | "victorian" | "l_shape" | "p_shape", "lean_to") => Some("mono"),
                _ => Some("dual"),
            };
            let roof_type = if roof == "flat" {
                "Conservatory Flat"
            } else {
                "Conservatory Pitched"
            };
            assert_eq!(form, (Some(roof_type), pitch_type), "{shape} {roof}");
        }
    }
}

/// Bays the editor placed, each roofed by the roof owner: its default (hipped) over a box, a canted
/// bay and a bow; HEM:EPC's own form (one slope from the front up to the wall, here 35°); flat; and
/// side windows that differ or sit on one side only. Saved by the editor (`tests/fixtures/bay_roofs`).
const BAYS: [&str; 7] = [
    "box_hipped",
    "canted_hipped",
    "bow_hipped",
    "box_mono35",
    "box_flat",
    "canted_sides_differ",
    "box_one_side",
];

/// Off the existing building, a bay and its roof part are ordinary elements: no member is refused,
/// and every wall, window and roof slope is entered.
#[test]
fn a_bay_and_its_roof_part_convert_as_ordinary_elements_on_fhs_and_an_epc_new_build() {
    for name in BAYS {
        let csv = read(&format!("tests/fixtures/bay_roofs/{name}.csv"));
        // The bay's floor joins the ground floor (`a_bay_floor_joins_the_ground_floor_it_extends`).
        let members = csv
            .lines()
            .filter(|l| l.starts_with("Bay 1 ") && !l.starts_with("Bay 1 floor"))
            .count();
        let new_build = csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
        for (target, output) in [("FHS", fhs(csv)), ("EPC new build", epc(new_build))] {
            assert_eq!(
                member_errors(&output, "Bay"),
                Vec::<String>::new(),
                "{name} {target}"
            );
            let entered = elements(&output)
                .keys()
                .filter(|k| k.starts_with("Bay 1 ") && !k.starts_with("Bay 1 floor"))
                .count();
            assert_eq!(entered, members, "{name} {target}");
        }
    }
}

/// Off the existing building, a bay's ground floor is part of the ground floor it extends: its
/// area and exposed edges join that floor's, the opening between them is inside the slab, and the
/// bay floor is no element of its own. Each floor's exposed perimeter counts the edges under an
/// external wall: the opening, open on most bays, is in neither; a low bay's strip of wall over it
/// was in both (36.4 + 6.4 - 2 x 2.4). The converter records the join for the editor.
#[test]
fn a_bay_floor_joins_the_ground_floor_it_extends() {
    let bay_roofs = BAYS.map(|name| format!("tests/fixtures/bay_roofs/{name}.csv"));
    let saved = [
        "box_pitched",
        "box_low_flat",
        "canted_pitched",
        "canted_flat_typed",
        "two_storey_stack_pitched",
    ]
    .map(|name| format!("tests/fixtures/saved_bays/{name}.csv"));
    let cli = [
        "bungalow_box_bay",
        "bungalow_low_box_bay",
        "bungalow_pitched_box_bay",
        "two_storey_box_bay",
    ]
    .map(|name| format!("../../apps/cli/src/__tests__/fixtures/{name}.csv"));
    for path in bay_roofs.iter().chain(&saved).chain(&cli) {
        let csv = read(path);
        let low = csv.contains("over the bay");
        // The two-storey fixtures saved their floor's outline (25.8 m, with the party wall) as its
        // perimeter, not the exposed perimeter the editor derives, so their perimeter is not checked.
        let (area, perimeter) = if csv.contains("Bay 1 floor,Zone 1,BuildingElementGround,1.6,") {
            (35.6 + 1.6, None)
        } else if low {
            (78.89 + 1.92, Some(36.4 + 6.4 - 2.0 * 2.4))
        } else if path.contains("canted") {
            (78.89 + 1.28, Some(34.0 + 3.063))
        } else if path.contains("bow") {
            (78.89 + 1.32, Some(34.0 + 3.03))
        } else {
            (78.89 + 1.92, Some(34.0 + 4.0))
        };
        let new_build = csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
        for (target, output) in [("FHS", fhs(csv)), ("EPC new build", epc(new_build))] {
            let els = elements(&output);
            assert!(!els.contains_key("Bay 1 floor"), "{path} {target}");
            assert_eq!(
                output.joined_elements,
                [(
                    "/Zone/Zone 1/BuildingElement/Bay 1 floor".to_string(),
                    "/Zone/Zone 1/BuildingElement/Floor".to_string()
                )]
                .into(),
                "{path} {target}"
            );
            let floor = &els["Floor"];
            let checks = [
                ("area", Some(area)),
                ("total_area", Some(area)),
                ("perimeter", perimeter),
            ];
            for (key, want) in checks {
                let Some(want) = want else { continue };
                let got = floor[key].as_f64().unwrap();
                assert!(
                    (got - want).abs() < 1e-6,
                    "{path} {target} {key}: {got} != {want}"
                );
            }
            let mut floor_errors = member_errors(&output, "Floor");
            floor_errors.extend(member_errors(&output, "Bay 1 floor"));
            assert_eq!(floor_errors, Vec::<String>::new(), "{path} {target}");
        }
    }
}

const BAY_FLOOR_ROW: &str =
    "Bay 1 floor,Zone 1,BuildingElementGround,1.92,,,,4,Slab_no_edge_insulation,,0.3,,,";
const FLOOR_ROW: &str =
    "Floor,Zone 1,BuildingElementGround,78.89,,,,34,Slab_no_edge_insulation,,0.3,,,";

/// The saved box bay on a new build, with `edit` applied, through FHS and HEM:EPC.
fn box_bay(edit: impl Fn(String) -> String) -> [(&'static str, TransformOutput); 2] {
    let csv = edit(
        read("tests/fixtures/saved_bays/box_pitched.csv")
            .replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE"),
    );
    assert!(csv.contains("Bay 1 floor,"));
    [("FHS", fhs(csv.clone())), ("EPC new build", epc(csv))]
}

/// Every error on the bay floor, none filtered.
fn bay_floor_errors(output: &TransformOutput) -> Vec<(String, String)> {
    output
        .validation
        .errors
        .iter()
        .filter(|e| {
            e.path
                .starts_with("/Zone/Zone 1/BuildingElement/Bay 1 floor")
        })
        .map(|e| (e.code.clone(), e.message.clone()))
        .collect()
}

fn notices_on(output: &TransformOutput, name: &str) -> Vec<String> {
    output
        .schema_omissions
        .iter()
        .filter(|n| n.path == format!("/Zone/Zone 1/BuildingElement/{name}"))
        .map(|n| n.message.clone())
        .collect()
}

/// A bay floor stores no construction of its own (the editor saves none): it takes the ground
/// floor's it extends, so a later edit of the ground floor reaches it and the two still join.
#[test]
fn a_bay_floor_follows_the_ground_floor_it_extends() {
    let edited = |csv: String| {
        csv.replace(
            BAY_FLOOR_ROW,
            "Bay 1 floor,Zone 1,BuildingElementGround,1.92,,,,4,,,,,,",
        )
        .replace(
            FLOOR_ROW,
            "Floor,Zone 1,BuildingElementGround,78.89,,,,34,Suspended_floor,,0.3,,,",
        )
    };
    for (target, output) in box_bay(edited) {
        assert_eq!(bay_floor_errors(&output), Vec::new(), "{target}");
        assert_eq!(
            output.joined_elements,
            [(
                "/Zone/Zone 1/BuildingElement/Bay 1 floor".to_string(),
                "/Zone/Zone 1/BuildingElement/Floor".to_string()
            )]
            .into(),
            "{target}"
        );
    }
}

/// On FHS a bay floor under 5 m² whose build-up differs from its ground floor's is refused with
/// one message, naming both: HEM:FHS takes no floor under 5 m². A HEM:EPC new build keeps it.
#[test]
fn a_small_bay_floor_with_another_build_up_is_refused_once() {
    let to_suspended = |csv: String| {
        csv.replace(
            BAY_FLOOR_ROW,
            "Bay 1 floor,Zone 1,BuildingElementGround,1.92,,,,4,Suspended_floor,,0.3,,,",
        )
    };
    let [(_, fhs_output), (_, epc_output)] = box_bay(to_suspended);
    // HEM:EPC takes any floor area above 0: the small floor stays as its own floor.
    assert_eq!(
        member_errors(&epc_output, "Bay 1 floor"),
        Vec::<String>::new(),
        "EPC new build"
    );
    assert_eq!(elements(&epc_output)["Bay 1 floor"]["area"], 1.92);
    assert_eq!(elements(&epc_output)["Floor"]["area"], 78.89);
    assert!(epc_output.joined_elements.is_empty());
    {
        let (target, output) = ("FHS", fhs_output);
        assert_eq!(
            bay_floor_errors(&output),
            [(
                "E_BAY_FLOOR_BUILD_UP".to_string(),
                "Bay floor 'Bay 1 floor' has a different floor type or build-up from 'Floor', the ground floor it extends, so it is a floor of its own. HEM takes no floor under 5 m². Give 'Bay 1 floor' the same floor type and build-up as 'Floor'.".to_string()
            )],
            "{target}"
        );
        assert_eq!(elements(&output)["Floor"]["area"], 78.89, "{target}");
        assert!(output.joined_elements.is_empty(), "{target}");
    }
}

/// A bay floor of 5 m² or more with another build-up is a floor HEM takes on its own: it stays as
/// drawn, with no error.
#[test]
fn a_large_bay_floor_with_another_build_up_stays_as_its_own_floor() {
    let large = |csv: String| {
        csv.replace(
            BAY_FLOOR_ROW,
            "Bay 1 floor,Zone 1,BuildingElementGround,6,,,,4,Slab_no_edge_insulation,,0.3,,,",
        )
        .replace(
            r#""{""hemie_bundle"":{""kind"":""bay"",""bundle_id"":""bay-Wall (S)-1"",""role"":""floor"""#,
            r#""{""thermal_resistance_floor_construction"":3,""hemie_bundle"":{""kind"":""bay"",""bundle_id"":""bay-Wall (S)-1"",""role"":""floor"""#,
        )
    };
    for (target, output) in box_bay(large) {
        // The fixture's floors leave their fabric inputs to HEM:EPC (member_errors), the floor too.
        assert_eq!(
            member_errors(&output, "Bay 1 floor"),
            Vec::<String>::new(),
            "{target}"
        );
        assert_eq!(elements(&output)["Bay 1 floor"]["area"], 6.0, "{target}");
        assert_eq!(elements(&output)["Floor"]["area"], 78.89, "{target}");
    }
}

/// A low bay's strip of wall over its opening is counted in the exposed perimeter of both floors,
/// as the editor derives them. A bay floor that stays as its own floor (another build-up, 5 m² or
/// more) is inside the dwelling along that strip: it comes off each floor's perimeter, as it comes
/// off twice when the two join. Floor 36.4 - 2.4 = 34 m; bay floor 6.4 - 2.4 = 4 m.
#[test]
fn a_low_bay_floor_that_stays_apart_loses_the_strip_over_its_opening() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/bungalow_low_box_bay.csv")
        .replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE")
        .replace(
            "Bay 1 floor,Zone 1,BuildingElementGround,1.92,,,,6.4,Slab_no_edge_insulation,,0.3,,,",
            "Bay 1 floor,Zone 1,BuildingElementGround,6,,,,6.4,Slab_no_edge_insulation,,0.3,,,",
        )
        .replace(
            r#"""thermal_resistance_floor_construction"":6.12,""psi_wall_floor_junc"":0.16,""hemie_bundle"""#,
            r#"""thermal_resistance_floor_construction"":3,""psi_wall_floor_junc"":0.16,""hemie_bundle"""#,
        );
    assert!(csv.contains("Bay 1 floor,Zone 1,BuildingElementGround,6,"));
    for (target, output) in [("FHS", fhs(csv.clone())), ("EPC new build", epc(csv))] {
        let els = elements(&output);
        assert!(els.contains_key("Bay 1 floor"), "{target}");
        // HEM takes the whole floor's exposed perimeter on each: 34 + 4.
        assert_eq!(els["Floor"]["perimeter"], 38.0, "{target}");
        assert_eq!(els["Bay 1 floor"]["perimeter"], 38.0, "{target}");
    }
}

/// The values the editor derives from the walls (`thickness_walls`, `thermal_transm_walls`) are
/// not the floor's build-up: a bay with other walls joins, and the floor's values stand.
#[test]
fn a_bay_floor_under_other_walls_joins() {
    let other_walls = |csv: String| {
        csv.replace(
            BAY_FLOOR_ROW,
            "Bay 1 floor,Zone 1,BuildingElementGround,1.92,,,,4,Slab_no_edge_insulation,,0.25,,,",
        )
        .replace(
            r#""{""hemie_bundle"":{""kind"":""bay"",""bundle_id"":""bay-Wall (S)-1"",""role"":""floor"""#,
            r#""{""thermal_transm_walls"":0.9,""hemie_bundle"":{""kind"":""bay"",""bundle_id"":""bay-Wall (S)-1"",""role"":""floor"""#,
        )
    };
    for (target, output) in box_bay(other_walls) {
        assert!(!elements(&output).contains_key("Bay 1 floor"), "{target}");
        assert_eq!(elements(&output)["Floor"]["area"], 80.81, "{target}");
        assert_eq!(
            elements(&output)["Floor"]["thickness_walls"],
            0.3,
            "{target}"
        );
        assert_eq!(bay_floor_errors(&output), [], "{target}");
    }
}

/// A typed exposed perimeter on the floor is not added to: the floor keeps its own, with one notice
/// naming it. One typed on the bay floor alone adds as a derived one does (34 + 4), with no notice
/// about it. A typed total area on the bay floor is not used, and a notice says so.
#[test]
fn a_typed_perimeter_or_total_area_on_a_joined_floor_is_kept_with_a_notice() {
    let typed_floor = |csv: String| {
        csv.replace(
            &format!("{FLOOR_ROW}\"-6.340,-4.660,0.000|4.740,-4.660,0.000|4.740,2.460,0.000|-6.340,2.460,0.000\","),
            &format!("{FLOOR_ROW}\"-6.340,-4.660,0.000|4.740,-4.660,0.000|4.740,2.460,0.000|-6.340,2.460,0.000\",\"{{\"\"_ground_exposed_perimeter_manual\"\":true}}\""),
        )
    };
    for (target, output) in box_bay(typed_floor) {
        let floor = &elements(&output)["Floor"];
        assert_eq!(
            (floor["area"].as_f64(), floor["perimeter"].as_f64()),
            (Some(80.81), Some(34.0)),
            "{target}"
        );
        assert_eq!(
            notices_on(&output, "Floor"),
            ["Bay floor 'Bay 1 floor' is part of 'Floor'. 'Floor' has a typed exposed perimeter, so 'Floor' keeps its exposed perimeter of 34 m. Make sure the exposed perimeter of 'Floor' includes the exposed edges of the bay floor."],
            "{target}"
        );
    }
    let typed_bay = |csv: String| {
        csv.replace(
            BAY_FLOOR_ROW,
            "Bay 1 floor,Zone 1,BuildingElementGround,1.92,20,,,4,Slab_no_edge_insulation,,0.3,,,",
        )
        .replace(
            r#",""_name_auto_sync"":false}"#,
            r#",""_name_auto_sync"":false,""_ground_exposed_perimeter_manual"":true}"#,
        )
    };
    for (target, output) in box_bay(typed_bay) {
        let floor = &elements(&output)["Floor"];
        assert_eq!(
            (floor["total_area"].as_f64(), floor["perimeter"].as_f64()),
            (Some(80.81), Some(38.0)),
            "{target}"
        );
        assert_eq!(
            notices_on(&output, "Floor"),
            ["Bay floor 'Bay 1 floor' is part of 'Floor'. The total area typed for bay floor 'Bay 1 floor' is not used: the total area of 'Floor' includes the bay floor."],
            "{target}"
        );
        assert_eq!(bay_floor_errors(&output), [], "{target}");
    }
}

/// A bay floor with no perimeter does not join (nothing is lost): it stays, so its own error says
/// what is missing, and the floor is unchanged.
#[test]
fn a_bay_floor_with_a_missing_value_stays_for_its_own_errors() {
    let blank = |csv: String| {
        csv.replace(
            BAY_FLOOR_ROW,
            "Bay 1 floor,Zone 1,BuildingElementGround,1.92,,,,,Slab_no_edge_insulation,,0.3,,,",
        )
    };
    for (target, output) in box_bay(blank) {
        assert!(output.joined_elements.is_empty(), "{target}");
        assert_eq!(elements(&output)["Floor"]["area"], 78.89, "{target}");
        assert!(
            bay_floor_errors(&output)
                .iter()
                .any(|(_, m)| m.contains("perimeter")),
            "{target}: {:?}",
            bay_floor_errors(&output)
        );
    }
}

/// On FHS a bay floor with no ground floor of its zone and storey along its opening is refused
/// with one message saying so, not the schema's size limit. A HEM:EPC new build keeps it.
#[test]
fn a_bay_floor_with_no_floor_along_its_opening_is_refused_once() {
    let apart = |csv: String| {
        csv.replace(
            "-3.540,-4.660,0.000|-3.540,-5.460,0.000|-1.140,-5.460,0.000|-1.140,-4.660,0.000",
            "-3.540,-14.660,0.000|-3.540,-15.460,0.000|-1.140,-15.460,0.000|-1.140,-14.660,0.000",
        )
    };
    let [(_, fhs_output), (_, epc_output)] = box_bay(apart);
    // HEM:EPC takes any floor area above 0: the small floor stays as its own floor.
    assert_eq!(
        member_errors(&epc_output, "Bay 1 floor"),
        Vec::<String>::new(),
        "EPC new build"
    );
    assert_eq!(elements(&epc_output)["Bay 1 floor"]["area"], 1.92);
    {
        let (target, output) = ("FHS", fhs_output);
        assert_eq!(
            bay_floor_errors(&output),
            [(
                "E_BAY_FLOOR_NO_FLOOR".to_string(),
                "No ground floor of zone 'Zone 1' on the same storey runs along the opening of bay floor 'Bay 1 floor', so the bay floor is a floor of its own. HEM takes no floor under 5 m². Draw the ground floor up to the bay's opening.".to_string()
            )],
            "{target}"
        );
    }
}

/// A bay floor of 5 m² or more with no ground floor along its opening is a floor HEM takes on its
/// own: it stays as drawn, with no error.
#[test]
fn a_large_bay_floor_with_no_floor_along_its_opening_stays_with_no_error() {
    let apart_and_large = |csv: String| {
        csv.replace(
            "-3.540,-4.660,0.000|-3.540,-5.460,0.000|-1.140,-5.460,0.000|-1.140,-4.660,0.000",
            "-3.540,-14.660,0.000|-3.540,-15.460,0.000|-1.140,-15.460,0.000|-1.140,-14.660,0.000",
        )
        .replace(
            BAY_FLOOR_ROW,
            "Bay 1 floor,Zone 1,BuildingElementGround,6,,,,4,Slab_no_edge_insulation,,0.3,,,",
        )
    };
    for (target, output) in box_bay(apart_and_large) {
        assert_eq!(
            member_errors(&output, "Bay 1 floor"),
            Vec::<String>::new(),
            "{target}"
        );
        assert_eq!(elements(&output)["Bay 1 floor"]["area"], 6.0, "{target}");
        assert!(output.joined_elements.is_empty(), "{target}");
    }
}

/// A bay whose opening runs along two ground floors joins the one that shares the longer stretch
/// of it, wherever that floor's row is.
#[test]
fn a_bay_floor_joins_the_floor_that_shares_most_of_its_opening() {
    // The floor split at x = -2: "Floor" shares 1.54 m of the opening (x -3.54 to -2), the first
    // row, "Floor east", 0.86 m.
    let split = |csv: String| {
        csv.replace(
            &format!("{FLOOR_ROW}\"-6.340,-4.660,0.000|4.740,-4.660,0.000|4.740,2.460,0.000|-6.340,2.460,0.000\","),
            "Floor east,Zone 1,BuildingElementGround,47.99,,,,20,Slab_no_edge_insulation,,0.3,,,\"-2.000,-4.660,0.000|4.740,-4.660,0.000|4.740,2.460,0.000|-2.000,2.460,0.000\",\n\
             Floor,Zone 1,BuildingElementGround,30.9,,,,14,Slab_no_edge_insulation,,0.3,,,\"-6.340,-4.660,0.000|-2.000,-4.660,0.000|-2.000,2.460,0.000|-6.340,2.460,0.000\",",
        )
    };
    for (target, output) in box_bay(split) {
        assert_eq!(
            output.joined_elements,
            [(
                "/Zone/Zone 1/BuildingElement/Bay 1 floor".to_string(),
                "/Zone/Zone 1/BuildingElement/Floor".to_string()
            )]
            .into(),
            "{target}"
        );
        assert_eq!(elements(&output)["Floor"]["area"], 32.82, "{target}");
        assert_eq!(elements(&output)["Floor east"]["area"], 47.99, "{target}");
    }
}

/// A build-up input left blank on the bay floor is the ground floor's, whatever the floor states
/// (the default's 0.13, or 0.2 typed after the bay was drawn): the two join.
#[test]
fn a_blank_build_up_input_on_the_bay_floor_is_the_floors() {
    let typed = |u: &str| {
        let u = u.to_string();
        move |csv: String| {
            csv.replace(
                &format!("{FLOOR_ROW}\"-6.340,-4.660,0.000|4.740,-4.660,0.000|4.740,2.460,0.000|-6.340,2.460,0.000\","),
                &format!("{FLOOR_ROW}\"-6.340,-4.660,0.000|4.740,-4.660,0.000|4.740,2.460,0.000|-6.340,2.460,0.000\",\"{{\"\"u_value\"\":{u}}}\""),
            )
        }
    };
    for u in ["0.1300000001", "0.2"] {
        let (_, output) = box_bay(typed(u)).into_iter().next().unwrap();
        assert_eq!(bay_floor_errors(&output), [], "{u}");
        assert!(!elements(&output).contains_key("Bay 1 floor"), "{u}");
    }
}

/// On the existing building, HEM:EPC takes a bay roof as flat or one slope facing out from the
/// wall (45°, HEMIE's own), and one window size for both sides: anything else is entered as the nearest, with a notice.
/// A bow is refused with the fix.
#[test]
fn a_bay_takes_the_hemie_form_on_an_existing_building() {
    for name in BAYS {
        let csv = read(&format!("tests/fixtures/bay_roofs/{name}.csv")).replacen(
            "IsExistingBuilding,TRUE",
            "HEMIE_construction_window,\"{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"double\"\",\"\"glazing_gap\"\":16}\"\nIsExistingBuilding,TRUE",
            1,
        );
        let output = epc(csv);
        // Every bay is entered: no error at all (a bow's host wall split stays out of the outline).
        let errors: Vec<&str> = output
            .validation
            .errors
            .iter()
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(errors, Vec::<&str>::new(), "{name}");
        let notices: Vec<&str> = output
            .schema_omissions
            .iter()
            .map(|n| n.message.as_str())
            .filter(|m| m.starts_with("Bay ") && m.ends_with("(approximation)."))
            .collect();
        let roof = usize::from(name.ends_with("_hipped"));
        let sides = usize::from(name == "canted_sides_differ" || name == "box_one_side");
        // A bow: entered as a canted bay, one notice.
        let bow = usize::from(name == "bow_hipped");
        assert_eq!(notices.len(), roof + sides + bow, "{name}: {notices:#?}");
        assert_eq!(
            notices
                .iter()
                .filter(|m| m.contains("5-facet bow entered as a canted bay"))
                .count(),
            bow,
            "{name}: {notices:#?}"
        );
        assert_eq!(
            notices
                .iter()
                .filter(|m| m.contains("one slope facing out"))
                .count(),
            roof,
            "{name}: {notices:#?}"
        );
        // Entered as a bay window with its roof (flat or pitched) and, where it has them, a side window.
        let model = serde_json::to_string(&output.model).unwrap();
        assert!(
            model.contains("\"bay_window\"") && model.contains("\"roof_construction\""),
            "{name}"
        );
        assert_eq!(
            model.contains("\"side_window\""),
            name.starts_with("canted") || name == "box_one_side" || name == "bow_hipped",
            "{name}"
        );
    }
}

/// The editor's bungalow with a box bay as tall as its wall under a hipped house roof part, the
/// bay roof hipped and run on into it: over a cold loft (`bungalow_run_on_cold_loft`) or a warm,
/// vaulted house roof (`bungalow_run_on_warm`).
fn run_on(name: &str) -> String {
    read(&format!(
        "tests/fixtures/bay_roofs/bungalow_run_on_{name}.csv"
    ))
}

/// Over a cold loft the bay's heated slopes stop at the wall line, where its wall to the loft
/// closes them: 0.80 × tan 35° = 0.56 m over the hips' feet, 0.56 × (2.40 + 0.80) / 2 = 0.90 m².
/// FHS and a HEM:EPC new build enter it with that area. The pieces of the bay roof over the loft
/// are not entered, with an info notice each, not a warning.
#[test]
fn a_bay_roof_over_a_cold_loft_enters_its_wall_to_the_loft_and_not_its_pieces_over_the_loft() {
    let csv = run_on("cold_loft");
    let new_build = csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
    for (target, output) in [("FHS", fhs(csv)), ("EPC new build", epc(new_build))] {
        assert_eq!(
            member_errors(&output, "Bay"),
            Vec::<String>::new(),
            "{target}"
        );
        let els = elements(&output);
        let wall = &els["Bay 1 roof wall to the loft"];
        // It states no fabric: the target asks the user for its U-value, never the template's.
        assert!(wall.get("u_value").is_none(), "{target}: {wall}");
        let h = 0.8 * 35f64.to_radians().tan();
        assert!(
            (wall["area"].as_f64().unwrap() - h * (2.4 + 0.8) / 2.0).abs() < 0.01,
            "{target}: {wall}"
        );
        assert!(
            els.keys().all(|k| !k.ends_with("over the loft")),
            "{target}"
        );
        let pieces: Vec<(&str, &str)> = output
            .schema_omissions
            .iter()
            .filter(|o| o.message.contains("over the loft"))
            .map(|o| (o.code.as_str(), o.message.as_str()))
            .collect();
        assert_eq!(
            pieces,
            ["left side", "front", "right side"]
                .map(|side| (
                    "TARGET_ELEMENT_OMITTED",
                    format!("Vulcan does not enter 'Bay 1 roof {side} slope over the loft' in the model. It is the part of the roof over the loft, behind the house wall. The loft ceiling under it is entered.")
                ))
                .iter()
                .map(|(c, m)| (*c, m.as_str()))
                .collect::<Vec<_>>(),
            "{target}"
        );
    }
}

/// On the existing building the bay over a cold loft is a bay window, with no error: its pieces
/// over the loft are left out with the same info notice, and HEM:EPC, which takes the bay from its
/// sizes, does not count its wall to the loft, and no notice names it.
#[test]
fn a_bay_roof_over_a_cold_loft_is_a_bay_window_on_an_existing_building() {
    for name in ["cold_loft", "warm"] {
        // A vaulted house roof states its slopes' U-value: HEM:EPC has no default for it.
        let csv = if name == "warm" {
            run_on(name).replace(
                r#""{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-0-1"""#,
                r#""{""u_value"":0.2,""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-0-1"""#,
            )
        } else {
            run_on(name)
        };
        let csv = csv.replacen(
            "IsExistingBuilding,TRUE",
            "HEMIE_construction_window,\"{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"double\"\",\"\"glazing_gap\"\":16}\"\nIsExistingBuilding,TRUE",
            1,
        );
        let output = epc(csv);
        let errors: Vec<&str> = output
            .validation
            .errors
            .iter()
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(errors, Vec::<&str>::new(), "{name}");
        let model = serde_json::to_string(&output.model).unwrap();
        assert!(model.contains("\"bay_window\""), "{name}");
        let notices: Vec<(&str, &str)> = output
            .schema_omissions
            .iter()
            .filter(|n| n.message.contains("Bay 1"))
            .map(|n| (n.code.as_str(), n.message.as_str()))
            .collect();
        let approximation = notices
            .iter()
            .filter(|(_, m)| m.ends_with("(approximation)."))
            .map(|(_, m)| *m)
            .collect::<Vec<_>>();
        // The wall to the loft is left out and no bay notice names it (owner decision, 28 Nov): the method note says so.
        assert!(
            !approximation
                .iter()
                .any(|m| m.contains("close") || m.contains("wall to the loft")),
            "{name}: {notices:#?}"
        );
        assert_eq!(
            notices
                .iter()
                .filter(|(c, _)| *c == "TARGET_ELEMENT_OMITTED")
                .count(),
            if name == "cold_loft" { 3 } else { 0 },
            "{name}: {notices:#?}"
        );
    }
}

/// The editor's bungalow with a 2.40 × 0.80 box bay as tall as its wall, its roof 35° and rising
/// 0.80 × tan 35° = 0.56 m over the wall head: a mono with gable ends under a warm (vaulted) 45°
/// house roof runs on 0.56 / (1 − tan 35°) = 1.87 m to the house slope, between a wall each side
/// standing on it (`bungalow_mono_run_on_warm`); a mono over a cold loft stops at the wall line on
/// its wall to the loft (`bungalow_mono_cold_loft`); a hipped roof over the flat house roof is
/// closed at the wall line by an end wall (`bungalow_flat_roof_end_wall`).
fn closed(name: &str) -> String {
    read(&format!("tests/fixtures/bay_roofs/{name}.csv"))
}

/// FHS and a HEM:EPC new build enter the walls that close a bay roof over the wall head as drawn,
/// each with its area, pitch and facing, and the run-on slope with its area.
#[test]
fn the_walls_that_close_a_bay_roof_over_the_wall_head_are_entered_as_drawn() {
    let rise = 0.8 * 35f64.to_radians().tan();
    let back = rise / (1.0 - 35f64.to_radians().tan());
    // (fixture, element, area, pitch, orientation)
    let cases: [(&str, &str, f64, f64, Option<f64>); 6] = [
        (
            "bungalow_mono_run_on_warm",
            "Bay 1 roof left side wall",
            back * rise / 2.0,
            90.0,
            Some(270.0),
        ),
        (
            "bungalow_mono_run_on_warm",
            "Bay 1 roof right side wall",
            back * rise / 2.0,
            90.0,
            Some(90.0),
        ),
        (
            "bungalow_mono_run_on_warm",
            "Bay 1 roof front slope",
            (0.8 + back) * 2.4 / 35f64.to_radians().cos(),
            35.0,
            Some(180.0),
        ),
        (
            "bungalow_mono_cold_loft",
            "Bay 1 roof wall to the loft",
            2.4 * rise,
            90.0,
            None,
        ),
        (
            "bungalow_mono_cold_loft",
            "Bay 1 roof front slope",
            0.8 * 2.4 / 35f64.to_radians().cos(),
            35.0,
            Some(180.0),
        ),
        (
            "bungalow_flat_roof_end_wall",
            "Bay 1 roof end wall",
            rise * (2.4 + 0.8) / 2.0,
            90.0,
            Some(0.0),
        ),
    ];
    for (fixture, element, area, pitch, orientation) in cases {
        let csv = closed(fixture);
        let new_build = csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
        for (target, output) in [("FHS", fhs(csv.clone())), ("EPC new build", epc(new_build))] {
            assert_eq!(
                member_errors(&output, "Bay"),
                Vec::<String>::new(),
                "{fixture} {target}"
            );
            let els = elements(&output);
            let e = &els[element];
            assert!(
                (e["area"].as_f64().unwrap() - area).abs() < 0.02,
                "{fixture} {target}: {element} {e}"
            );
            assert_eq!(
                e["pitch"].as_f64(),
                Some(pitch),
                "{fixture} {target}: {element} {e}"
            );
            if let Some(o) = orientation {
                assert_eq!(
                    e["orientation360"].as_f64(),
                    Some(o),
                    "{fixture} {target}: {element} {e}"
                );
            }
            assert!(
                els.keys().all(|k| !k.ends_with("over the loft")),
                "{fixture} {target}"
            );
        }
    }
}

/// On the existing building each is a bay window with no error. HEM:EPC takes the bay from its
/// sizes and has no wall above the house wall head: the walls are not counted, and no bay notice
/// names them (owner decision, 28 Nov; the method note and the guide say so).
#[test]
fn the_walls_that_close_a_bay_roof_over_the_wall_head_are_not_counted_on_an_existing_building() {
    for fixture in [
        "bungalow_mono_run_on_warm",
        "bungalow_mono_cold_loft",
        "bungalow_flat_roof_end_wall",
    ] {
        let csv = closed(fixture);
        // A vaulted house roof states its slopes' U-value: HEM:EPC has no default for it.
        let csv = if fixture.ends_with("warm") {
            csv.replace(
                r#""{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-0-1"""#,
                r#""{""u_value"":0.2,""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-0-1"""#,
            )
        } else {
            csv
        };
        let csv = csv.replacen(
            "IsExistingBuilding,TRUE",
            "HEMIE_construction_window,\"{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"double\"\",\"\"glazing_gap\"\":16}\"\nIsExistingBuilding,TRUE",
            1,
        );
        let output = epc(csv);
        let errors: Vec<&str> = output
            .validation
            .errors
            .iter()
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(errors, Vec::<&str>::new(), "{fixture}");
        assert!(
            serde_json::to_string(&output.model)
                .unwrap()
                .contains("\"bay_window\""),
            "{fixture}"
        );
        // A hipped bay roof keeps its shape notice; no notice names the closing walls.
        let named: Vec<&str> = output
            .schema_omissions
            .iter()
            .map(|n| n.message.as_str())
            .filter(|m| m.contains("close") || m.contains("roof wall") || m.contains("end wall"))
            .collect();
        assert_eq!(named, Vec::<&str>::new(), "{fixture}");
    }
}

/// The bungalow conservatory with each roof slope fully glazed: the editor exports a slope's area
/// net of its glazing, 0. FHS and a HEM:EPC new build send no opaque slope (HEM takes no element
/// of area 0; its glazing stands for it), with a notice; the existing building takes the slope as
/// its glazing's area, all glazed.
#[test]
fn a_fully_glazed_conservatory_roof_slope_is_its_glazing() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/bungalow_conservatory_dual.csv")
        .replace(
            "BuildingElementOpaque,1.19,25,",
            "BuildingElementOpaque,0,25,",
        )
        .replace(
            "BuildingElementTransparent,4.77,25,",
            "BuildingElementTransparent,5.96,25,",
        )
        .replace(r#"roofGlazingFraction"":0.8"#, r#"roofGlazingFraction"":1"#);
    let new_build = csv.replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
    for (target, output) in [("FHS", fhs(csv.clone())), ("EPC new build", epc(new_build))] {
        let els = elements(&output);
        // Listed for the overheating snapshot, which then reads each slope as all openings.
        assert_eq!(
            output.omitted_elements,
            ["left", "right"]
                .map(|side| format!("/Zone/Zone 1/BuildingElement/Conservatory 1 roof {side}"))
                .into(),
            "{target}"
        );
        for side in ["left", "right"] {
            let slope = format!("Conservatory 1 roof {side}");
            assert!(!els.contains_key(&slope), "{target}: {slope}");
            assert_eq!(
                notices_on(&output, &slope),
                [format!("'{slope}' is all openings, so it is not sent to HEM as an opaque element: its openings are.")],
                "{target}"
            );
            assert!(
                els.contains_key(&format!("Conservatory 1 roof glazing {side}")),
                "{target}"
            );
        }
    }
    let existing = epc(csv.replacen(
        "IsExistingBuilding,TRUE",
        "HEMIE_construction_window,\"{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"double\"\",\"\"glazing_gap\"\":16}\"\nIsExistingBuilding,TRUE",
        1,
    ));
    let errors: Vec<&str> = existing
        .validation
        .errors
        .iter()
        .filter(|e| e.message.contains("onservatory"))
        .map(|e| e.message.as_str())
        .collect();
    assert_eq!(errors, Vec::<&str>::new());
    let roof = &existing.model["Zone"]["building_parts"]["Conservatory 1"]["roof"];
    assert_eq!(roof["glazing_fraction"], 1.0);
    // HEMIE's roof states no area: each slope's area (its glazing's, not 0) weights the pitch, which
    // a slope of area 0 would leave undefined.
    assert!(roof.get("area").is_none(), "{roof}");
    assert_eq!(roof["pitch"], 25.0, "{roof}");
    assert!(roof.get("opaque_construction").is_none(), "{roof}");
}

/// The existing building names a conservatory as the editor does ('Conservatory 1', not its
/// bundle id or a building part number). When its conversion stops on the part's fault, the
/// systems still take their existing-building form, so a cylinder the fresh model converts is not
/// reported as matching none of the schema's forms.
#[test]
fn an_existing_building_names_the_conservatory_as_the_editor_and_keeps_its_systems_form() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/bungalow_conservatory_dual.csv")
        .replace(r#",""roofGlazingFraction"":0.8"#, "");
    let output = epc(csv);
    let messages: Vec<&str> = output
        .validation
        .errors
        .iter()
        .map(|e| e.message.as_str())
        .collect();
    assert!(
        messages.contains(&"Conservatory 'Conservatory 1' states no roof glazed share. Give 'Conservatory 1' a roof glazed share."),
        "{messages:#?}"
    );
    assert!(
        !messages
            .iter()
            .any(|m| m.contains("conservatory-Wall") || m.contains("Extension")),
        "{messages:#?}"
    );
    let systems: Vec<&str> = output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.starts_with("/HotWaterSource"))
        .map(|e| e.message.as_str())
        .collect();
    assert_eq!(systems, Vec::<&str>::new());
    assert_eq!(
        output.model["HotWaterSource"]["hw cylinder"]["model_type"],
        "hemie"
    );
}

/// Each ground element on the converter's output: (area, total_area, perimeter, u_value).
fn grounds(output: &TransformOutput) -> std::collections::BTreeMap<String, [f64; 4]> {
    output.model["Zone"]
        .as_object()
        .unwrap()
        .values()
        .flat_map(|zone| zone["BuildingElement"].as_object().into_iter().flatten())
        .filter(|(_, e)| e["type"] == "BuildingElementGround")
        .map(|(name, e)| {
            let n = |key: &str| e[key].as_f64().unwrap_or(f64::NAN);
            (
                name.clone(),
                [n("area"), n("total_area"), n("perimeter"), n("u_value")],
            )
        })
        .collect()
}

/// The derived U of a piece of ground floor does not depend on how the floor is split: each piece
/// takes BS EN ISO 13370's B' of the whole storey ground floor, its total area over half its total
/// exposed perimeter, as a bay floor joined to its floor does. Here the bungalow's floor (78.89 m²)
/// and the non-separated conservatory's slab beside it (9 m², 9 m) are one floor of 87.89 m². The
/// 3 m where they meet is inside the dwelling, so the bungalow floor's exposed perimeter is
/// 36.4 - 3 = 33.4 m, as the editor now gives it (`groundExposedPerimeter.test.ts` reads this
/// file), and the whole floor's 42.4 m. That holds in one zone or with the main floor split between
/// two. HEM still takes each piece's own perimeter, and the total area it took before.
#[test]
fn a_split_ground_floor_takes_the_whole_floors_u() {
    let saved = read("tests/fixtures/conservatory_roofs/rectangle_dual.csv")
        .replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
    let one = r#"Floor,Zone 1,BuildingElementGround,78.89,,,,36.4,Slab_no_edge_insulation,,0.3,,,"-6.340,-4.660,0.000|4.740,-4.660,0.000|4.740,2.460,0.000|-6.340,2.460,0.000","#;
    assert!(saved.contains(one));
    let base = saved.replace(one, &one.replace(",36.4,", ",33.4,"));
    let one = one.replace(",36.4,", ",33.4,");
    let tail = base.split(&one).nth(1).unwrap().lines().next().unwrap();
    // The conservatory meets Floor B: its 3 m comes off Floor B's outline.
    let two = format!(
        "Floor A,Zone 1,BuildingElementGround,38.02,,,,17.8,Slab_no_edge_insulation,,0.3,,,\"-6.340,-4.660,0.000|-1.000,-4.660,0.000|-1.000,2.460,0.000|-6.340,2.460,0.000\",{tail}\nFloor B,Zone 2,BuildingElementGround,40.87,,,,15.6,Slab_no_edge_insulation,,0.3,,,\"-1.000,-4.660,0.000|4.740,-4.660,0.000|4.740,2.460,0.000|-1.000,2.460,0.000\",{tail}"
    );
    let zone1 = "Zone 1,Zone,210.94,87.89,2.4,TRUE,50,28.89";
    assert!(base.contains(zone1));
    let split = base.replace(&format!("{one}{tail}"), &two).replace(
        zone1,
        "Zone 1,Zone,112.0,47.02,2.4,TRUE,30,17.02\nZone 2,Zone,98.94,40.87,2.4,TRUE,20,20.87",
    );
    for (r_f, whole_u) in [(0.2, 0.5862), (6.12, 0.1283)] {
        // No stated U: the floor calculation gives it from the construction resistance.
        let with_r_f = |csv: &str| {
            csv.replace(r#"""u_value"":0.13,"#, "").replace(
                r#"""thermal_resistance_floor_construction"":6.12"#,
                &format!(r#"""thermal_resistance_floor_construction"":{r_f}"#),
            )
        };
        let whole = vulcan_model_transform::ground_floor_u_value(
            serde_json::json!({"floor_type": "Slab_no_edge_insulation", "total_area": 87.89,
                "perimeter": 42.4, "thickness_walls": 0.3,
                "thermal_resistance_floor_construction": r_f})
            .as_object()
            .unwrap(),
            None,
            false,
        )
        .unwrap();
        assert!((whole - whole_u).abs() < 1e-4, "R_f {r_f}: {whole}");
        let cases = [
            ("one zone, EPC new build", epc(with_r_f(&base))),
            ("two zones, EPC new build", epc(with_r_f(&split))),
            ("two zones, FHS", fhs(with_r_f(&split))),
        ];
        for (case, output) in &cases {
            let pieces = grounds(output);
            assert_eq!(
                pieces.len(),
                if case.starts_with("one") { 2 } else { 3 },
                "{case}"
            );
            for (name, [.., u]) in &pieces {
                assert!(
                    (u - whole).abs() < 1e-4,
                    "R_f {r_f}, {case}: {name} U {u}, not {whole}"
                );
            }
            let perimeters: Vec<f64> = pieces.values().map(|p| p[2]).collect();
            let total_areas: Vec<f64> = pieces.values().map(|p| p[1]).collect();
            // In one zone or more, each piece is sent the whole floor's total area and
            // exposed perimeter, as HEM defines both.
            assert!(
                perimeters.iter().all(|p| (p - 42.4).abs() < 1e-9),
                "{case}: {perimeters:?}"
            );
            assert!(
                total_areas.iter().all(|a| *a == 87.89),
                "{case}: {total_areas:?}"
            );
        }
    }
}

/// A total area typed on one piece of a storey's ground floor is the whole floor's: the other
/// pieces take it too, with no notice. Two different typed areas are named, as HEM gets two.
#[test]
fn a_total_area_typed_on_part_of_a_floor_is_the_floors() {
    let base = read("tests/fixtures/conservatory_roofs/rectangle_dual.csv")
        .replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE")
        .replace(r#"""u_value"":0.13,"#, "")
        .replace(
            "Floor,Zone 1,BuildingElementGround,78.89,,",
            "Floor,Zone 1,BuildingElementGround,78.89,120,",
        );
    let output = epc(base.clone());
    for name in ["Floor", "Conservatory 1 floor"] {
        assert_eq!(elements(&output)[name]["total_area"], 120.0, "{name}");
        assert!(notices_on(&output, name).is_empty(), "{name}");
    }
    let conservatory_row = base
        .lines()
        .find(|line| line.starts_with("Conservatory 1 floor,"))
        .expect("conservatory floor row")
        .to_string();
    let mut cells: Vec<&str> = conservatory_row.splitn(6, ',').collect();
    cells[4] = "100";
    let output = epc(base.replace(&conservatory_row, &cells.join(",")));
    assert_eq!(
        elements(&output)["Conservatory 1 floor"]["total_area"],
        100.0
    );
    assert_eq!(
        notices_on(&output, "Conservatory 1 floor"),
        ["'Conservatory 1 floor' and 'Floor' are parts of one ground floor but have different total areas typed. Vulcan uses the total area of 'Floor' for the parts with no total area typed. Enter the same total area on each part, or enter the total area on one part only."],
    );
}

/// On an existing building, a ground floor that states its construction resistance (from its
/// build-up) and no U-value takes the U-value the floor calculation gives from the whole storey's
/// ground floor, as on a new build: the editor no longer stores that U-value as one the user typed.
#[test]
fn an_existing_buildings_floor_takes_the_whole_floors_u_from_its_resistance() {
    let csv = read("tests/fixtures/conservatory_roofs/rectangle_dual.csv")
        .replace(",36.4,Slab_no_edge_insulation", ",33.4,Slab_no_edge_insulation")
        .replace(
            "IsExistingBuilding,TRUE",
            "HEMIE_construction_window,\"{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"double\"\",\"\"glazing_gap\"\":16}\"\nIsExistingBuilding,TRUE",
        )
        .replace(r#"""u_value"":0.13,"#, "")
        .replace(
            r#"""thermal_resistance_floor_construction"":6.12"#,
            r#"""thermal_resistance_floor_construction"":0.2"#,
        );
    let output = epc(csv);
    let floors: Vec<(String, f64)> = output.model["Zone"]["constructions"]
        .as_object()
        .unwrap_or_else(|| panic!("{:?}", output.validation.errors))
        .iter()
        .filter(|(_, c)| c["construction_type"] == "not_edge_insulated_ground_attached_floor")
        .map(|(key, c)| (key.clone(), c["u_value"].as_f64().unwrap_or(f64::NAN)))
        .collect();
    assert!(!floors.is_empty());
    for (key, u) in floors {
        assert!((u - 0.5862).abs() < 1e-4, "{key}: U {u}");
    }
}

/// A separated or unheated conservatory is not part of the dwelling: its floor is no part of the
/// storey's ground floor, so the bungalow floor keeps its own area and its exposed perimeter, which
/// includes the 3 m the conservatory stands against (36.4 m). By hand at R_f 0.2: 78.89 m² over
/// 36.4 m gives U 0.5708.
#[test]
fn a_separated_conservatorys_floor_is_no_part_of_the_whole_floor() {
    let csv = read("tests/fixtures/conservatory_roofs/rectangle_dual.csv")
        .replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE")
        .replace(
            r#"""conservatory_type"":""non-separated"""#,
            r#"""conservatory_type"":""separated"""#,
        )
        .replace(r#"""u_value"":0.13,"#, "")
        .replace(
            r#"""thermal_resistance_floor_construction"":6.12"#,
            r#"""thermal_resistance_floor_construction"":0.2"#,
        );
    assert!(csv.contains(r#"""conservatory_type"":""separated"""#));
    for (target, output) in [("FHS", fhs(csv.clone())), ("EPC new build", epc(csv))] {
        let floor = grounds(&output)["Floor"];
        assert_eq!(floor[2], 36.4, "{target}");
        assert!((floor[3] - 0.5708).abs() < 1e-4, "{target}: U {}", floor[3]);
    }
}

/// An existing building's floor with an applied build-up and no U-value: the converter writes the
/// layers' construction resistance (one 0.1 m layer of λ 0.5, R_f 0.2) and HEMIE's floor takes the
/// whole floor's U from it (87.89 m², 42.4 m: 0.5862), not the age band's.
#[test]
fn an_existing_buildings_layered_floor_takes_the_whole_floors_u() {
    let layered = r#""{""areal_heat_capacity"":""Medium"",""mass_distribution_class"":""D: Mass equally distributed"",""vulcan_assembly_v1"":{""schemaVersion"":1,""assemblySnapshot"":{""layers"":[{""kind"":""solid"",""materialId"":""m"",""thickness_m"":0.1,""lambda_W_mK"":0.5,""density_kg_m3"":1000,""specific_heat_J_kg_K"":1000}]}},""psi_wall_floor_junc"":0.16}""#;
    let saved = read("tests/fixtures/conservatory_roofs/rectangle_dual.csv");
    let floor_extra = r#""{""areal_heat_capacity"":""Medium"",""mass_distribution_class"":""D: Mass equally distributed"",""u_value"":0.13,""thermal_resistance_floor_construction"":6.12,""psi_wall_floor_junc"":0.16}""#;
    let floor_row = saved
        .lines()
        .find(|line| line.starts_with("Floor,Zone 1,BuildingElementGround"))
        .unwrap();
    assert!(floor_row.ends_with(floor_extra));
    let csv = saved
        .replace(
            floor_row,
            &floor_row
                .replace(floor_extra, layered)
                .replace(",36.4,", ",33.4,"),
        )
        .replace(
            "IsExistingBuilding,TRUE",
            "HEMIE_construction_window,\"{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"double\"\",\"\"glazing_gap\"\":16}\"\nIsExistingBuilding,TRUE",
        );
    let output = epc(csv);
    let us: Vec<f64> = output.model["Zone"]["constructions"]
        .as_object()
        .unwrap_or_else(|| panic!("{:?}", output.validation.errors))
        .values()
        .filter(|c| c["construction_type"] == "not_edge_insulated_ground_attached_floor")
        .filter_map(|c| c["u_value"].as_f64())
        .collect();
    assert!(
        us.iter().any(|u| (u - 0.5862).abs() < 1e-4),
        "the layered floor's U: {us:?}"
    );
}

/// The editor's lean-to room in the roof (`rooms_per_part/extension_room.csv`): the extension's
/// roof part, Use set to Room in roof, one slope up to the house wall `Up N` it abuts. FHS takes
/// the room's walls as drawn and adds nothing on the abutted side, where `Up N` stays the house's
/// external wall. HEM:EPC needs a back wall on a room that slopes one way: the house's heated
/// storey is behind it, so Vulcan enters a solid party wall there, with a notice (the HEMIE form
/// itself: `hemie_parts` `a_room_on_an_extension_is_the_extensions`).
#[test]
fn an_editors_lean_to_room_in_the_roof_converts_on_fhs_and_hem_epc() {
    let csv = read("tests/fixtures/rooms_per_part/extension_room.csv");
    let room = |e: &&vulcan_model_transform::ValidationError| {
        e.path.contains("Roof 2") || e.code.contains("ROOF")
    };
    let output = fhs(csv.clone());
    let errors: Vec<_> = output
        .validation
        .errors
        .iter()
        .filter(room)
        .filter(|e| !e.message.contains("heat capacity per area"))
        .collect();
    assert!(errors.is_empty(), "FHS: {errors:#?}");
    let els = output.model["Zone"]["Z"]["BuildingElement"]
        .as_object()
        .unwrap();
    let room_walls: Vec<&str> = els
        .keys()
        .filter(|k| k.starts_with("Roof 2 "))
        .map(String::as_str)
        .collect();
    assert_eq!(
        room_walls,
        [
            "Roof 2 Ext N knee wall",
            "Roof 2 Ext E gable",
            "Roof 2 Ext W gable"
        ]
    );
    assert_eq!(els["Up N"]["type"], "BuildingElementOpaque");
    // The room covers 4 x 2.4 = 9.6 of this wall's 22.4 m².
    let area = els["Up N"]["area"].as_f64().unwrap();
    assert!((area - 12.8).abs() < 0.01, "{area}");
    let output = epc(csv);
    let errors: Vec<_> = output.validation.errors.iter().filter(room).collect();
    assert!(errors.is_empty(), "HEM:EPC: {errors:#?}");
    assert!(
        output.schema_omissions.iter().any(|n| n.message
            == "Room in the roof: the house's heated storey is behind the high side, so Vulcan enters a solid party wall there, which loses no heat."),
        "{:#?}",
        output.schema_omissions
    );
}

/// A bungalow with a lower extension (walls 2.1 m against the house's 2.4 m), each with the roof
/// the Roof tool fits to its own part; the extension roof runs on into the house roof over its
/// loft, as the editor saves it (extensionOwnRoof.test.ts writes the file). FHS takes the slopes
/// as drawn, with no wall between the two lofts; the HEM:EPC existing building takes two building parts,
/// each with its own pitched roof.
#[test]
fn a_lower_extension_with_its_own_fitted_roof_converts_on_fhs_and_hem_epc() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/bungalow_lower_extension.csv");
    let fhs = fhs(csv.clone());
    let roof_errors = |output: &TransformOutput| -> Vec<String> {
        output
            .validation
            .errors
            .iter()
            // Fabric values the user enters on each element are not this test's (the fixture leaves them blank).
            .filter(|e| e.code != "E_REQUIRED_INPUT")
            .filter(|e| {
                e.path.contains("Roof ") || e.path.contains("Ext") || e.code.starts_with("E_ROOF")
            })
            .map(|e| format!("{} {}: {}", e.code, e.path, e.message))
            .collect()
    };
    assert_eq!(roof_errors(&fhs), Vec::<String>::new(), "FHS");
    let els = elements(&fhs);
    for name in ["Roof 1 Wall (S) slope", "Roof 2 Ext N slope"] {
        assert_eq!(els[name]["type"], "BuildingElementOpaque", "FHS: {name}");
    }
    // Both roofs are over lofts: no wall stands between them.
    assert!(!els.contains_key("Roof 2 wall to the loft"), "FHS");
    // The run-on over the house loft is loft, not heated envelope.
    assert!(!els.contains_key("Roof 2 Ext E slope over the loft"), "FHS");
    let epc = epc(csv);
    assert_eq!(roof_errors(&epc), Vec::<String>::new(), "EPC");
    let parts = epc.model["Zone"]["building_parts"]
        .as_object()
        .expect("building parts");
    let roofs: Vec<(String, Value)> = parts
        .iter()
        .map(|(name, part)| (name.clone(), part["roof"]["roof_type"].clone()))
        .collect();
    assert_eq!(roofs.len(), 2, "{roofs:?}");
    assert!(
        roofs
            .iter()
            .all(|(_, t)| t.as_str().is_some_and(|t| t.contains("Pitched"))),
        "{roofs:?}"
    );
}

/// The editor's house with a lean-to under one fitted roof with a vaulted ceiling
/// (`rooms_per_part/lower_slope_beside_vaulted.csv`): on FHS the wall between the house's slope and
/// the lean-to's lower slope ('Roof 1 Ext 5 wall') is an ordinary external wall, entered as drawn,
/// with the fabric of the storey wall it continues. HEM:EPC leaves it out (`hemie_parts.rs`
/// `a_wall_above_a_lower_slope_is_left_out_with_its_area`).
#[test]
fn a_wall_above_a_lower_slope_is_an_external_wall_on_fhs() {
    let csv = read("tests/fixtures/rooms_per_part/lower_slope_beside_vaulted.csv")
        .replace("IsExistingBuilding,TRUE", "IsExistingBuilding,FALSE");
    let output = fhs(csv);
    let wall = &output.model["Zone"]["Z"]["BuildingElement"]["Roof 1 Ext 5 wall"];
    assert_eq!(
        (
            &wall["type"],
            &wall["area"],
            &wall["pitch"],
            &wall["orientation360"],
            &wall["u_value"]
        ),
        (
            &serde_json::json!("BuildingElementOpaque"),
            &serde_json::json!(13.86),
            &serde_json::json!(90),
            &serde_json::json!(180),
            &serde_json::json!(0.18)
        ),
        "{wall:#}"
    );
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Rules the editor no longer repeats: the converter owns them, and its error lands on the
//! element the editor shows it on (`resolveIssueTarget`: a section path with the row's name,
//! or the HEM path of the row). Built on the two-room house in `building_parts`.

use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, IssueFix, ModelProfile, TransformOutput,
    TransformRequest, ValidationError, VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
}

fn epc_errors(csv: &str) -> Vec<ValidationError> {
    let product_data = std::fs::read_dir(format!("{DIR}/../../data/hem_database/1.0.0a10"))
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            (name, std::fs::read_to_string(&path).unwrap())
        })
        .collect();
    transform_geometry_csv(TransformRequest {
        csv: csv.into(),
        schema_json: read("../../data/schemas/hem_epc_orchestrator_input.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template_epc.json"),
        profile: ModelProfile::Epc,
        conversion_profile: ConversionProfile::EpcFullInputV1,
        product_data,
        version_metadata: VersionMetadata {
            hem_core_version: "2.0.0a4".into(),
            wrapper_version: Some("0.13.2".into()),
        },
    })
    .expect("EPC transform")
    .validation
    .errors
}

fn errors(csv: &str) -> Vec<ValidationError> {
    fhs(csv, &read("../../data/defaults/defaults_template.json"))
        .validation
        .errors
}

fn fhs(csv: &str, defaults_json: &str) -> TransformOutput {
    transform_geometry_csv(TransformRequest {
        csv: csv.into(),
        schema_json: read("../../data/schemas/input_fhs.schema.json"),
        defaults_json: defaults_json.into(),
        profile: ModelProfile::Fhs,
        conversion_profile: ConversionProfile::PythonFhsA9,
        product_data: Default::default(),
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a9".into(),
            wrapper_version: Some("1.0.0a9".into()),
        },
    })
    .expect("transform")
}

fn core(csv: &str) -> Vec<ValidationError> {
    transform_geometry_csv(TransformRequest {
        csv: csv.into(),
        schema_json: read("../../data/schemas/core-input.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template.json"),
        profile: ModelProfile::Core,
        conversion_profile: ConversionProfile::CurrentRustFhs,
        product_data: Default::default(),
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a9".into(),
            wrapper_version: None,
        },
    })
    .expect("Core transform")
    .validation
    .errors
}

fn house() -> String {
    read("tests/fixtures/building_parts/A_two_rooms_fhs.csv")
}

fn replace(csv: String, from: &str, to: &str) -> String {
    assert!(csv.contains(from), "fixture has no {from}");
    csv.replacen(from, to, 1)
}

/// The one error at `path`, with its code.
fn only_at<'a>(errors: &'a [ValidationError], code: &str, path: &str) -> &'a ValidationError {
    let at: Vec<_> = errors.iter().filter(|e| e.path == path).collect();
    assert_eq!(at.len(), 1, "one error at {path}: {errors:#?}");
    assert_eq!(at[0].code, code);
    at[0]
}

/// Was the editor's "Parent not found" (windows, doors, vents, MEV fans) and "Parent must be wall or
/// window" (vents).
#[test]
fn a_missing_or_wrong_host_is_named_on_the_hosted_row() {
    let missing = errors(&replace(house(), "0.9,G ext 2,", "0.9,Nope,"));
    let error = only_at(&missing, "E_HOSTED_ELEMENT_HOST", "/Window Elements/W ext");
    assert!(
        error.message.contains("'Nope', which is not in the model"),
        "{}",
        error.message
    );

    let door = errors(&replace(
        house(),
        "FALSE,TRUE,G main 0,",
        "FALSE,TRUE,Nope,",
    ));
    only_at(&door, "E_HOSTED_ELEMENT_HOST", "/Exposed Elements/Front");

    let fan = errors(&replace(
        house(),
        "Centralised Continuous MEV,MechanicalVentilation,,,,",
        "Centralised Continuous MEV,MechanicalVentilation,,,Nope,",
    ));
    only_at(
        &fan,
        "E_HOSTED_ELEMENT_HOST",
        "/Ventilation Systems/Centralised Continuous MEV",
    );

    // HEM:EPC converts the same rows the same way.
    let epc = read("tests/fixtures/building_parts/A_two_rooms_epc.csv");
    let epc = epc_errors(&replace(epc, "0.9,G ext 2,", "0.9,Nope,"));
    only_at(&epc, "E_HOSTED_ELEMENT_HOST", "/Window Elements/W ext");

    let vent = "Background Vent 1,Vents,,,";
    for host in ["Nope", "Main floor"] {
        let csv = replace(house(), &format!("{vent},"), &format!("{vent}{host},"));
        let errors = errors(&csv);
        let error = only_at(
            &errors,
            "E_HOSTED_ELEMENT_HOST",
            "/Ventilation Systems/Background Vent 1",
        );
        assert!(error.message.contains("Pick its wall"), "{}", error.message);
    }
}

/// Was the editor's hot water link check (`detectMissingElements`): the converter names a blank
/// or wrong link on the hot water system, even when the model has one heat source, and does not
/// move it there.
#[test]
fn a_hot_water_link_to_a_missing_heat_source_is_named_on_the_hot_water_system() {
    let link_errors = |csv: &str| -> Vec<ValidationError> {
        errors(csv)
            .into_iter()
            .filter(|e| e.code.starts_with("E_HOT_WATER_") && e.code.ends_with("HEAT_SOURCE"))
            .collect()
    };
    let wrong_link = |csv: String| {
        replace(
            csv,
            r#"""type"":""HeatSourceWet"",""name"":""hp"""#,
            r#"""type"":""HeatSourceWet"",""name"":""boiler"""#,
        )
    };
    // One heat source: a wrong link is not moved to it (no silent fallback). The error names the
    // fix, and the fix clears it.
    let errors = link_errors(&wrong_link(house()));
    let error = only_at(
        &errors,
        "E_HOT_WATER_HEAT_SOURCE",
        "/HotWaterSource/hw cylinder/HeatSource/hp/name",
    );
    assert_eq!(
        error.message,
        "Hot water 'Storage Tank': Choose what heats the coil: 'Heat Pump'."
    );
    // The editor's button links the only heat source.
    assert_eq!(error.fix, Some(IssueFix::Link));
    assert_eq!(link_errors(&house()), []);
    // One heat source row stating two heat sources: the link is not moved to the row's first.
    let two = replace(
        house(),
        r#"""var_flow_temp_ctrl_during_test"":true}}"#,
        r#"""var_flow_temp_ctrl_during_test"":true},""spare"":{""type"":""Boiler""}}"#,
    );
    let errors = link_errors(&wrong_link(two.clone()));
    only_at(
        &errors,
        "E_HOT_WATER_HEAT_SOURCE",
        "/HotWaterSource/hw cylinder/HeatSource/hp/name",
    );
    assert_eq!(link_errors(&two), []);
    // No heat source (and no wet emitters, which ask for one themselves, E044).
    let mut skip = false;
    let none: String = house()
        .lines()
        .filter(|line| {
            skip = (skip || line.starts_with("Wet Emitters,")) && !line.is_empty();
            !skip && !line.starts_with("Heat Pump,Zone 1,System,HeatSourceWet")
        })
        .map(|line| format!("{line}\n"))
        .collect();
    let errors = link_errors(&none);
    let error = only_at(
        &errors,
        "E_HOT_WATER_NO_HEAT_SOURCE",
        "/HotWaterSource/hw cylinder/HeatSource/hp/name",
    );
    assert_eq!(
        error.message,
        "Hot water 'Storage Tank': Add a heat source, then choose what heats the coil."
    );
}

/// Each heater of a tank has its own link: the coil with no heat source is named by its system and its own key, and a
/// heater that needs none, or has one, is not, in either order.
#[test]
fn a_missing_link_is_named_on_its_own_coil() {
    let coil = |link: &str| {
        format!(
            r#"{{""type"":""HeatSourceWet""{link},""heater_position"":0.1,""thermostat_position"":0.33}}"#
        )
    };
    let right = coil(r#",""name"":""hp"""#);
    let immersion = r#"{""type"":""ImmersionHeater"",""power"":3,""EnergySupply"":""mains elec"",""heater_position"":0.1,""thermostat_position"":0.33}"#;
    for wrong in [coil(""), coil(r#",""name"":""gone"""#)] {
        for (heaters, bad) in [
            (vec![("a", right.as_str()), ("b", &wrong)], vec!["b"]),
            (vec![("a", &wrong), ("b", &right)], vec!["a"]),
            (
                vec![("a", immersion), ("b", &wrong), ("c", &right)],
                vec!["b"],
            ),
            (
                vec![("a", &right), ("b", &wrong), ("c", immersion)],
                vec!["b"],
            ),
            (
                vec![("a", &wrong), ("b", immersion), ("c", &wrong)],
                vec!["a", "c"],
            ),
            (vec![("a", &right), ("b", immersion)], vec![]),
        ] {
            let map = heaters
                .iter()
                .map(|(key, heater)| format!(r#"""{key}"":{heater}"#))
                .collect::<Vec<_>>()
                .join(",");
            let row = format!(
                r#"Storage Tank,Zone 1,System,HotWaterSource,,"1,2,0","{{""HotWaterSource"":{{""hw cylinder"":{{""type"":""StorageTank"",""volume"":200,""daily_losses"":1.5,""ColdWaterSource"":""mains water"",""HeatSource"":{{{map}}}}}}}}}"#
            ) + "\"\n";
            let csv: String = house()
                .lines()
                .map(|line| {
                    if line.starts_with("Storage Tank,Zone 1,") {
                        row.clone()
                    } else {
                        format!("{line}\n")
                    }
                })
                .collect();
            let named: Vec<String> = errors(&csv)
                .into_iter()
                .filter(|e| e.code == "E_HOT_WATER_HEAT_SOURCE")
                .map(|e| e.path)
                .collect();
            let expected: Vec<String> = bad
                .iter()
                .map(|key| format!("/HotWaterSource/hw cylinder/HeatSource/{key}/name"))
                .collect();
            assert_eq!(named, expected, "{map}");
        }
    }
}

/// A tank whose last heater was removed blocks on its list of heaters, on each target; the schemas take an empty list.
#[test]
fn a_tank_that_nothing_heats_is_named_on_its_heaters() {
    let tank = |section: &str, key: &str, heaters: &str| {
        format!(
            r#"Store,Zone 1,System,{section},,"1,2,0","{{""{section}"":{{""{key}"":{{""type"":""StorageTank"",""volume"":200,""daily_losses"":1.5,""init_temp"":20,""ColdWaterSource"":""mains water"",""HeatSource"":{{{heaters}}}}}}}}}"#
        ) + "\"\n"
    };
    let immersion = r#"""i"":{""type"":""ImmersionHeater"",""power"":3,""EnergySupply"":""mains elec"",""heater_position"":0.1,""thermostat_position"":0.33}"#;
    for (section, key, message) in [
        (
            "HotWaterSource",
            "hw cylinder",
            "Hot water 'Store': Choose what heats the cylinder.",
        ),
        (
            "PreHeatedWaterSource",
            "preheated tank",
            "Pre-heated tank 'Store': Choose what heats the pre-heated tank.",
        ),
    ] {
        for epc in [false, true] {
            let named = |code: &str, heaters: &str| -> Vec<(String, String)> {
                let base = if epc {
                    read("tests/fixtures/building_parts/A_two_rooms_epc.csv")
                } else {
                    house()
                };
                let row = tank(section, key, heaters);
                let mut csv = String::new();
                for line in base.lines() {
                    let hot_water = line.contains(",System,HotWaterSource,");
                    if !(hot_water && section == "HotWaterSource") {
                        csv += &format!("{line}\n");
                    }
                    if hot_water {
                        csv += &row;
                    }
                }
                assert!(csv.contains(&row), "the base has a hot water row");
                let found = if epc { epc_errors(&csv) } else { errors(&csv) };
                found
                    .into_iter()
                    .filter(|e| e.code == code)
                    .map(|e| (e.path, e.message))
                    .collect()
            };
            assert_eq!(
                named("E_TANK_NOT_HEATED", ""),
                [(format!("/{section}/{key}/HeatSource"), message.to_string())],
                "epc {epc}"
            );
            assert_eq!(named("E_TANK_NOT_HEATED", immersion), []);
            let coil = r#"""c"":{""type"":""HeatSourceWet"",""name"":""gone"",""heater_position"":0.1,""thermostat_position"":0.33}"#;
            let links = named("E_HOT_WATER_HEAT_SOURCE", coil);
            assert_eq!(links.len(), 1);
            assert_eq!(links[0].0, format!("/{section}/{key}/HeatSource/c/name"));
        }
    }
}

/// The engine stops when a heat pump heats a tank with no upper flow temperature limit. HEM:FHS and Core ask for it on each
/// coil that a heat pump heats, and on no other heater; HEM:EPC takes its own default.
#[test]
fn a_coil_that_a_heat_pump_heats_is_asked_for_its_flow_limit() {
    let hp = |limit: &str| {
        format!(
            r#"{{""type"":""HeatSourceWet"",""name"":""hp"",""heater_position"":0.1,""thermostat_position"":0.33{limit}}}"#
        )
    };
    let stated = hp(r#",""temp_flow_limit_upper"":55"#);
    // The form's cleared field.
    let cleared = hp(r#",""temp_flow_limit_upper"":"""""#);
    let boiler = hp("").replace(r#"""hp"""#, r#"""gas"""#);
    let immersion = r#"{""type"":""ImmersionHeater"",""power"":3,""EnergySupply"":""mains elec"",""heater_position"":0.1,""thermostat_position"":0.33}"#;
    let smart = r#"""SmartHotWaterTank"",""EnergySupply_pump"":""mains elec"",""max_flow_rate_pump_l_per_min"":19,""power_pump_kW"":0.015,""temp_usable"":40"#;
    let asked = |target: &str, section: &str, kind: &str, heaters: &str| -> Vec<(String, String)> {
        let row = format!(
            r#"Cylinder,Zone 1,System,{section},,"1,2,0","{{""{section}"":{{""tank"":{{""type"":{kind},""volume"":200,""daily_losses"":1.5,""init_temp"":20,""ColdWaterSource"":""mains water"",""HeatSource"":{{{heaters}}}}}}}}}"#
        ) + "\"\nGas,Zone 1,System,HeatSourceWet,,\"1,2,0\",\"{\"\"HeatSourceWet\"\":{\"\"gas\"\":{\"\"type\"\":\"\"Boiler\"\"}}}\"\n";
        let base = if target == "epc" {
            read("tests/fixtures/building_parts/A_two_rooms_epc.csv")
        } else {
            house()
        };
        let csv: String = base
            .lines()
            .map(|line| {
                if line.contains(",System,HotWaterSource,") {
                    row.clone()
                } else {
                    format!("{line}\n")
                }
            })
            .collect();
        assert!(csv.contains(&row), "the base has a hot water row");
        let found = match target {
            "epc" => epc_errors(&csv),
            "core" => core(&csv),
            _ => errors(&csv),
        };
        found
            .into_iter()
            .filter(|e| e.path.ends_with("temp_flow_limit_upper"))
            .map(|e| (e.path, e.message))
            .collect()
    };
    let storage = r#"""StorageTank"""#;
    let blank = hp("");
    let ask = |section: &str, what: &str, key: &str| {
        (
            format!("/{section}/tank/HeatSource/{key}/temp_flow_limit_upper"),
            format!("{what} 'Cylinder': Enter the upper flow temperature limit of the coil that 'Heat Pump' heats."),
        )
    };
    for target in ["fhs", "core"] {
        for (section, what, kind) in [
            ("HotWaterSource", "Hot water", storage),
            ("HotWaterSource", "Hot water", smart),
            ("PreHeatedWaterSource", "Pre-heated tank", storage),
        ] {
            let ask = |key| ask(section, what, key);
            let run = |heaters: String| asked(target, section, kind, &heaters);
            assert_eq!(
                run(format!(r#"""hp"":{blank}"#)),
                [ask("hp")],
                "{target} {kind}"
            );
            assert_eq!(
                run(format!(r#"""a"":{blank},""b"":{stated},""c"":{cleared}"#)),
                [ask("a"), ask("c")]
            );
            assert_eq!(
                run(format!(
                    r#"""a"":{stated},""b"":{boiler},""c"":{immersion}"#
                )),
                []
            );
        }
    }
    assert_eq!(
        asked(
            "epc",
            "HotWaterSource",
            storage,
            &format!(r#"""hp"":{blank}"#)
        ),
        []
    );
}

/// A new cylinder holds only its type: on HEM:EPC its blank location stops the conversion before the schema check, and the
/// list of heaters is asked for with it, once, on each target.
#[test]
fn a_new_cylinder_asks_for_its_heater_beside_its_other_blanks() {
    let row = "Tank,Zone 1,System,HotWaterSource,,\"1,2,0\",\"{\"\"HotWaterSource\"\":{\"\"hw cylinder\"\":{\"\"type\"\":\"\"StorageTank\"\"}}}\"\n";
    for epc in [false, true] {
        let base = if epc {
            read("tests/fixtures/building_parts/A_two_rooms_epc.csv")
        } else {
            house()
        };
        for existing in [false, true] {
            if existing && !epc {
                continue;
            }
            let mut csv = String::new();
            for line in base.lines() {
                if line.contains(",System,HotWaterSource,") {
                    csv += row;
                } else if line.starts_with("IsExistingBuilding,") {
                    csv += &format!("IsExistingBuilding,{existing}\n");
                } else {
                    csv += &format!("{line}\n");
                }
            }
            assert!(csv.contains(row));
            assert!(!epc || csv.contains(&format!("IsExistingBuilding,{existing}")));
            let found = if epc { epc_errors(&csv) } else { errors(&csv) };
            let asks: Vec<_> = found
                .iter()
                .filter(|e| e.path.ends_with("/HeatSource") || e.message.contains("\"HeatSource\""))
                .map(|e| (e.code.as_str(), e.message.as_str()))
                .collect();
            assert_eq!(
                asks,
                [(
                    "E_TANK_NOT_HEATED",
                    "Hot water 'Tank': Choose what heats the cylinder."
                )],
                "epc {epc}, existing {existing}"
            );
            let location = found.iter().any(|e| e.path.ends_with("/location"));
            assert_eq!(location, epc, "{found:#?}");
        }
    }
}

/// Each type of hot water that names its heat source takes only its own types of heat source (`hot_water_takes`): any other is
/// refused, only one that fits is offered, and the button comes only with one to link.
#[test]
fn hot_water_is_offered_only_a_heat_source_its_type_takes() {
    let table: serde_json::Value =
        serde_json::from_str(include_str!("../src/model_file_words.json")).unwrap();
    let takes = table["hot_water_takes"]["types"].as_object().unwrap();
    assert_eq!(takes.len(), 4);
    let source = |name: &str, kind: &str| {
        format!(
            r#"{name},Zone 1,System,HeatSourceWet,,"1,2,0","{{""HeatSourceWet"":{{""{name} key"":{{""type"":""{kind}""}}}}}}"#
        ) + "\"\n"
    };
    let link_errors = |hot_water: &str, link: &str, sources: &str| -> Vec<(String, bool)> {
        let link = if link.is_empty() {
            String::new()
        } else {
            format!(r#",""HeatSourceWet"":""{link} key"""#)
        };
        let row = format!(
            r#"Cylinder,Zone 1,System,HotWaterSource,,"1,2,0","{{""HotWaterSource"":{{""hw cylinder"":{{""type"":""{hot_water}"",""ColdWaterSource"":""mains water""{link}}}}}}}"#
        ) + "\"\n";
        let csv: String = house()
            .lines()
            .map(|line| {
                if line.starts_with("Storage Tank,Zone 1,") {
                    format!("{row}{sources}")
                } else if line.starts_with("Heat Pump,Zone 1,System,HeatSourceWet") {
                    String::new()
                } else {
                    format!("{line}\n")
                }
            })
            .collect();
        errors(&csv)
            .into_iter()
            .filter(|e| e.code == "E_HOT_WATER_HEAT_SOURCE")
            .map(|e| (e.message, e.fix == Some(IssueFix::Link)))
            .collect()
    };
    for (hot_water, take) in takes {
        let words = take["words"].as_str().unwrap();
        for fits in take["heat_sources"].as_array().unwrap() {
            let fits = fits.as_str().unwrap();
            let (right, wrong) = (source("Right", fits), source("Wrong", "HeatPump"));
            for both in [format!("{right}{wrong}"), format!("{wrong}{right}")] {
                assert_eq!(link_errors(hot_water, "Right", &both), []);
                assert_eq!(
                    link_errors(hot_water, "Wrong", &both),
                    [(
                        format!("Hot water 'Cylinder': {words} Choose 'Right'."),
                        true
                    )]
                );
                for link in ["", "Gone"] {
                    assert_eq!(
                        link_errors(hot_water, link, &both),
                        [(
                            "Hot water 'Cylinder': Choose what heats the hot water: 'Right'."
                                .to_string(),
                            true
                        )]
                    );
                }
            }
        }
        let wrong = source("Wrong", "HeatPump");
        for link in ["", "Gone", "Wrong"] {
            assert_eq!(
                link_errors(hot_water, link, &wrong),
                [(format!("Hot water 'Cylinder': {words} Add a heat source of type {}, or choose another type of hot water.", take["add"].as_str().unwrap()), false)]
            );
        }
    }
}

/// A heat source just added, as the editor saves it ("Create heat source", then a rename) and as an earlier version did:
/// a link to it holds, and the run asks for its type once, in each calculation.
#[test]
fn a_heat_source_with_no_type_is_asked_for_it_and_its_links_hold() {
    let existing = read("tests/fixtures/building_parts/A_two_rooms_epc.csv");
    let epc = replace(
        existing.clone(),
        "IsExistingBuilding,TRUE",
        "IsExistingBuilding,FALSE",
    );
    type Check = fn(&str) -> Vec<ValidationError>;
    for (house, check, fix) in [
        (house(), errors as Check, "Choose its preset or product."),
        (epc, epc_errors as Check, "Choose its type."),
        (existing, epc_errors as Check, "Choose its type."),
    ] {
        for (name, cell) in [
            (
                "Kitchen boiler",
                r#""{""HeatSourceWet"":{""New source"":{}}}""#,
            ),
            (
                "New source",
                r#""{""HeatSourceWet"":{""New source"":{}},""_default_coords"":[[1,2,0]]}""#,
            ),
        ] {
            let csv: String = house
                .lines()
                .map(|line| {
                    if line.starts_with("Heat Pump,Zone 1,System,HeatSourceWet") {
                        format!("{name},Zone 1,System,HeatSourceWet,,\"1,2,0\",{cell}\n")
                    } else {
                        let link = r#"""type"":""HeatSourceWet"",""name"":"#;
                        format!(
                            "{}\n",
                            line.replace(
                                &format!(r#"{link}""hp"""#),
                                &format!(r#"{link}""New source"""#)
                            )
                        )
                    }
                })
                .collect();
            let errors = check(&csv);
            let ask = only_at(
                &errors,
                "E_HEAT_SOURCE_TYPE",
                "/HeatSourceWet/New source/type",
            );
            assert_eq!(
                ask.message,
                format!("Heat source '{name}' has no type. {fix}")
            );
            // Its other inputs wait for the type, and the cylinder's link names a heat source of the model.
            let other: Vec<_> = errors
                .iter()
                .filter(|e| {
                    e.code != "E_HEAT_SOURCE_TYPE"
                        && e.code != "E_EPC_PRIMARY_PIPE_NOT_PLACED"
                        && (e.path.starts_with("/HeatSourceWet")
                            || e.path.starts_with("/HotWaterSource"))
                })
                .collect();
            assert!(other.is_empty(), "{other:#?}");
        }
    }
}

/// Was the editor's space heating link check (`validateElement`): the converter names a wet or
/// warm-air space heating system whose heat source the model lacks, or a warm-air system on
/// anything but an air-to-air heat pump, on the system's link.
#[test]
fn a_space_heating_link_to_a_missing_heat_source_is_named_on_the_link() {
    let link_errors = |csv: &str| -> Vec<ValidationError> {
        errors(csv)
            .into_iter()
            .filter(|e| e.code.starts_with("E_SPACE_HEAT_"))
            .collect()
    };
    // The house's radiators link its heat pump.
    assert_eq!(link_errors(&house()), []);
    // The house without its radiators (which group into a system of their own), plus a row.
    let house_with = |drop_heat_pump: bool, rows: &[String]| -> String {
        let mut skip = false;
        let mut csv = String::new();
        for line in house().lines() {
            skip = (skip || line.starts_with("Wet Emitters,")) && !line.is_empty();
            if skip || (drop_heat_pump && line.starts_with("Heat Pump,Zone 1,System,HeatSourceWet"))
            {
                continue;
            }
            if line.starts_with("Storage Tank,Zone 1,") {
                csv.push_str(&rows.concat());
            }
            csv.push_str(line);
            csv.push('\n');
        }
        csv
    };
    let system = |name: &str, kind: &str, link: &str| {
        format!(
            r#"{name},Zone 1,System,SpaceHeatSystem,,"0,0,0","{{""SpaceHeatSystem"":{{""{name}"":{{""type"":""{kind}"",""HeatSource"":{{""name"":""{link}""}},""Zone"":""Zone 1""}}}}}}"
"#
        )
    };
    let boiler = r#"Boiler,Zone 1,System,HeatSourceWet,,"0,0,0","{""HeatSourceWet"":{""boiler"":{""type"":""Boiler""}}}"
"#
    .to_string();
    // Two heat sources: a wrong link is not repointed.
    let errors = link_errors(&house_with(
        false,
        &[
            boiler.clone(),
            system("upstairs", "WetDistribution", "gone"),
        ],
    ));
    let error = only_at(
        &errors,
        "E_SPACE_HEAT_HEAT_SOURCE",
        "/SpaceHeatSystem/upstairs/HeatSource/name",
    );
    assert_eq!(
        error.message,
        "Space heating 'upstairs': Choose the heat source for this space heating: 'Heat Pump' or 'Boiler'."
    );
    // The fix is offered; the editor shows its button only while the model has one heat source.
    assert_eq!(error.fix, Some(IssueFix::Link));
    // A warm-air system takes only an air-to-air heat pump.
    let errors = link_errors(&house_with(
        false,
        &[boiler, system("warm", "WarmAir", "hp")],
    ));
    let error = only_at(
        &errors,
        "E_SPACE_HEAT_HEAT_SOURCE",
        "/SpaceHeatSystem/warm/HeatSource/name",
    );
    assert!(
        error.message.contains("needs a heat pump that heats air"),
        "{}",
        error.message
    );
    // A heat source with no type yet is asked for its type, not refused on the link.
    let untyped = r#"New,Zone 1,System,HeatSourceWet,,"0,0,0","{""HeatSourceWet"":{""new"":{}}}"
"#
    .to_string();
    assert_eq!(
        link_errors(&house_with(
            false,
            &[untyped, system("warm", "WarmAir", "new")]
        )),
        []
    );
    // HEM cannot run warm air from a hybrid heat pump.
    let hybrid = r#"Hybrid,Zone 1,System,HeatSourceWet,,"0,0,0","{""HeatSourceWet"":{""a2a"":{""type"":""HeatPump"",""sink_type"":""Air"",""boiler"":{}}}}"
"#
    .to_string();
    let errors = link_errors(&house_with(
        false,
        &[hybrid, system("warm", "WarmAir", "a2a")],
    ));
    let error = only_at(
        &errors,
        "E_SPACE_HEAT_HEAT_SOURCE",
        "/SpaceHeatSystem/warm/HeatSource/name",
    );
    assert!(
        error.message.contains("hybrid heat pump"),
        "{}",
        error.message
    );
    // One heat source: a wrong link is not moved to it, and choosing it clears the error.
    let errors = link_errors(&house_with(
        false,
        &[system("upstairs", "WetDistribution", "gone")],
    ));
    let error = only_at(
        &errors,
        "E_SPACE_HEAT_HEAT_SOURCE",
        "/SpaceHeatSystem/upstairs/HeatSource/name",
    );
    assert!(
        error
            .message
            .ends_with("Choose the heat source for this space heating: 'Heat Pump'."),
        "{}",
        error.message
    );
    assert_eq!(error.fix, Some(IssueFix::Link));
    // Warm air with one heat source this check refuses (the house's heat pump heats water): no button.
    let errors = link_errors(&house_with(false, &[system("warm", "WarmAir", "gone")]));
    let error = only_at(
        &errors,
        "E_SPACE_HEAT_HEAT_SOURCE",
        "/SpaceHeatSystem/warm/HeatSource/name",
    );
    assert_eq!(error.fix, None);
    let fixed = link_errors(&house_with(
        false,
        &[system("upstairs", "WetDistribution", "hp")],
    ));
    assert!(
        fixed
            .iter()
            .all(|e| !e.path.starts_with("/SpaceHeatSystem/upstairs")),
        "{fixed:?}"
    );
    // No heat source (and no wet emitters, which ask for one themselves, E044).
    let errors = link_errors(&house_with(
        true,
        &[system("upstairs", "WetDistribution", "hp")],
    ));
    let error = only_at(
        &errors,
        "E_SPACE_HEAT_NO_HEAT_SOURCE",
        "/SpaceHeatSystem/upstairs/HeatSource/name",
    );
    assert_eq!(
        error.message,
        "Space heating 'upstairs': Add a heat source, then choose that source for this space heating."
    );
}

const PV_HEADER: &str = "On-Site Generation,,,,,,,,,,\nName,Type,generation_type,pitch,orientation360,base_height,peak_power,width,height,coords,extra_json\n";

fn pv_errors(cells: &str) -> Vec<ValidationError> {
    let extra = r#""{""ventilation_strategy"":""moderately_ventilated"",""EnergySupply"":""mains elec"",""shading"":[],""inverter_peak_power_dc"":2.5,""inverter_peak_power_ac"":2.2,""inverter_is_inside"":false,""inverter_type"":""optimised_inverter""}""#;
    let csv = format!(
        "{}\n{PV_HEADER}PV 1,OnSiteGeneration,PhotovoltaicSystem,{cells},,{extra}\n",
        house()
    );
    errors(&csv)
        .into_iter()
        .filter(|e| e.path.starts_with("/OnSiteGeneration"))
        .collect()
}

/// Was the editor's PV range block: peak power 0.001-100 kWp, pitch 0-90, orientation 0-360,
/// base height 0-500 m (the editor refused 0, which the schema takes), width and height above 0, at most 100 m.
#[test]
fn a_pv_array_out_of_range_or_blank_is_named_on_the_array() {
    assert_eq!(
        pv_errors("35,180,0,3.4,1.6,1.0"),
        vec![],
        "base height 0 runs"
    );

    let bad = pv_errors("95,400,600,150,0,200");
    for field in [
        "peak_power",
        "pitch",
        "orientation360",
        "base_height",
        "width",
        "height",
    ] {
        let error = only_at(&bad, "E026", &format!("/OnSiteGeneration/PV 1/{field}"));
        assert!(
            error.message.starts_with("On-Site Generation 'PV 1': "),
            "{}",
            error.message
        );
    }

    let blank = pv_errors(",,,,,");
    for field in [
        "peak_power",
        "pitch",
        "orientation360",
        "base_height",
        "width",
        "height",
    ] {
        let required = format!("On-Site Generation 'PV 1': \"{field}\" is a required property");
        assert!(
            blank
                .iter()
                .any(|e| e.path == "/OnSiteGeneration/PV 1" && e.message == required),
            "{required}: {blank:#?}"
        );
    }
}

/// A HEM:EPC new build's zone with no light rows: the converter names it at the zone's Lighting,
/// the editor's Lighting To add row, not the schema's Zone `anyOf` around it. An existing building's
/// HEMIE geometry takes no lights.
#[test]
fn an_epc_zone_with_no_lights_is_named_at_its_lighting() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/epc_new_build.csv");
    assert!(epc_errors(&csv).is_empty(), "{:#?}", epc_errors(&csv));
    let unlit: String = csv
        .lines()
        .filter(|line| !line.starts_with("Light,Zone 1,"))
        .collect::<Vec<_>>()
        .join("\n");
    let errors = epc_errors(&unlit);
    let error = only_at(&errors, "E_EPC_ZONE_LIGHTING", "/Zone/Zone 1/Lighting");
    assert_eq!(error.message, "Add at least one light to 'Zone 1'.");
    assert_eq!(errors.len(), 1, "{errors:#?}");
}

/// Was the editor's "FHS: thermal bridge elements required" zone issue, which did not stop the run:
/// FHS and HEM:EPC take an empty `ThermalBridging` and add no junction heat loss, unsaid. A HEM:EPC
/// existing building takes HEMIE's age-band y-value, so its zone needs none.
#[test]
fn a_zone_with_no_thermal_bridges_is_named_at_its_thermal_bridging() {
    let fhs = errors(&house());
    let error = only_at(
        &fhs,
        "E_ZONE_THERMAL_BRIDGING",
        "/Zone/Zone 1/ThermalBridging",
    );
    // HEM:FHS 1.0.0a9 takes no simplified total, so adding the bridges is the one fix.
    assert_eq!(
        error.message,
        "Zone 'Zone 1' has no thermal bridges, so the calculation adds no heat loss at the junctions. Add a thermal bridge at each junction."
    );
    let simplified = errors(&replace(house(), "2.65,FALSE,", "2.65,TRUE,"));
    assert!(
        simplified
            .iter()
            .all(|e| e.code != "E_ZONE_THERMAL_BRIDGING"),
        "{simplified:#?}"
    );

    // The HEM:EPC new build takes the simplified total; unticked, it has no bridges.
    let no_bridges = replace(
        read("../../apps/cli/src/__tests__/fixtures/epc_new_build.csv"),
        "2.4,TRUE,",
        "2.4,FALSE,",
    );
    let new_build = epc_errors(&no_bridges);
    // HEM:EPC takes the simplified total, so the zone's tick is the other fix.
    assert_eq!(
        only_at(&new_build, "E_ZONE_THERMAL_BRIDGING", "/Zone/Zone 1/ThermalBridging").message,
        "Zone 'Zone 1' has no thermal bridges, so the calculation adds no heat loss at the junctions. Add a thermal bridge at each junction. For early design, set Simplified thermal bridging on the zone to Yes."
    );
    let existing =
        epc_errors(&no_bridges.replace("IsExistingBuilding,FALSE", "IsExistingBuilding,TRUE"));
    assert!(
        existing.iter().all(|e| e.code != "E_ZONE_THERMAL_BRIDGING"),
        "{existing:#?}"
    );
}

/// A new build's heat pump with only its product picked failed as a whole ("matches none of the
/// forms"): HEM:EPC's existing-building form, which needs `model_type: hemie`, was read as one of
/// its forms. Its errors now name the fields it lacks. Where a converter error already names the
/// fault (an unpicked product), it stays the one message.
#[test]
fn a_new_build_heat_source_names_what_it_lacks() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/epc_new_build.csv");
    let plant = |extra: &str| -> String {
        let rows: String = csv
            .lines()
            .filter(|line| !line.starts_with("Instant Elec Heater,"))
            .map(|line| format!("{line}\n"))
            .collect();
        format!("{rows}Plant,Zone 1,System,HeatSourceWet,,\"0,0,0\",\"{extra}\"\n")
    };
    let messages = |extra: &str| -> Vec<String> {
        epc_errors(&plant(extra))
            .into_iter()
            .filter(|e| e.path.starts_with("/HeatSourceWet"))
            .map(|e| e.message)
            .collect()
    };
    // The model's only electricity supply and the product's source type fill the two blanks
    // (`fill_single_candidates`), so the heat pump runs with only its product picked.
    assert_eq!(
        messages(
            r#"{""HeatSourceWet"":{""Plant"":{""type"":""HeatPump"",""product_id"":693002}}}"#
        ),
        Vec::<String>::new()
    );
    // No product and no source type: the product message asks for the source type, once.
    assert_eq!(
        messages(
            r#"{""HeatSourceWet"":{""Plant"":{""type"":""HeatPump"",""EnergySupply"":""mains elec""}}}"#
        ),
        ["'Plant' needs a HEM Database product. State the heat pump's source type."]
    );
    // No energy supply yet: one message, at the supply, asks for it and then the product.
    let unfuelled = messages(
        r#"{""HeatSourceWet"":{""Plant"":{""type"":""Boiler"",""EnergySupply_aux"":""mains elec"",""boiler_location"":""internal""}}}"#,
    );
    assert_eq!(
        unfuelled,
        ["'Plant' has no energy supply. Choose its energy supply, then pick its boiler product."]
    );
    let at = epc_errors(&plant(
        r#"{""HeatSourceWet"":{""Plant"":{""type"":""Boiler"",""EnergySupply_aux"":""mains elec"",""boiler_location"":""internal""}}}"#,
    ));
    only_at_code(
        &at,
        "E_PRODUCT_REQUIRED",
        "/HeatSourceWet/Plant/EnergySupply",
    );
    // A fuel no boiler product burns: nothing to pick until the supply changes.
    let fuel = messages(
        r#"{""HeatSourceWet"":{""Plant"":{""type"":""Boiler"",""EnergySupply"":""mains elec"",""EnergySupply_aux"":""mains elec"",""boiler_location"":""internal""}}}"#,
    );
    assert_eq!(
        fuel,
        ["'Plant': the pinned HEM Database has no boiler product that burns electricity. Choose the type Direct electric boiler, or choose another energy supply."]
    );
    // A picked gas boiler whose supply changes: the list follows the fuel, so the same messages
    // stand, not a pick from an empty list.
    let gas = 690205;
    assert_eq!(
        messages(&format!(
            r#"{{""HeatSourceWet"":{{""Plant"":{{""type"":""Boiler"",""product_id"":{gas},""EnergySupply"":""mains elec"",""EnergySupply_aux"":""mains elec"",""boiler_location"":""internal""}}}}}}"#
        )),
        fuel
    );
    assert_eq!(
        messages(&format!(
            r#"{{""HeatSourceWet"":{{""Plant"":{{""type"":""Boiler"",""product_id"":{gas},""EnergySupply_aux"":""mains elec"",""boiler_location"":""internal""}}}}}}"#
        )),
        unfuelled
    );
    // A picked gas boiler on a solid fuel: one message, offering the boiler type that burns it.
    assert_eq!(
        messages(&format!(
            r#"{{""HeatSourceWet"":{{""Plant"":{{""type"":""Boiler"",""product_id"":{gas},""EnergySupply"":""wood logs"",""EnergySupply_aux"":""mains elec"",""boiler_location"":""internal""}}}}}}"#
        )),
        ["'Plant': the pinned HEM Database has no boiler product that burns wood logs. Choose the type Solid fuel boiler, or choose another energy supply."]
    );
}

/// A required Metadata row the model lacks is named once, at its Global Settings row, not again
/// by the schema's ventilation forms.
#[test]
fn a_missing_epc_ventilation_row_is_named_once() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/epc_new_build.csv");
    let csv: String = csv
        .lines()
        .filter(|line| !line.starts_with("Ventilation_terrain_class,"))
        .map(|line| format!("{line}\n"))
        .collect();
    let errors = epc_errors(&csv);
    let required = only_at_code(
        &errors,
        "E_REQUIRED_INPUT",
        "/Metadata/Ventilation_terrain_class",
    );
    assert_eq!(
        required.message,
        "'Terrain class' is not stated. Choose 'Terrain class' in Global Settings."
    );
    let schema: Vec<_> = errors
        .iter()
        .filter(|e| e.path.starts_with("/InfiltrationVentilation"))
        .collect();
    assert!(schema.is_empty(), "{schema:#?}");
}

fn only_at_code<'a>(errors: &'a [ValidationError], code: &str, path: &str) -> &'a ValidationError {
    let at: Vec<_> = errors
        .iter()
        .filter(|e| e.path == path && e.code == code)
        .collect();
    assert_eq!(at.len(), 1, "one {code} at {path}: {errors:#?}");
    at[0]
}

/// A HEM:EPC mapping error explains the value it left out: a PV array that shares a missing
/// array's inverter is named once, on its shared inverter, not again by the schema's inverter
/// fields of the form it is written as.
#[test]
fn an_epc_pv_array_sharing_a_missing_inverter_is_named_once() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/epc_new_build.csv");
    let extra = r#""{""ventilation_strategy"":""moderately_ventilated"",""EnergySupply"":""mains elec"",""shading"":[],""inverter_shared_with"":""Nope""}""#;
    let csv = format!("{csv}\n{PV_HEADER}West,OnSiteGeneration,PhotovoltaicSystem,35,270,0,2.0,3.4,1.6,,{extra}\n");
    let errors: Vec<_> = epc_errors(&csv)
        .into_iter()
        .filter(|e| e.path.starts_with("/OnSiteGeneration"))
        .collect();
    assert_eq!(errors.len(), 1, "{errors:#?}");
    assert_eq!(errors[0].code, "E_EPC_PV_INVERTER");
    // The editor offers the model's only PV array with its own inverter.
    assert_eq!(errors[0].fix, Some(IssueFix::Link));
}

/// A new build's cylinder with no volume is asked for its volume: HEM:EPC's existing-building
/// cylinder form (its `model_type` beside its nested size forms) is not read as its form.
#[test]
fn a_new_build_cylinder_with_no_volume_is_asked_for_it() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/epc_new_build.csv");
    assert!(
        csv.contains(r#"""volume"":80,"#),
        "fixture cylinder states a volume"
    );
    let errors = epc_errors(&csv.replacen(r#"""volume"":80,"#, "", 1));
    let at: Vec<_> = errors
        .iter()
        .filter(|e| e.path.starts_with("/HotWaterSource"))
        .map(|e| e.message.as_str())
        .collect();
    assert_eq!(at, ["\"volume\" is a required property"], "{errors:#?}");
}

/// An energy supply that a row names and the model does not define is named on that row before
/// the run, with the supplies the model has: the engine never sees the reference. An all-electric
/// home's gas hob was "EnergySupply 'mains gas' does not exist" from HEM:EPC: a supply the
/// converter has a default for (mains gas) is added, as it is for a system that names it.
#[test]
fn an_undefined_energy_supply_is_named_on_its_row() {
    let csv = read("tests/fixtures/epc_full_input/existing/elec_boiler_product.csv");
    assert!(epc_errors(&csv).is_empty(), "{:#?}", epc_errors(&csv));
    let hob = |supply: &str| {
        replace(
            csv.clone(),
            r#"Hobs,Appliance,Hobs,"{""EnergySupply"":""mains elec""}""#,
            &format!(r#"Hobs,Appliance,Hobs,"{{""EnergySupply"":""{supply}""}}""#),
        )
    };
    let gas = epc_errors(&hob("mains gas"));
    assert!(
        gas.is_empty(),
        "a gas hob in an all-electric home: {gas:#?}"
    );
    let csv = replace(
        hob("town gas"),
        r#"""DirectElectricBoiler"",""EnergySupply"":""mains elec"""#,
        r#"""DirectElectricBoiler"",""EnergySupply"":""second elec"""#,
    );
    let errors = epc_errors(&csv);
    let at = only_at(
        &errors,
        "E_EPC_SYSTEM_REFERENCE",
        "/Appliances/Hobs/EnergySupply",
    );
    assert_eq!(
        at.message,
        "'Hobs' uses energy supply 'town gas', which the model does not have. Choose energy supply 'Mains electricity'."
    );
    only_at(
        &errors,
        "E_EPC_SYSTEM_REFERENCE",
        "/HeatSourceWet/hp/EnergySupply",
    );
}

#[test]
fn an_fhs_supply_with_no_default_is_named_on_its_row() {
    let csv = replace(
        house(),
        r#"{""EnergySupply"":""mains elec"",""design_outdoor_air_flow_rate"#,
        r#"{""EnergySupply"":""town gas"",""design_outdoor_air_flow_rate"#,
    );
    let errors = errors(&csv);
    let at = errors
        .iter()
        .find(|e| e.code == "E_EPC_SYSTEM_REFERENCE")
        .unwrap_or_else(|| panic!("{errors:#?}"));
    assert!(at.path.ends_with("/EnergySupply"), "{at:#?}");
    assert!(at.message.contains("'town gas'"), "{at:#?}");
}

/// HEM:FHS 1.0.0a9: a house's heat interface unit states no building-level distribution losses
/// (`check_hiu_distribution_losses`). The message names the HIU's Systems row and the path its
/// plant and field, so `resolveIssueTarget` opens that row at the field (the row holds plant `hp`).
#[test]
fn a_house_hiu_with_distribution_losses_is_named_on_its_row() {
    let csv = house();
    let row = csv
        .lines()
        .find(|line| line.starts_with("Heat Pump,"))
        .unwrap()
        .to_string();
    let plant = r#"{""HeatSourceWet"":{""hp"":{""type"":""HIU"",""power_max"":20,""HIU_daily_loss"":0.8,""building_level_distribution_losses"":5,""EnergySupply"":{""factor"":{""Emissions Factor kgCO2e/kWh"":0.12,""Emissions Factor kgCO2e/kWh including out-of-scope emissions"":0.15,""Primary Energy Factor kWh/kWh delivered"":1.1}}}},""_system_source"":""custom""}"#;
    let csv = replace(
        csv,
        &row,
        &format!(r#"Heat Pump,Zone 1,System,HeatSourceWet,,"-29.566,3.815,0.000","{plant}""#),
    );
    let errors = errors(&csv);
    let error = only_at(
        &errors,
        "E_HIU_DISTRIBUTION_LOSSES",
        "/HeatSourceWet/hp/building_level_distribution_losses",
    );
    assert!(
        error
            .message
            .starts_with("Heat interface unit 'Heat Pump':"),
        "{}",
        error.message
    );
}

/// A fatal build error names a system by its Systems row too, as the validation errors do.
#[test]
fn a_fatal_error_names_the_space_heating_by_its_row() {
    let row = "Zone 1 radiator,Zone 1,System,SpaceHeatSystem";
    let csv = replace(
        house(),
        row,
        "Downstairs radiators,Zone 1,System,SpaceHeatSystem",
    );
    let at = csv.find("Downstairs radiators,Zone 1,System").unwrap();
    let csv = format!(
        "{}{}",
        &csv[..at],
        csv[at..].replacen(r#"""Zone"":""Zone 1"""#, r#"""Zone"":""Zone 2"""#, 1)
    );
    let error = match transform_geometry_csv(TransformRequest {
        csv,
        schema_json: read("../../data/schemas/input_fhs.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template.json"),
        profile: ModelProfile::Fhs,
        conversion_profile: ConversionProfile::PythonFhsA9,
        product_data: Default::default(),
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a9".into(),
            wrapper_version: Some("1.0.0a9".into()),
        },
    }) {
        Err(vulcan_model_transform::TransformError::Build(error)) => error,
        other => panic!(
            "expected a build error, got {:?}",
            other.map(|o| o.validation.errors)
        ),
    };
    assert_eq!(error.code, "E054", "{}", error.message);
    assert_eq!(
        error
            .validation_errors
            .iter()
            .map(|e| e.path.as_str())
            .collect::<Vec<_>>(),
        ["/SpaceHeatSystem/Zone 1 radiator"]
    );
    assert!(
        error.message.contains("'Downstairs radiators'")
            && !error.message.contains("'Zone 1 radiator'"),
        "{}",
        error.message
    );
}

/// A blank fan or PV supply takes the model's only electricity supply, shown with its source;
/// the defaults file and the editor write none. The candidates are every electricity supply
/// the model offers, used or not, as the editor lists them: with two, the input stays blank and
/// is asked for. A stored supply (every released saved model holds one) converts as before.
#[test]
fn a_blank_fan_or_pv_supply_takes_the_only_electricity_supply() {
    let stated = r#"""EnergySupply"":""mains elec"","#;
    let pv = r#""{""ventilation_strategy"":""moderately_ventilated"",""EnergySupply"":""mains elec"",""shading"":[],""inverter_peak_power_dc"":2.5,""inverter_peak_power_ac"":2.2,""inverter_is_inside"":false,""inverter_type"":""optimised_inverter""}""#;
    let csv = format!(
        "{}\n{PV_HEADER}PV 1,OnSiteGeneration,PhotovoltaicSystem,30,180,0,2.0,3.4,1.6,,{pv}\n",
        house()
    );
    // The fan, the heat pump and the array.
    assert_eq!(csv.matches(stated).count(), 3);
    let defaults = read("../../data/defaults/defaults_template.json");
    let fan = "/InfiltrationVentilation/MechanicalVentilation/Centralised Continuous MEV";
    let array = "/OnSiteGeneration/PV 1";
    let filled = |out: &TransformOutput| -> Vec<(String, String, Option<String>)> {
        out.derived_defaults
            .iter()
            .filter(|d| d.field == "EnergySupply" && [fan, array].contains(&d.path.as_str()))
            .map(|d| (d.path.clone(), d.value.to_string(), d.from.clone()))
            .collect()
    };
    let supply =
        |out: &TransformOutput, at: &str| out.model.pointer(&format!("{at}/EnergySupply")).cloned();

    // Stored: kept, nothing derived.
    let kept = fhs(&csv, &defaults);
    assert_eq!(filled(&kept), []);
    assert_eq!(supply(&kept, fan), Some("mains elec".into()));
    assert_eq!(supply(&kept, array), Some("mains elec".into()));

    // Blank: the only electricity supply, with its source.
    let blank = csv.replace(stated, "");
    let one = fhs(&blank, &defaults);
    let from = Some("from the only electricity supply".to_string());
    assert_eq!(
        filled(&one),
        [
            (fan.to_string(), "\"mains elec\"".to_string(), from.clone()),
            (
                array.to_string(),
                "\"mains elec\"".to_string(),
                from.clone()
            ),
        ]
    );
    assert_eq!(supply(&one, fan), Some("mains elec".into()));
    assert!(
        one.validation
            .errors
            .iter()
            .all(|e| !e.path.ends_with("/EnergySupply")),
        "{:#?}",
        one.validation.errors
    );

    // Two electricity supplies, one unused: no fill, and each blank supply is asked for.
    let two = defaults.replacen(
        r#""mains elec": {"#,
        r#""export grid": {"fuel": "electricity"}, "mains elec": {"#,
        1,
    );
    assert_ne!(two, defaults, "the defaults file names 'mains elec'");
    let asked = fhs(&blank, &two);
    assert_eq!(filled(&asked), []);
    for at in [fan, array] {
        assert!(
            asked.validation.errors.iter().any(|e| e.path == at
                && e.keyword.as_deref() == Some("required")
                && e.message.contains("EnergySupply")),
            "{at} asks for its supply: {:#?}",
            asked.validation.errors
        );
    }

    // One electricity supply under another name: that one.
    let grid = fhs(
        &blank.replace("mains elec", "grid"),
        &defaults.replace("mains elec", "grid"),
    );
    assert_eq!(supply(&grid, fan), Some("grid".into()));
    assert_eq!(supply(&grid, array), Some("grid".into()));
    assert!(grid.model.pointer("/EnergySupply/grid").is_some());
}

/// An FHS underfloor heating product gives no convective fraction (HEM Database question E39), and
/// the converter has no default for it: with a product picked and the fraction blank, the check
/// asks for it on the emitter's row. method-note: fhs-ufh-product
#[test]
fn an_fhs_underfloor_heating_product_leaves_the_convective_fraction_to_the_assessor() {
    let csv = replace(
        house(),
        r#"Radiator GF A,Zone 1,WetEmitter,radiator,,1,"-28.700,0.300,0.000|-27.260,0.300,0.000","{""product_id"":650047,""c_per_m"":0.0112,""length"":1.44,""thermal_mass_per_m"":0.019,""frac_convective"":0.92,""n"":1.2}""#,
        r#"UFH,Zone 1,WetEmitter,ufh,12,,"-28.700,0.300,0.000|-25.700,0.300,0.000|-25.700,4.300,0.000|-28.700,4.300,0.000","{""product_id"":1000000}""#,
    );
    let errors = errors(&csv);
    let asked: Vec<_> = errors
        .iter()
        .filter(|e| e.message.contains("frac_convective"))
        .collect();
    assert_eq!(asked.len(), 1, "{errors:#?}");
    assert!(
        asked[0].message.starts_with("Emitter 'UFH'")
            && asked[0]
                .message
                .contains("\"frac_convective\" is a required property"),
        "{}",
        asked[0].message
    );
    // The product gives the rest: nothing else is asked of the underfloor heating.
    assert!(
        !errors
            .iter()
            .any(|e| e.message.contains("system_performance_factor")
                || e.message.contains("equivalent_specific_thermal_mass")
                || e.code == "E_UFH_PRODUCT"),
        "{errors:#?}"
    );
}

/// HEM:EPC reads a heat pump's sink type from its product row (the system catalogue), so the
/// converter cannot tell whether the model's only heat source can run warm air: a warm-air link
/// gets no Link button there. A wet system's link gets one.
#[test]
fn an_epc_warm_air_link_offers_no_link_button() {
    let csv = read("../../apps/cli/src/__tests__/fixtures/epc_new_build.csv");
    let with = |kind: &str| -> Vec<ValidationError> {
        let rows: String = csv
            .lines()
            .filter(|line| !line.starts_with("Instant Elec Heater,"))
            .map(|line| format!("{line}\n"))
            .collect();
        epc_errors(&format!(
            r#"{rows}Plant,Zone 1,System,HeatSourceWet,,"0,0,0","{{""HeatSourceWet"":{{""Plant"":{{""type"":""HeatPump"",""product_id"":693002}}}}}}"
Heating,Zone 1,System,SpaceHeatSystem,,"0,0,0","{{""SpaceHeatSystem"":{{""Heating"":{{""type"":""{kind}"",""HeatSource"":{{""name"":""gone""}},""Zone"":""Zone 1""}}}}}}"
"#
        ))
    };
    let at = "/SpaceHeatSystem/Heating/HeatSource/name";
    let fix = |kind: &str| {
        let errors = with(kind);
        let found: Vec<_> = errors
            .iter()
            .filter(|e| e.path == at && e.code == "E_SPACE_HEAT_HEAT_SOURCE")
            .collect();
        assert_eq!(found.len(), 1, "{errors:#?}");
        found[0].fix
    };
    assert_eq!(fix("WarmAir"), None);
    assert_eq!(fix("WetDistribution"), Some(IssueFix::Link));
}

/// "Unheated pitched roof" left blank on a slope: no target has a default for it, and HEM:EPC's
/// existing building form took the slope as heated in silence. Every target refuses it once, on
/// its field, where the run reads the answer: the existing form on any slope, the others at 60
/// degrees or less, where HEM asks for it.
#[test]
fn a_roof_slope_with_no_answer_for_unheated_pitched_roof_is_refused_on_every_target() {
    let existing = read("tests/fixtures/building_parts/A_two_rooms_epc.csv");
    let new_build = replace(
        existing.clone(),
        "IsExistingBuilding,TRUE",
        "IsExistingBuilding,FALSE",
    );
    let roof = |csv: &str, pitch: &str, answer: &str| {
        replace(
            csv.into(),
            "24.00,40,1,1,0,5.3,TRUE",
            &format!("24.00,{pitch},1,1,0,5.3,{answer}"),
        )
    };
    type Target<'a> = (
        &'a str,
        String,
        &'a dyn Fn(&str) -> Vec<ValidationError>,
        bool,
    );
    let targets: [Target; 4] = [
        ("Core", house(), &core, false),
        ("HEM:FHS", house(), &errors, false),
        ("HEM:EPC new build", new_build, &epc_errors, false),
        ("HEM:EPC existing building", existing, &epc_errors, true),
    ];
    for (target, csv, errors_of, every_slope) in targets {
        let asked = |pitch: &str, answer: &str| -> Vec<String> {
            errors_of(&roof(&csv, pitch, answer))
                .into_iter()
                .filter(|e| {
                    e.path.ends_with("/is_unheated_pitched_roof")
                        || e.message.contains("is_unheated_pitched_roof")
                })
                .map(|e| format!("{} {}: {}", e.code, e.path, e.message))
                .collect()
        };
        let refusal = ["E_REQUIRED_INPUT /Zone/Zone 1/BuildingElement/Roof S/is_unheated_pitched_roof: Roof slope 'Roof S' has no answer for Unheated pitched roof. Set Unheated pitched roof to Yes if a cold loft is under the slope, or to No if a heated space is under the slope."];
        for pitch in ["40", "60"] {
            assert_eq!(asked(pitch, ""), refusal, "{target}, {pitch} degrees");
        }
        for answer in ["TRUE", "FALSE"] {
            assert!(asked("40", answer).is_empty(), "{target}, {answer}");
        }
        let steep = asked("70", "");
        assert_eq!(
            steep,
            if every_slope {
                refusal.to_vec()
            } else {
                vec![]
            },
            "{target}"
        );
        // A flat roof has no such question.
        assert!(asked("0", "").is_empty(), "{target}, flat");
    }
}

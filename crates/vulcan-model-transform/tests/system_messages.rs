// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! An existing building's system messages on HEM:EPC name each system by the Systems row the
//! assessor sees, never by its model key, and each field by its editor label. Built on the HIU
//! house in `epc_full_input/existing`, whose rows' keys differ from their names (row "Boiler"
//! holds `Heat source wet`, row "Combi Boiler" holds `Hot water`).

use serde_json::{json, Value};
use std::collections::BTreeMap;

use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformError, TransformOutput,
    TransformRequest, VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
}

/// The pinned HEM Database files that HEM:EPC reads.
fn product_data() -> BTreeMap<String, String> {
    std::fs::read_dir(format!("{DIR}/../../data/hem_database/1.0.0a10"))
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            (name, std::fs::read_to_string(&path).unwrap())
        })
        .collect()
}

fn epc(csv: &str) -> TransformOutput {
    transform_geometry_csv(TransformRequest {
        conversion_profile: ConversionProfile::EpcFullInputV1,
        product_data: product_data(),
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

fn hiu_house(from: &str, to: &str) -> String {
    let csv = read("tests/fixtures/epc_full_input/existing/hiu_existing.csv");
    assert!(csv.contains(from), "fixture has no {from}");
    csv.replacen(from, to, 1)
}

/// Every error and notice message.
fn messages(output: &TransformOutput) -> Vec<String> {
    output
        .validation
        .errors
        .iter()
        .map(|e| e.message.clone())
        .chain(output.schema_omissions.iter().map(|n| n.message.clone()))
        .collect()
}

#[test]
fn a_missing_heat_network_answer_names_the_row_and_the_field_label() {
    let output = epc(&hiu_house(r#",""is_heat_network"":true"#, ""));
    let messages = messages(&output);
    assert!(
        messages
            .iter()
            .any(|m| m == "'Boiler': heat network has no answer, and no default. Choose Yes or No for heat network."),
        "{messages:#?}"
    );
    assert!(
        !messages
            .iter()
            .any(|m| m.contains("Heat source wet") || m.contains("is heat network")),
        "{messages:#?}"
    );
    // One message: the energy supply's type follows the answer, so it is not judged without one.
    assert!(
        !messages.iter().any(|m| m.contains("is not of type")),
        "{messages:#?}"
    );
}

/// A hot water system that names no heat source says so once, with the heat source to link: the
/// schema's "required" error for the same field does not repeat it. The link its message names
/// clears it.
#[test]
fn an_unlinked_hot_water_system_says_so_once() {
    let link = r#",""HeatSourceWet"":""Heat source wet"""#;
    let at = |csv: &str| -> Vec<(String, String)> {
        epc(csv)
            .validation
            .errors
            .into_iter()
            .filter(|e| e.path.starts_with("/HotWaterSource/"))
            .map(|e| (e.code, e.message))
            .collect()
    };
    assert_eq!(
        at(&hiu_house(link, "")),
        [(
            "E_HOT_WATER_HEAT_SOURCE".to_string(),
            "Hot water 'Combi Boiler': Choose what heats the hot water: 'Boiler'.".to_string()
        )]
    );
    // A typed name that no element has blocks the run in the same way.
    assert_eq!(
        at(&hiu_house(link, r#",""HeatSourceWet"":""Gas combi"""#)),
        [(
            "E_HOT_WATER_HEAT_SOURCE".to_string(),
            "Hot water 'Combi Boiler': Choose what heats the hot water: 'Boiler'.".to_string()
        )]
    );
    assert_eq!(at(&hiu_house(link, link)), []);
}

#[test]
fn a_system_named_in_another_systems_message_is_named_by_its_row() {
    // Two cooling systems: the one-cooling-system error lists both, by their rows.
    let cooler = |row: &str, key: &str| {
        format!(
            "{row},Zone 1,System,SpaceCoolSystem,,,\"-29.000,1.000,0.000\",\"{{\"\"SpaceCoolSystem\"\":{{\"\"{key}\"\":{{\"\"type\"\":\"\"AirConditioning\"\",\"\"cooling_capacity\"\":3.0,\"\"efficiency\"\":4.0,\"\"EnergySupply\"\":\"\"mains elec\"\"}}}},\"\"_system_source\"\":\"\"custom\"\"}}\"\n"
        )
    };
    let anchor = "Combi Boiler,Zone 1,System,HotWaterSource";
    let output = epc(&hiu_house(
        anchor,
        &format!(
            "{}{}{anchor}",
            cooler("Air conditioning 1", "Space cooling"),
            cooler("Air conditioning 2", "cooler 2")
        ),
    ));
    let messages = messages(&output);
    assert!(
        messages.iter().any(|m| m
            .contains("this model has 2: 'Air conditioning 1', 'Air conditioning 2'. Keep one")),
        "{messages:#?}"
    );
    assert!(
        !messages.iter().any(|m| m.contains("'Space cooling'")),
        "{messages:#?}"
    );
}

#[test]
fn a_stated_performance_category_is_taken_and_not_reported_as_unused() {
    // On its own and with the energy supply missing (the form is incomplete).
    let category = r#",""performance_category"":""Standard compliance""}},""_system_source"#;
    for csv in [
        hiu_house(r#"}},""_system_source"#, category),
        hiu_house(
            r#"""EnergySupply"":{""name"":""heat network"",""is_export_capable"":false,""product_id"":210008},"#,
            "",
        )
        .replacen(r#"}},""_system_source"#, category, 1),
    ] {
        let output = epc(&csv);
        let messages = messages(&output);
        assert!(
            !messages.iter().any(|m| m.contains("performance category")),
            "{messages:#?}"
        );
    }
}

/// An existing building places an MVHR terminal by its Position in host, so one drawn on its wall
/// at floor level with no height is told only that it takes the middle of its wall.
#[test]
fn an_existing_building_terminal_takes_its_position_in_its_wall_not_its_drawn_height() {
    let csv = read("tests/fixtures/epc_full_input/existing/mvhr_existing.csv").replacen(
        "Intake,MechanicalVentilationTerminal,,,MVHR,2.5,,180,90,,,,intake,Wall (W)",
        "Intake,MechanicalVentilationTerminal,,,MVHR,,,,,,\"-29.700,-2.080,0.000\",,intake,Wall (W)",
        1,
    );
    let about: Vec<_> = messages(&epc(&csv))
        .into_iter()
        .filter(|m| m.contains("'Intake'"))
        .collect();
    assert_eq!(
        about,
        ["MVHR terminal 'Intake' of 'MVHR' states no position, so it uses the default: the middle of its element."]
    );
    // A missing terminal is still named.
    let one = csv
        .lines()
        .filter(|line| !line.starts_with("Exhaust vent,"))
        .collect::<Vec<_>>()
        .join("\n");
    assert!(messages(&epc(&one))
        .iter()
        .any(|m| m.starts_with("MVHR 'MVHR' has no exhaust terminal.")));
}

/// `csv` with `more` battery rows below its own: each a name, a supply and its other inputs.
fn with_batteries(csv: &str, more: &[(&str, &str, &str)]) -> String {
    let row = csv
        .lines()
        .rfind(|line| line.contains(",System,") || line.contains(",ElectricBattery,"))
        .expect("a Systems row");
    let zone = row.split(',').nth(1).unwrap();
    let header = csv
        .lines()
        .skip_while(|line| line.split(',').next() != Some("Systems"))
        .nth(1)
        .unwrap();
    let rows: String = more
        .iter()
        .map(|(name, supply, inputs)| {
            let cells: Vec<String> = header
                .split(',')
                .map(|column| match column {
                    "Name" => name.to_string(),
                    "Zone" => zone.to_string(),
                    "Type" | "subcategory" => "ElectricBattery".into(),
                    "extra_json" => format!(
                        r#""{{""EnergySupply"":""{supply}""{}}}""#,
                        inputs.replace('"', r#""""#)
                    ),
                    _ => String::new(),
                })
                .collect();
            format!("\n{}", cells.join(","))
        })
        .collect();
    csv.replacen(row, &format!("{row}{rows}"), 1)
}

/// HEM:EPC takes a map of a supply's batteries, in a new and an existing building: each reaches the
/// run with its own inputs and defaults, and what the run says of one is on its own row (before: a
/// second battery stopped the run). No other test gives one supply two batteries.
#[test]
fn each_battery_on_one_supply_reaches_hem_epc() {
    for fixture in [
        "new_build/battery.csv",
        "new_build/cooling_pv_diverter_shading.csv",
        "existing/hiu_existing.csv",
    ] {
        let csv = read(&format!("tests/fixtures/epc_full_input/{fixture}"));
        // The new build has a battery that states no grid charging and a 7.2 kW import limit.
        let had = csv.contains(",ElectricBattery,");
        let output = epc(&with_batteries(
            &csv,
            &[
                (
                    "Garage/1",
                    "mains elec",
                    r#","battery_age":3,"battery_location":"inside","grid_exporting_possible":true"#,
                ),
                ("Loft", "mains elec", r#","power_limit_battery_import":7.2"#),
                ("Shed", "second elec", ""),
            ],
        ));
        assert!(
            output.validation.is_valid,
            "{fixture}: {:#?}",
            output.validation.errors
        );
        let supply = &output.model["EnergySupply"]["mains elec"];
        let battery = |age: f64, place: &str, charges: bool, exports: bool| {
            json!({"type": "stationary", "product_id": 70007.0, "battery_age": age, "battery_location": place,
                "grid_charging_possible": charges, "grid_exporting_possible": exports})
        };
        // Each key is the battery's place on its supply and its name.
        let [garage, loft] = [("Garage/1", 1), ("Loft", 2)]
            .map(|(name, place)| format!("{} {name}", place + usize::from(had)));
        let mut expected = json!({
            &garage: battery(3.0, "inside", true, true),
            &loft: battery(5.0, "outside", true, false),
        });
        if had {
            expected["1 Battery"] = battery(5.0, "outside", false, false);
        }
        assert_eq!(same_numbers(&supply["ElectricBattery"]), expected);
        assert_eq!(supply["power_limit_battery_import"], 7.2);
        // The run fails without a stated order: the rows' own, then the PV diverter.
        let mut order = vec![garage.as_str(), &loft];
        if had {
            order.insert(0, "1 Battery");
        }
        if fixture.contains("pv_diverter") {
            order.push("diverter");
        }
        assert_eq!(supply["priority"], json!(order));
        // A supply with one battery holds it as before, with no order.
        assert!(output.model["EnergySupply"]["second elec"]
            .get("priority")
            .is_none());
        assert_eq!(
            same_numbers(&output.model["EnergySupply"]["second elec"]["ElectricBattery"]),
            battery(5.0, "outside", true, false)
        );
        let defaults = |path: &str| -> Vec<&str> {
            let derived = output.derived_defaults.iter();
            derived
                .filter(|d| d.path == path)
                .map(|d| d.field.as_str())
                .collect()
        };
        let at = "/EnergySupply/mains elec/ElectricBattery";
        let garage = garage.replace('/', "~1");
        assert_eq!(
            defaults(&format!("{at}/{garage}")),
            ["grid_charging_possible"]
        );
        assert_eq!(defaults(&format!("{at}/{loft}")).len(), 4);
        assert!(defaults(at).is_empty());
        // Only an existing building's stated values need evidence.
        if fixture.starts_with("existing") {
            let age = output
                .schema_omissions
                .iter()
                .find(|n| n.path == format!("{at}/{garage}/battery_age"))
                .expect("the age's evidence");
            assert_eq!(
                age.row_path.as_deref(),
                Some("/Systems/Garage~11/battery_age")
            );
        }
    }
}

/// A battery may have a name that the run uses for its own: its key also has its place (before: the run
/// dropped a battery `diverter` in silence and wrote its own electric car over `ElectricBatteryEV`).
#[test]
fn no_battery_name_is_a_word_that_the_run_reads_as_its_own() {
    let csv = read("tests/fixtures/epc_full_input/existing/hiu_existing.csv");
    let names = ["diverter", "battery_age", "ElectricBatteryEV", ""];
    let output = epc(&with_batteries(
        &csv,
        &names.map(|name| (name, "mains elec", "")),
    ));
    let codes: Vec<_> = output.validation.errors.iter().map(|e| &e.code).collect();
    assert!(
        !codes.iter().any(|code| code.contains("BATTERY")),
        "{codes:?}"
    );
    assert_eq!(
        output.model["EnergySupply"]["mains elec"]["priority"],
        json!(["1 diverter", "2 battery_age", "3 ElectricBatteryEV", "4 "])
    );
}

/// Every number as a float, so 5 and 5.0 are the same.
fn same_numbers(value: &Value) -> Value {
    match value {
        Value::Number(n) => json!(n.as_f64()),
        Value::Object(map) => map
            .iter()
            .map(|(k, v)| (k.clone(), same_numbers(v)))
            .collect::<serde_json::Map<_, _>>()
            .into(),
        other => other.clone(),
    }
}

/// What the run says of one of several batteries names it and is on its row, and one supply takes
/// one grid import limit: two different ones stop the run, unless no battery charges from the grid.
#[test]
fn two_batteries_with_different_grid_import_limits_stop_the_run() {
    let csv = read("tests/fixtures/epc_full_input/existing/hiu_existing.csv");
    let run = |first: &str, second: &str| -> Vec<(Option<String>, String)> {
        let output = epc(&with_batteries(
            &csv,
            &[("A", "mains elec", first), ("B", "mains elec", second)],
        ));
        let errors = output.validation.errors.iter();
        errors
            .map(|e| (e.row_path.clone(), e.message.clone()))
            .collect()
    };
    let limit = |kw: &str| format!(r#","power_limit_battery_import":{kw}"#);
    assert_eq!(
        run(&limit("7.2"), &limit("3")),
        [(
            Some("/Systems/B/power_limit_battery_import".to_string()),
            "Battery 'B': The grid import limit for charging is 3 kW, but battery 'A' on the same energy supply has 7.2 kW. All batteries on one energy supply share one limit. Enter the same limit on each battery.".to_string()
        )]
    );
    assert!(run(&limit("3"), &limit("3.0")).is_empty());
    assert!(run("", &limit("3")).is_empty());
    let none = r#","grid_charging_possible":false"#;
    assert!(run(&(limit("7.2") + none), &(limit("3") + none)).is_empty());
    // A notice about one battery names it, on its own row.
    let unused = r#","capacity":9,"tariff":"x""#;
    let output = epc(&with_batteries(
        &csv,
        &[("A", "mains elec", ""), ("B", "mains elec", unused)],
    ));
    let named: Vec<_> = output
        .schema_omissions
        .iter()
        .filter(|n| n.path.contains("ElectricBattery"))
        .map(|n| (n.row_path.as_deref(), n.message.as_str()))
        .collect();
    assert_eq!(
        named,
        [
            (
                Some("/Systems/B/tariff"),
                "Battery 'B': the tariff value is left out, because a battery has no such input."
            ),
            (
                Some("/Systems/B/capacity"),
                "System 'B': this HEM version does not use capacity, so the run leaves it out. Remove the value."
            ),
        ]
    );
    assert!(
        output.validation.is_valid,
        "{:#?}",
        output.validation.errors
    );
}

/// Two space heaters whose rows hold one key are two heaters: one never stands for both, on any
/// target, also with the same values and in another zone.
#[test]
fn two_space_heating_rows_that_set_one_system_are_refused_naming_both() {
    let heater = |name: &str, zone: &str, kind: &str, power: f64| -> String {
        let system = if kind == "System" {
            "System,SpaceHeatSystem"
        } else {
            "SpaceHeatSystem,"
        };
        format!("{name},{zone},{system},\"{{\"\"SpaceHeatSystem\"\":{{\"\"fire\"\":{{\"\"type\"\":\"\"InstantElecHeater\"\",\"\"rated_power\"\":{power},\"\"EnergySupply\"\":\"\"mains elec\"\",\"\"convective_type\"\":\"\"Air heating (convectors, fan coils etc.)\"\",\"\"_note\"\":\"\"{name}\"\"}}}}}}\"\n")
    };
    let build = |profile: ModelProfile, rows: String| {
        let (conversion_profile, schema, defaults, core, wrapper) = match profile {
            ModelProfile::Epc => (
                ConversionProfile::EpcFullInputV1,
                "hem_epc_orchestrator_input",
                "defaults_template_epc",
                "2.0.0a4",
                Some("0.13.2"),
            ),
            ModelProfile::Fhs => (
                ConversionProfile::PythonFhsA9,
                "input_fhs",
                "defaults_template",
                "1.0.0a9",
                Some("1.0.0a9"),
            ),
            ModelProfile::Core => (
                ConversionProfile::CurrentRustFhs,
                "core-input",
                "defaults_template",
                "1.0.0a7",
                None,
            ),
        };
        transform_geometry_csv(TransformRequest {
            conversion_profile,
            product_data: if wrapper == Some("0.13.2") { product_data() } else { Default::default() },
            csv: format!("Zone\nName,Type,volume,floor_area\nZone 1,Zone,100,40\nZone 2,Zone,100,40\n\nSystems\nName,Zone,Type,subcategory,extra_json\n{rows}"),
            schema_json: read(&format!("../../data/schemas/{schema}.schema.json")),
            defaults_json: read(&format!("../../data/defaults/{defaults}.json")),
            profile,
            version_metadata: VersionMetadata {
                hem_core_version: core.into(),
                wrapper_version: wrapper.map(String::from),
            },
        })
    };
    for profile in [ModelProfile::Core, ModelProfile::Fhs, ModelProfile::Epc] {
        for (kind, zone, power) in [
            ("System", "Zone 1", 1.5),
            ("SpaceHeatSystem", "Zone 1", 1.5),
            ("System", "Zone 1", 2.0),
            ("System", "Zone 2", 2.0),
        ] {
            let rows = [
                heater("Fire", "Zone 1", kind, 2.0),
                heater("Fire B", zone, "System", power),
            ]
            .concat();
            let error = build(profile, rows).expect_err("two heaters under one key must not merge");
            let TransformError::Build(error) = error else {
                panic!("{profile:?}: {error}")
            };
            assert_eq!(error.code, "E060");
            assert_eq!(
                error.message,
                "Systems 'Fire' and 'Fire B' both set space heating 'fire'. Rename or remove one of the two systems."
            );
        }
    }
}

/// An MVHR carried from HEM:FHS keeps the performance typed there, which HEM:EPC takes from the product: a new
/// build leaves it out with an existing building's notice (before: a raw schema error that no field cleared).
#[test]
fn a_new_build_mvhr_leaves_out_what_its_product_gives_as_an_existing_building_does() {
    let fields = [
        ("mvhr_eff", "0.85"),
        ("SFP", "1.0"),
        ("SFP_in_use_factor", "1.2"),
        ("measured_fan_power", "30"),
        ("measured_air_flow_rate", "40"),
        ("design_zone_cooling_covered_by_mech_vent", "3.4"),
    ];
    // Each alone, then all that one fan can state together.
    let mut cases: Vec<Vec<(&str, &str)>> = fields.iter().map(|f| vec![*f]).collect();
    cases.push(vec![fields[0], fields[1], fields[2], fields[5]]);
    cases.push(vec![fields[0], fields[2], fields[3], fields[4]]);
    let house = |fixture: &str, stated: &[(&str, &str)], product: &str| {
        let extra: String = stated
            .iter()
            .map(|(field, value)| format!(r#",""{field}"":{value}"#))
            .collect();
        let flow = r#"""design_outdoor_air_flow_rate"":120"#;
        let csv = read(&format!("tests/fixtures/epc_full_input/{fixture}.csv"));
        epc(&csv.replacen(flow, &format!("{flow}{extra}{product}"), 1))
    };
    let left_out = |output: &TransformOutput| -> Vec<(String, String)> {
        output
            .schema_omissions
            .iter()
            .filter(|n| n.code == "TARGET_FIELD_OMITTED" && n.path.contains("/MVHR/"))
            .map(|n| (n.path.clone(), n.message.clone()))
            .collect()
    };
    let fresh = house("new_build/mvhr_outside_ducts", &[], "");
    assert!(
        fresh.validation.is_valid && left_out(&fresh).is_empty(),
        "{:?} {:?}",
        fresh.validation.errors,
        left_out(&fresh)
    );
    for stated in cases {
        let output = house("new_build/mvhr_outside_ducts", &stated, "");
        assert!(
            output.validation.is_valid,
            "{stated:?}: {:#?}",
            output.validation.errors
        );
        assert_eq!(output.model, fresh.model, "{stated:?}");
        let notices = left_out(&output);
        assert_eq!(notices.len(), stated.len(), "{stated:?}: {notices:?}");
        let existing = house("existing/mvhr_existing", &stated, "");
        assert_eq!(notices, left_out(&existing), "{stated:?}");
    }
    // A product the database lacks: its own ask stays the one error.
    let codes: Vec<String> = house(
        "new_build/mvhr_outside_ducts",
        &fields[..1],
        r#",""product_id"":1"#,
    )
    .validation
    .errors
    .iter()
    .map(|e| e.code.clone())
    .collect();
    assert_eq!(codes, ["E_PRODUCT_INVALID"]);
}

/// A battery carried from HEM:FHS keeps the ratings typed there, which HEM:EPC takes from the product: they are
/// left out with a notice, in a new and an existing building, and what the product form takes stays (before:
/// a raw schema error on the supply that no field cleared).
#[test]
fn a_battery_leaves_out_the_ratings_its_product_gives() {
    let ratings = [
        ("capacity", "5"),
        ("charge_discharge_efficiency_round_trip", "0.9"),
        ("minimum_charge_rate_one_way_trip", "0.001"),
        ("maximum_charge_rate_one_way_trip", "1.5"),
        ("maximum_discharge_rate_one_way_trip", "1.25"),
    ];
    let taken = r#","battery_age":3,"battery_location":"inside","grid_charging_possible":true,"grid_exporting_possible":true"#;
    let mut cases: Vec<Vec<(&str, &str)>> = ratings.iter().map(|r| vec![*r]).collect();
    cases.push(ratings[2..].to_vec());
    cases.push(ratings.to_vec());
    for fixture in ["new_build/combi_boiler", "existing/hiu_existing"] {
        let csv = read(&format!("tests/fixtures/epc_full_input/{fixture}.csv"));
        for names in [&["Battery"][..], &["Battery", "Garage"]] {
            let house = |extra: &str| {
                let inputs = format!("{taken}{extra}");
                let rows: Vec<_> = names
                    .iter()
                    .map(|name| (*name, "mains elec", inputs.as_str()))
                    .collect();
                epc(&with_batteries(&csv, &rows))
            };
            let fresh = house("");
            assert!(fresh.validation.is_valid, "{:#?}", fresh.validation.errors);
            for stated in &cases {
                let extra: String = stated
                    .iter()
                    .map(|(field, value)| format!(r#","{field}":{value}"#))
                    .collect();
                let output = house(&extra);
                assert!(
                    output.validation.is_valid,
                    "{fixture} {names:?} {stated:?}: {:#?}",
                    output.validation.errors
                );
                assert_eq!(output.model, fresh.model, "{fixture} {names:?} {stated:?}");
                for (field, _) in stated {
                    let notices = output
                        .schema_omissions
                        .iter()
                        .filter(|n| n.path.ends_with(&format!("/{field}")))
                        .count();
                    assert_eq!(
                        notices,
                        names.len(),
                        "{fixture} {names:?} {field}: {:#?}",
                        output.schema_omissions
                    );
                }
            }
            // A product the database lacks: its own ask stays the one kind of error.
            let output = house(r#","product_id":1,"capacity":5"#);
            assert!(
                output
                    .validation
                    .errors
                    .iter()
                    .all(|e| e.code == "E_PRODUCT_INVALID"),
                "{:#?}",
                output.validation.errors
            );
            assert_eq!(output.validation.errors.len(), names.len());
        }
    }
}

/// A booster heat pump takes its heat network product as a heat interface unit does, beside one in
/// the same home and on its own in a new build: the picked product reaches the engine as the
/// network's supply; with none picked, or only a supply's name typed, its product is asked for and
/// the name is never used. A blank source type is the picked product's.
#[test]
fn a_booster_heat_pump_takes_its_heat_network_product() {
    let row = |source: &str, supply: &str| {
        let plant = format!(
            r#"{{"HeatSourceWet":{{"booster":{{"type":"HeatPump","product_id":693015,"EnergySupply":"mains elec"{source}{supply}}}}},"_system_source":"custom"}}"#
        );
        format!(
            "Booster,Zone 1,System,HeatSourceWet,,,\"-29.0,1.0,0.0\",\"{}\"\n",
            plant.replace('"', "\"\"")
        )
    };
    let home = |key: &str, row: String| {
        if key == "booster" {
            let anchor = "Combi Boiler,Zone 1,System,HotWaterSource";
            return hiu_house(anchor, &format!("{row}{anchor}"));
        }
        // This file has no base height column.
        let row = row.replace("booster", key).replace(",,,", ",,");
        let csv = read("tests/fixtures/epc_full_input/new_build/house_two_storey_wwhrs.csv");
        let pump = csv
            .lines()
            .find(|l| l.starts_with("Heat Pump,Zone 1,System,HeatSourceWet"))
            .unwrap();
        csv.replacen(&format!("{pump}\n"), &row, 1)
    };
    // (the engine's supply, the messages about it)
    let run = |csv: String, key: &str| {
        let plant = format!("/HeatSourceWet/{key}");
        let at = format!("{plant}/EnergySupply_heat_network");
        let warmth = format!("{plant}/temp_distribution_heat_network");
        let output = epc(&csv);
        let said: Vec<String> = (output.validation.errors.iter())
            .map(|e| (&e.path, &e.message))
            .chain((output.schema_omissions.iter()).map(|n| (&n.path, &n.message)))
            .filter(|(path, message)| {
                path.starts_with(&at) || path.starts_with(&warmth) || message.contains("network")
            })
            .map(|(_, message)| message.clone())
            .collect();
        let temperature = output.model.pointer(&warmth).cloned();
        (output.model.pointer(&at).cloned(), said, temperature)
    };
    let ask = "'Booster' is on a heat network. Choose its heat network product.";
    let named = "'Booster' is on a heat network, so it takes its heat from the network, not from energy supply";
    let network = r#","source_type":"HeatNetwork""#;
    for key in ["booster", "hp"] {
        for source in [network, ""] {
            let picked = r#","EnergySupply_heat_network":{"product_id":210008}"#;
            let (supply, said, temperature) = run(home(key, row(source, picked)), key);
            assert_eq!(
                supply,
                Some(json!({"product_id": 210008, "name": key, "is_export_capable": false}))
            );
            assert_eq!(said, [""; 0], "{key} {source}");
            // The network's distribution temperature is its product's, never asked for.
            assert_eq!(temperature, Some(json!(25.0)));
            let typed = format!(r#"{picked},"temp_distribution_heat_network":60"#);
            let (_, said, temperature) = run(home(key, row(source, &typed)), key);
            assert_eq!(temperature, Some(json!(25.0)));
            assert_eq!(said, [""; 0], "{key} {source}");
            assert_eq!(
                run(home(key, row(source, "")), key).1,
                [ask],
                "{key} {source}"
            );
        }
        for (typed, words) in [
            ("mains gas", "Mains gas"),
            ("mains elec", "Mains electricity"),
            ("Net 1", "Net 1"),
        ] {
            let supply = format!(r#","EnergySupply_heat_network":"{typed}""#);
            let (sent, said, _) = run(home(key, row(network, &supply)), key);
            assert!(!sent.unwrap().is_string());
            assert_eq!(
                said,
                [ask.to_string(), format!("{named} '{words}'.")],
                "{key}"
            );
        }
        // Another source type takes nothing from a network left from before, and says so. A pump
        // with no source type or product is asked for them, not told that it is off a network.
        for (left, how) in [
            (r#"{"product_id":210008}"#, "picked"),
            (r#""mains gas""#, "entered"),
        ] {
            let supply = format!(r#","EnergySupply_heat_network":{left}"#);
            let (sent, said, _) = run(home(key, row(r#","source_type":"Ground""#, &supply)), key);
            assert_eq!(sent, None);
            assert_eq!(said, [format!("'Booster' is not on a heat network, so it does not use the heat network {how} for it.")]);
            let blank = row("", &supply).replace(r#"""product_id"":693015,"#, "");
            let (sent, said, _) = run(home(key, blank), key);
            assert_eq!((sent, said), (None, vec![]), "{key} {how}");
        }
    }
}

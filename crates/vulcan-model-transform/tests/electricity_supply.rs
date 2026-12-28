// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! HEM:FHS takes the dwelling's electricity supply from Global Settings and the cylinder: a PV
//! diverter on an immersion heater, export to the grid, the export limit and what takes surplus
//! electricity first. Built on the two-room house in `building_parts`; the rules' own tests are in
//! `src/electricity_supply.rs`. The community schema is HEM:FHS 1.0.0a7, which takes no export limit.

use serde_json::{json, Value};
use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformOutput, TransformRequest,
    VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
}

fn fhs(csv: &str) -> TransformOutput {
    fhs_with_defaults(csv, read("../../data/defaults/defaults_template.json"))
}

fn fhs_with_defaults(csv: &str, defaults_json: String) -> TransformOutput {
    transform_geometry_csv(TransformRequest {
        csv: csv.into(),
        schema_json: read("../../data/schemas/input_fhs.schema.json"),
        defaults_json,
        profile: ModelProfile::Fhs,
        conversion_profile: ConversionProfile::CurrentRustFhs,
        product_data: Default::default(),
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a7".into(),
            wrapper_version: Some("1.0.0a7".into()),
        },
    })
    .expect("transform")
}

const CYLINDER_HP: &str = r#"""hp"":{""type"":""HeatSourceWet"",""name"":""hp"",""temp_flow_limit_upper"":65,""heater_position"":0.1,""thermostat_position"":0.33}"#;
const IMMERSION: &str = r#",""immersion"":{""type"":""ImmersionHeater"",""power"":3,""EnergySupply"":""mains elec"",""heater_position"":0.3,""thermostat_position"":0.6,""pv_diverter"":true}"#;
const BATTERY: &str = r#"Battery 1,Zone 1,ElectricBattery,ElectricBattery,,"-29.0,0.0,0.0","{""capacity"":5.0,""charge_discharge_efficiency_round_trip"":0.9,""minimum_charge_rate_one_way_trip"":0.001,""maximum_charge_rate_one_way_trip"":2.5,""maximum_discharge_rate_one_way_trip"":2.5,""battery_location"":""inside"",""EnergySupply"":""mains elec""}""#;

/// The house with an immersion heater that takes the PV diverter, a battery, and `rows` in Metadata.
fn house(rows: &[&str]) -> String {
    let csv = read("tests/fixtures/building_parts/A_two_rooms_fhs.csv");
    assert!(csv.contains(CYLINDER_HP));
    let csv = csv.replacen(CYLINDER_HP, &format!("{CYLINDER_HP}{IMMERSION}"), 1);
    let pipework = "\nWater Pipework,";
    let csv = csv.replacen(pipework, &format!("{BATTERY}\n{pipework}"), 1);
    let metadata: String = rows
        .iter()
        .map(|row| format!("{row},,,,,,,,,,,,,\n"))
        .collect();
    csv.replacen(
        "Metadata,,,,,,,,,,,,,\n",
        &format!("Metadata,,,,,,,,,,,,,\n{metadata}"),
        1,
    )
}

fn supply(output: &TransformOutput) -> &Value {
    &output.model["EnergySupply"]["mains elec"]
}

fn supply_errors(output: &TransformOutput) -> Vec<(String, String)> {
    output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.contains("ElectricitySupply") || e.path.contains("EnergySupply"))
        .map(|e| (e.code.clone(), e.path.clone()))
        .collect()
}

#[test]
fn an_immersion_heater_takes_the_pv_diverter_on_hem_fhs() {
    let output = fhs(&house(&[]));
    assert_eq!(
        supply(&output)["diverter"],
        json!({"HeatSource": "immersion"})
    );
    let heater = &output.model["HotWaterSource"]["hw cylinder"]["HeatSource"]["immersion"];
    assert!(heater.get("pv_diverter").is_none(), "{heater}");
    // No row: the supply exports, has no limit, and the engine's own order applies.
    assert_eq!(supply(&output)["is_export_capable"], json!(true));
    assert!(supply(&output).get("priority").is_none());
    assert!(supply(&output).get("power_limit_export").is_none());
    assert_eq!(supply_errors(&output), []);
}

/// A new immersion heater stores no supply: the only electricity supply fills it, then its
/// diverter and the surplus order go on that supply.
#[test]
fn a_pv_diverter_takes_the_only_electricity_supply_when_the_heater_states_none() {
    let stated = r#"""power"":3,""EnergySupply"":""mains elec"","#;
    let csv = house(&["ElectricitySupply_priority,diverter"]);
    assert_eq!(csv.matches(stated).count(), 1);
    let output = fhs(&csv.replacen(stated, r#"""power"":3,"#, 1));
    assert_eq!(
        output.model["HotWaterSource"]["hw cylinder"]["HeatSource"]["immersion"]["EnergySupply"],
        json!("mains elec")
    );
    assert_eq!(
        supply(&output)["diverter"],
        json!({"HeatSource": "immersion"})
    );
    assert_eq!(
        supply(&output)["priority"],
        json!(["diverter", "ElectricBattery"])
    );
    assert!(!output
        .validation
        .errors
        .iter()
        .any(|e| e.code == "E_PV_DIVERTER"));
}

/// A battery's blank rates are errors on its own row, so the editor links them to the battery.
#[test]
fn a_batterys_blank_rates_are_on_its_row() {
    let csv = house(&[]);
    let rates = r#"""minimum_charge_rate_one_way_trip"":0.001,""maximum_charge_rate_one_way_trip"":2.5,""maximum_discharge_rate_one_way_trip"":2.5,"#;
    assert!(csv.contains(rates));
    let output = fhs(&csv.replacen(rates, "", 1));
    let asked: Vec<_> = output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.starts_with("/EnergySupply"))
        .map(|e| (e.row_path.as_deref(), e.message.split('"').nth(1)))
        .collect();
    assert_eq!(
        asked,
        [
            "minimum_charge_rate_one_way_trip",
            "maximum_charge_rate_one_way_trip",
            "maximum_discharge_rate_one_way_trip",
        ]
        .map(|field| (Some("/Systems/Battery 1"), Some(field)))
    );
    // The text the editor reads the field from (buildErrorDisplay.test.ts uses the same words).
    let message = output
        .validation
        .errors
        .iter()
        .find(|e| e.row_path.as_deref() == Some("/Systems/Battery 1"))
        .map(|e| e.message.as_str());
    assert_eq!(
        message,
        Some(r#"Battery 'Battery 1': "minimum_charge_rate_one_way_trip" is a required property"#)
    );
    assert_eq!(supply_errors(&fhs(&csv)), []);
}

/// HEM:FHS takes one battery on each energy supply, so a second on one supply stops the run and
/// names both; one on another supply is its own.
#[test]
fn a_second_battery_on_one_supply_stops_the_run_and_names_both() {
    let csv = house(&[]);
    let second = |supply: &str| {
        let row = BATTERY
            .replace("Battery 1", "Battery 2")
            .replace("mains elec", supply);
        fhs(&csv.replacen(BATTERY, &format!("{BATTERY}\n{row}"), 1))
    };
    let output = second("mains elec");
    let said: Vec<_> = output
        .validation
        .errors
        .iter()
        .filter(|e| e.code == "E_BATTERY_SAME_SUPPLY")
        .map(|e| (e.row_path.as_deref(), e.message.as_str()))
        .collect();
    assert_eq!(
        said,
        [(
            Some("/Systems/Battery 2"),
            "Battery 'Battery 1' and battery 'Battery 2' are on one energy supply, and only HEM:EPC takes more than one battery on each. Enter the total capacity, charge rate and discharge rate on one battery, and delete the other battery."
        )]
    );
    assert_eq!(supply_errors(&second("second elec")), []);
}

#[test]
fn global_settings_state_export_and_the_order_on_mains_electricity() {
    let output = fhs(&house(&[
        "ElectricitySupply_is_export_capable,FALSE",
        "ElectricitySupply_priority,diverter",
    ]));
    assert_eq!(supply(&output)["is_export_capable"], json!(false));
    assert_eq!(
        supply(&output)["priority"],
        json!(["diverter", "ElectricBattery"])
    );
    assert_eq!(supply_errors(&output), []);
}

#[test]
fn hem_fhs_a7_refuses_an_export_limit_at_its_row() {
    let output = fhs(&house(&["ElectricitySupply_power_limit_export,3.68"]));
    assert_eq!(
        supply_errors(&output),
        [(
            "E_ELECTRICITY_SUPPLY".to_string(),
            "/Metadata/ElectricitySupply_power_limit_export".to_string()
        )]
    );
    assert!(supply(&output).get("power_limit_export").is_none());
}

#[test]
fn an_instant_electric_shower_takes_the_supply_its_row_names() {
    let csv = house(&[]);
    let shower = "Shower,HotWaterDemand,MixerShower,8,100,,FALSE,\"-26.174,-2.988,1.000\"";
    assert!(csv.contains(shower));
    let header = "Name,Type,subcategory,flowrate,size,rated_power,allow_low_flowrate,coords";
    let csv = csv
        .replacen(header, &format!("{header},extra_json"), 1)
        .replacen(
            shower,
            "Shower,HotWaterDemand,InstantElecShower,,,9.5,,\"-26.174,-2.988,1.000\",\"{\"\"EnergySupply\"\":\"\"shower elec\"\"}\"",
            1,
        );
    // The defaults file defines the shower's own supply.
    let mut defaults: Value =
        serde_json::from_str(&read("../../data/defaults/defaults_template.json")).unwrap();
    defaults["EnergySupply"]["shower elec"] = json!({"fuel": "electricity"});
    let output = fhs_with_defaults(&csv, defaults.to_string());
    assert_eq!(
        output.model["HotWaterDemand"]["Shower"]["Shower"]["EnergySupply"],
        json!("shower elec")
    );
    assert_eq!(
        output.model["EnergySupply"]["shower elec"]["fuel"],
        json!("electricity")
    );
    let output = fhs(&house(&[]).replacen(
        shower,
        "Shower,HotWaterDemand,InstantElecShower,,,9.5,,\"-26.174,-2.988,1.000\"",
        1,
    ));
    assert_eq!(
        output.model["HotWaterDemand"]["Shower"]["Shower"]["EnergySupply"],
        json!("mains elec")
    );
}

#[test]
fn an_instant_electric_shower_naming_no_supply_the_model_has_is_refused_at_its_field() {
    let shower = "Shower,HotWaterDemand,MixerShower,8,100,,FALSE,\"-26.174,-2.988,1.000\"";
    let header = "Name,Type,subcategory,flowrate,size,rated_power,allow_low_flowrate,coords";
    let csv = house(&[])
        .replacen(header, &format!("{header},extra_json"), 1)
        .replacen(
            shower,
            "Shower,HotWaterDemand,InstantElecShower,,,9.5,,\"-26.174,-2.988,1.000\",\"{\"\"EnergySupply\"\":\"\"nope\"\"}\"",
            1,
        );
    let output = fhs(&csv);
    let refused: Vec<_> = output
        .validation
        .errors
        .iter()
        .filter(|e| e.code == "E_EPC_SYSTEM_REFERENCE")
        .map(|e| e.path.as_str())
        .collect();
    assert_eq!(refused, ["/HotWaterDemand/Shower/Shower/EnergySupply"]);
}

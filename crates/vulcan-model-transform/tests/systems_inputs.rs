// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The converter names a fan coil's test data and unit number, a heat network's factors and an MVHR
//! unit's terminals once, before the run, on the two-room house in `building_parts`.

use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformOutput, TransformRequest,
    VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
}

fn house() -> String {
    read("tests/fixtures/building_parts/A_two_rooms_fhs.csv")
}

fn fhs(csv: &str) -> TransformOutput {
    transform_geometry_csv(TransformRequest {
        csv: csv.into(),
        schema_json: read("../../data/schemas/input_fhs.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template.json"),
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

/// The house with its radiators replaced by one fan coil holding `test_data` (JSON).
fn fan_coil(test_data: &str) -> String {
    let csv = house();
    let radiators: Vec<&str> = csv
        .lines()
        .filter(|line| line.starts_with("Radiator"))
        .collect();
    let cell = format!(r#"{{"fancoil_test_data":{test_data},"n_units":1,"frac_convective":0.4}}"#)
        .replace('"', "\"\"");
    let row = format!("Fan 1,Zone 1,WetEmitter,fancoil,,1,\"-28.700,0.300,0.000\",\"{cell}\"");
    let mut out = csv.replacen(radiators[0], &row, 1);
    for line in &radiators[1..] {
        out = out.replacen(&format!("{line}\n"), "", 1);
    }
    out
}

/// The errors on the fan coil: the converter's and the schema's. Not its circuit's design flow
/// temperature: the unlinked fan coil's circuit states none (`design_facts_systems.rs`).
fn fan_coil_errors(output: &TransformOutput) -> Vec<(String, String)> {
    output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.contains("Fan 1") || e.path.contains("fancoil"))
        .filter(|e| !e.path.ends_with("/design_flow_temp"))
        .map(|e| (e.code.clone(), e.message.clone()))
        .collect()
}

const FAN_POWERS_OK: &str = r#"{"fan_speed_data":[{"temperature_diff":10,"power_output":[1.2,2.5]},{"temperature_diff":20,"power_output":[2.4,4.8]}],"fan_power_W":[10,20]}"#;

#[test]
fn a_fan_coil_with_a_full_table_has_no_test_data_error() {
    let output = fhs(&fan_coil(FAN_POWERS_OK));
    assert_eq!(
        fan_coil_errors(&output),
        [],
        "{:#?}",
        output.validation.errors
    );
}

/// HEM stops when the fan powers are not one for each output, or the test points give different
/// numbers of outputs (emitters.rs `format_fancoil_manufacturer_data`).
#[test]
fn a_fan_coil_table_of_the_wrong_shape_is_named_once() {
    for (data, message) in [
        (
            "null",
            "Fan coil 'Fan 1' has no test data. Enter the manufacturer's test points and fan powers.",
        ),
        (
            r#"{"fan_speed_data":[{"temperature_diff":10,"power_output":[1.2,2.5]}],"fan_power_W":[]}"#,
            "Fan coil 'Fan 1' has 0 fan powers for 2 fan speeds. Enter one fan power for each fan speed.",
        ),
        (
            r#"{"fan_speed_data":[{"temperature_diff":10,"power_output":[1.2,2.5]},{"temperature_diff":20,"power_output":[2.4]}],"fan_power_W":[10,20]}"#,
            "Fan coil 'Fan 1' has test points with different numbers of outputs. Give each test point one output for each fan speed.",
        ),
        (
            r#"{"fan_speed_data":[{"temperature_diff":null,"power_output":[1.2,2.5]}],"fan_power_W":[10,20]}"#,
            "Fan coil 'Fan 1' has a test point with no temperature difference. Enter it, or remove the test point.",
        ),
        (
            r#"{"fan_speed_data":[{"temperature_diff":10,"power_output":[]}],"fan_power_W":[]}"#,
            "Fan coil 'Fan 1' has a test point with no heat output. Enter its outputs, or remove the test point.",
        ),
        (
            r#"{"fan_speed_data":[{"temperature_diff":10,"power_output":[1.2,2.5]}],"fan_power_W":[10,null]}"#,
            "Fan coil 'Fan 1' has a fan power with no value. Enter it, or remove the fan power.",
        ),
    ] {
        let output = fhs(&fan_coil(data));
        assert_eq!(
            fan_coil_errors(&output),
            [("E062".to_string(), message.to_string())],
            "{data}: {:#?}",
            output.validation.errors
        );
    }
}

/// The factors a heat network declares, as the editor stores them (HEM's keys).
const FACTORS: &str = r#"{"Emissions Factor kgCO2e/kWh":0.12,"Emissions Factor kgCO2e/kWh including out-of-scope emissions":0.15,"Primary Energy Factor kWh/kWh delivered":1.1}"#;

/// A CSV cell's JSON with its quotes doubled.
fn cell(json: &str) -> String {
    json.replace('"', "\"\"")
}

/// The house's heat pump taking its heat from a heat network, with the supply `supply` (JSON).
fn heat_network_source(supply: Option<&str>) -> String {
    let supply = supply
        .map(|s| format!(r#","EnergySupply_heat_network":{s}"#))
        .unwrap_or_default();
    let fields =
        format!(r#""source_type":"HeatNetwork","temp_distribution_heat_network":60{supply}"#);
    house().replacen(r#"""source_type"":""OutsideAir"""#, &cell(&fields), 1)
}

/// The house's heat pump replaced by a heat interface unit with the supply `supply` (JSON).
fn hiu(supply: Option<&str>) -> String {
    let csv = house();
    let row = csv
        .lines()
        .find(|line| line.starts_with("Heat Pump,"))
        .unwrap();
    let supply = supply
        .map(|s| format!(r#","EnergySupply":{s}"#))
        .unwrap_or_default();
    let plant = format!(
        r#"{{"HeatSourceWet":{{"hp":{{"type":"HIU","heat_network_type":"communal","power_max":20,"HIU_daily_loss":0.8,"building_level_distribution_losses":0{supply}}}}},"_system_source":"custom"}}"#
    );
    let hiu_row = format!(
        r#"Heat Pump,Zone 1,System,HeatSourceWet,,"-29.566,3.815,0.000","{}""#,
        cell(&plant)
    );
    csv.replacen(row, &hiu_row, 1)
}

/// The errors on the plant `hp`: the converter's and the schema's.
fn plant_errors(output: &TransformOutput) -> Vec<(String, String, String)> {
    output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.starts_with("/HeatSourceWet/hp"))
        .map(|e| (e.code.clone(), e.path.clone(), e.message.clone()))
        .collect()
}

/// The supply object HEM:FHS reads for the plant `hp`.
fn supply_object() -> serde_json::Value {
    serde_json::json!({
        "name": "hp",
        "factor": serde_json::from_str::<serde_json::Value>(FACTORS).unwrap(),
        "is_export_capable": false
    })
}

/// HEM:FHS takes a heat network's supply as an object with its name, the three factors the
/// network declares and whether it can export (`create_custom_energy_supply_factors`,
/// future_homes_standard.rs). The converter names it after the plant and makes it not export.
#[test]
fn a_heat_network_source_takes_the_declared_factors() {
    let output = fhs(&heat_network_source(Some(&format!(
        r#"{{"factor":{FACTORS}}}"#
    ))));
    assert_eq!(plant_errors(&output), [], "{:#?}", output.validation.errors);
    assert_eq!(
        output.model["HeatSourceWet"]["hp"]["EnergySupply_heat_network"],
        supply_object()
    );
}

/// Each factor left blank is named at its field, once: the schema's errors on the supply only
/// repeat it. A blank field is absent or empty text.
#[test]
fn a_blank_heat_network_factor_is_named_at_its_field() {
    let field = |key: &str| {
        format!(
            "/HeatSourceWet/hp/EnergySupply_heat_network/factor/{}",
            key.replace('/', "~1")
        )
    };
    let all = [
        (
            field("Emissions Factor kgCO2e/kWh"),
            "Heat pump 'hp' has no heat network CO₂ emission factor. Enter the value that the heat network declares.",
        ),
        (
            field("Emissions Factor kgCO2e/kWh including out-of-scope emissions"),
            "Heat pump 'hp' has no heat network CO₂ emission factor including out-of-scope emissions. Enter the value that the heat network declares.",
        ),
        (
            field("Primary Energy Factor kWh/kWh delivered"),
            "Heat pump 'hp' has no heat network primary energy factor. Enter the value that the heat network declares.",
        ),
    ];
    let expected = |rows: &[(String, &str)]| {
        rows.iter()
            .map(|(path, message)| {
                (
                    "E_HEAT_NETWORK_FACTOR".to_string(),
                    path.clone(),
                    message.to_string(),
                )
            })
            .collect::<Vec<_>>()
    };
    let output = fhs(&heat_network_source(None));
    assert_eq!(
        plant_errors(&output),
        expected(&all),
        "{:#?}",
        output.validation.errors
    );

    let one_blank = r#"{"factor":{"Emissions Factor kgCO2e/kWh":0.12,"Emissions Factor kgCO2e/kWh including out-of-scope emissions":"","Primary Energy Factor kWh/kWh delivered":1.1}}"#;
    let output = fhs(&heat_network_source(Some(one_blank)));
    assert_eq!(
        plant_errors(&output),
        expected(&all[1..2]),
        "{:#?}",
        output.validation.errors
    );
}

/// A heat interface unit is a heat network: it states so, and its supply takes the factors the
/// network declares (HEM:FHS reads `EnergySupply` as the object when `is_heat_network` is true).
#[test]
fn a_heat_interface_unit_takes_the_declared_factors() {
    let output = fhs(&hiu(Some(&format!(r#"{{"factor":{FACTORS}}}"#))));
    assert_eq!(plant_errors(&output), [], "{:#?}", output.validation.errors);
    let plant = &output.model["HeatSourceWet"]["hp"];
    assert_eq!(plant["is_heat_network"], true);
    assert_eq!(plant["EnergySupply"], supply_object());

    // From a preset that stored "not a heat network" (every heat source preset does): still one.
    let stored_false = hiu(Some(&format!(r#"{{"factor":{FACTORS}}}"#))).replacen(
        r#"""type"":""HIU"""#,
        r#"""type"":""HIU"",""is_heat_network"":false"#,
        1,
    );
    let output = fhs(&stored_false);
    assert_eq!(plant_errors(&output), [], "{:#?}", output.validation.errors);
    assert_eq!(output.model["HeatSourceWet"]["hp"]["is_heat_network"], true);
    assert_eq!(
        output.model["HeatSourceWet"]["hp"]["EnergySupply"],
        supply_object()
    );

    let output = fhs(&hiu(None));
    let paths: Vec<(String, String)> = plant_errors(&output)
        .into_iter()
        .map(|(code, path, _)| (code, path))
        .collect();
    assert_eq!(
        paths,
        [
            "Emissions Factor kgCO2e~1kWh",
            "Emissions Factor kgCO2e~1kWh including out-of-scope emissions",
            "Primary Energy Factor kWh~1kWh delivered",
        ]
        .map(|key| (
            "E_HEAT_NETWORK_FACTOR".to_string(),
            format!("/HeatSourceWet/hp/EnergySupply/factor/{key}")
        )),
        "{:#?}",
        output.validation.errors
    );
}

/// The number of fan coils is a design fact: a blank one is named once, on the fan coil's Unit
/// Number field, and the rest of the model still converts.
#[test]
fn a_fan_coil_with_no_unit_number_is_named_at_the_field() {
    let csv = fan_coil(FAN_POWERS_OK)
        .replace(r#",""n_units"":1"#, "")
        .replace(",fancoil,,1,", ",fancoil,,,");
    let output = fhs(&csv);
    assert_eq!(
        fan_coil_errors(&output),
        [(
            "E_FAN_COIL_UNITS".to_string(),
            "Fan coil 'Fan 1' has no unit number. Enter the number of fan coil units.".to_string()
        )],
        "{:#?}",
        output.validation.errors
    );
    let error = output
        .validation
        .errors
        .iter()
        .find(|e| e.code == "E_FAN_COIL_UNITS")
        .unwrap();
    assert_eq!(error.path, "/Wet Emitters/Fan 1/unit_number");
}

/// The house with an MVHR unit and the terminal rows `terminals` in place of its ventilation.
fn mvhr(terminals: &[&str]) -> String {
    let csv = house();
    let start = csv.find("Ventilation Systems,").unwrap();
    let end = start + csv[start..].find("\n\n").unwrap();
    let mvhr = r#"MVHR,MechanicalVentilation,,,,,,,,,,MVHR,"2.000,2.000,0.000","{""EnergySupply"":""mains elec"",""design_outdoor_air_flow_rate"":120,""SFP"":1.0,""mvhr_eff"":0.85,""mvhr_location"":""inside"",""design_zone_cooling_covered_by_mech_vent"":3.4,""design_zone_heating_covered_by_mech_vent"":1}""#;
    let section = [
        "Ventilation Systems,,,,,,,,,,,,,",
        "Name,Type,length,duct_type,terminal_type,parent_element,host_element,mid_height_air_flow_path,area_cm2,orientation360,pitch,vent_type,coords,extra_json",
        mvhr,
    ]
    .into_iter()
    .chain(terminals.iter().copied())
    .collect::<Vec<_>>()
    .join("\n");
    format!("{}{section}{}", &csv[..start], &csv[end..])
}

/// The errors on the MVHR unit's terminal positions: the converter's and the schema's.
fn terminal_errors(output: &TransformOutput) -> Vec<(String, String)> {
    output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.contains("/MVHR/position") || e.path.ends_with("/MVHR"))
        // Its ductwork is a separate input, not drawn here.
        .filter(|e| !e.path.ends_with("/ductwork") && !e.message.contains("\"ductwork\""))
        .map(|e| (e.path.clone(), e.message.clone()))
        .collect()
}

const HOSTED_EXHAUST: &str = r#"Exhaust,MechanicalVentilationTerminal,,,exhaust,MVHR,G main 0,,,,,,"4.000,0.000,2.400","{}""#;

/// A terminal on no wall or window, with no orientation, is named once, on the position it
/// gives: the schema's missing position only repeats it.
#[test]
fn an_unplaced_mvhr_terminal_is_named_once_in_plain_words() {
    let intake =
        r#"Terminal,MechanicalVentilationTerminal,,,intake,MVHR,,,,,,,"2.000,2.000,2.400","{}""#;
    let output = fhs(&mvhr(&[intake, HOSTED_EXHAUST]));
    assert_eq!(
        terminal_errors(&output),
        [(
            "/InfiltrationVentilation/MechanicalVentilation/MVHR/position_intake".to_string(),
            "MVHR terminal 'Terminal' is not on a wall or window and has no orientation. Choose the wall or window it is on, or enter its orientation.".to_string()
        )],
        "{:#?}",
        output.validation.errors
    );
}

/// An MVHR unit with no intake terminal is named once, in plain words.
#[test]
fn an_mvhr_unit_with_no_intake_terminal_is_named_once() {
    let output = fhs(&mvhr(&[HOSTED_EXHAUST]));
    assert_eq!(
        terminal_errors(&output),
        [(
            "/InfiltrationVentilation/MechanicalVentilation/MVHR/position_intake".to_string(),
            "MVHR 'MVHR' has no intake terminal. Place one on an outside wall or window."
                .to_string()
        )],
        "{:#?}",
        output.validation.errors
    );
}

/// A communal boiler that is the heat network names its fuel, as HEM:FHS allows: it takes no
/// declared factors.
#[test]
fn a_communal_boiler_that_is_the_heat_network_keeps_its_fuel() {
    let csv = house();
    let row = csv
        .lines()
        .find(|line| line.starts_with("Heat Pump,"))
        .unwrap();
    let plant = r#"{"HeatSourceWet":{"hp":{"type":"Boiler","is_heat_network":true,"heat_network_type":"communal","EnergySupply":"mains gas","EnergySupply_aux":"mains elec","boiler_location":"internal","efficiency_full_load":0.88,"efficiency_part_load":0.97,"electricity_circ_pump":0.0,"electricity_full_load":0.0,"electricity_part_load":0.0,"electricity_standby":0.0,"modulation_load":0.3,"rated_power":24}},"_system_source":"custom"}"#;
    let boiler_row = format!(
        r#"Heat Pump,Zone 1,System,HeatSourceWet,,"-29.566,3.815,0.000","{}""#,
        cell(plant)
    );
    let output = fhs(&csv.replacen(row, &boiler_row, 1));
    assert!(
        plant_errors(&output)
            .iter()
            .all(|(code, _, _)| code != "E_HEAT_NETWORK_FACTOR"),
        "{:#?}",
        output.validation.errors
    );
    assert_eq!(
        output.model["HeatSourceWet"]["hp"]["EnergySupply"],
        "mains gas"
    );
}

/// A value the user set on a plant system or a PV array that this HEM version has no place for is
/// a warning on that system or array before the run, not only a line in the run note. A value
/// the row does not state (a drawn pipe's floor) stays a plain omission.
#[test]
fn a_system_or_pv_value_the_target_drops_is_named_on_its_row() {
    let csv = house()
        .replacen(r#"{""HeatSourceWet"":{""hp"":{"#, r#"{""HeatSourceWet"":{""hp"":{""foo_typo"":1,"#, 1)
        .replacen(r#"""hw cylinder"":{"#, r#"""hw cylinder"":{""volume_typo"":2,"#, 1)
        .replacen("\nWater Pipework", "Battery,Zone 1,ElectricBattery,,,,\"{\"\"capacity\"\":5,\"\"battery_typo\"\":1}\"\n\nWater Pipework", 1)
        + "\nOn-Site Generation,,,,,,,,,,\nName,Type,generation_type,pitch,orientation360,base_height,peak_power,width,height,coords,extra_json\n\
        PV 1,OnSiteGeneration,PhotovoltaicSystem,30,180,5,3,2,1,,\"{\"\"inverter_typo\"\":true}\"\n";
    let output = fhs(&csv);
    let found: Vec<_> = output
        .schema_omissions
        .iter()
        .filter(|n| {
            [
                "/EnergySupply/",
                "/HeatSourceWet/",
                "/HotWaterSource/",
                "/OnSiteGeneration/",
            ]
            .iter()
            .any(|root| n.path.starts_with(root))
        })
        .map(|n| (n.path.as_str(), n.code.as_str(), n.message.as_str()))
        .collect();
    // The row's element editor lists the value, with Clear (its kept-values line).
    let named = |subject: &str, field: &str| {
        format!("{subject}: this HEM version does not use {field}, so the run leaves it out. Clear it in the element editor.")
    };
    let plain = "Field is not allowed by the selected target schema in this context; the authored source is preserved.";
    assert_eq!(
        found,
        [
            (
                "/EnergySupply/mains elec/ElectricBattery/battery_typo",
                "W_TARGET_UNUSED_INPUT",
                named("System 'Battery'", "battery typo").as_str()
            ),
            // The row keys its heat pump `hp`; the warning names the row.
            (
                "/HeatSourceWet/hp/foo_typo",
                "W_TARGET_UNUSED_INPUT",
                named("System 'Heat Pump'", "foo typo").as_str()
            ),
            // The drawn pipes' `floor_id` comes from the Water Pipework rows, not the cylinder's.
            (
                "/HotWaterSource/hw cylinder/primary_pipework/0/floor_id",
                "TARGET_FIELD_OMITTED",
                plain
            ),
            (
                "/HotWaterSource/hw cylinder/primary_pipework/1/floor_id",
                "TARGET_FIELD_OMITTED",
                plain
            ),
            (
                "/HotWaterSource/hw cylinder/volume_typo",
                "W_TARGET_UNUSED_INPUT",
                named("System 'Storage Tank'", "volume typo").as_str()
            ),
            (
                "/OnSiteGeneration/PV 1/inverter_typo",
                "W_TARGET_UNUSED_INPUT",
                named("PV array 'PV 1'", "inverter typo").as_str()
            ),
        ],
        "{:#?}",
        output.schema_omissions
    );
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Rules the editor no longer repeats: the converter owns them, and its error lands on the
//! element the editor shows it on (`resolveIssueTarget`: a section path with the row's name,
//! or the HEM path of the row). Built on the two-room house in `building_parts`.

use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformRequest, ValidationError,
    VersionMetadata,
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
        assert!(
            error.message.contains("Pick the wall it is on"),
            "{}",
            error.message
        );
    }
}

/// Was the editor's hot water link check (`detectMissingElements`): the converter gives a blank
/// or wrong link the model's only heat source (`repoint_heat_source_wet_references`), or the
/// first of its only heat source row, and names a link it cannot resolve on the hot water system.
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
    // One heat source: a wrong link resolves to it.
    assert_eq!(link_errors(&wrong_link(house())), []);
    // One heat source row stating two heat sources: the link resolves to the row's first.
    let two = replace(
        house(),
        r#"""var_flow_temp_ctrl_during_test"":true}}"#,
        r#"""var_flow_temp_ctrl_during_test"":true},""spare"":{""type"":""Boiler""}}"#,
    );
    assert_eq!(link_errors(&wrong_link(two)), []);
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
        "Hot water 'hw cylinder': its heat source hp is not in the model. Add a heat source."
    );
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
        "Space heating 'upstairs': its heat source gone is not in the model. Choose one of: hp, boiler."
    );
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
        "Space heating 'upstairs': its heat source hp is not in the model. Add a heat source."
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
        "Zone 'Zone 1' has no thermal bridges, so the calculation adds no heat loss at the junctions. Click Add thermal bridges on the plan to add them."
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
        "Zone 'Zone 1' has no thermal bridges, so the calculation adds no heat loss at the junctions. Click Add thermal bridges on the plan to add them, or tick Simplified thermal bridging on the zone for early design."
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
    let mut picked = messages(
        r#"{""HeatSourceWet"":{""Plant"":{""type"":""HeatPump"",""product_id"":693002}}}"#,
    );
    picked.sort();
    assert_eq!(
        picked,
        [
            "\"EnergySupply\" is a required property",
            "\"source_type\" is a required property"
        ]
    );
    // No product and no source type: the product message asks for the source type, once.
    assert_eq!(
        messages(
            r#"{""HeatSourceWet"":{""Plant"":{""type"":""HeatPump"",""EnergySupply"":""mains elec""}}}"#
        ),
        ["'Plant' needs a HEM Database product: state the heat pump's source type."]
    );
    // No energy supply yet: one message, at the supply, asks for it and then the product.
    let unfuelled = messages(
        r#"{""HeatSourceWet"":{""Plant"":{""type"":""Boiler"",""EnergySupply_aux"":""mains elec"",""boiler_location"":""internal""}}}"#,
    );
    assert_eq!(
        unfuelled,
        ["'Plant': choose its energy supply, then pick its boiler product."]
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
        ["'Plant': the pinned HEM Database has no regular or range cooker boiler product that burns electricity. Choose the type Direct electric boiler, or choose another energy supply."]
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
        ["'Plant': the pinned HEM Database has no regular or range cooker boiler product that burns wood logs. Choose the type Solid fuel boiler, or choose another energy supply."]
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
        "E_EPC_REQUIRED_INPUT",
        "/Metadata/Ventilation_terrain_class",
    );
    assert!(
        required.message.contains("Ventilation_terrain_class"),
        "{}",
        required.message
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

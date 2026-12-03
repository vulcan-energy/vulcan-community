// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! A hosted window, external door, vent or MEV fan faces its host: the converter takes its
//! orientation360 and pitch from the host, whatever the row states. Built on the two-room house
//! in `building_parts`, whose walls all state 0.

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

/// FHS a9 rounds orientation360 and pitch to whole degrees.
fn fhs(csv: &str) -> TransformOutput {
    convert(csv, ModelProfile::Fhs, ConversionProfile::PythonFhsA9)
}

fn fhs_a7(csv: &str) -> TransformOutput {
    convert(csv, ModelProfile::Fhs, ConversionProfile::CurrentRustFhs)
}

fn core(csv: &str) -> TransformOutput {
    convert(csv, ModelProfile::Core, ConversionProfile::CurrentRustFhs)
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

const FAN_ROW: &str =
    "Centralised Continuous MEV,MechanicalVentilation,,,,,,,,Centralised continuous MEV,";

/// G ext 2 faces 359.4 and G main 0 180.6, each within 1° of its drawing so it is kept (FHS sends both rounded); every row they host still
/// states 0 or 90 as before. Vent 1 is on the window on G ext 2; Vent 2 and the fan are on
/// G main 0, the vent stating pitch 60. G main 3 is a bay front: its parent_element is bundle
/// membership, and it keeps its own 270.
fn wrong_bearings_csv(fan_row: &str) -> String {
    let csv = fixture("A_two_rooms_fhs");
    let csv = replace(
        csv,
        "G ext 2,Zone 1,BuildingElementOpaque,10.60,90,4.00,2.65,0,0,FALSE,FALSE,,",
        "G ext 2,Zone 1,BuildingElementOpaque,10.60,90,4.00,2.65,359.4,0,FALSE,FALSE,,",
    );
    let csv = replace(
        csv,
        "G main 0,Zone 1,BuildingElementOpaque,21.20,90,8.00,2.65,0,0,FALSE,FALSE,,",
        "G main 0,Zone 1,BuildingElementOpaque,21.20,90,8.00,2.65,180.6,0,FALSE,FALSE,,",
    );
    let csv = replace(
        csv,
        "G main 3,Zone 1,BuildingElementOpaque,15.90,90,6.00,2.65,0,0,FALSE,FALSE,,",
        "G main 3,Zone 1,BuildingElementOpaque,15.90,90,6.00,2.65,270,0,FALSE,FALSE,Bay 1,",
    );
    let csv = replace(
        csv,
        "Background Vent 1,Vents,,,,1.5,30,180,90,",
        "Background Vent 1,Vents,,,W ext,1.5,30,180,90,",
    );
    let csv = replace(
        csv,
        "Background Vent 2,Vents,,,,1.5,30,270,90,",
        "Background Vent 2,Vents,,,G main 0,1.5,30,270,60,",
    );
    // F1 0 has a blank pitch, which a base line fills as vertical; W main on it states 60 and
    // Vent 3 on W main states 45.
    let csv = replace(
        csv,
        "F1 0,Zone 1,BuildingElementOpaque,21.20,90,8.00,",
        "F1 0,Zone 1,BuildingElementOpaque,21.20,,8.00,",
    );
    let csv = replace(
        csv,
        "W main,Zone 1,BuildingElementTransparent,2.40,90,",
        "W main,Zone 1,BuildingElementTransparent,2.40,60,",
    );
    let csv = replace(
        csv,
        "Background Vent 3,Vents,,,,1.5,30,0,90,",
        "Background Vent 3,Vents,,,W main,1.5,30,0,45,",
    );
    let fan_start = csv.find(FAN_ROW).expect("fan row");
    let fan_end = fan_start + csv[fan_start..].find('\n').unwrap();
    format!("{}{fan_row}{}", &csv[..fan_start], &csv[fan_end..])
}

const FLAT_FAN: &str = r#"Centralised Continuous MEV,MechanicalVentilation,,,G main 0,1.5,,0,45,Centralised continuous MEV,"-29.086,1.835,0.000","{""EnergySupply"":""mains elec"",""design_outdoor_air_flow_rate"":120,""SFP"":0.15,""design_zone_cooling_covered_by_mech_vent"":3.4,""design_zone_heating_covered_by_mech_vent"":1}""#;
const WRAPPED_FAN: &str = r#"Centralised Continuous MEV,MechanicalVentilation,,,G main 0,,,,,Centralised continuous MEV,"-29.086,1.835,0.000","{""EnergySupply"":""mains elec"",""design_outdoor_air_flow_rate"":120,""SFP"":0.15,""design_zone_cooling_covered_by_mech_vent"":3.4,""design_zone_heating_covered_by_mech_vent"":1,""position_exhaust"":{""mid_height_air_flow_path"":1.7,""orientation360"":0,""pitch"":45}}""#;

fn num(model: &Value, pointer: &str) -> f64 {
    model
        .pointer(pointer)
        .and_then(Value::as_f64)
        .unwrap_or_else(|| panic!("no number at {pointer}"))
}

fn element(name: &str) -> String {
    format!("/Zone/Zone 1/BuildingElement/{name}")
}

#[test]
fn hosted_rows_stating_a_wrong_bearing_take_their_hosts() {
    for (label, output, south, north) in [
        ("FHS", fhs(&wrong_bearings_csv(FLAT_FAN)), 181.0, 359.0),
        ("Core", core(&wrong_bearings_csv(FLAT_FAN)), 180.6, 359.4),
        (
            "FHS a7",
            fhs_a7(&wrong_bearings_csv(FLAT_FAN)),
            181.0,
            359.0,
        ),
    ] {
        let model = &output.model;
        assert_eq!(
            num(model, &(element("W ext") + "/orientation360")),
            north,
            "{label}"
        );
        assert_eq!(
            num(model, &(element("Front") + "/orientation360")),
            south,
            "{label}"
        );
        // A vent on a window on a wall faces the wall. Vents and fans go unrounded on every target.
        let vents = "/InfiltrationVentilation/Vents";
        assert_eq!(
            num(model, &format!("{vents}/Background Vent 1/orientation360")),
            359.4,
            "{label}"
        );
        assert_eq!(
            num(model, &format!("{vents}/Background Vent 2/orientation360")),
            180.6,
            "{label}"
        );
        assert_eq!(
            num(model, &format!("{vents}/Background Vent 2/pitch")),
            90.0,
            "{label}"
        );
        // On a wall with a blank pitch, the wall's effective 90.
        assert_eq!(num(model, &(element("W main") + "/pitch")), 90.0, "{label}");
        assert_eq!(
            num(model, &format!("{vents}/Background Vent 3/pitch")),
            90.0,
            "{label}"
        );
        let fan = "/InfiltrationVentilation/MechanicalVentilation/Centralised Continuous MEV";
        assert_eq!(
            num(model, &format!("{fan}/orientation360")),
            180.6,
            "{label}"
        );
        assert_eq!(num(model, &format!("{fan}/pitch")), 90.0, "{label}");
        assert_eq!(
            num(model, &format!("{fan}/mid_height_air_flow_path")),
            1.5,
            "{label}"
        );
        // A bay front's parent_element is its bundle, not a host.
        assert_eq!(
            num(model, &(element("G main 3") + "/orientation360")),
            270.0,
            "{label}"
        );
        let hosted: Vec<_> = output
            .validation
            .errors
            .iter()
            .filter(|e| e.code == "E_HOSTED_ELEMENT_HOST")
            .collect();
        assert!(hosted.is_empty(), "{label}: {hosted:#?}");
    }
}

#[test]
fn a_fan_given_its_position_as_position_exhaust_keeps_it_with_its_hosts_bearing() {
    for (label, output) in [
        ("FHS a7", fhs_a7(&wrong_bearings_csv(WRAPPED_FAN))),
        ("Core", core(&wrong_bearings_csv(WRAPPED_FAN))),
    ] {
        let fan = output
            .model
            .pointer("/InfiltrationVentilation/MechanicalVentilation/Centralised Continuous MEV")
            .expect("fan");
        let position = &fan["position_exhaust"];
        assert_eq!(
            position["mid_height_air_flow_path"], 1.7,
            "{label}: {fan:#}"
        );
        assert_eq!(
            position["orientation360"].as_f64(),
            Some(180.6),
            "{label}: {fan:#}"
        );
        assert_eq!(position["pitch"].as_f64(), Some(90.0), "{label}: {fan:#}");
        assert!(fan.get("orientation360").is_none(), "{label}: {fan:#}");
    }
}

fn hosted_errors(output: &TransformOutput) -> Vec<(String, String)> {
    output
        .validation
        .errors
        .iter()
        .filter(|e| e.code == "E_HOSTED_ELEMENT_HOST")
        .map(|e| (e.path.clone(), e.message.clone()))
        .collect()
}

#[test]
fn a_missing_or_ambiguous_host_stops_the_conversion_by_name() {
    let missing = (
        "/Window Elements/W ext".to_string(),
        "Window 'W ext' is in 'Wall (S)', which is not in the model. Pick the wall it is in, or detach it to give it its own orientation.".to_string(),
    );
    let ambiguous = (
        "/Ventilation Systems/Vent 9".to_string(),
        "Vent 'Vent 9' is on 'G main 0', which is the name of 2 elements. Rename one.".to_string(),
    );
    let no_orientation = (
        "/Window Elements/Sky".to_string(),
        "Rooflight 'Sky' is in 'Ext roof', which has no orientation. Give 'Ext roof' an orientation.".to_string(),
    );
    // W main is renamed G main 0, the name of a wall too. Ext roof, pitched 30, states no
    // orientation, and the rooflight Sky in it states 0.
    let broken = |csv: String| {
        let csv = replace(csv, "1.2,0,0.9,G ext 2,", "1.2,0,0.9,Wall (S),");
        let csv = replace(
            csv,
            "Ext roof,Zone 1,BuildingElementOpaque,12.00,0,1,1,0,2.65,",
            "Ext roof,Zone 1,BuildingElementOpaque,12.00,30,1,1,,2.65,",
        );
        let csv = replace(
            csv,
            "\nW ext,Zone 1,",
            "\nSky,Zone 1,BuildingElementTransparent,1,0,1,1,0,2.65,Ext roof,0.1,1,2.65,1,\"1.000,7.000,1.000|2.000,7.000,1.000|2.000,8.000,1.000|1.000,8.000,1.000\",\"{\"\"u_value\"\": 1.4, \"\"g_value\"\": 0.6}\"\nW ext,Zone 1,",
        );
        replace(csv, "W main,Zone 1,", "G main 0,Zone 1,")
    };
    let fhs_csv = replace(
        broken(fixture("A_two_rooms_fhs")),
        "Background Vent 4,Vents,",
        "Vent 9,Vents,,,G main 0,1.5,30,0,90,,,\nBackground Vent 4,Vents,",
    );
    let epc_csv = broken(fixture("A_two_rooms_epc"))
        + "\nVentilation Systems\nName,Type,mid_height_air_flow_path,area_cm2,orientation360,pitch,parent_element\nVent 9,Vents,1.5,30,0,90,G main 0\n";
    for (label, output) in [("FHS", fhs(&fhs_csv)), ("EPC existing", epc(&epc_csv))] {
        let errors = hosted_errors(&output);
        assert!(errors.contains(&missing), "{label}: {errors:#?}");
        assert!(errors.contains(&ambiguous), "{label}: {errors:#?}");
        assert!(errors.contains(&no_orientation), "{label}: {errors:#?}");
        assert!(!output.validation.is_valid, "{label}");
    }
}

/// A flat roof stating no orientation: the rooflight in it and the fan on it face 0, whatever they
/// state, with no error. HEM takes no facade direction from a surface facing straight up.
#[test]
fn a_flat_host_with_no_orientation_gives_its_rooflight_and_fan_0() {
    let fan = FLAT_FAN.replace(",G main 0,1.5,,0,45,", ",Ext roof,1.5,,90,45,");
    let csv = replace(
        wrong_bearings_csv(&fan),
        "Ext roof,Zone 1,BuildingElementOpaque,12.00,0,1,1,0,2.65,",
        "Ext roof,Zone 1,BuildingElementOpaque,12.00,0,1,1,,2.65,",
    );
    let csv = replace(
        csv,
        "\nW ext,Zone 1,",
        "\nSky,Zone 1,BuildingElementTransparent,1,0,1,1,45,2.65,Ext roof,0.1,1,2.65,1,\"1.000,7.000,1.000|2.000,7.000,1.000|2.000,8.000,1.000|1.000,8.000,1.000\",\"{\"\"u_value\"\": 1.4, \"\"g_value\"\": 0.6}\"\nW ext,Zone 1,",
    );
    for (label, output) in [("FHS", fhs(&csv)), ("Core", core(&csv))] {
        let model = &output.model;
        // FHS leaves a horizontal window's orientation out.
        let sky = model.pointer(&(element("Sky") + "/orientation360"));
        assert_eq!(
            sky.and_then(Value::as_f64),
            (label == "Core").then_some(0.0),
            "{label}"
        );
        let fan = "/InfiltrationVentilation/MechanicalVentilation/Centralised Continuous MEV";
        assert_eq!(num(model, &format!("{fan}/orientation360")), 0.0, "{label}");
        assert_eq!(num(model, &format!("{fan}/pitch")), 0.0, "{label}");
        assert_eq!(hosted_errors(&output), vec![], "{label}");
    }
}

/// A fan on a roof with no height: the editor writes none when its point is off the roof.
#[test]
fn a_roof_fan_with_no_height_is_told_to_move_onto_its_roof() {
    let csv = wrong_bearings_csv(&FLAT_FAN.replace(",G main 0,1.5,", ",Ext roof,,"));
    let messages: Vec<_> = core(&csv)
        .validation
        .errors
        .into_iter()
        .filter(|e| e.code == "E027")
        .map(|e| e.message)
        .collect();
    assert!(
        messages.contains(
            &"'Centralised Continuous MEV' is outside its roof 'Ext roof': move it onto the roof."
                .to_string()
        ),
        "{messages:#?}"
    );
}

/// An unhosted fan with no exhaust position is named once, in the words of the editor's fields.
#[test]
fn a_fan_with_no_exhaust_position_names_the_fields_to_enter() {
    let fan = r#"Fan 1,MechanicalVentilation,,,,1.5,,,,Centralised continuous MEV,"-29.086,1.835,0.000","{""EnergySupply"":""mains elec"",""design_outdoor_air_flow_rate"":120,""SFP"":0.15}""#;
    let csv = fixture("A_two_rooms_fhs").replace(
        &fixture("A_two_rooms_fhs")
            .lines()
            .find(|line| line.starts_with("Centralised Continuous MEV,"))
            .unwrap()
            .to_string(),
        fan,
    );
    let output = fhs(&csv);
    // One message on the fan: the schema's own error on it only repeats it.
    let on_fan: Vec<(&str, &str)> = output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.contains("/Fan 1"))
        .map(|e| (e.code.as_str(), e.message.as_str()))
        .collect();
    assert_eq!(
        on_fan,
        [(
            "E_FAN_EXHAUST_POSITION",
            "'Fan 1' has no exhaust position. Enter its orientation and pitch."
        )],
        "{:#?}",
        output.validation.errors
    );
}

/// The fan's other faults still show beside its missing exhaust position: only the schema's
/// repeat of the position is dropped.
#[test]
fn a_fan_with_no_exhaust_position_keeps_its_other_errors() {
    let fan = r#"Fan 1,MechanicalVentilation,,,,1.5,,,,Centralised continuous MEV,"-29.086,1.835,0.000","{""EnergySupply"":""mains elec"",""design_outdoor_air_flow_rate"":120,""SFP"":-1}""#;
    let csv = fixture("A_two_rooms_fhs").replace(
        &fixture("A_two_rooms_fhs")
            .lines()
            .find(|line| line.starts_with("Centralised Continuous MEV,"))
            .unwrap()
            .to_string(),
        fan,
    );
    let output = fhs(&csv);
    let on_fan: Vec<(&str, &str)> = output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.contains("/Fan 1"))
        .map(|e| (e.code.as_str(), e.path.as_str()))
        .collect();
    assert!(
        on_fan
            .iter()
            .any(|(code, _)| *code == "E_FAN_EXHAUST_POSITION"),
        "{on_fan:#?}"
    );
    assert!(
        on_fan.iter().any(|(_, path)| path.ends_with("/Fan 1/SFP")),
        "{:#?}",
        output.validation.errors
    );
}

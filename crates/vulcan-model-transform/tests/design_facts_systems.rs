// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! A ventilation unit's performance and a heating circuit's design flow temperature are design
//! facts: never the defaults template's demo unit or circuit. A circuit's method values are the
//! FHS notional dwelling's, shown as defaults.

use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformOutput, TransformRequest,
    VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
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

/// The editor's copy of the sample semi-detached house without these `extra_json` fragments, on
/// the row named.
fn sample_without(row: &str, fragments: &[&str]) -> String {
    read("../../packages/geometry-editor/src/geometry/__fixtures__/example_semi_detached.csv")
        .lines()
        .map(|line| {
            let mut line = line.to_string();
            if line.starts_with(&format!("{row},")) {
                for fragment in fragments {
                    assert!(line.contains(fragment), "the row has no {fragment}");
                    line = line.replacen(fragment, "", 1);
                }
            }
            format!("{line}\n")
        })
        .collect()
}

#[test]
fn a_fan_that_states_no_performance_is_named_not_given_the_template_unit() {
    let output = fhs(&sample_without(
        "Centralised Continuous MEV",
        &[
            r#"""design_outdoor_air_flow_rate"":120,"#,
            r#"""measured_fan_power"":44.16,""measured_air_flow_rate"":120,"#,
        ],
    ));
    let fan = "/InfiltrationVentilation/MechanicalVentilation/Centralised Continuous MEV";
    for field in ["design_outdoor_air_flow_rate", "measured_fan_power"] {
        let at: Vec<_> = output
            .validation
            .errors
            .iter()
            .filter(|e| e.path == format!("{fan}/{field}"))
            .collect();
        assert_eq!(at.len(), 1, "{field}: {:#?}", output.validation.errors);
        assert_eq!(at[0].code, "E040");
    }
    // The template's demo unit (120 W, 80 l/s) is not taken.
    let unit = output.model.pointer(fan).expect("the fan");
    assert!(unit.get("measured_fan_power").is_none(), "{unit}");
    assert!(unit.get("design_outdoor_air_flow_rate").is_none(), "{unit}");
}

/// A heat pump circuit with no controller takes the notional dwelling's class 2 weather compensation, but not its
/// temperatures (owner, 17 Dec): the assessor enters each one, as for a stated class 2.
#[test]
fn a_circuit_names_its_design_flow_temperature_and_takes_the_notional_method_values() {
    let output = fhs(&sample_without(
        "Zone 1 circuit",
        &[
            r#",""design_flow_temp"":55"#,
            r#"""temp_diff_emit_dsgn"":10,"#,
            r#",""ecodesign_controller"":{""ecodesign_control_class"":2,""min_outdoor_temp"":-4,""max_outdoor_temp"":20,""min_flow_temp"":30}"#,
        ],
    ));
    let circuit = "/SpaceHeatSystem/Zone 1 circuit";
    let at: Vec<_> = output
        .validation
        .errors
        .iter()
        .filter(|e| e.path == format!("{circuit}/design_flow_temp"))
        .collect();
    assert_eq!(at.len(), 1, "{:#?}", output.validation.errors);
    assert_eq!(at[0].code, "E_REQUIRED_INPUT");
    let model = &output.model;
    assert!(model
        .pointer(&format!("{circuit}/design_flow_temp"))
        .is_none());
    assert_eq!(
        model.pointer(&format!("{circuit}/temp_diff_emit_dsgn")),
        Some(&serde_json::json!(5.0))
    );
    assert_eq!(
        model.pointer(&format!("{circuit}/ecodesign_controller")),
        Some(&serde_json::json!({"ecodesign_control_class": 2}))
    );
    for field in ["min_flow_temp", "max_outdoor_temp", "min_outdoor_temp"] {
        let at: Vec<_> = output
            .validation
            .errors
            .iter()
            .filter(|e| e.path == format!("{circuit}/ecodesign_controller/{field}"))
            .collect();
        assert_eq!(at.len(), 1, "{field}: {:#?}", output.validation.errors);
        assert_eq!(at[0].code, "E_REQUIRED_INPUT");
    }
    // Stated, the heat source's flow limit stays the circuit's own.
    assert_eq!(
        model.pointer(&format!("{circuit}/HeatSource/temp_flow_limit_upper")),
        Some(&serde_json::json!(65))
    );
    // The editor shows each default at its field.
    let shown: Vec<_> = output
        .derived_defaults
        .iter()
        .filter(|d| d.path.starts_with(circuit))
        .map(|d| format!("{}/{}", d.path, d.field))
        .collect();
    assert!(
        shown.contains(&format!("{circuit}/temp_diff_emit_dsgn")),
        "{shown:?}"
    );
    assert!(
        shown.contains(&format!(
            "{circuit}/ecodesign_controller/ecodesign_control_class"
        )),
        "{shown:?}"
    );
    assert!(
        !shown.iter().any(|field| field.ends_with("_temp")),
        "{shown:?}"
    );
}

#[test]
fn a_circuit_that_states_its_values_keeps_them() {
    let output = fhs(&sample_without("", &[]));
    let circuit = "/SpaceHeatSystem/Zone 1 circuit";
    assert_eq!(
        output
            .model
            .pointer(&format!("{circuit}/temp_diff_emit_dsgn")),
        Some(&serde_json::json!(10))
    );
    let ours: Vec<_> = output
        .validation
        .errors
        .iter()
        .filter(|e| {
            e.path.contains("MechanicalVentilation")
                || [
                    "design_flow_temp",
                    "temp_diff_emit_dsgn",
                    "ecodesign_controller",
                ]
                .iter()
                .any(|field| e.path == format!("{circuit}/{field}"))
        })
        .collect();
    assert!(ours.is_empty(), "{ours:#?}");
}

/// The sample with its circuit's flow and method values left out, and its heat source's type set.
fn circuit_on(source_type: &str) -> TransformOutput {
    fhs(&sample_without(
        "Zone 1 circuit",
        &[
            r#"""temp_diff_emit_dsgn"":10,""variable_flow"":true,""min_flow_rate"":3,""max_flow_rate"":18,"#,
            r#",""ecodesign_controller"":{""ecodesign_control_class"":2,""min_outdoor_temp"":-4,""max_outdoor_temp"":20,""min_flow_temp"":30}"#,
        ],
    )
    .replacen(
        r#"""type"":""HeatPump"""#,
        &format!(r#"""type"":""{source_type}"""#),
        1,
    ))
}

fn circuit_value(output: &TransformOutput, field: &str) -> Option<serde_json::Value> {
    output
        .model
        .pointer(&format!("/SpaceHeatSystem/Zone 1 circuit/{field}"))
        .cloned()
}

fn circuit_errors(output: &TransformOutput) -> Vec<String> {
    output
        .validation
        .errors
        .iter()
        // The converter's named design facts; not the a7 test schema's radiator circuit mass.
        .filter(|e| {
            e.code == "E_REQUIRED_INPUT" && e.path.starts_with("/SpaceHeatSystem/Zone 1 circuit")
        })
        .map(|e| e.path.clone())
        .collect()
}

#[test]
fn a_circuit_runs_at_a_fixed_flow_rate_with_its_heat_sources_values() {
    use serde_json::json;
    // A heat pump: the FHS notional dwelling's heat pump circuit.
    let hp = circuit_on("HeatPump");
    assert_eq!(circuit_value(&hp, "variable_flow"), Some(json!(false)));
    assert_eq!(circuit_value(&hp, "design_flow_rate"), Some(json!(12.0)));
    assert_eq!(circuit_value(&hp, "temp_diff_emit_dsgn"), Some(json!(5.0)));
    assert!(circuit_value(&hp, "min_flow_rate").is_none());
    // Its class 2 weather compensation asks for each temperature.
    assert_eq!(
        circuit_errors(&hp),
        [
            "/SpaceHeatSystem/Zone 1 circuit/ecodesign_controller/min_flow_temp",
            "/SpaceHeatSystem/Zone 1 circuit/ecodesign_controller/max_outdoor_temp",
            "/SpaceHeatSystem/Zone 1 circuit/ecodesign_controller/min_outdoor_temp",
        ]
    );
    // A heat interface unit: the notional dwelling's HIU circuit.
    let hiu = circuit_on("HIU");
    assert_eq!(circuit_value(&hiu, "design_flow_rate"), Some(json!(8.0)));
    assert_eq!(
        circuit_value(&hiu, "temp_diff_emit_dsgn"),
        Some(json!(20.0))
    );
    assert_eq!(
        circuit_value(&hiu, "ecodesign_controller"),
        Some(json!({"ecodesign_control_class": 1}))
    );
    // A boiler: HEM:EPC's values, and the assessor states the controller.
    let boiler = circuit_on("Boiler");
    assert_eq!(circuit_value(&boiler, "design_flow_rate"), Some(json!(3.6)));
    assert_eq!(
        circuit_value(&boiler, "temp_diff_emit_dsgn"),
        Some(json!(10.0))
    );
    assert!(circuit_value(&boiler, "ecodesign_controller").is_none());
    assert_eq!(
        circuit_errors(&boiler),
        ["/SpaceHeatSystem/Zone 1 circuit/ecodesign_controller"]
    );
}

#[test]
fn a_circuit_on_a_source_with_no_sourced_values_names_them() {
    let other = circuit_on("DirectElectric");
    assert!(circuit_value(&other, "temp_diff_emit_dsgn").is_none());
    assert_eq!(
        circuit_errors(&other),
        [
            "/SpaceHeatSystem/Zone 1 circuit/temp_diff_emit_dsgn",
            "/SpaceHeatSystem/Zone 1 circuit/ecodesign_controller",
            "/SpaceHeatSystem/Zone 1 circuit/design_flow_rate",
        ]
    );
}

/// The sample's circuit on a source of this type, with this ecodesign controller.
fn circuit_with_controller(source_type: &str, controller: &str) -> TransformOutput {
    const STATED: &str = r#"""ecodesign_controller"":{""ecodesign_control_class"":2,""min_outdoor_temp"":-4,""max_outdoor_temp"":20,""min_flow_temp"":30}"#;
    let sample = sample_without("", &[]);
    assert!(sample.contains(STATED));
    fhs(&sample
        .replacen(
            STATED,
            &format!(
                r#"""ecodesign_controller"":{}"#,
                controller.replace('"', "\"\"")
            ),
            1,
        )
        .replacen(
            r#"""type"":""HeatPump"""#,
            &format!(r#"""type"":""{source_type}"""#),
            1,
        ))
}

#[test]
fn weather_compensation_names_the_temperatures_it_lacks() {
    const AT: &str = "/SpaceHeatSystem/Zone 1 circuit/ecodesign_controller";
    // The engine reads all three for classes II, III, VI and VII, and stops the run without one.
    for class in [2, 3, 6, 7] {
        let blank = circuit_with_controller(
            "Boiler",
            &format!(r#"{{"ecodesign_control_class":{class}}}"#),
        );
        assert_eq!(
            circuit_errors(&blank),
            [
                format!("{AT}/min_flow_temp"),
                format!("{AT}/max_outdoor_temp"),
                format!("{AT}/min_outdoor_temp"),
            ],
            "class {class}"
        );
        // The fix each message names.
        let fixed = circuit_with_controller(
            "Boiler",
            &format!(
                r#"{{"ecodesign_control_class":{class},"min_flow_temp":30,"max_outdoor_temp":20,"min_outdoor_temp":-4}}"#
            ),
        );
        assert_eq!(circuit_errors(&fixed), Vec::<String>::new());
    }
    let message = circuit_with_controller(
        "Boiler",
        r#"{"ecodesign_control_class":2,"max_outdoor_temp":20,"min_outdoor_temp":-4}"#,
    )
    .validation
    .errors
    .into_iter()
    .find(|e| e.path == format!("{AT}/min_flow_temp"))
    .expect("the blank")
    .message;
    assert_eq!(message, "Heating circuit 'Zone 1 circuit' has weather compensation and no lowest flow temperature. Enter the lowest flow temperature on the circuit, or choose ecodesign control class I, IV, V or VIII.");
    // Without weather compensation there is nothing to enter.
    for class in [1, 4, 5, 8] {
        let output = circuit_with_controller(
            "Boiler",
            &format!(r#"{{"ecodesign_control_class":{class}}}"#),
        );
        assert_eq!(
            circuit_errors(&output),
            Vec::<String>::new(),
            "class {class}"
        );
    }
}

#[test]
fn a_heat_pump_circuit_with_weather_compensation_names_the_temperatures_it_lacks() {
    const AT: &str = "/SpaceHeatSystem/Zone 1 circuit/ecodesign_controller";
    // Class II is what a heat pump circuit with no controller takes; a circuit that states it states its curve too.
    for class in [2, 3, 6, 7] {
        let output = circuit_with_controller(
            "HeatPump",
            &format!(r#"{{"ecodesign_control_class":{class},"min_flow_temp":35}}"#),
        );
        assert_eq!(
            circuit_errors(&output),
            [
                format!("{AT}/max_outdoor_temp"),
                format!("{AT}/min_outdoor_temp"),
            ],
            "class {class}"
        );
        assert!(!output.derived_defaults.iter().any(|d| d.path == AT));
        let fixed = circuit_with_controller(
            "HeatPump",
            &format!(
                r#"{{"ecodesign_control_class":{class},"min_flow_temp":35,"max_outdoor_temp":18,"min_outdoor_temp":-3}}"#
            ),
        );
        assert_eq!(circuit_errors(&fixed), Vec::<String>::new());
        assert_eq!(
            circuit_value(&fixed, "ecodesign_controller"),
            Some(
                serde_json::json!({"ecodesign_control_class": class, "min_flow_temp": 35, "max_outdoor_temp": 18, "min_outdoor_temp": -3})
            )
        );
    }
}

/// The sample with its primary pipe `Pipe` stating these values in place of its own.
fn sample_pipe(values: &str) -> String {
    const ROW: &str = r#"Pipe,WaterPipework,5.08,internal,primary,"-29.570,2.430,0.000|-29.570,-2.650,0.000","{""floor_id"":0"#;
    const STATED: &str = r#",""internal_diameter_mm"":20,""external_diameter_mm"":22,""insulation_thickness_mm"":0}""#;
    let sample = sample_without("", &[]);
    assert!(sample.contains(&format!("{ROW}{STATED}")));
    sample.replacen(&format!("{ROW}{STATED}"), &format!("{ROW}{values}}}\""), 1)
}

fn pipe_asks(output: &TransformOutput) -> Vec<&str> {
    output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.starts_with("/Water Pipework/Pipe/"))
        .map(|e| {
            assert_eq!(e.code, "E_REQUIRED_INPUT");
            e.path.rsplit('/').next().unwrap()
        })
        .collect()
}

#[test]
fn a_primary_pipe_names_its_size_and_insulation() {
    // Never the template's demo pipe (31/33 mm, 36 mm of insulation), and no default.
    let output = fhs(&sample_pipe(""));
    assert_eq!(
        pipe_asks(&output),
        [
            "internal_diameter_mm",
            "external_diameter_mm",
            "insulation_thickness_mm"
        ],
        "{:#?}",
        output.validation.errors
    );
    // One message per fault: the schema's errors on the pipe only repeat these.
    assert!(
        !output.validation.errors.iter().any(|e| e
            .path
            .starts_with("/HotWaterSource/hw cylinder/primary_pipework")),
        "{:#?}",
        output.validation.errors
    );
    let pipe = output
        .model
        .pointer("/HotWaterSource/hw cylinder/primary_pipework/0")
        .expect("the sample's primary pipe");
    assert!(pipe.get("internal_diameter_mm").is_none(), "{pipe}");
    assert!(pipe.get("insulation_thickness_mm").is_none(), "{pipe}");
}

#[test]
fn a_primary_pipe_with_no_insulation_takes_a_bare_surface() {
    let output = fhs(&sample_pipe(
        r#",""internal_diameter_mm"":20.2,""external_diameter_mm"":22,""insulation_thickness_mm"":0"#,
    ));
    assert!(
        pipe_asks(&output).is_empty(),
        "{:#?}",
        output.validation.errors
    );
    let pipe = output
        .model
        .pointer("/HotWaterSource/hw cylinder/primary_pipework/0")
        .expect("the sample's primary pipe");
    assert_eq!(
        pipe["insulation_thermal_conductivity"],
        serde_json::json!(0.04)
    );
    assert_eq!(pipe["surface_reflectivity"], serde_json::json!(false));
    assert_eq!(pipe["internal_diameter_mm"], serde_json::json!(20.2));
    assert!(output
        .derived_defaults
        .iter()
        .any(|d| d.path == "/Water Pipework/Pipe" && d.field == "surface_reflectivity"));
}

/// A pipe whose insulation was taken off keeps no hidden insulation surface: the editor hides
/// the conductivity and the reflective surface at 0 mm, so their old values never reach HEM.
#[test]
fn a_bare_pipe_drops_the_insulation_values_it_had() {
    let output = fhs(&sample_pipe(
        r#",""internal_diameter_mm"":20.2,""external_diameter_mm"":22,""insulation_thickness_mm"":0,""insulation_thermal_conductivity"":0.035,""surface_reflectivity"":true"#,
    ));
    let pipe = output
        .model
        .pointer("/HotWaterSource/hw cylinder/primary_pipework/0")
        .expect("the sample's primary pipe");
    assert_eq!(pipe["surface_reflectivity"], serde_json::json!(false));
    assert_eq!(
        pipe["insulation_thermal_conductivity"],
        serde_json::json!(0.04)
    );
}

#[test]
fn an_insulated_primary_pipe_names_its_insulation() {
    let output = fhs(&sample_pipe(
        r#",""internal_diameter_mm"":20.2,""external_diameter_mm"":22,""insulation_thickness_mm"":25"#,
    ));
    assert_eq!(
        pipe_asks(&output),
        ["insulation_thermal_conductivity", "surface_reflectivity"]
    );
}

#[test]
fn a_variable_flow_circuit_names_its_flow_rates() {
    let output = fhs(&sample_without(
        "Zone 1 circuit",
        &[r#",""min_flow_rate"":3,""max_flow_rate"":18"#],
    ));
    assert_eq!(
        circuit_errors(&output),
        [
            "/SpaceHeatSystem/Zone 1 circuit/min_flow_rate",
            "/SpaceHeatSystem/Zone 1 circuit/max_flow_rate"
        ]
    );
    assert!(circuit_value(&output, "design_flow_rate").is_none());
}

#[test]
fn the_template_demo_circuit_and_zone_never_attach() {
    // No emitters and no circuit row: no circuit, and no error that asks for a heat source for one.
    let csv = sample_without("", &[]);
    let mut in_emitters = false;
    let no_circuit: String = csv
        .lines()
        .filter(|line| {
            if line.starts_with("Wet Emitters") {
                in_emitters = true;
            } else if line.trim_matches(',').is_empty() {
                in_emitters = false;
            }
            !in_emitters && !line.starts_with("Zone 1 circuit,")
        })
        .map(|line| format!("{line}\n"))
        .collect();
    let output = fhs(&no_circuit);
    let systems = output
        .model
        .get("SpaceHeatSystem")
        .cloned()
        .unwrap_or_default();
    assert!(systems.get("zone 1 radiators").is_none(), "{systems}");
    assert!(
        !output
            .validation
            .errors
            .iter()
            .any(|e| e.path.contains("zone 1 radiators")),
        "{:#?}",
        output.validation.errors
    );
    // No zone rows: the model says what to draw, not what the demo zone lacks.
    let output = fhs("Metadata\nNumberOfBedrooms,2\n");
    assert!(output
        .validation
        .errors
        .iter()
        .any(|e| e.code == "E_EPC_NO_ZONE"));
    assert!(output.model["Zone"]
        .as_object()
        .is_some_and(|zones| zones.is_empty()));
}

#[test]
fn fhs_names_each_design_fact_the_template_held() {
    let output = fhs(
        "Metadata\nNumberOfBedrooms,2\n\nZone\nName,Type,volume,floor_area\nZone 1,Zone,100,40\n",
    );
    for row in [
        "PartGcompliance",
        "HeatingControlType",
        "General_build_type",
        "General_storeys_in_dwelling",
        "Ventilation_altitude",
        "Ventilation_shield_class",
        "Ventilation_noise_nuisance",
        "AirPermeability_test_pressure",
    ] {
        assert!(
            output
                .validation
                .errors
                .iter()
                .any(|e| e.code == "E_REQUIRED_INPUT" && e.path == format!("/Metadata/{row}")),
            "{row}"
        );
    }
    assert!(output
        .model
        .pointer("/InfiltrationVentilation/altitude")
        .is_none());
}

/// A file saved before Vulcan asked for a radiator's type, as opening it writes in the values each
/// radiator ran with (the editor's `templateFabricOnOpen`; savedCsvOnOpen.test.ts pins the file):
/// each radiator converts as the last release's editor (b6e69aa05: its open, then its converter)
/// converted it, value for value. That open dropped a sample radiator's thermal mass per metre
/// (0.019 beside c per metre 0.0112), so it ran with 51.8 kJ/K over its length; a typed 0.019
/// stays. The blank radiator gave no output then (E026); now it is asked for its type.
#[test]
fn a_saved_radiator_written_in_on_open_converts_as_the_last_release() {
    let output = fhs(&read(
        "tests/fixtures/saved_radiators/before_types_opened.csv",
    ));
    let released = serde_json::json!([
        {"wet_emitter_type": "radiator", "c_per_m": 0.0112, "length": 1.44, "n": 1.34, "thermal_mass_per_m": 0.009992283950617284, "frac_convective": 0.92},
        {"wet_emitter_type": "radiator", "c_per_m": 0.0112, "length": 1.44, "n": 1.2, "thermal_mass_per_m": 0.009992283950617284, "frac_convective": 0.92},
        {"wet_emitter_type": "radiator", "c_per_m": 0.02, "length": 2.88, "n": 1.34, "thermal_mass_per_m": 0.009992283950617284, "frac_convective": 0.7},
        {"wet_emitter_type": "radiator", "c": 0.006346896850524222, "n": 1.34, "thermal_mass": 0.014388888888888889, "frac_convective": 0.7},
        {"wet_emitter_type": "radiator", "c": 0.00927748484132975, "n": 1.3, "thermal_mass": 0.014388888888888889, "frac_convective": 0.7},
        {"wet_emitter_type": "radiator", "c": 0.15000000000000002, "n": 1.34, "thermal_mass": 0.043166666666666666, "frac_convective": 0.7},
        {"wet_emitter_type": "radiator", "c_per_m": 0.02, "length": 1.44, "n": 1.34, "thermal_mass_per_m": 0.019, "frac_convective": 0.7}
    ]);
    assert_eq!(
        output.model["SpaceHeatSystem"]["Zone 1 radiator"]["emitters"],
        released
    );
    let asked: Vec<_> = output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.starts_with("/Wet Emitters/"))
        .map(|e| (e.code.as_str(), e.path.as_str()))
        .collect();
    assert_eq!(
        asked,
        [("E_RADIATOR_TYPE", "/Wet Emitters/Blank/product_id")]
    );
}

/// The docs site's working example, as open writes in the template values it ran with and its
/// Suburban terrain (geometry-editor `savedCsvOnOpen`): it converts with no errors on the HEM:FHS
/// schema this crate holds, and its fan has the specific fan power release b6e69aa05 gave it.
#[test]
fn the_working_example_written_in_on_open_converts_as_the_last_release() {
    let output = transform_geometry_csv(TransformRequest {
        csv: read("tests/fixtures/website_examples/min_working_opened.csv"),
        schema_json: read("../../data/schemas/input_fhs.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template.json"),
        profile: ModelProfile::Fhs,
        conversion_profile: ConversionProfile::CurrentRustFhs,
        product_data: Default::default(),
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a7".into(),
            wrapper_version: Some("1.0.0a7".into()),
        },
    })
    .expect("transform");
    assert!(
        output.validation.errors.is_empty(),
        "{:#?}",
        output.validation.errors
    );
    let fan = &output.model["InfiltrationVentilation"]["MechanicalVentilation"]["Intermittent MEV"];
    assert_eq!(fan["SFP"], 1.5);
    assert_eq!(fan["design_outdoor_air_flow_rate"], 270);
}

/// A circuit with no emitters is asked for emitters alone: never for the thermal mass only
/// radiators give it, with or without another circuit's emitters in the model.
#[test]
fn a_circuit_with_no_emitters_is_not_asked_for_a_thermal_mass() {
    let sample = sample_without("Zone 1 circuit", &[r#"""emitters"":[],"#]);
    let bare: String = sample
        .lines()
        .filter(|line| !line.contains(",WetEmitter,"))
        .map(|line| format!("{line}\n"))
        .collect();
    let second: String = sample
        .lines()
        .flat_map(|line| {
            let copy = line
                .starts_with("Zone 1 circuit,")
                .then(|| line.replace("Zone 1 circuit", "Zone 1 spare"));
            [Some(line.to_string()), copy].into_iter().flatten()
        })
        .map(|line| format!("{line}\n"))
        .collect();
    for (csv, circuit) in [(bare, "Zone 1 circuit"), (second, "Zone 1 spare")] {
        let output = fhs(&csv);
        let path = format!("/SpaceHeatSystem/{circuit}");
        let asked: Vec<_> = output
            .validation
            .errors
            .iter()
            .filter(|e| e.path.starts_with(&path))
            .map(|e| e.code.as_str())
            .collect();
        assert_eq!(
            asked,
            ["E059"],
            "{circuit}: {:#?}",
            output.validation.errors
        );
        assert!(!output
            .schema_omissions
            .iter()
            .any(|n| n.path.contains("thermal_mass")));
    }
}

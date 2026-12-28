// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformRequest, VersionMetadata,
};

const MINIMAL_SCHEMA: &str = r#"{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "metadata": { "type": "object", "additionalProperties": true },
    "Zone": { "type": "object", "additionalProperties": true },
    "ColdWaterSource": { "type": "object" },
    "ExternalConditions": { "type": "object" },
    "InfiltrationVentilation": { "type": "object" },
    "KitchenExtractorHoodExternal": { "type": "boolean" },
    "PartO_active_cooling_required": { "type": "boolean" }
  }
}"#;

const MINIMAL_CSV: &str = r#"Metadata
Postcode,MK40 1AA

Zone
Name,Type,volume,floor_area
Living,Zone,100,40
"#;

#[test]
fn transform_uses_caller_selected_profile_and_version_metadata() {
    let output = transform_geometry_csv(TransformRequest {
        conversion_profile: Default::default(),
        product_data: Default::default(),
        csv: MINIMAL_CSV.to_string(),
        schema_json: MINIMAL_SCHEMA.to_string(),
        defaults_json: r#"{"Zone":{},"InfiltrationVentilation":{}}"#.to_string(),
        profile: ModelProfile::Fhs,
        version_metadata: VersionMetadata {
            hem_core_version: "caller-core-version".to_string(),
            wrapper_version: Some("caller-fhs-version".to_string()),
        },
    })
    .expect("explicit-input transform should return a work-in-progress model");

    assert_eq!(
        output.model.pointer("/metadata/hem_core_version"),
        Some(&serde_json::json!("caller-core-version")),
    );
}

/// Core takes the defaults template whole, but its sample battery never joins a model whose own
/// battery is on another supply. No other test has a template battery that no row replaces.
#[test]
fn a_supply_with_no_battery_row_has_no_battery() {
    let asset =
        |path: &str| std::fs::read_to_string(format!("{}/{path}", env!("CARGO_MANIFEST_DIR")));
    let defaults = asset("../../data/defaults/defaults_template.json").unwrap();
    assert!(defaults.contains("\"ElectricBattery\""));
    let output = transform_geometry_csv(TransformRequest {
        conversion_profile: Default::default(),
        product_data: Default::default(),
        csv: format!("{MINIMAL_CSV}\nSystems\nName,Zone,Type,subcategory,extra_json\nBattery,Living,ElectricBattery,ElectricBattery,\"{{\"\"EnergySupply\"\":\"\"second elec\"\"}}\"\n"),
        schema_json: asset("../../data/schemas/core-input.schema.json").unwrap(),
        defaults_json: defaults,
        profile: ModelProfile::Core,
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a7".into(),
            wrapper_version: None,
        },
    })
    .unwrap();
    let supplies = &output.model["EnergySupply"];
    assert!(supplies["second elec"]["ElectricBattery"].is_object());
    assert!(
        supplies["mains elec"].get("ElectricBattery").is_none(),
        "{supplies}"
    );
}

#[test]
fn transform_rejects_missing_caller_supplied_content() {
    let error = transform_geometry_csv(TransformRequest {
        conversion_profile: Default::default(),
        product_data: Default::default(),
        csv: String::new(),
        schema_json: MINIMAL_SCHEMA.to_string(),
        defaults_json: "{}".to_string(),
        profile: ModelProfile::Core,
        version_metadata: VersionMetadata {
            hem_core_version: "caller-core-version".to_string(),
            wrapper_version: None,
        },
    })
    .expect_err("empty CSV must fail loudly");

    assert!(error.to_string().contains("CSV"));
}

#[test]
fn python_conversion_profiles_reject_mismatched_engine_wrapper_metadata() {
    let error = transform_geometry_csv(TransformRequest {
        csv: MINIMAL_CSV.into(),
        schema_json: MINIMAL_SCHEMA.into(),
        defaults_json: "{}".into(),
        profile: ModelProfile::Fhs,
        conversion_profile: vulcan_model_transform::ConversionProfile::PythonFhsA9,
        product_data: Default::default(),
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a8".into(),
            wrapper_version: Some("1.0.0a9".into()),
        },
    })
    .unwrap_err();
    assert!(error
        .to_string()
        .contains("matching core and wrapper 1.0.0a9"));
}

#[test]
fn conversion_profile_wire_compatibility_and_default_are_stable() {
    use vulcan_model_transform::ConversionProfile;
    for wire in [
        "current_rust_fhs",
        "python_fhs_a9",
        "divided_opening_half_partition_v1",
        "physical_opening_full_partition_v1",
        "physical_opening_full_partition_party_wall_u_v1",
    ] {
        let profile: ConversionProfile = serde_json::from_value(serde_json::json!(wire)).unwrap();
        assert_eq!(serde_json::to_value(profile).unwrap(), wire);
    }
    // Retired: its pins run on Rust a9. A request that still names it fails, never falls back.
    assert!(
        serde_json::from_value::<ConversionProfile>(serde_json::json!("python_fhs_a8")).is_err()
    );
    assert_eq!(
        serde_json::to_value(ConversionProfile::default()).unwrap(),
        "current_rust_fhs"
    );
}

#[test]
fn canonical_profiles_preserve_legacy_output_and_accept_independent_versions() {
    use vulcan_model_transform::ConversionProfile::*;
    for (legacy, canonical, version) in [
        (CurrentRustFhs, DividedOpeningHalfPartitionV1, "1.0.0a7"),
        (
            PythonFhsA9,
            PhysicalOpeningFullPartitionPartyWallUV1,
            "1.0.0a9",
        ),
    ] {
        let request = TransformRequest {
            csv: MINIMAL_CSV.into(),
            schema_json: MINIMAL_SCHEMA.into(),
            defaults_json: r#"{"Zone":{},"InfiltrationVentilation":{}}"#.into(),
            profile: ModelProfile::Fhs,
            conversion_profile: legacy,
            product_data: Default::default(),
            version_metadata: VersionMetadata {
                hem_core_version: version.into(),
                wrapper_version: Some(version.into()),
            },
        };
        let old = transform_geometry_csv(request.clone()).unwrap();
        let mut neutral = request.clone();
        neutral.conversion_profile = canonical;
        let new = transform_geometry_csv(neutral.clone()).unwrap();
        assert_eq!(old.model, new.model);
        assert_eq!(old.validation, new.validation);
        neutral.version_metadata = VersionMetadata {
            hem_core_version: "future-core".into(),
            wrapper_version: Some("independent-wrapper".into()),
        };
        assert!(transform_geometry_csv(neutral).is_ok());
    }
}

#[test]
fn physical_opening_contracts_require_fhs_but_divided_contracts_keep_core_support() {
    use vulcan_model_transform::ConversionProfile::*;
    for conversion_profile in [
        PythonFhsA9,
        PhysicalOpeningFullPartitionV1,
        PhysicalOpeningFullPartitionPartyWallUV1,
        CurrentRustFhs,
        DividedOpeningHalfPartitionV1,
    ] {
        let result = transform_geometry_csv(TransformRequest {
            csv: MINIMAL_CSV.into(),
            schema_json: MINIMAL_SCHEMA.into(),
            defaults_json: r#"{"Zone":{},"InfiltrationVentilation":{}}"#.into(),
            profile: ModelProfile::Core,
            conversion_profile,
            product_data: Default::default(),
            version_metadata: VersionMetadata {
                hem_core_version: "caller-core".into(),
                wrapper_version: None,
            },
        });
        if matches!(
            conversion_profile,
            CurrentRustFhs | DividedOpeningHalfPartitionV1
        ) {
            // This minimal fixture is not a complete Core dwelling. It may fail
            // engine validation, but its profile must pass request validation.
            assert!(
                !matches!(
                    result,
                    Err(vulcan_model_transform::TransformError::InvalidRequest(_))
                ),
                "{conversion_profile:?}: {result:?}"
            );
        } else {
            assert!(result
                .unwrap_err()
                .to_string()
                .contains("requires a wrapper profile"));
        }
    }
}

/// A roof window's height runs up the slope; its mid-height is its vertical centre
/// (base + height / 2 x sin(pitch)), so a division at that centre gives no warning.
#[test]
fn legacy_roof_window_division_at_its_vertical_centre_gives_no_warning() {
    let csv = format!(
        "{MINIMAL_CSV}
Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,frame_area_fraction,free_area_height,mid_height,max_window_open_area,extra_json
Window,Living,BuildingElementTransparent,0.95,35,0.78,1.22,180,1.2,0.25,0.9,1.55,0.3,\"{{\"\"window_part_list\"\":[{{\"\"mid_height_air_flow_path\"\":1.55}}]}}\"
"
    );
    let output = transform_geometry_csv(TransformRequest {
        csv,
        schema_json: MINIMAL_SCHEMA.into(),
        defaults_json: r#"{"Zone":{},"InfiltrationVentilation":{}}"#.into(),
        profile: ModelProfile::Fhs,
        conversion_profile:
            vulcan_model_transform::ConversionProfile::PhysicalOpeningFullPartitionV1,
        product_data: Default::default(),
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a8".into(),
            wrapper_version: Some("1.0.0a8".into()),
        },
    })
    .unwrap();
    let path = "/Zone/Living/BuildingElement/Window/window_part_list";
    assert!(
        output.schema_omissions.iter().all(|w| w.path != path),
        "{:?}",
        output.schema_omissions
    );
    assert!(
        output
            .validation
            .errors
            .iter()
            .all(|e| !e.path.contains("/Window/")),
        "{:?}",
        output.validation.errors
    );
}

#[test]
fn legacy_window_division_height_reaches_a8_with_a_non_blocking_warning() {
    let csv = format!(
        "{MINIMAL_CSV}
Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,frame_area_fraction,free_area_height,mid_height,max_window_open_area,extra_json
Window,Living,BuildingElementTransparent,1.61,90,1.24,1.3,180,1,0.25,0.95,1.65,0.8,\"{{\"\"window_part_list\"\":[{{\"\"mid_height_air_flow_path\"\":1.5}}]}}\"
"
    );
    let output = transform_geometry_csv(TransformRequest {
        csv,
        schema_json: MINIMAL_SCHEMA.into(),
        defaults_json: r#"{"Zone":{},"InfiltrationVentilation":{}}"#.into(),
        profile: ModelProfile::Fhs,
        conversion_profile:
            vulcan_model_transform::ConversionProfile::PhysicalOpeningFullPartitionV1,
        product_data: Default::default(),
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a8".into(),
            wrapper_version: Some("1.0.0a8".into()),
        },
    })
    .unwrap();
    let path = "/Zone/Living/BuildingElement/Window/window_part_list";
    assert_eq!(
        output.model.pointer(path),
        Some(
            &serde_json::json!([{"mid_height":1.5,"free_area_height":0.95,"max_window_open_area":0.8}])
        )
    );
    assert!(
        output
            .validation
            .errors
            .iter()
            .all(|e| !e.path.contains("/Window/")),
        "{:?}",
        output.validation.errors
    );
    let warning = output
        .schema_omissions
        .iter()
        .find(|w| w.path == path)
        .expect("warning");
    assert_eq!(warning.code, "W_TARGET_INPUT");
    assert!(warning.message.starts_with("The opening height used for ventilation (1.5 m) differs from the window's mid-height (1.65 m), both above the ventilation-zone base."), "{}", warning.message);
}

#[test]
/// The editor measures a file that states no base from 0, so a non-zero template base refuses the
/// file; a stated base measures the window heights.
fn window_heights_need_a_stated_base_when_the_template_sets_one() {
    let window = "
Window Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,frame_area_fraction,free_area_height,mid_height,max_window_open_area
Window,Living,BuildingElementTransparent,1.61,90,1.24,1.3,180,1,0.25,0.95,1.65,0.8
";
    let convert = |metadata_row: &str, defaults_json: &str| {
        transform_geometry_csv(TransformRequest {
            csv: format!(
                "{}{window}",
                MINIMAL_CSV.replace(
                    "Postcode,MK40 1AA",
                    &format!("Postcode,MK40 1AA\n{metadata_row}")
                )
            ),
            schema_json: MINIMAL_SCHEMA.into(),
            defaults_json: defaults_json.into(),
            profile: ModelProfile::Fhs,
            conversion_profile:
                vulcan_model_transform::ConversionProfile::PhysicalOpeningFullPartitionV1,
            product_data: Default::default(),
            version_metadata: VersionMetadata {
                hem_core_version: "1.0.0a8".into(),
                wrapper_version: Some("1.0.0a8".into()),
            },
        })
    };
    let row = convert(
        "Ventilation_ventilation_zone_base_height,1.0",
        r#"{"Zone":{},"InfiltrationVentilation":{"ventilation_zone_base_height":1.0}}"#,
    )
    .unwrap()
    .model;
    assert_eq!(
        row.pointer("/InfiltrationVentilation/ventilation_zone_base_height"),
        Some(&serde_json::json!(1.0))
    );
    assert_eq!(
        row.pointer("/Zone/Living/BuildingElement/Window/window_part_list/0/mid_height"),
        Some(&serde_json::json!(0.65))
    );
    match convert(
        "",
        r#"{"Zone":{},"InfiltrationVentilation":{"ventilation_zone_base_height":1.0}}"#,
    ) {
        Err(vulcan_model_transform::TransformError::Build(error)) => {
            assert_eq!(error.code, "E034");
            assert!(
                error
                    .message
                    .contains("states no ventilation zone base height"),
                "{}",
                error.message
            );
        }
        other => panic!("a file that states no base must not take the template's: {other:?}"),
    }

    // A Systems InfiltrationVentilation row overrides the template; Metadata rows override both,
    // and window heights are measured from the base the model carries.
    let defaults = r#"{"Zone":{},"InfiltrationVentilation":{"ventilation_zone_base_height":0.0}}"#;
    let systems = "
Systems
Name,Zone,Type,subcategory,extra_json
IV,Living,System,InfiltrationVentilation,\"{\"\"InfiltrationVentilation\"\":{\"\"altitude\"\":50,\"\"shield_class\"\":\"\"Shielded\"\",\"\"ventilation_zone_base_height\"\":1}}\"
";
    // A closed window's zero-area opening is placed from its sill and head.
    let closed =
        "Closed,Living,BuildingElementTransparent,1.61,90,1.24,1.3,180,1,0.25,0.95,1.65,0\n";
    let with_systems = |metadata_rows: &str| {
        transform_geometry_csv(TransformRequest {
            csv: format!(
                "{}{window}{closed}{systems}",
                MINIMAL_CSV.replace(
                    "Postcode,MK40 1AA",
                    &format!("Postcode,MK40 1AA\n{metadata_rows}")
                )
            ),
            schema_json: MINIMAL_SCHEMA.into(),
            defaults_json: defaults.into(),
            profile: ModelProfile::Fhs,
            conversion_profile:
                vulcan_model_transform::ConversionProfile::PhysicalOpeningFullPartitionV1,
            product_data: Default::default(),
            version_metadata: VersionMetadata {
                hem_core_version: "1.0.0a8".into(),
                wrapper_version: Some("1.0.0a8".into()),
            },
        })
        .unwrap()
        .model
    };
    let part_mid = "/Zone/Living/BuildingElement/Window/window_part_list/0/mid_height";
    let closed_mid = "/Zone/Living/BuildingElement/Closed/window_part_list/0/mid_height";
    let systems_only = with_systems("");
    assert_eq!(
        systems_only.pointer(closed_mid),
        Some(&serde_json::json!(0.65))
    );
    assert_eq!(
        systems_only.pointer("/InfiltrationVentilation/ventilation_zone_base_height"),
        Some(&serde_json::json!(1))
    );
    assert_eq!(
        systems_only.pointer(part_mid),
        Some(&serde_json::json!(0.65))
    );
    let metadata = with_systems(
        "Ventilation_ventilation_zone_base_height,0.5\nVentilation_altitude,10\nVentilation_shield_class,Normal",
    );
    let iv = &metadata["InfiltrationVentilation"];
    assert_eq!(iv["ventilation_zone_base_height"], serde_json::json!(0.5));
    assert_eq!(iv["altitude"], serde_json::json!(10.0));
    assert_eq!(iv["shield_class"], serde_json::json!("Normal"));
    assert_eq!(metadata.pointer(part_mid), Some(&serde_json::json!(1.15)));
    assert_eq!(metadata.pointer(closed_mid), Some(&serde_json::json!(1.15)));
}

#[test]
fn non_finite_number_cells_are_reported_like_any_other_text() {
    let dir = env!("CARGO_MANIFEST_DIR");
    let read = |path: &str| std::fs::read_to_string(format!("{dir}/../../data/{path}")).unwrap();
    let convert = |u_value: &str, pitch: &str| {
        transform_geometry_csv(TransformRequest {
            csv: format!(
                "{MINIMAL_CSV}
Exposed Elements
Name,Zone,Type,area,pitch,orientation360,u_value,height,width,base_height
Wall,Living,BuildingElementOpaque,10,{pitch},180,{u_value},2.5,4,0
"
            ),
            schema_json: read("schemas/input_fhs.schema.json"),
            defaults_json: read("defaults/defaults_template.json"),
            profile: ModelProfile::Fhs,
            conversion_profile: Default::default(),
            product_data: Default::default(),
            version_metadata: VersionMetadata {
                hem_core_version: "1.0.0a7".into(),
                wrapper_version: Some("1.0.0a7".into()),
            },
        })
    };
    for bad in ["abc", "NaN", "-inf"] {
        let output = convert(bad, "90").unwrap();
        let path = "/Zone/Living/BuildingElement/Wall/u_value";
        assert_eq!(output.model.pointer(path), Some(&serde_json::json!(bad)));
        assert!(
            output.validation.errors.iter().any(|e| e.path == path),
            "{bad}: {:?}",
            output.validation.errors
        );
        let error = convert("0.2", bad).unwrap_err().to_string();
        assert!(
            error.contains(&format!("[E055] 'Wall' has '{bad}' as its pitch")),
            "{bad}: {error}"
        );
    }
}

#[test]
fn derived_numbers_that_overflow_fail_with_e055_instead_of_panicking() {
    let dir = env!("CARGO_MANIFEST_DIR");
    let read = |path: &str| std::fs::read_to_string(format!("{dir}/../../data/{path}")).unwrap();
    let convert = |csv: String, fhs: bool| {
        let (schema, profile, wrapper) = if fhs {
            ("input_fhs", ModelProfile::Fhs, Some("1.0.0a7".into()))
        } else {
            ("core-input", ModelProfile::Core, None)
        };
        transform_geometry_csv(TransformRequest {
            csv,
            schema_json: read(&format!("schemas/{schema}.schema.json")),
            defaults_json: read("defaults/defaults_template.json"),
            profile,
            conversion_profile: Default::default(),
            product_data: Default::default(),
            version_metadata: VersionMetadata {
                hem_core_version: "1.0.0a7".into(),
                wrapper_version: wrapper,
            },
        })
    };
    let zone = "Zone\nName,Type,volume,floor_area,height,simplified thermal bridging\nLiving,Zone,100,40,2.5,FALSE\n";
    let walls = "Exposed Elements\nName,Zone,Type,area,pitch,orientation360,u_value,height,width,base_height,coords\n";
    let wall = |name: &str, zone: &str, area: &str, rest: &str| {
        format!("{name},{zone},BuildingElementOpaque,{area},90,180,0.2,{rest}\n")
    };
    let cases = [
        (false, "volume of zone 'Living'", "Zone\nName,Type,volume,floor_area,height\nLiving,Zone,,1e200,1e200\n".to_string()),
        (false, "area of 'Wall'", format!("{zone}{walls}{}", wall("Wall", "Living", "", "1e200,1e200,0,"))),
        (false, "thermal bridging of zone Living", format!("{}{walls}{}{}", zone.replace("FALSE", "TRUE"), wall("A", "Living", "1e308", "2.5,4,0,"), wall("B", "Living", "1e308", "2.5,4,0,"))),
        (false, "envelope area", format!("{zone}{walls}{}{}", wall("A", "Living", "1e308", "2.5,4,0,"), wall("B", "Living", "1e308", "2.5,4,0,"))),
        (false, "emitter length", format!("{zone}Systems\nName,Zone,Type,subcategory,extra_json\nC,Living,System,SpaceHeatSystem,\"{{\"\"SpaceHeatSystem\"\":{{\"\"C\"\":{{\"\"type\"\":\"\"WetDistribution\"\"}}}}}}\"\n\nWet Emitters\nName,Zone,Type,subcategory,unit_number,extra_json,space_heat_system\nR,Living,WetEmitter,radiator,10,\"{{\"\"length\"\":1e308,\"\"c_per_m\"\":0.04,\"\"product_id\"\":650047}}\",C\n")),
        (false, "window's mid height", format!("Metadata\nVentilation_ventilation_zone_base_height,2.4\n\n{zone}Window Elements\nName,Zone,Type,area,pitch,width,height,orientation360,base_height,mid_height\nwin,Living,BuildingElementTransparent,1.2,90,1,1.2,90,3.2,1e307\n")),
        (false, "PV height from its drawn corners", format!("{zone}On-Site Generation\nName,Type,generation_type,pitch,orientation360,base_height,peak_power,width,height,coords\nPV,OnSiteGeneration,PhotovoltaicSystem,30,180,1,3.5,0,0,\"0,0,0|1e-300,0,0|1e5,1e5,0|0,1e5,0\"\n")),
        (true, "volume (sum of zones)", "Zone\nName,Type,volume,floor_area\nA,Zone,1e308,40\nB,Zone,1e308,40\n".to_string()),
        (true, "thermal bridging (sum of zones)", {
            let zones: String = (0..6).map(|i| format!("Z{i},Zone,100,40,2.5,TRUE\n")).collect();
            let elements: String = (0..6).map(|i| wall(&format!("W{i}"), &format!("Z{i}"), "1.7e308", "2.5,4,0,")).collect();
            format!("Zone\nName,Type,volume,floor_area,height,simplified thermal bridging\n{zones}{walls}{elements}")
        }),
    ];
    for (fhs, field, csv) in cases {
        let error = convert(csv, fhs).unwrap_err().to_string();
        assert!(
            error.contains(&format!("[E055] Vulcan could not work out the {field}")),
            "{field}: {error}"
        );
    }
}

#[test]
fn window_without_authored_parts_never_takes_template_airflow_height() {
    use vulcan_model_transform::ConversionProfile::*;
    let csv = r#"Metadata
VulcanCsvVersion,3

Zone
Name,Type,volume,floor_area
Living,Zone,100,40

Window Elements
Name,Zone,Type,area,pitch,width,height,base_height,free_area_height,mid_height,max_window_open_area,coords,extra_json
Upper,Living,BuildingElementTransparent,1.2,90,1,1.2,3.6,1.2,4.2,0.5,"0,0,1|1,0,1","{""u_value"":1.2,""g_value"":0.6}"
Unset,Living,BuildingElementTransparent,1.2,90,1,1.2,3.6,1.2,,0.5,"2,0,1|3,0,1","{""u_value"":1.2,""g_value"":0.6}"
"#;
    // The shipped template's window ventilates at 1.5 m.
    const FHS_SCHEMA: &str = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../data/schemas/input_fhs.schema.json"
    ));
    const DEFAULTS_TEMPLATE: &str = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../data/defaults/defaults_template.json"
    ));
    // The shipped schema is a7's; target_mappings tests the physical-opening contracts.
    for (conversion_profile, version) in [
        (CurrentRustFhs, "1.0.0a7"),
        (DividedOpeningHalfPartitionV1, "1.0.0a7"),
    ] {
        let output = transform_geometry_csv(TransformRequest {
            csv: csv.into(),
            schema_json: FHS_SCHEMA.into(),
            defaults_json: DEFAULTS_TEMPLATE.into(),
            profile: ModelProfile::Fhs,
            conversion_profile,
            product_data: Default::default(),
            version_metadata: VersionMetadata {
                hem_core_version: version.into(),
                wrapper_version: Some(version.into()),
            },
        })
        .unwrap();
        let elements = &output.model["Zone"]["Living"]["BuildingElement"];
        // Unset's blank mid height is its own window's middle, 3.6 + 1.2 / 2, as the editor shows it.
        for name in ["Upper", "Unset"] {
            let window = &elements[name];
            assert_eq!(
                window["window_part_list"],
                serde_json::json!([{"mid_height_air_flow_path": 4.2}]),
                "{conversion_profile:?} {name}: {window}"
            );
            assert_eq!(
                window["mid_height"], 4.2,
                "{conversion_profile:?} {name}: {window}"
            );
        }
    }
}

#[test]
fn version_metadata_rejects_the_retired_fhs_wrapper_version_key() {
    let json = r#"{"hem_core_version":"1","fhs_wrapper_version":"1"}"#;
    assert!(serde_json::from_str::<VersionMetadata>(json).is_err());
}

/// A value the user entered on an element that the target's schema has no place for is named,
/// with the element and the reason, beside the editor's other target warnings.
#[test]
fn authored_element_field_the_target_drops_is_a_target_warning() {
    let csv = "Zone\nName,Type,volume,floor_area\nLiving,Zone,100,40\n\n\
        Exposed Elements\nName,Zone,Type,area,pitch,orientation360,u_value,height,width,base_height,extra_json\n\
        W1,Living,BuildingElementOpaque,10,90,0,0.3,2.5,4,0,\"{\"\"areal_heat_capacity\"\":\"\"Medium\"\",\"\"mass_distribution_class\"\":\"\"IE: Mass divided over internal and external side\"\",\"\"solar_absorption_coeff\"\":0.7}\"\n\
        W2,Living,BuildingElementOpaque,10,90,180,0.3,2.5,4,0,\"{\"\"areal_heat_capacity\"\":\"\"Medium\"\",\"\"mass_distribution_class\"\":\"\"IE: Mass divided over internal and external side\"\",\"\"solar_absorption_coeff\"\":0.7,\"\"colour\"\":\"\"Dark\"\"}\"\n\n\
        Ground Elements\nName,Zone,Type,area,perimeter,floor_type,extra_json\n\
        F1,Living,BuildingElementGround,40,26,Slab_no_edge_insulation,\"{\"\"u_value\"\":0.13,\"\"thermal_resistance_floor_construction\"\":6.12,\"\"psi_wall_floor_junc\"\":0.16,\"\"areal_heat_capacity\"\":\"\"Medium\"\",\"\"mass_distribution_class\"\":\"\"D: Mass equally distributed\"\",\"\"thermal_resist_insul\"\":1.5}\"\n\
        F2,Living,BuildingElementGround,40,26,,\"{\"\"u_value\"\":0.13,\"\"thermal_resistance_floor_construction\"\":6.12,\"\"psi_wall_floor_junc\"\":0.16,\"\"areal_heat_capacity\"\":\"\"Medium\"\",\"\"mass_distribution_class\"\":\"\"D: Mass equally distributed\"\",\"\"thermal_resist_insul\"\":1.5}\"\n\
        F3,Living,BuildingElementGround,40,26,Slab_no_edge_insulation,\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"bay\"\",\"\"bundle_id\"\":\"\"b\"\",\"\"role\"\":\"\"floor\"\"},\"\"geometry_face\"\":\"\"x\"\",\"\"floor_id\"\":\"\"f0\"\",\"\"thermal_bridge_source\"\":\"\"auto\"\",\"\"dormer_bundle\"\":\"\"d\"\",\"\"foo_typo\"\":1}\"\n";
    let output = transform_geometry_csv(TransformRequest {
        conversion_profile: Default::default(),
        product_data: Default::default(),
        csv: csv.into(),
        schema_json: include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../data/schemas/input_fhs.schema.json"
        ))
        .into(),
        defaults_json: include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../data/defaults/defaults_template.json"
        ))
        .into(),
        profile: ModelProfile::Fhs,
        version_metadata: VersionMetadata {
            hem_core_version: "core".into(),
            wrapper_version: Some("fhs".into()),
        },
    })
    .expect("transform");
    let notice = |path: &str| {
        output
            .schema_omissions
            .iter()
            .find(|n| n.path == path)
            .unwrap_or_else(|| panic!("no notice at {path}: {:?}", output.schema_omissions))
    };
    let coeff = notice("/Zone/Living/BuildingElement/W1/solar_absorption_coeff");
    assert_eq!(coeff.code, "W_TARGET_INPUT");
    assert_eq!(
        coeff.message,
        "Element 'W1': this HEM version takes the colour, not the solar absorption coefficient, so the run leaves the coefficient out. Set the colour."
    );
    assert_eq!(
        notice("/Zone/Living/BuildingElement/W2/solar_absorption_coeff").message,
        "Element 'W2': this HEM version takes the colour, not the solar absorption coefficient, so the run leaves the coefficient out and uses the colour, Dark."
    );
    let insulation = notice("/Zone/Living/BuildingElement/F1/thermal_resist_insul");
    // The code that puts the value in the floor's kept-values line, where the assessor can clear it.
    assert_eq!(insulation.code, "W_TARGET_UNUSED_INPUT");
    assert_eq!(
        insulation.message,
        "Element 'F1': Void base insulation thermal resistance is not used by the floor type Ground floor, no edge insulation, so the run leaves it out. Remove the value, or change the floor type."
    );
    // No floor type: the schema's required-field error says so, and nothing is dropped.
    assert!(!output
        .schema_omissions
        .iter()
        .any(|n| n.path.contains("/F2/")));
    assert!(output.validation.errors.iter().any(|e| {
        e.path == "/Zone/Living/BuildingElement/F2" && e.message.contains("floor_type")
    }));
    // Editor-only keys and keys no floor type takes stay plain omissions.
    let named: Vec<_> = output
        .schema_omissions
        .iter()
        .filter(|n| n.code.starts_with("W_") && n.path.contains("/F3/"))
        .collect();
    assert!(named.is_empty(), "{named:?}");
}

/// The zone's floor area comes from the CSV (the editor derives it from the drawn floors). A zone
/// without one (0 or no `floor_area`) is one named error: the converter does not take a roof or a
/// ceiling as its floor. A negative area keeps the schema's own error.
#[test]
fn a_zone_without_floor_area_is_one_named_error_not_its_roof_area() {
    let dir = env!("CARGO_MANIFEST_DIR");
    let read = |path: &str| std::fs::read_to_string(format!("{dir}/{path}")).unwrap();
    let zone_errors = |zone_columns: &str, zone_values: &str| {
        let csv = format!("Zone\nName,Type,volume{zone_columns}\nLiving,Zone,100{zone_values}\n\nExposed Elements\nName,Zone,Type,area,pitch,orientation360,base_height,coords\nRoof,Living,BuildingElementOpaque,40,0,0,2.5,\"0,0,1|8,0,1|8,5,1|0,5,1\"\n");
        let output = transform_geometry_csv(TransformRequest {
            conversion_profile: Default::default(),
            product_data: Default::default(),
            csv,
            schema_json: read("../../data/schemas/core-input.schema.json"),
            defaults_json: read("../../data/defaults/defaults_template.json"),
            profile: ModelProfile::Core,
            version_metadata: VersionMetadata {
                hem_core_version: "1.0.0a7".into(),
                wrapper_version: None,
            },
        })
        .expect("transform");
        output
            .validation
            .errors
            .into_iter()
            .filter(|e| e.path.starts_with("/Zone/Living") && !e.path.contains("BuildingElement"))
            .map(|e| (e.code, e.path))
            .collect::<Vec<_>>()
    };
    let named = vec![(
        "E_ZONE_FLOOR_AREA".to_string(),
        "/Zone/Living/area".to_string(),
    )];
    assert_eq!(zone_errors(",floor_area", ",0"), named);
    assert_eq!(zone_errors("", ""), named);
    let negative = zone_errors(",floor_area", ",-5");
    assert!(
        negative.iter().all(|(code, _)| code != "E_ZONE_FLOOR_AREA") && !negative.is_empty(),
        "{negative:?}"
    );
}

/// A ground floor with no floor type is asked for its floor type, never for what a floor type
/// brings: the basement rule's `if` (the floor type is either basement) holds on a floor that
/// states no type, so its depth and wall resistance would be asked for too.
#[test]
fn a_floor_without_a_type_is_asked_for_the_type_not_a_basement_s_inputs() {
    let csv = "Zone\nName,Type,volume,floor_area\nLiving,Zone,100,40\n\n\
        Ground Elements\nName,Zone,Type,area,perimeter,floor_type,extra_json\n\
        F1,Living,BuildingElementGround,40,26,,\n";
    let output = transform_geometry_csv(TransformRequest {
        conversion_profile: Default::default(),
        product_data: Default::default(),
        csv: csv.into(),
        schema_json: include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../data/schemas/input_fhs.schema.json"
        ))
        .into(),
        defaults_json: include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../data/defaults/defaults_template.json"
        ))
        .into(),
        profile: ModelProfile::Fhs,
        version_metadata: VersionMetadata {
            hem_core_version: "core".into(),
            wrapper_version: Some("fhs".into()),
        },
    })
    .expect("transform");
    let on_floor: Vec<_> = output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.starts_with("/Zone/Living/BuildingElement/F1"))
        .map(|e| e.message.as_str())
        .collect();
    assert!(
        on_floor.iter().any(|m| m.contains("\"floor_type\"")),
        "{on_floor:#?}"
    );
    for basement in ["depth_basement_floor", "thermal_resist_walls_base"] {
        assert!(
            !on_floor.iter().any(|m| m.contains(basement)),
            "{on_floor:#?}"
        );
    }
}

/// A suspended timber floor over bare ground: its layers end at the ventilated void. The FHS schema takes 0 for the
/// insulation on the ground; the Core and HEM:EPC schemas take only more than 0.
#[test]
fn a_suspended_floor_over_bare_ground_runs_on_every_target() {
    let layers = r#"{""floor_type"":""Suspended_floor"",""thickness_walls"":0.3,""thermal_transm_walls"":0.3,""area_per_perimeter_vent"":0.0015,""shield_fact_location"":""Average"",""thermal_resist_insul"":2,""vulcan_assembly_v1"":{""schemaVersion"":1,""assemblySnapshot"":{""layers"":[{""kind"":""solid"",""materialId"":""m"",""thickness_m"":0.02,""lambda_W_mK"":0.13},{""kind"":""cavity"",""ventilation"":""well_ventilated"",""gap_thickness_m"":0.18,""surface_emissivity"":""high""}]}}}"#;
    let read = |path: &str| {
        std::fs::read_to_string(format!("{}/../../data/{path}", env!("CARGO_MANIFEST_DIR")))
            .unwrap()
    };
    let database = format!(
        "{}/../../data/hem_database/1.0.0a10",
        env!("CARGO_MANIFEST_DIR")
    );
    let products: std::collections::BTreeMap<String, String> = std::fs::read_dir(database)
        .unwrap()
        .map(|entry| {
            let entry = entry.unwrap();
            let name = entry.file_name().to_string_lossy().into_owned();
            (name, std::fs::read_to_string(entry.path()).unwrap())
        })
        .collect();
    for (profile, conversion_profile, schema, expected) in [
        (
            ModelProfile::Fhs,
            ConversionProfile::PythonFhsA9,
            "input_fhs",
            0.0,
        ),
        (
            ModelProfile::Core,
            ConversionProfile::default(),
            "core-input",
            1e-12,
        ),
        (
            ModelProfile::Epc,
            ConversionProfile::EpcFullInputV1,
            "hem_epc_orchestrator_input",
            1e-12,
        ),
    ] {
        let output = transform_geometry_csv(TransformRequest {
            conversion_profile,
            product_data: if profile == ModelProfile::Epc { products.clone() } else { Default::default() },
            csv: format!("Zone\nName,Type,volume,floor_area\nLiving,Zone,100,40\n\nGround Elements\nName,Zone,Type,area,total_area,perimeter,floor_type,extra_json\nF1,Living,BuildingElementGround,40,40,26,Suspended_floor,\"{layers}\"\n"),
            schema_json: read(&format!("schemas/{schema}.schema.json")),
            defaults_json: read("defaults/defaults_template.json"),
            profile,
            version_metadata: VersionMetadata {
                hem_core_version: "1.0.0a9".into(),
                wrapper_version: (profile != ModelProfile::Core).then(|| "1.0.0a9".into()),
            },
        })
        .expect("transform");
        let floor = &output.model["Zone"]["Living"]["BuildingElement"]["F1"];
        assert_eq!(
            floor["thermal_resist_insul"].as_f64(),
            Some(expected),
            "{schema}: {floor}"
        );
        assert_eq!(
            floor["thermal_resistance_floor_construction"], 0.15,
            "{schema}"
        );
        assert_eq!(floor["height_upper_surface"], 0.18, "{schema}");
        let errors: Vec<_> = output
            .validation
            .errors
            .iter()
            .filter(|e| e.path.ends_with("/thermal_resist_insul"))
            .collect();
        assert!(errors.is_empty(), "{schema}: {errors:?}");
    }
}

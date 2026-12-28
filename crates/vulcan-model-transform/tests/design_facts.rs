// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The defaults template's design facts are the HEM demo dwelling's, never this dwelling's: a
//! model that does not state one is refused with a named fix, or takes the drawing's value.

use serde_json::Value;
use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformOutput, TransformRequest,
    ValidationError, VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
}

fn fhs(csv: &str) -> (Value, Vec<ValidationError>) {
    let output = fhs_on(ConversionProfile::PythonFhsA9, "1.0.0a9", csv);
    (output.model, output.validation.errors)
}

fn fhs_on(conversion_profile: ConversionProfile, version: &str, csv: &str) -> TransformOutput {
    transform_geometry_csv(TransformRequest {
        csv: csv.into(),
        schema_json: read("../../data/schemas/input_fhs.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template.json"),
        profile: ModelProfile::Fhs,
        conversion_profile,
        product_data: Default::default(),
        version_metadata: VersionMetadata {
            hem_core_version: version.into(),
            wrapper_version: Some(version.into()),
        },
    })
    .expect("transform")
}

/// The two-storey house (2.65 m storeys) without the Metadata rows named.
fn house_without(rows: &[&str]) -> String {
    read("tests/fixtures/building_parts/A_two_rooms_fhs.csv")
        .lines()
        .filter(|line| !rows.iter().any(|row| line.starts_with(&format!("{row},"))))
        .map(|line| format!("{line}\n"))
        .collect()
}

#[test]
fn an_unstated_room_count_or_air_test_result_is_named_not_taken_from_the_template() {
    let rows = [
        "NumberOfBedrooms",
        "NumberOfWetRooms",
        "AirPermeability_test_result",
    ];
    let (_, errors) = fhs(&house_without(&rows));
    for row in rows {
        let at: Vec<_> = errors
            .iter()
            .filter(|e| e.path == format!("/Metadata/{row}"))
            .collect();
        assert_eq!(at.len(), 1, "one error for {row}: {errors:#?}");
        assert_eq!(at[0].code, "E_REQUIRED_INPUT");
    }
    // Named once: the schema's own required errors for these inputs are left out.
    assert!(
        !errors
            .iter()
            .any(|e| e.keyword.as_deref() == Some("required")
                && (e.message.contains("NumberOfBedrooms")
                    || e.message.contains("NumberOfWetRooms")
                    || e.message.contains("test_result"))),
        "{errors:#?}"
    );
}

/// HEM:FHS takes no default terrain class: the assessor chooses the site's terrain (owner, 17 Dec).
#[test]
fn an_unstated_terrain_class_is_named_not_taken_as_suburban() {
    let (_, errors) = fhs(&house_without(&["Ventilation_terrain_class"]));
    let at: Vec<_> = errors
        .iter()
        .filter(|e| e.path == "/Metadata/Ventilation_terrain_class")
        .collect();
    assert_eq!(at.len(), 1, "{errors:#?}");
    assert_eq!(at[0].code, "E_REQUIRED_INPUT");
    assert_eq!(
        at[0].message,
        "'Terrain class' is not stated. Choose 'Terrain class' in Global Settings."
    );
    assert!(
        !errors
            .iter()
            .any(|e| e.path.starts_with("/InfiltrationVentilation")),
        "{errors:#?}"
    );
}

#[test]
fn an_unstated_ventilation_zone_height_is_the_drawn_height_not_the_template() {
    let (model, errors) = fhs(&house_without(&["AirPermeability_ventilation_zone_height"]));
    assert!(
        !errors.iter().any(|e| e.path.contains("Leaks")),
        "{errors:#?}"
    );
    // Two storeys of walls, 2.65 m each; the template says 6.
    assert_eq!(
        model.pointer("/InfiltrationVentilation/Leaks/ventilation_zone_height"),
        Some(&serde_json::json!(5.3))
    );
}

#[test]
fn a_stated_ventilation_zone_height_wins() {
    let (model, _) = fhs(&house_without(&[]));
    assert_eq!(
        model.pointer("/InfiltrationVentilation/Leaks/ventilation_zone_height"),
        Some(&serde_json::json!(5.6))
    );
}

#[test]
fn a_wall_with_a_blank_pitch_gives_the_height_and_no_wall_names_the_row() {
    // A two-point wall with a blank pitch is vertical (contract 0.3.2).
    let blank_pitch: String = house_without(&["AirPermeability_ventilation_zone_height"])
        .lines()
        .map(|line| {
            if line.contains(",BuildingElementOpaque,") && line.contains(",90,") {
                format!("{}\n", line.replacen(",90,", ",,", 1))
            } else {
                format!("{line}\n")
            }
        })
        .collect();
    let (model, _) = fhs(&blank_pitch);
    assert_eq!(
        model.pointer("/InfiltrationVentilation/Leaks/ventilation_zone_height"),
        Some(&serde_json::json!(5.3))
    );

    let no_walls = "Metadata\nNumberOfBedrooms,2\nNumberOfWetRooms,1\nAirPermeability_test_result,4\n\nZone\nName,Type,volume,floor_area\nZone 1,Zone,100,40\n";
    let (_, errors) = fhs(no_walls);
    let at: Vec<_> = errors
        .iter()
        .filter(|e| e.path == "/Metadata/AirPermeability_ventilation_zone_height")
        .collect();
    assert_eq!(at.len(), 1, "{errors:#?}");
    assert_eq!(at[0].code, "E_REQUIRED_INPUT");
}

/// FHS merges the zones into the first. A zone with no volume or rest of dwelling area is named on
/// its own row, once: the merged zone states neither total, and its schema errors are left out.
#[test]
fn a_merged_zone_with_no_volume_or_rest_of_dwelling_area_is_named_on_its_row() {
    let csv = house_without(&[]).replacen(
        "Zone 1,Zone,286.2,108,2.65,FALSE,32.4,75.6\n",
        "Zone 1,Zone,286.2,108,2.65,FALSE,32.4,75.6\nZone 2,Zone,,10,,FALSE,,\n",
        1,
    );
    let (model, errors) = fhs(&csv);
    let named: Vec<_> = errors
        .iter()
        // The fixture's own zone faults (window air flow paths, thermal bridges) are not these.
        .filter(|e| {
            e.path.starts_with("/Zone/")
                && ["volume", "restofdwelling_area"]
                    .iter()
                    .any(|key| e.path.ends_with(&format!("/{key}")) || e.message.contains(key))
        })
        .map(|e| (e.code.as_str(), e.path.as_str(), e.message.as_str()))
        .collect();
    assert_eq!(
        named,
        [
            (
                "E_MERGED_ZONE_INPUT",
                "/Zone/Zone 2/volume",
                "Zone 'Zone 2' has no volume. Enter its volume, or its floor area and height.",
            ),
            (
                "E_MERGED_ZONE_INPUT",
                "/Zone/Zone 2/restofdwelling_area",
                "Zone 'Zone 2' has no rest of dwelling area. Enter the rest of dwelling area.",
            ),
        ],
        "{errors:#?}"
    );
    let zone = &model["Zone"]["Zone 1"];
    assert!(zone.get("volume").is_none(), "{zone:#}");
    assert!(zone.get("restofdwelling_area").is_none(), "{zone:#}");
}

/// FHS merges the zones into one, which states its thermal bridging as one number or as its
/// bridges. Vulcan does not add a bridge that nobody drew, and a point bridge is 0 in the notional
/// dwelling (`edit_thermal_bridging`), so a number and drawn bridges are named once, in any order.
/// A zone with no bridges loses nothing: the number stands.
#[test]
fn merged_zones_that_state_their_thermal_bridging_in_two_ways_are_named_once() {
    // One letter for each zone: s simplified, b with a bridge, n with none. All fabric is in Zone 1.
    let csv = |zones: &str| {
        let kinds: Vec<(usize, char)> =
            zones.chars().enumerate().map(|(i, k)| (i + 1, k)).collect();
        let zones: String = kinds
            .iter()
            .map(|(i, kind)| format!("Zone {i},Zone,95.4,36,2.65,{},10.8,25.2\n", *kind == 's'))
            .collect();
        let bridges: String = kinds
            .iter()
            .filter(|(_, kind)| *kind != 'n')
            .map(|(i, _)| format!("TB {i},Zone {i},ThermalBridgeLinear,2,0.5,\"{{\"\"junction_type\"\":\"\"E5\"\"}}\"\n"))
            .collect();
        let csv =
            house_without(&[]).replacen("Zone 1,Zone,286.2,108,2.65,FALSE,32.4,75.6\n", &zones, 1);
        format!("{csv}\nThermal Bridging Elements\nName,Zone,Type,length,linear_thermal_transmittance,extra_json\n{bridges}")
    };
    let bridged = |zones: &str| {
        let (model, errors) = fhs(&csv(zones));
        let named: Vec<_> = errors
            .iter()
            .filter(|e| e.path.contains("ThermalBridging") || e.message.contains("ThermalBridging"))
            .map(|e| (e.code.clone(), e.path.clone(), e.message.clone()))
            .collect();
        (model["Zone"]["Zone 1"]["ThermalBridging"].clone(), named)
    };
    for (zones, one, other) in [
        ("sb", "Zone 1", "Zone 2"),
        ("bs", "Zone 2", "Zone 1"),
        ("sbb", "Zone 1", "Zone 2"),
        ("bss", "Zone 2", "Zone 1"),
        ("snb", "Zone 1", "Zone 3"),
    ] {
        let (bridging, named) = bridged(zones);
        assert_eq!(bridging, Value::Null, "{zones}");
        assert_eq!(
            named,
            [(
                "E_MERGED_ZONE_INPUT".to_string(),
                format!("/Zone/{one}/ThermalBridging"),
                format!("Zone '{one}' uses simplified thermal bridging and zone '{other}' has thermal bridges. HEM:FHS joins the zones into one. Set Simplified thermal bridging to No in each zone, and add the thermal bridges of each zone."),
            )],
            "{zones}"
        );
    }
    // Zones that state it one way add up.
    let (bridging, named) = bridged("bbb");
    assert_eq!(bridging.as_object().map(|b| b.len()), Some(3));
    assert!(named.is_empty(), "{named:?}");
    let total = bridged("ss").0;
    assert!(total.as_f64().is_some_and(|total| total > 0.0), "{total}");
    assert_eq!(bridged("sn").0, total);
    assert!(bridged("ns").0.is_number());

    // A zone with outside fabric and no bridges is named, not silent: another zone may hold its
    // bridges, so the run goes on. The fix is one that its version of HEM:FHS takes.
    let a7 = (ConversionProfile::CurrentRustFhs, "1.0.0a7");
    let a9 = (ConversionProfile::PythonFhsA9, "1.0.0a9");
    let yes = ", so the calculation adds no heat loss at its junctions. Set Simplified thermal bridging on this zone to Yes.";
    let add = ". Check that each of its junctions has a thermal bridge in one of the zones.";
    for ((profile, version), zones, fix) in [
        (a7, "ns", Some(yes)),
        (a9, "ns", Some(add)),
        (a7, "nb", Some(add)),
        (a7, "sn", None),
        (a7, "bn", None),
        // The one zone's own error names these.
        (a7, "nn", None),
    ] {
        let notices: Vec<_> = fhs_on(profile, version, &csv(zones))
            .schema_omissions
            .into_iter()
            .filter(|n| n.path.ends_with("/ThermalBridging"))
            .map(|n| (n.code, n.path, n.message))
            .collect();
        let expected: Vec<_> = fix
            .map(|fix| {
                (
                    "W_TARGET_INPUT".to_string(),
                    "/Zone/Zone 1/ThermalBridging".to_string(),
                    format!("Zone 'Zone 1' has no thermal bridges{fix}"),
                )
            })
            .into_iter()
            .collect();
        assert_eq!(notices, expected, "{version} {zones}");
    }
    // A wall to an unheated space loses heat too (`loses_heat_outside`): Zone 2 has no other fabric.
    let garage = "Garage wall,Zone 2,BuildingElementAdjacentUnconditionedSpace_Simple,4,90,2,2,2,,\"0.000,0.000,0.000|2.000,0.000,0.000\",\"{\"\"u_value\"\":0.18,\"\"thermal_resistance_unconditioned_space\"\":0.43}\"\n";
    let floor = "Internal floor,Zone 1,BuildingElementAdjacentConditionedSpace,";
    let with_garage = csv("bn").replacen(floor, &format!("{garage}{floor}"), 1);
    let output = fhs_on(a7.0, a7.1, &with_garage);
    let path = "/Zone/Zone 2/ThermalBridging";
    assert!(
        output.schema_omissions.iter().any(|n| n.path == path),
        "{:#?}",
        output.schema_omissions
    );
}

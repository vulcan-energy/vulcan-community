// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The defaults template's design facts are the HEM demo dwelling's, never this dwelling's: a
//! model that does not state one is refused with a named fix, or takes the drawing's value.

use serde_json::Value;
use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformRequest, ValidationError,
    VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
}

fn fhs(csv: &str) -> (Value, Vec<ValidationError>) {
    let output = transform_geometry_csv(TransformRequest {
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
    .expect("transform");
    (output.model, output.validation.errors)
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
        assert_eq!(at[0].code, "E_EPC_REQUIRED_INPUT");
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
    assert_eq!(at[0].code, "E_EPC_REQUIRED_INPUT");
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! A coords cell or number cell the converter cannot read stops the run with E055 on every route,
//! naming the element and field, rather than a value read as blank. An element row with no zone
//! stops it too, even when a pass before the merge takes the row out.

use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformError, TransformOutput,
    TransformRequest, VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
}

fn messages(result: Result<TransformOutput, TransformError>) -> Vec<String> {
    let errors = match result {
        Ok(output) => output.validation.errors,
        Err(TransformError::Build(error)) => error.validation_errors,
        Err(error) => return vec![error.to_string()],
    };
    errors
        .iter()
        .map(|e| format!("[{}] {} {}", e.code, e.path, e.message))
        .collect()
}

fn fhs_errors(fixture: &str, from: &str, to: &str) -> Vec<String> {
    let csv = read(&format!("tests/fixtures/building_parts/{fixture}"));
    assert!(csv.contains(from), "{fixture} has {from}");
    messages(transform_geometry_csv(TransformRequest {
        csv: csv.replacen(from, to, 1),
        schema_json: read("../../data/schemas/input_fhs.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template.json"),
        profile: ModelProfile::Fhs,
        conversion_profile: ConversionProfile::PythonFhsA9,
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a9".into(),
            wrapper_version: Some("1.0.0a9".into()),
        },
        product_data: Default::default(),
    }))
}

fn epc_errors(fixture: &str, from: &str, to: &str) -> Vec<String> {
    let csv = read(&format!("../../apps/cli/src/__tests__/fixtures/{fixture}"));
    assert!(csv.contains(from), "{fixture} has {from}");
    let product_data = std::fs::read_dir(format!("{DIR}/../../data/hem_database/1.0.0a10"))
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            (name, std::fs::read_to_string(&path).unwrap())
        })
        .collect();
    messages(transform_geometry_csv(TransformRequest {
        conversion_profile: ConversionProfile::EpcFullInputV1,
        product_data,
        csv: csv.replacen(from, to, 1),
        schema_json: read("../../data/schemas/hem_epc_orchestrator_input.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template_epc.json"),
        profile: ModelProfile::Epc,
        version_metadata: VersionMetadata {
            hem_core_version: "2.0.0a4".into(),
            wrapper_version: Some("0.13.2".into()),
        },
    }))
}

#[test]
fn an_unreadable_window_point_stops_an_existing_building() {
    for bad in ["0.820,a,0.000", "0.820,,0.000", "0.820,2.460"] {
        let errors = epc_errors(
            "epc_existing_building.csv",
            "\"0.820,2.460,0.000|-2.200,2.460,0.000\"",
            &format!("\"{bad}|-2.200,2.460,0.000\""),
        );
        assert!(
            errors
                .iter()
                .any(|e| e.contains("E055") && e.contains("'Window'") && e.contains(bad)),
            "{bad}: {errors:#?}"
        );
    }
}

/// An existing building read these cells as blank: the width, area and base height of a wall, a
/// window's free area height and open area, and a floor's perimeter converted with no message.
#[test]
fn an_unreadable_number_stops_an_existing_building() {
    // The field as the editor names it in running text.
    let words = |field: &str| match field {
        "max_window_open_area" => "open area".to_string(),
        "perimeter" => "exposed perimeter".to_string(),
        other => other.replace('_', " "),
    };
    let wall = "Wall (S),Zone 1,BuildingElementOpaque,22.97,,11.08,2.4,180,0,";
    let window =
        "Window,Zone 1,BuildingElementTransparent,3.62,,3.02,1.2,0,0.2,Wall (N),0.1,1,0.8,1.2,";
    let floor = "Floor,Zone 1,BuildingElementGround,78.89,0,0,36.4,";
    for (row, field, from, to) in [
        (wall, "width", ",11.08,", ",abc,"),
        (wall, "area", ",22.97,", ",abc,"),
        (wall, "base_height", ",180,0,", ",180,abc,"),
        (wall, "height", ",2.4,", ",abc,"),
        (window, "free_area_height", ",0.1,1,0.8,", ",0.1,abc,0.8,"),
        (window, "max_window_open_area", ",0.8,1.2,", ",0.8,abc,"),
        (floor, "perimeter", ",36.4,", ",abc,"),
    ] {
        let name = &row[..row.find(',').unwrap()];
        let errors = epc_errors("epc_existing_building.csv", row, &row.replacen(from, to, 1));
        let path = format!("/Zone/Zone 1/BuildingElement/{name}/{field}");
        assert!(
            errors.iter().any(|e| e.starts_with(&format!(
                "[E055] {path} '{name}' has 'abc' as its {}, which is not a number.",
                words(field)
            ))),
            "{field}: {errors:#?}"
        );
    }
}

/// A wall wholly on the line where two floors meet is taken out before the merge, so the merge's
/// checks never saw its cells: a blank zone or an unreadable number converted with no message.
#[test]
fn a_wall_taken_out_between_two_floors_still_has_its_cells_read() {
    let row = "G ext 0,Zone 1,BuildingElementOpaque,10.60,90,4.00,2.65,0,0,";
    let errors = fhs_errors("A_two_rooms_fhs.csv", row, &row.replacen("4.00", "abc", 1));
    assert!(
        errors
            .iter()
            .any(|e| e.contains("E055") && e.contains("'G ext 0' has 'abc' as its width")),
        "{errors:#?}"
    );
    // The codec reads TRUE as a boolean, not text.
    let errors = fhs_errors("A_two_rooms_fhs.csv", row, &row.replacen("4.00", "TRUE", 1));
    assert!(
        errors.iter().any(|e| e.starts_with(
            "[E055] /Zone/Zone 1/BuildingElement/G ext 0/width 'G ext 0' has 'TRUE' as its width"
        )),
        "{errors:#?}"
    );
    let errors = fhs_errors("A_two_rooms_fhs.csv", row, &row.replacen("Zone 1", "", 1));
    assert!(
        errors
            .iter()
            .any(|e| e.contains("E009") && e.contains("'G ext 0' in Exposed Elements has no zone")),
        "{errors:#?}"
    );
}

/// Shading rows are read before the merge too (an existing building's distant shading reads a
/// Context Shading row's angles, height and distance). A Window Shading row's path names its zone,
/// so the editor finds the row; a Context Shading row has no zone. A header from before the
/// current names (start angle) is read the same way.
#[test]
fn an_unreadable_shading_number_names_its_row() {
    let last = "Water Pipework,,,,,,,,";
    for (section, expected) in [
        (
            "Window Shading\nName,Zone,Type,linked_window,depth,height,distance,transparency,base_height,coords,extra_json\nFin,Zone 1,sidefinleft,W ext,abc,,0.1,,,,\n",
            "[E055] /Zone/Zone 1/BuildingElement/Fin/depth 'Fin' has 'abc' as its depth",
        ),
        (
            "Context Shading\nName,Type,shading_type,start_angle,end_angle,distance,parts,height,parent_element,base_height,coords,extra_json\nTree,ContextShading,obstacle,10,80,abc,,6,,,,\n",
            "[E055] /Context Shading/Tree/distance 'Tree' has 'abc' as its distance",
        ),
        (
            "Context Shading\nName,Type,start angle,end angle,distance,height\nTree,obstacle,ten,80,12,6\n",
            "[E055] /Context Shading/Tree/start_angle 'Tree' has 'ten' as its start angle",
        ),
    ] {
        let errors = fhs_errors("A_two_rooms_fhs.csv", last, &format!("{section}\n{last}"));
        assert!(
            errors.iter().any(|e| e.starts_with(expected)),
            "{expected}: {errors:#?}"
        );
    }
}

/// A wall with no base height is named once, by the converter: the schema's own error for the
/// missing base only repeats it.
#[test]
fn a_wall_with_no_base_height_is_named_once() {
    let fhs_row = "F1 0,Zone 1,BuildingElementOpaque,21.20,90,8.00,2.65,0,2.65,";
    let fhs = fhs_errors(
        "A_two_rooms_fhs.csv",
        fhs_row,
        "F1 0,Zone 1,BuildingElementOpaque,21.20,90,8.00,2.65,0,,",
    );
    let epc_row = "Wall (S),Zone 1,BuildingElementOpaque,22.97,,11.08,2.4,180,0,";
    let epc = epc_errors(
        "epc_new_build.csv",
        epc_row,
        "Wall (S),Zone 1,BuildingElementOpaque,22.97,,11.08,2.4,180,,",
    );
    // HEM:EPC names it with its own check of every element field.
    let epc_message = "[E_REQUIRED_INPUT] /Zone/Zone 1/BuildingElement/Wall (S)/base_height Element 'Wall (S)' needs its base height, and HEM:EPC has no default. Enter its base height on the element.";
    let fhs_message = "[E_NO_BASE_HEIGHT] /Zone/Zone 1/BuildingElement/F1 0/base_height 'F1 0' has no base height. Enter its base height.";
    for (wall, errors, message) in [("F1 0", fhs, fhs_message), ("Wall (S)", epc, epc_message)] {
        let named: Vec<&String> = errors
            .iter()
            .filter(|e| {
                e.contains(&format!("/BuildingElement/{wall}")) && e.contains("base_height")
            })
            .collect();
        assert_eq!(named, [message], "{errors:#?}");
    }
}

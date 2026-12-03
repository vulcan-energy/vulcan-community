// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Drawn external shading on a HEM:EPC new build: the schema offers `shading_segments` in an
//! `anyOf`, and its array form takes 8 to 36 segments, as FHS does. The rows are the editor's
//! derivation of seven drawn shapes round the `epc_new_build` bungalow.

use serde_json::Value;
use vulcan_model_transform::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformOutput, TransformRequest,
    VersionMetadata,
};

const DIR: &str = env!("CARGO_MANIFEST_DIR");

fn read(path: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{path}")).unwrap()
}

const ROWS: &[(&str, &[&str])] = &[
    (
        "s1_south_tall_off0",
        &[
            r#"S,ContextShading,obstacle,153.43,206.57,8.14,,15,DefaultCentre,,"-6.800,-17.100,0.000|5.200,-17.100,0.000|5.200,-13.100,0.000|-6.800,-13.100,0.000","{}""#,
        ],
    ),
    (
        "s2_north_cross_off0",
        &[
            r#"N,ContextShading,obstacle,327.99,32.01,12.14,,8,DefaultCentre,,"-10.800,14.900,0.000|9.200,14.900,0.000|9.200,19.900,0.000|-10.800,19.900,0.000","{}""#,
            r#"Line,ContextShading,obstacle,198.43,233.13,6.98,,3,DefaultCentre,,"-12.800,-10.100,0.000|-4.800,-13.100,0.000","{}""#,
        ],
    ),
    (
        "s3_concave_off0",
        &[
            r#"L,ContextShading,obstacle,93.01,157.62,7.16,93:94:10.16;94:130:7.16;130:148:7.23;148:158:7.23,6,DefaultCentre,,"6.200,-18.100,0.000|18.200,-18.100,0.000|18.200,-2.100,0.000|12.200,-2.100,0.000|12.200,-12.100,0.000|6.200,-12.100,0.000","{}""#,
            r#"Star,ContextShading,obstacle,344.73,14.38,20.79,345:356:22.9;356:358:20.94;358:3:20.79;3:14:21.48,9,DefaultCentre,,"-0.001,36.860,0.000|0.952,31.335,0.000|6.493,32.188,0.000|2.185,28.600,0.000|5.694,24.228,0.000|0.433,26.165,0.000|-1.599,20.940,0.000|-2.552,26.465,0.000|-8.093,25.612,0.000|-3.785,29.200,0.000|-7.294,33.572,0.000|-2.033,31.635,0.000","{}""#,
        ],
    ),
    (
        "s4_C_wrap_off0",
        &[
            r#"C,ContextShading,obstacle,184.09,175.91,5.16,184:186:8.14;186:228:6.14;228:317:5.16;317:43:8.14;43:132:5.16;132:174:6.14;174:176:8.14,7,DefaultCentre,,"-1.800,-15.100,0.000|-15.800,-15.100,0.000|-15.800,14.900,0.000|14.200,14.900,0.000|14.200,-15.100,0.000|0.200,-15.100,0.000|0.200,-11.100,0.000|10.200,-11.100,0.000|10.200,10.900,0.000|-11.800,10.900,0.000|-11.800,-11.100,0.000|-1.800,-11.100,0.000","{}""#,
        ],
    ),
    (
        "s5_occlusion_off0",
        &[
            r#"Front,ContextShading,obstacle,156.04,203.96,5.14,,4,DefaultCentre,,"-4.800,-12.100,0.000|3.200,-12.100,0.000|3.200,-10.100,0.000|-4.800,-10.100,0.000","{}""#,
            r#"Back,ContextShading,obstacle,161.57,198.43,20.14,,20,DefaultCentre,,"-8.800,-27.100,0.000|7.200,-27.100,0.000|7.200,-25.100,0.000|-8.800,-25.100,0.000","{}""#,
        ],
    ),
    (
        "s6_far_huge_off0",
        &[
            r#"Far,ContextShading,obstacle,176.05,183.95,141.14,,30,DefaultCentre,,"-10.800,-156.100,0.000|9.200,-156.100,0.000|9.200,-146.100,0.000|-10.800,-146.100,0.000","{}""#,
            r#"Huge,ContextShading,obstacle,273.43,86.57,56.14,,2,DefaultCentre,,"-1000.800,58.900,0.000|999.200,58.900,0.000|999.200,998.900,0.000|-1000.800,998.900,0.000","{}""#,
        ],
    ),
    (
        "s7_near_overlap_off0",
        &[
            r#"Near,ContextShading,obstacle,154.85,205.15,0.4,,5,DefaultCentre,,"-2.800,-6.360,0.000|1.200,-6.360,0.000|1.200,-5.360,0.000|-2.800,-5.360,0.000","{}""#,
        ],
    ),
];

fn with_shading(rows: &[&str]) -> String {
    on_fixture("epc_new_build.csv", rows)
}

fn on_fixture(fixture: &str, rows: &[&str]) -> String {
    let base =
        read(&format!("../../apps/cli/src/__tests__/fixtures/{fixture}")).replace("\r\n", "\n");
    format!(
        "{}\n,,,,,,,,,,,,\nContext Shading,,,,,,,,,,,,\nName,Type,shading_type,start_angle,end_angle,distance,parts,height,parent_element,base_height,coords,extra_json\n{}\n",
        base.trim_end(),
        rows.join("\n")
    )
}

fn epc(csv: String) -> TransformOutput {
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
        csv,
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

fn fhs(csv: String) -> TransformOutput {
    transform_geometry_csv(TransformRequest {
        csv,
        schema_json: read("../../data/schemas/input_fhs.schema.json"),
        defaults_json: read("../../data/defaults/defaults_template.json"),
        profile: ModelProfile::Fhs,
        conversion_profile: ConversionProfile::PythonFhsA9,
        version_metadata: VersionMetadata {
            hem_core_version: "1.0.0a9".into(),
            wrapper_version: Some("1.0.0a9".into()),
        },
        product_data: Default::default(),
    })
    .expect("FHS transform")
}

fn segments(output: &TransformOutput) -> &Vec<Value> {
    output.model["ExternalConditions"]["shading_segments"]
        .as_array()
        .expect("shading_segments is a list")
}

#[test]
fn drawn_shading_on_an_epc_new_build_makes_the_segments_fhs_makes() {
    for (name, rows) in ROWS {
        let csv = with_shading(rows);
        let output = epc(csv.clone());
        let shading_errors: Vec<_> = output
            .validation
            .errors
            .iter()
            .filter(|e| {
                e.path.contains("shading")
                    || e.path.starts_with("/Context Shading")
                    || e.message.contains("shading_segments")
                    || e.message.contains("less than 8 items")
            })
            .collect();
        assert!(shading_errors.is_empty(), "{name}: {shading_errors:?}");
        let epc_segments = segments(&output);
        assert!(
            (8..=36).contains(&epc_segments.len()),
            "{name}: {} segments",
            epc_segments.len()
        );
        assert_eq!(epc_segments, segments(&fhs(csv)), "{name}");
    }
}

/// 40 parts of 8 degrees from 5 to 325, alternating 2 m and 20 m: 42 segments.
fn forty_parts() -> String {
    let parts: Vec<String> = (0..40)
        .map(|k| {
            format!(
                "{}:{}:{}",
                5 + 8 * k,
                13 + 8 * k,
                if k % 2 == 0 { 2 } else { 20 }
            )
        })
        .collect();
    format!(
        "L,ContextShading,obstacle,5,325,2,{},7,DefaultCentre,,,\"{{}}\"",
        parts.join(";")
    )
}

fn context_shading_errors(output: &TransformOutput) -> Vec<String> {
    output
        .validation
        .errors
        .iter()
        .filter(|e| e.path.starts_with("/Context Shading"))
        .map(|e| format!("{} {}: {}", e.code, e.path, e.message))
        .collect()
}

#[test]
fn the_segment_limit_applies_only_where_the_model_sends_segments() {
    let row = forty_parts();
    // A new build sends shading_segments: more than 36 is E027, with the offer to join parts.
    let new_build = epc(on_fixture("epc_new_build.csv", &[&row]));
    let errors = context_shading_errors(&new_build);
    assert_eq!(errors.len(), 1, "{errors:?}");
    assert!(
        errors[0].contains("E027")
            && errors[0].contains("makes 42 segments")
            && errors[0].contains("ContextShadingJoinParts"),
        "{errors:?}"
    );
    // An existing building sends HEMIE's four quadrants, which read each row, so no limit applies.
    let existing = epc(on_fixture("epc_existing_building.csv", &[&row]));
    let errors = context_shading_errors(&existing);
    assert!(errors.is_empty(), "{errors:?}");
}

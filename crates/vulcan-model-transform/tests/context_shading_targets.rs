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
            && errors[0].contains("Join shading parts to Yes"),
        "{errors:?}"
    );
    // An existing building sends HEMIE's four quadrants, which read each row, so no limit applies.
    let existing = epc(on_fixture("epc_existing_building.csv", &[&row]));
    let errors = context_shading_errors(&existing);
    assert!(errors.is_empty(), "{errors:?}");
}

#[test]
fn an_existing_building_whose_geometry_fails_names_only_the_real_error() {
    // HEMIE's four quadrants replace the drawn segments only once the geometry converts. When it
    // fails, the segments it would replace are not checked against the schema: 42 of them are no
    // second error beside the real one.
    let csv = on_fixture("epc_existing_building.csv", &[&forty_parts()]);
    let no_floor: String = csv
        .lines()
        .filter(|line| !line.starts_with("Floor,Zone 1,BuildingElementGround"))
        .map(|line| format!("{line}\n"))
        .collect();
    let output = epc(no_floor);
    let errors: Vec<String> = output
        .validation
        .errors
        .iter()
        .map(|e| format!("{} {}: {}", e.code, e.path, e.message))
        .collect();
    assert!(
        errors
            .iter()
            .any(|e| e.contains("has no ground floor drawn")),
        "{errors:#?}"
    );
    assert!(
        !errors
            .iter()
            .any(|e| e.contains("shading_segments") || e.contains("ExternalConditions")),
        "{errors:#?}"
    );
}

/// 36 objects of 10 degrees at 10 m, each its own height: 36 segments that all differ, the most
/// the schema takes. Their flat-sky widths add up past 1 by rounding (36 x 10/360), and no
/// segment can merge or split without a change to its shading.
fn thirty_six_objects(height: impl Fn(u32) -> f64) -> Vec<(u32, u32, f64, f64)> {
    (0..36)
        .map(|k| (10 * k, 10 * k + 10, height(k), 10.0))
        .collect()
}

fn object_rows(objects: &[(u32, u32, f64, f64)]) -> String {
    let rows: Vec<String> = objects
        .iter()
        .map(|(from, to, height, distance)| {
            format!("O{from},ContextShading,obstacle,{from},{to},{distance},,{height},DefaultCentre,,,\"{{}}\"")
        })
        .collect();
    with_shading(&rows.iter().map(String::as_str).collect::<Vec<_>>())
}

fn errors(output: &TransformOutput) -> Vec<String> {
    output
        .validation
        .errors
        .iter()
        .map(|e| format!("{} {}: {}", e.code, e.path, e.message))
        .collect()
}

/// The obstacle drawn over each degree, by height, and the degrees it covers.
fn heights_by_degree(segments: &[Value]) -> Vec<Vec<f64>> {
    let mut degrees = vec![Vec::new(); 360];
    for segment in segments {
        let (from, to) = (
            segment["start360"].as_u64().unwrap() as usize,
            segment["end360"].as_u64().unwrap() as usize,
        );
        for objects in &mut degrees[from..to] {
            for object in segment["shading"].as_array().into_iter().flatten() {
                objects.push(object["height"].as_f64().unwrap());
            }
        }
    }
    degrees
}

#[test]
fn thirty_six_different_segments_go_to_rust_fhs_a9_as_drawn() {
    // Rust a9 takes the NaN of acos past 1 through `f64::min`, which is right: the sum passes 1
    // only when no object rises above the flat element. No message and no change.
    let objects = thirty_six_objects(|k| 1.0 + f64::from(k) / 50.0);
    let output = fhs(object_rows(&objects));
    let errors = errors(&output);
    assert!(
        !errors
            .iter()
            .any(|e| e.contains("E_SKY_SUM") || e.contains("Context Shading")),
        "{errors:#?}"
    );
    let out = segments(&output);
    assert_eq!(out.len(), 36);
    for (segment, (from, to, height, _)) in out.iter().zip(&objects) {
        assert_eq!(segment["start360"], *from);
        assert_eq!(segment["end360"], *to);
        let shading = segment["shading"].as_array().unwrap();
        assert_eq!(shading.len(), 1);
        assert_eq!(shading[0]["height"].as_f64(), Some(*height));
        assert_eq!(shading[0]["distance"].as_f64(), Some(10.0));
    }
}

#[test]
fn on_hem_epc_objects_above_the_flat_roof_go_as_drawn() {
    // 3 m and taller rise above the flat roof (base 2.4 m): the sum stays below 1.
    let output = epc(object_rows(&thirty_six_objects(|k| 3.0 + f64::from(k))));
    let errors = errors(&output);
    assert!(
        !errors.iter().any(|e| e.contains("E_SKY_SUM")),
        "{errors:#?}"
    );
    assert_eq!(segments(&output).len(), 36);
}

/// A Context Shading object as the assessor states it by directions: its name, from, to, height,
/// distance, and any parts (from, to, distance).
#[derive(Clone, Debug)]
struct Shade {
    name: String,
    from: u32,
    to: u32,
    height: f64,
    distance: f64,
    parts: Vec<(u32, u32, f64)>,
}

fn shade_csv(objects: &[Shade], join_parts: bool) -> String {
    let rows: Vec<String> = objects
        .iter()
        .map(|o| {
            let parts: Vec<String> = o
                .parts
                .iter()
                .map(|(a, b, d)| format!("{a}:{b}:{d}"))
                .collect();
            format!(
                "{},ContextShading,obstacle,{},{},{},{},{},DefaultCentre,,,\"{{}}\"",
                o.name,
                o.from,
                o.to,
                o.distance,
                parts.join(";"),
                o.height
            )
        })
        .collect();
    let csv = with_shading(&rows.iter().map(String::as_str).collect::<Vec<_>>());
    if join_parts {
        csv.replacen(
            "\nGlobalOrientationOffset,",
            "\nContextShadingJoinParts,TRUE\nGlobalOrientationOffset,",
            1,
        )
    } else {
        csv
    }
}

fn sky_errors(output: &TransformOutput) -> Vec<(String, String)> {
    output
        .validation
        .errors
        .iter()
        .filter(|e| e.code == "E_SKY_SUM" || e.path.starts_with("/Context Shading"))
        .map(|e| (e.path.clone(), e.message.clone()))
        .collect()
}

const STOPS: &str = "HEM:EPC stops when the external shading around a flat roof, rooflight or solar panel cuts its sky into too many small parts.";

/// Does what the message says, as the assessor would, from its text alone: for each "Make one
/// object from 'A' and 'B' that covers the directions of both, as tall as the taller and at the nearer
/// distance, with no parts", that object, named 'A', in place of both; for
/// "Set Join shading parts to Yes", that setting.
fn do_the_fix(objects: &[Shade], message: &str) -> (Vec<Shade>, bool) {
    let mut objects = objects.to_vec();
    let mut join_parts = false;
    for sentence in message.split_inclusive(". ") {
        if sentence.trim() == "Set Join shading parts to Yes in Global Settings." {
            join_parts = true;
        }
        let Some(rest) = sentence.strip_prefix("Make one object from '") else {
            continue;
        };
        let (a, rest) = rest.split_once("' and '").unwrap();
        let (b, rest) = rest.split_once('\'').unwrap();
        let first = objects.iter().position(|o| o.name == a).unwrap();
        let (oa, ob) = (
            objects[first].clone(),
            objects.iter().find(|o| o.name == b).unwrap().clone(),
        );
        // The degrees of both; when they neither touch nor overlap, the message also names the
        // smaller gap between the two (on a tie, the one that starts at the smaller angle).
        let degrees = |from: u32, to: u32| {
            let mut covered = [from % 360 == to % 360; 360];
            let mut d = from % 360;
            while d != to % 360 {
                covered[d as usize] = true;
                d = (d + 1) % 360;
            }
            covered
        };
        let (da, db) = (degrees(oa.from, oa.to), degrees(ob.from, ob.to));
        let mut union: Vec<bool> = (0..360).map(|d| da[d] || db[d]).collect();
        let starts = |u: &[bool]| {
            (0..360)
                .filter(|&d| u[d] && !u[(d + 359) % 360])
                .collect::<Vec<_>>()
        };
        let gap = if starts(&union).len() > 1 {
            let length = |(from, to): (u32, u32)| (to + 360 - from % 360) % 360;
            let (g1, g2) = ((oa.to % 360, ob.from), (ob.to % 360, oa.from));
            let (from, to) = if (length(g1), g1.0) <= (length(g2), g2.0) {
                g1
            } else {
                g2
            };
            let gap = degrees(from, to);
            (0..360).for_each(|d| union[d] |= gap[d]);
            format!(" and the smaller gap between '{a}' and '{b}'")
        } else {
            String::new()
        };
        assert_eq!(
            rest.trim(),
            format!("that covers the directions of both{gap}, as tall as the taller and at the nearer distance, with no parts.")
        );
        let (from, to) = match starts(&union)[..] {
            [] => (0, 360),
            [start] => {
                let end = (start + union.iter().filter(|&&d| d).count()) % 360;
                (start as u32, if end == 0 { 360 } else { end as u32 })
            }
            _ => panic!("one arc"),
        };
        let distance = |o: &Shade| o.parts.iter().map(|p| p.2).fold(o.distance, f64::min);
        objects[first] = Shade {
            name: a.to_string(),
            from,
            to,
            height: oa.height.max(ob.height),
            distance: distance(&oa).min(distance(&ob)),
            parts: Vec::new(),
        };
        objects.retain(|o| o.name != b);
    }
    (objects, join_parts)
}

/// The flat-roof sum HEM:EPC's core takes acos of, for objects all below the roof: each
/// segment's width over 360, added in order.
fn open_sum(output: &TransformOutput) -> f64 {
    segments(output).iter().fold(0.0, |sum, s| {
        let width = s["end360"].as_u64().unwrap() - s["start360"].as_u64().unwrap();
        sum + (1.0 * (width as f64 / 360.0) + 0.0)
    })
}

#[test]
fn on_hem_epc_an_open_sky_names_the_objects_to_join_and_the_fix_clears_it() {
    // 36 objects of 10 degrees, every one lower than the flat roof's base (2.4 m), so none
    // shades it, at 10 m and 12 m in turn: the sum passes 1 and HEM:EPC's Python core would stop.
    let objects: Vec<Shade> = (0..36u32)
        .map(|k| Shade {
            name: format!("O{}", 10 * k),
            from: 10 * k,
            to: 10 * k + 10,
            height: 1.0 + f64::from(k) / 50.0,
            distance: if k % 2 == 0 { 10.0 } else { 12.0 },
            parts: Vec::new(),
        })
        .collect();
    let sky = sky_errors(&epc(shade_csv(&objects, false)));
    assert_eq!(sky.len(), 1, "{sky:#?}");
    let (path, message) = &sky[0];
    // The cheapest pair first, then the cheapest with the object it made; the first named object
    // carries the message.
    assert_eq!(
        message,
        &format!("{STOPS} Make one object from 'O0' and 'O10' that covers the directions of both, as tall as the taller and at the nearer distance, with no parts. Make one object from 'O0' and 'O20' that covers the directions of both, as tall as the taller and at the nearer distance, with no parts.")
    );
    assert_eq!(path, "/Context Shading/O0");
    let (fixed, join_parts) = do_the_fix(&objects, message);
    assert!(!join_parts);
    // The joined objects are as the message says: taller, nearer.
    let o0 = fixed.iter().find(|o| o.name == "O0").unwrap();
    assert_eq!(
        (o0.from, o0.to, o0.height, o0.distance),
        (0, 30, 1.04, 10.0)
    );
    let output = epc(shade_csv(&fixed, false));
    assert_eq!(sky_errors(&output), []);
    // Every degree has the one object drawn over it, at its own height.
    let by_degree = heights_by_degree(segments(&output));
    for o in &fixed {
        for degree in o.from..o.to {
            assert_eq!(by_degree[degree as usize], [o.height], "{degree}");
        }
    }
    assert!(open_sum(&output) <= 1.0);
}

#[test]
fn on_hem_epc_an_open_sky_from_one_object_of_many_parts_names_join_parts_and_it_clears() {
    // One object round the whole home, in 36 parts of 10 degrees at 10 m and 12 m in turn, lower
    // than the flat roof: 36 segments, and the sum passes 1.
    let parts: Vec<(u32, u32, f64)> = (0..36u32)
        .map(|k| (10 * k, 10 * k + 10, if k % 2 == 0 { 10.0 } else { 12.0 }))
        .collect();
    let objects = [Shade {
        name: "Ring".into(),
        from: 0,
        to: 360,
        height: 1.5,
        distance: 10.0,
        parts,
    }];
    let sky = sky_errors(&epc(shade_csv(&objects, false)));
    assert_eq!(
        sky,
        [(
            "/Context Shading".to_string(),
            format!("{STOPS} Set Join shading parts to Yes in Global Settings.")
        )]
    );
    let (fixed, join_parts) = do_the_fix(&objects, &sky[0].1);
    assert!(join_parts);
    let output = epc(shade_csv(&fixed, join_parts));
    assert_eq!(sky_errors(&output), []);
    assert!(open_sum(&output) <= 1.0);
    // Vulcan joined parts, each at the nearer distance, 10 m, and says so.
    let joins: Vec<&str> = output
        .schema_omissions
        .iter()
        .filter(|n| n.path == "/Context Shading/Ring/parts")
        .map(|n| n.message.as_str())
        .collect();
    assert!(!joins.is_empty());
    assert!(
        joins
            .iter()
            .all(|m| m.starts_with(&STOPS[..STOPS.len() - 1])
                && m.ends_with("are joined at the nearer distance, 10 m.")),
        "{joins:#?}"
    );
    for segment in segments(&output) {
        assert_eq!(segment["shading"][0]["height"].as_f64(), Some(1.5));
    }
}

/// The tallest object over each degree.
fn tallest_by_degree(output: &TransformOutput) -> Vec<f64> {
    heights_by_degree(segments(output))
        .into_iter()
        .map(|hs| hs.into_iter().fold(0.0, f64::max))
        .collect()
}

/// 36 objects of 10 degrees below the flat roof, each its own height at 10 m, and one more object
/// `extra`, 2 m tall at 10 m and taller than all of them. 'O0' is as tall as `extra`, so the pair
/// of them costs nothing and is joined first; a join that dropped part of `extra` would leave
/// those degrees lower.
fn crowded_sky_with(extra: Shade) -> Vec<Shade> {
    let mut objects: Vec<Shade> = (0..36u32)
        .map(|k| Shade {
            name: format!("O{}", 10 * k),
            from: 10 * k,
            to: 10 * k + 10,
            height: if k == 0 {
                2.0
            } else {
                1.0 + f64::from(k) / 50.0
            },
            distance: 10.0,
            parts: Vec::new(),
        })
        .collect();
    objects.insert(0, extra);
    objects
}

/// Does the named fix and checks that it clears the fault and no degree loses shading: each keeps
/// an object at least as tall as the tallest it had.
fn fix_keeps_every_degree(objects: &[Shade], first: &str) {
    let before = epc(shade_csv(objects, false));
    let sky = sky_errors(&before);
    assert_eq!(sky.len(), 1, "{sky:#?}");
    assert!(
        sky[0].1.starts_with(&format!("{STOPS} {first}")),
        "{}",
        sky[0].1
    );
    let (fixed, join_parts) = do_the_fix(objects, &sky[0].1);
    let after = epc(shade_csv(&fixed, join_parts));
    assert_eq!(sky_errors(&after), []);
    assert!(open_sum(&after) <= 1.0);
    for (degree, (b, a)) in tallest_by_degree(&before)
        .iter()
        .zip(tallest_by_degree(&after))
        .enumerate()
    {
        assert!(a >= *b, "{degree}: {b} m before, {a} m after");
    }
}

#[test]
fn on_hem_epc_joining_an_object_with_one_inside_it_keeps_the_outer_arc() {
    // 'Wide' runs 0-200 and 'O0' (0-10) lies inside it: their join runs to 200, not to 10.
    let wide = Shade {
        name: "Wide".into(),
        from: 0,
        to: 200,
        height: 2.0,
        distance: 10.0,
        parts: Vec::new(),
    };
    fix_keeps_every_degree(
        &crowded_sky_with(wide),
        "Make one object from 'Wide' and 'O0' that covers the directions of both,",
    );
}

#[test]
fn on_hem_epc_joining_an_object_that_wraps_past_north_keeps_its_end() {
    // 'Wrap' runs 350-20 across north, the last object clockwise from north, so its neighbour is
    // 'O0' (0-10): their join runs from 350 to 20, not to 10.
    let wrap = Shade {
        name: "Wrap".into(),
        from: 350,
        to: 20,
        height: 2.0,
        distance: 10.0,
        parts: Vec::new(),
    };
    let mut objects = crowded_sky_with(wrap);
    // The order matters: 'Wrap' first names it as 'A' when the costs tie, so the join is 'Wrap'
    // with 'O0' and not 'O0' with 'O10'.
    objects.rotate_left(1);
    fix_keeps_every_degree(
        &objects,
        "Make one object from 'Wrap' and 'O0' that covers the directions of both,",
    );
}

#[test]
fn on_hem_epc_joining_two_objects_that_overlap_at_both_ends_goes_all_the_way_around() {
    // 'Big' runs 0-320 and 'Wrap' 300-20: each overlaps the other at one end, so together they
    // cover the whole circle. The later end clockwise from the start of 'Wrap' is 20, which
    // would lose 20-300 of 'Big'.
    let shade = |name: &str, from, to| Shade {
        name: name.into(),
        from,
        to,
        height: 2.0,
        distance: 10.0,
        parts: Vec::new(),
    };
    let mut objects = vec![shade("Big", 0, 320)];
    objects.extend((1..30u32).map(|k| Shade {
        height: 1.0 + f64::from(k) / 50.0,
        ..shade(&format!("O{}", 10 * k), 10 * k, 10 * k + 10)
    }));
    // Four objects from 300 make the 36 different segments of 10 degrees that open the sky.
    // They start where 'Wrap' does and come before it (the sort keeps the order of equal starts),
    // so 'Wrap' stays the last clockwise from north and 'Big' its neighbour.
    objects.extend([310, 330, 340, 350].iter().map(|&to| Shade {
        height: 1.0 + f64::from(to) / 500.0,
        ..shade(&format!("P{to}"), 300, to)
    }));
    objects.push(shade("Wrap", 300, 20));
    fix_keeps_every_degree(
        &objects,
        "Make one object from 'Wrap' and 'Big' that covers the directions of both,",
    );
}

/// The objects as CSV rows, those named in `marked` with the editor's nearby mark: shading the
/// editor previews from the map before the assessor adds it.
fn nearby_csv(objects: &[Shade], marked: &[&str], join_parts: bool) -> String {
    shade_csv(objects, join_parts)
        .lines()
        .map(|line| match line.split_once(',') {
            Some((name, _)) if marked.contains(&name) && line.ends_with(",\"{}\"") => format!(
                "{},\"{{\"\"_nearby_added\"\":true}}\"",
                &line[..line.len() - 5]
            ),
            _ => line.to_string(),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The objects with each join made as the editor adds it: one object named by its first name,
/// in place of the objects it is made of.
fn with_joins(objects: &[Shade], joins: &[vulcan_model_transform::ShadingJoin]) -> Vec<Shade> {
    let mut objects = objects.to_vec();
    for join in joins {
        objects.retain(|o| !join.names.contains(&o.name));
        objects.push(Shade {
            name: join.names[0].clone(),
            from: join.from,
            to: join.to,
            height: join.height.unwrap(),
            distance: join.distance.unwrap(),
            parts: Vec::new(),
        });
    }
    objects
}

/// The rule: on a HEM:EPC new home whose sky trips, the joins are among marked objects only,
/// and made as the editor adds them, with every other object as drawn, the sky fits.
fn joins_clear_the_sky(
    objects: &[Shade],
    marked: &[&str],
    join_parts: bool,
) -> Vec<vulcan_model_transform::ShadingJoin> {
    let output = epc(nearby_csv(objects, marked, join_parts));
    let joins = output.shading_joins.clone();
    assert!(!joins.is_empty(), "{:#?}", sky_errors(&output));
    for join in &joins {
        assert!(join.names.len() >= 2, "{join:?}");
        assert!(
            join.names.iter().all(|n| marked.contains(&n.as_str())),
            "{join:?}"
        );
    }
    let fixed = with_joins(objects, &joins);
    let after = epc(nearby_csv(&fixed, &[], join_parts));
    assert_eq!(sky_errors(&after), []);
    assert!(after.shading_joins.is_empty());
    joins
}

/// 36 objects of 10 degrees below the flat roof at 10 m and 12 m in turn: the sky trips.
fn tripping_sky() -> Vec<Shade> {
    (0..36u32)
        .map(|k| Shade {
            name: format!("O{}", 10 * k),
            from: 10 * k,
            to: 10 * k + 10,
            height: 1.0 + f64::from(k) / 50.0,
            distance: if k % 2 == 0 { 10.0 } else { 12.0 },
            parts: Vec::new(),
        })
        .collect()
}

fn names(objects: &[Shade]) -> Vec<String> {
    objects.iter().map(|o| o.name.clone()).collect()
}

#[test]
fn nearby_objects_that_trip_the_sky_are_joined_as_today_s_fix_joins_them() {
    let objects = tripping_sky();
    let all = names(&objects);
    let all: Vec<&str> = all.iter().map(String::as_str).collect();
    // Every object marked: the same joins as the E_SKY_SUM fix names, as one object (a chain).
    let joins = joins_clear_the_sky(&objects, &all, false);
    assert_eq!(
        serde_json::to_value(&joins).unwrap(),
        serde_json::json!([{"names": ["O0", "O10", "O20"], "from": 0, "to": 30, "distance": 10.0, "height": 1.04}])
    );
    // The E_SKY_SUM message is today's: the marks change no message.
    assert_eq!(
        sky_errors(&epc(nearby_csv(&objects, &all, false))),
        sky_errors(&epc(shade_csv(&objects, false)))
    );
    // Only some marked: the joins are among them, never the assessor's own objects.
    let some = ["O100", "O110", "O120", "O130"];
    let joins = joins_clear_the_sky(&objects, &some, false);
    assert_eq!(joins.len(), 1, "{joins:?}");
    // Join shading parts set to Yes: the same, as Vulcan sends the model with that setting.
    joins_clear_the_sky(&objects, &some, true);
}

#[test]
fn a_nearby_object_with_parts_joins_over_its_whole_arc() {
    let mut objects = tripping_sky();
    objects[1].parts = vec![(10, 15, 12.0), (15, 20, 11.0)];
    objects[1].distance = 11.0;
    let joins = joins_clear_the_sky(&objects, &["O0", "O10", "O20"], false);
    // Nearer of every part and object: 10 m.
    assert!(joins.iter().all(|j| j.distance == Some(10.0)), "{joins:?}");
    joins_clear_the_sky(&objects, &["O0", "O10", "O20"], true);
}

#[test]
fn nearby_objects_with_a_gap_between_them_join_over_the_gap() {
    // 18 objects of 10 degrees with 10-degree gaps, below the flat roof: 36 segments trip.
    let objects: Vec<Shade> = (0..18u32)
        .map(|k| Shade {
            name: format!("G{}", 20 * k),
            from: 20 * k,
            to: 20 * k + 10,
            height: 1.0 + f64::from(k) / 50.0,
            distance: 10.0,
            parts: Vec::new(),
        })
        .collect();
    let today = sky_errors(&epc(shade_csv(&objects, false)));
    assert_eq!(today.len(), 1, "{today:#?}");
    let joins = joins_clear_the_sky(&objects, &["G0", "G20", "G40", "G60"], false);
    // Each join covers its objects and the gaps between them: two objects 10 degrees wide, 20
    // degrees apart, make one 30 degrees wide.
    for join in &joins {
        assert_eq!(
            join.to - join.from,
            20 * join.names.len() as u32 - 10,
            "{joins:?}"
        );
    }
}

#[test]
fn nearby_objects_that_cannot_clear_the_sky_name_no_join() {
    let objects = tripping_sky();
    let today = sky_errors(&epc(shade_csv(&objects, false)));
    assert_eq!(today.len(), 1);
    for marked in [
        // One marked object: no pair.
        &["O100"][..],
        // Marked on both sides of the assessor's own: not neighbours.
        &["O100", "O120"][..],
        // A marked pair whose join is not enough.
        &["O100", "O110"][..],
    ] {
        let output = epc(nearby_csv(&objects, marked, false));
        assert!(
            output.shading_joins.is_empty(),
            "{marked:?}: {:?}",
            output.shading_joins
        );
        assert_eq!(sky_errors(&output), today, "{marked:?}");
    }
}

#[test]
fn nearby_objects_name_no_join_when_nothing_trips() {
    let all = names(&tripping_sky());
    let all: Vec<&str> = all.iter().map(String::as_str).collect();
    // Below the limit on HEM:EPC: two marked objects.
    let few = &tripping_sky()[..2];
    let output = epc(nearby_csv(few, &["O0", "O10"], false));
    assert_eq!(sky_errors(&output), []);
    assert!(output.shading_joins.is_empty());
    // FHS takes the sky as drawn.
    let output = fhs(nearby_csv(&tripping_sky(), &all, false));
    assert!(output.shading_joins.is_empty());
    // An existing home sends HEMIE's quadrants.
    let rows = nearby_csv(&tripping_sky(), &all, false);
    let rows: Vec<&str> = rows
        .lines()
        .skip_while(|l| !l.starts_with("Context Shading,"))
        .skip(2)
        .collect();
    let output = epc(on_fixture("epc_existing_building.csv", &rows));
    assert!(output.shading_joins.is_empty());
}

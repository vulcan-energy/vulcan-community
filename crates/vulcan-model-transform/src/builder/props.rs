// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Property tests for the CSV merge, bearings and the whole conversion. The gate runs a few
//! cases from a fixed seed; `VULCAN_PROPS=deep` runs thousands from a random seed and prints it,
//! so `PROPTEST_RNG_SEED=<seed>` replays the run. A case found here becomes an example test.

use super::*;
use crate::{
    transform_geometry_csv, ConversionProfile, ModelProfile, TransformError, TransformRequest,
};
use proptest::prelude::*;
use proptest::test_runner::{Config, RngSeed};

fn config() -> Config {
    // Config::default() reads PROPTEST_CASES and PROPTEST_RNG_SEED.
    let env = Config::default();
    let deep = std::env::var("VULCAN_PROPS").as_deref() == Ok("deep");
    let cases_set = std::env::var_os("PROPTEST_CASES").is_some();
    let rng_seed = match (env.rng_seed, deep) {
        (RngSeed::Fixed(seed), _) => seed,
        (RngSeed::Random, false) => 20261204,
        (RngSeed::Random, true) => std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos() as u64,
    };
    if deep {
        eprintln!("VULCAN_PROPS=deep: replay with PROPTEST_RNG_SEED={rng_seed}");
    }
    Config {
        cases: match (cases_set, deep) {
            (true, _) => env.cases,
            (false, true) => 2048,
            (false, false) => 32,
        },
        rng_seed: RngSeed::Fixed(rng_seed),
        failure_persistence: None,
        ..env
    }
}

// ---------- merge laws ----------

const SECTION: &str = "Water Pipework"; // owns `length` and `location`
const KEYS: [&str; 6] = ["length", "location", "Name", "k_a", "k_b", "k_c"];

fn leaf() -> impl Strategy<Value = Value> {
    prop_oneof![
        any::<i32>().prop_map(Value::from),
        (-1e6f64..1e6).prop_map(Value::from),
        "[a-z0-9.][a-z0-9 .]{0,5}".prop_map(Value::from),
        any::<bool>().prop_map(Value::from),
    ]
}

fn blank() -> impl Strategy<Value = Value> {
    prop_oneof![
        Just(Value::Null),
        Just(Value::from("")),
        Just(Value::from("  "))
    ]
}

/// A JSON tree as `extra_json` holds one, cleared fields ("") included at any depth.
fn tree() -> impl Strategy<Value = Value> {
    prop_oneof![leaf(), Just(Value::from(""))].prop_recursive(3, 16, 4, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..3).prop_map(Value::Array),
            prop::collection::btree_map("[a-c]", inner, 0..3)
                .prop_map(|m| Value::Object(m.into_iter().collect())),
        ]
    })
}

fn key_map(values: impl Strategy<Value = Value>) -> impl Strategy<Value = BTreeMap<String, Value>> {
    prop::collection::btree_map(
        prop::sample::select(&KEYS[..]).prop_map(str::to_string),
        values,
        0..6,
    )
}

/// A row: set cells, blank cells, and an `extra_json` object (with blank and nested cleared fields).
fn row() -> impl Strategy<
    Value = (
        BTreeMap<String, Value>,
        BTreeMap<String, Value>,
        serde_json::Map<String, Value>,
    ),
> {
    (
        key_map(leaf()),
        key_map(blank()),
        key_map(prop_oneof![tree(), blank()]),
    )
        .prop_map(|(set, blanks, extra)| {
            let blanks = blanks
                .into_iter()
                .filter(|(k, _)| !set.contains_key(k))
                .collect();
            (set, blanks, extra.into_iter().collect())
        })
}

fn overlay(
    seed: &BTreeMap<String, Value>,
    cells: &BTreeMap<String, Value>,
    extra: Option<Value>,
) -> serde_json::Map<String, Value> {
    let mut row = cells.clone();
    if let Some(extra) = extra {
        row.insert("extra_json".into(), extra);
    }
    overlay_row_onto_seed(seed.clone().into_iter().collect(), &row, SECTION, &["Name"])
}

proptest! {
    #![proptest_config(config())]

    /// CSV cell > extra_json > template seed; a blank cell is no cell; a field the section owns
    /// never keeps the seed's value; a skipped column never enters.
    #[test]
    fn merge_precedence((set, blanks, extra) in row(), seed in key_map(leaf())) {
        let extra = sanitize_extra_json_object(&extra);
        let mut cells = set.clone();
        cells.extend(blanks.clone());
        let merged = overlay(&seed, &cells, Some(Value::Object(extra.clone())));
        prop_assert_eq!(&merged, &overlay(&seed, &set, Some(Value::Object(extra.clone()))));
        for key in KEYS {
            // A skipped column is not merged; an extra_json key of that name is (the target
            // schema and the pure-input gate judge it).
            let expected = if let Some(cell) = set.get(key).filter(|_| key != "Name") {
                Some(cell)
            } else if let Some(value) = extra.get(key) {
                Some(value)
            } else if ["length", "location"].contains(&key) {
                None
            } else {
                seed.get(key)
            };
            prop_assert_eq!(merged.get(key), expected, "{}", key);
        }
    }

    /// A double-encoded extra_json cell merges as its single-encoded twin, which the entry-point
    /// pass has sanitized.
    #[test]
    fn double_encoded_extra_json_merges_as_single((set, _, extra) in row(), seed in key_map(leaf())) {
        let single = overlay(&seed, &set, Some(Value::Object(sanitize_extra_json_object(&extra))));
        let double = overlay(&seed, &set, Some(Value::from(Value::Object(extra).to_string())));
        prop_assert_eq!(single, double);
    }

    #[test]
    fn deep_merge_is_idempotent_and_the_patch_wins(target in tree(), patch in tree()) {
        let mut once = target;
        JSONBuilder::deep_merge_json_value(&mut once, &patch);
        let mut twice = once.clone();
        JSONBuilder::deep_merge_json_value(&mut twice, &patch);
        prop_assert_eq!(&once, &twice);
        fn contains(whole: &Value, part: &Value) -> bool {
            match (whole, part) {
                (Value::Object(w), Value::Object(p)) => {
                    p.iter().all(|(k, v)| w.get(k).is_some_and(|wv| contains(wv, v)))
                }
                _ => whole == part,
            }
        }
        prop_assert!(contains(&once, &patch));
    }
}

// ---------- bearings ----------

fn point(x: f64, y: f64) -> CsvPoint3 {
    CsvPoint3 { x, y, z: 0.0 }
}

/// Turn a plan point clockwise by `deg` (x east, y north), as turning the building does, and keep
/// it to the saved 1 mm step.
fn turned_mm(p: CsvPoint3, deg: f64) -> CsvPoint3 {
    let (s, c) = deg.to_radians().sin_cos();
    let mm = |v: f64| (v * 1000.0).round() / 1000.0;
    point(mm(p.x * c + p.y * s), mm(-p.x * s + p.y * c))
}

fn degrees_apart(a: f64, b: f64) -> f64 {
    let d = (a - b).rem_euclid(360.0);
    d.min(360.0 - d)
}

proptest! {
    #![proptest_config(config())]

    #[test]
    fn a_bearing_is_in_0_to_360(value in prop_oneof![-1e6f64..1e6, -1e-9f64..1e-9, any::<i16>().prop_map(f64::from), Just(-1e-15f64)]) {
        let n = normalize_orientation360(value);
        prop_assert!((0.0..360.0).contains(&n), "{} -> {}", value, n);
    }

    /// A saved line (1 mm points, at most 50 m from the origin) faces its bearing plus the turn,
    /// within the tolerance the converter allows a stated bearing; a line turned onto one point
    /// has no direction.
    #[test]
    fn turning_a_line_turns_its_bearing(
        a in (-50_000i32..50_000, -50_000i32..50_000),
        b in (-50_000i32..50_000, -50_000i32..50_000),
        turn in 0.0f64..360.0,
    ) {
        let a = point(f64::from(a.0) / 1000.0, f64::from(a.1) / 1000.0);
        let b = point(f64::from(b.0) / 1000.0, f64::from(b.1) / 1000.0);
        let Some(bearing) = orientation360_from_first_segment(&[a, b]) else {
            prop_assert!(a.x == b.x && a.y == b.y);
            return Ok(());
        };
        prop_assert!((0.0..360.0).contains(&bearing));
        let turned = [turned_mm(a, turn), turned_mm(b, turn)];
        match orientation360_from_first_segment(&turned) {
            None => prop_assert!(turned[0].x == turned[1].x && turned[0].y == turned[1].y),
            Some(after) => {
                let apart = degrees_apart(after, bearing + turn);
                prop_assert!(
                    apart <= drawn_bearing_tolerance_deg(&turned),
                    "{} turned {} faces {}, {} apart", bearing, turn, after, apart
                );
            }
        }
    }
}

// ---------- the whole conversion ----------

struct Fixture {
    csv: String,
    profile: ModelProfile,
    conversion_profile: ConversionProfile,
    schema: &'static str,
    defaults: &'static str,
    core: &'static str,
    wrapper: &'static str,
}

fn read(path: &str) -> String {
    fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join(path)).unwrap()
}

fn fixtures() -> Vec<Fixture> {
    vec![
        Fixture {
            csv: read("tests/fixtures/building_parts/A_two_rooms_fhs.csv"),
            profile: ModelProfile::Fhs,
            conversion_profile: ConversionProfile::PythonFhsA9,
            schema: "../../data/schemas/input_fhs.schema.json",
            defaults: "../../data/defaults/defaults_template.json",
            core: "1.0.0a9",
            wrapper: "1.0.0a9",
        },
        Fixture {
            csv: read("../../apps/cli/src/__tests__/fixtures/epc_existing_building.csv"),
            profile: ModelProfile::Epc,
            conversion_profile: ConversionProfile::EpcFullInputV1,
            schema: "../../data/schemas/hem_epc_orchestrator_input.schema.json",
            defaults: "../../data/defaults/defaults_template_epc.json",
            core: "2.0.0a4",
            wrapper: "0.13.2",
        },
    ]
}

fn product_data() -> BTreeMap<String, String> {
    fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../data/hem_database/1.0.0a10"))
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            (
                path.file_name().unwrap().to_string_lossy().into_owned(),
                fs::read_to_string(&path).unwrap(),
            )
        })
        .collect()
}

/// The fields of one CSV line, quotes kept, split on commas outside quotes.
fn split_line(line: &str) -> Vec<String> {
    let mut fields = vec![String::new()];
    let mut quoted = false;
    for ch in line.chars() {
        match ch {
            '"' => quoted = !quoted,
            ',' if !quoted => {
                fields.push(String::new());
                continue;
            }
            _ => {}
        }
        fields.last_mut().unwrap().push(ch);
    }
    fields
}

/// What a hand edit can leave in a cell: blank, text, bad numbers, broken points and JSON.
fn cell() -> impl Strategy<Value = String> {
    prop_oneof![
        prop::sample::select(vec![
            "",
            " ",
            "abc",
            "NaN",
            "inf",
            "-inf",
            "1e400",
            "-1e400",
            "-0",
            "0",
            "-1",
            "1e-320",
            "1e30",
            "TRUE",
            "FALSE",
            "maybe",
            "0.820,a,0.000",
            "1,2|3",
            "1,2,3|",
            "|",
            "{",
            "[]",
            "null",
            "{\"u_value\":\"\"}",
            "{\"a\":{\"b\":[1,\"\"]}}",
            "\"{\\\"a\\\":1}\"",
        ])
        .prop_map(str::to_string),
        any::<f64>().prop_map(|v| v.to_string()),
        "\\PC{0,12}",
    ]
}

proptest! {
    // A whole conversion per case: a quarter of the cases keeps the gate fast.
    #![proptest_config({ let c = config(); Config { cases: (c.cases / 4).max(1), ..c } })]

    /// Any cell a hand edit can leave, anywhere in a saved file, converts or fails with a code.
    #[test]
    fn a_changed_cell_never_panics(which in 0usize..2, line in any::<prop::sample::Index>(), field in any::<prop::sample::Index>(), text in cell()) {
        let fixture = fixtures().swap_remove(which);
        let mut lines: Vec<String> = fixture.csv.lines().map(str::to_string).collect();
        let at = line.index(lines.len());
        let mut fields = split_line(&lines[at]);
        let f = field.index(fields.len());
        fields[f] = format!("\"{}\"", text.replace('"', "\"\""));
        lines[at] = fields.join(",");
        let request = TransformRequest {
            csv: lines.join("\n"),
            schema_json: read(fixture.schema),
            defaults_json: read(fixture.defaults),
            profile: fixture.profile,
            conversion_profile: fixture.conversion_profile,
            version_metadata: VersionMetadata {
                hem_core_version: fixture.core.into(),
                wrapper_version: Some(fixture.wrapper.into()),
            },
            product_data: if fixture.profile.references_products() { product_data() } else { Default::default() },
        };
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| transform_geometry_csv(request))) {
            Err(_) => prop_assert!(false, "panicked: line {} field {} = {:?}", at, f, text),
            Ok(Ok(output)) => {
                for e in &output.validation.errors {
                    prop_assert!(!e.code.is_empty(), "{:?}", e);
                }
            }
            Ok(Err(TransformError::Build(e))) => prop_assert!(!e.code.is_empty(), "{:?}", e),
            Ok(Err(TransformError::Csv(_))) => {}
            Ok(Err(other)) => prop_assert!(false, "line {} field {} = {:?}: {}", at, f, text, other),
        }
    }
}

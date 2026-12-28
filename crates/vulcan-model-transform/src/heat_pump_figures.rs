// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! A heat pump's test figures that cannot be real. The figures are judged, never whether a sample was
//! changed. HEM divides each CoP by the Carnot CoP of the test point's two temperatures
//! (`hem_engine_upstream/src/core/heating_systems/heat_pump.rs`, `carnot_cop`) and reads no match
//! between the test temperatures and the source type, so it runs on all of these.

use serde_json::{Map, Value};

/// The most a space heater gives under Regulation (EU) 813/2013 (Article 1, 400 kW), which the EN 14825
/// figures are declared for. The smallest in the HEM Database gives 0.7 kW (exhaust air), 700 in watts.
const MOST_CAPACITY_KW: f64 = 400.0;
/// How far a test of outside air is from its outside temperature: the library's samples have one at 3 °C for 2 °C.
const SAME_AIR_C: f64 = 1.0;
/// The powers that HEM reads in kW, each with a limit that only a figure in watts passes. The most in the HEM Database
/// is 0.36 kW for a pump, 0.037 kW for the rest and 3.15 kW for a backup heater; the ground pump of a large home can
/// be over 1 kW, and no pump or fan takes as little as 5 W.
const POWERS: [(&str, &str, f64); 7] = [
    (
        "power_crankcase_heater",
        "The crankcase heater power of",
        1.0,
    ),
    (
        "power_heating_circ_pump",
        "The heating circuit pump power of",
        5.0,
    ),
    (
        "power_heating_warm_air_fan",
        "The warm air fan power of",
        5.0,
    ),
    ("power_off", "The off power of", 1.0),
    (
        "power_source_circ_pump",
        "The source circuit pump power of",
        5.0,
    ),
    ("power_standby", "The standby power of", 1.0),
    (
        "power_max_backup",
        "The maximum backup power of",
        MOST_CAPACITY_KW,
    ),
];
/// The exhaust air temperature of every EN 14825 test condition.
const EXHAUST_AIR_TEST_C: f64 = 20.0;

pub(crate) struct FigureProblem {
    /// The field, from the heat pump's own path.
    pub at: Vec<String>,
    pub message: String,
    /// The figure is physically impossible, so HEM's answer is certainly wrong: it stops the run.
    pub impossible: bool,
}

/// Each kind of problem once, on its first test point, naming every point that has it.
pub(crate) fn problems(name: &str, pump: &Map<String, Value>) -> Vec<FigureProblem> {
    let points: Vec<&Value> = pump
        .get("test_data_EN14825")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .collect();
    let read = |point: &Value, field: &str| point.get(field).and_then(Value::as_f64);
    let mut found = Vec::new();
    let mut on_point = |index: usize, field: &str, impossible: bool, message: String| {
        found.push(FigureProblem {
            at: vec!["test_data_EN14825".into(), index.to_string(), field.into()],
            message,
            impossible,
        });
    };

    // No test point at all: the schema takes an empty list, and HEM has nothing to read. One with a product takes its data.
    let listed_points = pump.get("test_data_EN14825").and_then(Value::as_array);
    if listed_points.is_some_and(Vec::is_empty) && !pump.contains_key("product_reference") {
        return vec![FigureProblem {
            at: vec!["test_data_EN14825".into()],
            message: format!(
                "Heat pump '{name}' has no test points. Add the product's test points."
            ),
            impossible: true,
        }];
    }

    // A heat network's plant is not one home's: its powers have no such limit.
    let one_home = pump.get("is_heat_network").and_then(Value::as_bool) != Some(true);
    let mut over_limit = Vec::new();
    let mut not_hotter = Vec::new();
    let mut in_watts = Vec::new();
    for (index, point) in points.iter().enumerate() {
        if let (Some(outlet), Some(source)) =
            (read(point, "temp_outlet"), read(point, "temp_source"))
        {
            if outlet <= source {
                not_hotter.push(index);
            } else if let Some(cop) = read(point, "cop") {
                let limit = (outlet + 273.15) / (outlet - source);
                if cop > limit {
                    over_limit.push((
                        index,
                        format!(
                            "{cop} at test point {} (outlet {outlet} °C, source {source} °C, limit {})",
                            index + 1,
                            (limit * 10.0).floor() / 10.0
                        ),
                    ));
                }
            }
        }
        if let Some(capacity) =
            read(point, "capacity").filter(|kw| one_home && *kw > MOST_CAPACITY_KW)
        {
            in_watts.push((index, capacity));
        }
    }
    // The first point whose temperatures HEM reads: its answer is certainly wrong. Else the first.
    let worst = |at: &[usize]| {
        let read = at.iter().find(|index| reads_lift(pump, &points, **index));
        read.map(|index| (*index, true))
            .or_else(|| at.first().map(|index| (*index, false)))
    };
    let at: Vec<usize> = over_limit.iter().map(|(index, _)| *index).collect();
    if let Some((index, impossible)) = worst(&at) {
        let each: Vec<String> = over_limit.into_iter().map(|(_, words)| words).collect();
        on_point(index, "cop", impossible, format!(
            "'{name}' has a CoP that no heat pump can reach: {}. Enter the CoP and both temperatures from the product's test data.",
            listed(&each)
        ));
    }
    if let Some((index, impossible)) = worst(&not_hotter) {
        on_point(index, "temp_outlet", impossible, format!(
            "The outlet temperature of '{name}' is not above its source temperature at {}. Enter both temperatures from the product's test data.",
            test_points(&not_hotter)
        ));
    }
    if let Some((first, capacity)) = in_watts.first() {
        let at: Vec<usize> = in_watts.iter().map(|(index, _)| *index).collect();
        let example = if at.len() > 1 {
            format!(" at test point {}", first + 1)
        } else {
            String::new()
        };
        on_point(*first, "capacity", false, format!(
            "The capacity of '{name}' at {} is in watts, not kW. Enter {}, not {capacity}{example}.",
            test_points(&at),
            in_kw(*capacity)
        ));
    }
    for (field, of, most) in POWERS {
        if let Some(power) = pump
            .get(field)
            .and_then(Value::as_f64)
            .filter(|kw| one_home && *kw > most)
        {
            found.push(FigureProblem {
                at: vec![field.into()],
                message: format!(
                    "{of} '{name}' is in watts, not kW. Enter {}, not {power}.",
                    in_kw(power)
                ),
                impossible: false,
            });
        }
    }

    let temperatures: Vec<(f64, f64)> = points
        .iter()
        .filter_map(|point| Some((read(point, "temp_source")?, read(point, "temp_test")?)))
        .collect();
    let source_type = pump.get("source_type").and_then(Value::as_str);
    if let Some((source, test_data)) =
        source_type.and_then(|kind| source_mismatch(kind, &temperatures))
    {
        found.push(FigureProblem {
            at: vec!["source_type".into()],
            message: format!(
                "'{name}' takes heat from {source}, but its test source temperatures {test_data}. Enter test data for {source}, or change the source type."
            ),
            impossible: false,
        });
    }
    found
}

/// Whether HEM reads the outlet and source temperatures of this test point (`cop_op_cond`): every point's for outside
/// air, or where the flow temperature varied in the test. Else only the coldest point's of each design flow
/// temperature, and the CoPs of the others.
fn reads_lift(pump: &Map<String, Value>, points: &[&Value], index: usize) -> bool {
    let is = |key: &str, value: Value| pump.get(key) == Some(&value);
    if is("source_type", "OutsideAir".into()) || is("var_flow_temp_ctrl_during_test", true.into()) {
        return true;
    }
    let test = |point: &Value| point.get("temp_test").and_then(Value::as_f64);
    let set = |point: &Value| {
        ["design_flow_temp", "air_flow_rate"].map(|key| point.get(key).and_then(Value::as_f64))
    };
    let point = points[index];
    test(point).is_some_and(|at| {
        points
            .iter()
            .enumerate()
            .filter(|(_, other)| set(other) == set(point))
            .all(|(i, other)| test(other).is_none_or(|t| at < t || (at == t && index <= i)))
    })
}

/// A figure in watts as kW, without the last digits of the division.
fn in_kw(watts: f64) -> f64 {
    (watts * 1000.0).round() / 1_000_000.0
}

/// The source, and what its test source temperatures (each beside the outside temperature of its point) show
/// instead: only what holds for every point, so one mistyped temperature is not another source. EN 14825 tests outside
/// air at the outside temperature, brine at 0 °C, water at 10 °C and exhaust air at 20 °C whatever the outside
/// temperature. Mixed exhaust air and a heat network have no such rule.
fn source_mismatch(
    source_type: &str,
    temperatures: &[(f64, f64)],
) -> Option<(&'static str, &'static str)> {
    let (first_source, first_test) = *temperatures.first()?;
    let outside_changes = temperatures.iter().any(|(_, test)| *test != first_test);
    let all_at = |c: f64| temperatures.iter().all(|(source, _)| *source == c);
    let (source, underground) = match source_type {
        "OutsideAir" => {
            return (outside_changes && all_at(first_source))
                .then_some(("outside air", "do not change with the outside temperature"));
        }
        "Ground" => ("the ground", true),
        "WaterGround" => ("ground water", true),
        "WaterSurface" => ("surface water", true),
        "ExhaustAirMEV" | "ExhaustAirMVHR" => ("exhaust air", false),
        _ => return None,
    };
    if outside_changes
        && temperatures
            .iter()
            .all(|(source, test)| (source - test).abs() <= SAME_AIR_C)
    {
        return Some((source, "are those of outside air"));
    }
    (underground && all_at(EXHAUST_AIR_TEST_C)).then_some((source, "are those of exhaust air"))
}

fn test_points(indexes: &[usize]) -> String {
    let numbers: Vec<String> = indexes
        .iter()
        .map(|index| (index + 1).to_string())
        .collect();
    format!(
        "test point{} {}",
        if indexes.len() > 1 { "s" } else { "" },
        listed(&numbers)
    )
}

/// "1", "1 and 2", "1, 2 and 3".
fn listed(items: &[String]) -> String {
    match items.split_last() {
        Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
        Some((last, _)) => last.clone(),
        None => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A heat pump with points of (capacity, CoP, outlet, source, test) temperatures.
    fn pump(source_type: &str, points: &[(f64, f64, f64, f64, f64)]) -> Map<String, Value> {
        let points: Vec<Value> = points.iter().map(|(capacity, cop, outlet, source, test)| json!({
            "capacity": capacity, "cop": cop, "temp_outlet": outlet, "temp_source": source, "temp_test": test,
        })).collect();
        json!({ "source_type": source_type, "test_data_EN14825": points })
            .as_object()
            .unwrap()
            .clone()
    }
    fn found(pump: &Map<String, Value>) -> Vec<(String, bool, String)> {
        problems("HP", pump)
            .into_iter()
            .map(|p| (p.at.join("/"), p.impossible, p.message))
            .collect()
    }
    const AIR: [(f64, f64, f64, f64, f64); 2] =
        [(5.0, 2.7, 34.0, -7.0, -7.0), (4.0, 4.2, 30.0, 2.0, 2.0)];

    #[test]
    fn a_cop_over_the_carnot_limit_stops_the_run_and_one_at_it_does_not() {
        let mut points = AIR;
        points[0].1 = 7.4;
        assert!(found(&pump("OutsideAir", &points)).is_empty());
        points[0].1 = 42.0;
        assert_eq!(found(&pump("OutsideAir", &points)), vec![(
            "test_data_EN14825/0/cop".into(), true,
            "'HP' has a CoP that no heat pump can reach: 42 at test point 1 (outlet 34 °C, source -7 °C, limit 7.4). Enter the CoP and both temperatures from the product's test data.".into(),
        )]);
    }

    #[test]
    fn an_outlet_not_above_its_source_stops_the_run() {
        let mut points = AIR;
        points[0].2 = -7.0;
        points[1].2 = 1.0;
        assert_eq!(found(&pump("OutsideAir", &points)), vec![(
            "test_data_EN14825/0/temp_outlet".into(), true,
            "The outlet temperature of 'HP' is not above its source temperature at test points 1 and 2. Enter both temperatures from the product's test data.".into(),
        )]);
    }

    /// For the ground HEM reads the lift of the coldest point alone, unless the flow temperature varied in the test.
    #[test]
    fn a_lift_that_hem_does_not_read_is_a_warning() {
        let mut points = AIR.map(|(kw, cop, outlet, _, test)| (kw, cop, outlet, 0.0, test));
        points[1].2 = 0.0;
        let stops = |pump: &Map<String, Value>| {
            let found = found(pump);
            assert_eq!(found.len(), 1, "{found:?}");
            found[0].1
        };
        let mut ground = pump("Ground", &points);
        assert!(!stops(&ground));
        ground.insert("var_flow_temp_ctrl_during_test".into(), true.into());
        assert!(stops(&ground));
        points.swap(0, 1);
        assert!(!stops(&pump("Ground", &points)));
        points[1].2 = 0.0;
        points[0].2 = 30.0;
        assert!(stops(&pump("Ground", &points)));
        // The CoP of a point whose temperatures HEM does not read: which figure is wrong is not certain.
        points[1].2 = 34.0;
        points[0].1 = 42.0;
        assert!(!stops(&pump("Ground", &points)));
    }

    /// One rule for each power that HEM reads in kW, and none for a heat network's plant.
    #[test]
    fn a_power_in_watts_is_a_warning_on_its_field() {
        let mut one = pump("OutsideAir", &AIR);
        for (field, _, most) in POWERS {
            one.insert(field.into(), most.into());
        }
        assert_eq!(found(&one), vec![]);
        one.insert("power_crankcase_heater".into(), 10.into());
        one.insert("power_max_backup".into(), 3000.into());
        let expected = |at: &str, message: &str| (at.to_string(), false, message.to_string());
        assert_eq!(
            found(&one),
            vec![
                expected(
                    "power_crankcase_heater",
                    "The crankcase heater power of 'HP' is in watts, not kW. Enter 0.01, not 10."
                ),
                expected(
                    "power_max_backup",
                    "The maximum backup power of 'HP' is in watts, not kW. Enter 3, not 3000."
                ),
            ]
        );
        one["test_data_EN14825"][0]["capacity"] = 500.into();
        one.insert("is_heat_network".into(), true.into());
        assert_eq!(found(&one), vec![]);
    }

    #[test]
    fn a_capacity_in_watts_is_a_warning_with_the_figure_in_kw() {
        let mut points = AIR;
        points[1].0 = 400.0;
        assert!(found(&pump("OutsideAir", &points)).is_empty());
        points[1].0 = 7000.0;
        assert_eq!(
            found(&pump("OutsideAir", &points)),
            vec![(
                "test_data_EN14825/1/capacity".into(),
                false,
                "The capacity of 'HP' at test point 2 is in watts, not kW. Enter 7, not 7000."
                    .into(),
            )]
        );
    }

    #[test]
    fn no_test_point_stops_the_run_unless_a_product_gives_them() {
        let mut none = pump("OutsideAir", &[]);
        assert_eq!(
            found(&none),
            [(
                "test_data_EN14825".to_string(),
                true,
                "Heat pump 'HP' has no test points. Add the product's test points.".to_string()
            )]
        );
        none.insert("product_reference".into(), json!("1"));
        assert_eq!(found(&none), []);
    }

    #[test]
    fn test_source_temperatures_are_judged_against_the_source_type() {
        let steady = |c: f64| AIR.map(|(kw, cop, outlet, _, test)| (kw, cop, outlet, c, test));
        let says = |source: &str, points: &[(f64, f64, f64, f64, f64)]| {
            found(&pump(source, points))
                .pop()
                .map(|(at, impossible, message)| {
                    assert_eq!((at.as_str(), impossible), ("source_type", false));
                    message
                })
        };
        for (source, words) in [
            ("Ground", "the ground"),
            ("WaterGround", "ground water"),
            ("WaterSurface", "surface water"),
            ("ExhaustAirMEV", "exhaust air"),
            ("ExhaustAirMVHR", "exhaust air"),
        ] {
            assert_eq!(says(source, &AIR).unwrap(), format!("'HP' takes heat from {words}, but its test source temperatures are those of outside air. Enter test data for {words}, or change the source type."));
        }
        assert_eq!(says("OutsideAir", &steady(0.0)).unwrap(), "'HP' takes heat from outside air, but its test source temperatures do not change with the outside temperature. Enter test data for outside air, or change the source type.");
        assert!(says("Ground", &steady(20.0))
            .unwrap()
            .contains("those of exhaust air"));
        // The library's outside air samples have one point at 3 °C for 2 °C outside.
        let mut sample = AIR;
        sample[1].3 = 3.0;
        assert!(says("Ground", &sample)
            .unwrap()
            .contains("those of outside air"));
        // One mistyped temperature among good ones is not another source's data.
        let four = |sources: [f64; 4]| -> Vec<(f64, f64, f64, f64, f64)> {
            let tests = [-7.0, 2.0, 7.0, 12.0];
            sources
                .iter()
                .zip(tests)
                .map(|(source, test)| (5.0, 2.0, 35.0, *source, test))
                .collect()
        };
        assert_eq!(says("OutsideAir", &four([-7.0, 2.0, 2.0, 12.0])), None);
        assert_eq!(says("Ground", &four([0.0, 0.0, 7.0, 12.0])), None);
        assert_eq!(says("ExhaustAirMEV", &four([20.0, 20.0, 7.0, 12.0])), None);
        // Each source with its own test temperatures, one point alone, and the sources with no rule.
        for (source, points) in [
            ("OutsideAir", AIR.to_vec()),
            ("Ground", steady(0.0).to_vec()),
            ("WaterGround", steady(10.0).to_vec()),
            ("ExhaustAirMEV", steady(20.0).to_vec()),
            ("Ground", AIR[..1].to_vec()),
            ("ExhaustAirMixed", AIR.to_vec()),
            ("HeatNetwork", AIR.to_vec()),
        ] {
            assert_eq!(says(source, &points), None, "{source}");
        }
    }

    /// The HEM Database's heat pumps are real products: none has a problem.
    #[test]
    fn no_database_product_has_a_problem() {
        let file = |name: String| {
            std::fs::read_to_string(format!(
                "{}/../../data/hem_database/1.0.0a10/{name}.csv",
                env!("CARGO_MANIFEST_DIR"),
            ))
            .unwrap()
        };
        let read = |kind: &str| file(format!("{kind}HeatPumpTestData"));
        let read_products = |kind: &str| file(format!("{kind}HeatPump"));
        for (kind, source_type) in [
            ("AirSource", "OutsideAir"),
            ("Hybrid", "OutsideAir"),
            ("GroundSource", "Ground"),
            ("WaterSource", "WaterGround"),
            ("ExhaustAirMev", "ExhaustAirMEV"),
            ("ExhaustAirMvhr", "ExhaustAirMVHR"),
            ("ExhaustAirMixed", "ExhaustAirMixed"),
        ] {
            let text = read(kind);
            let mut lines = text.lines();
            let headers: Vec<&str> = lines.next().unwrap().split(',').collect();
            let mut products: std::collections::BTreeMap<String, Vec<Value>> = Default::default();
            for line in lines {
                let row: std::collections::HashMap<&str, &str> =
                    headers.iter().copied().zip(line.split(',')).collect();
                let number = |key: &str| crate::builder::parse_finite(row[key]).unwrap();
                products.entry(row["productID"].into()).or_default().push(json!({
                    "capacity": number("heatingCapacity"), "cop": number("coefficientOfPerformance"),
                    "temp_outlet": number("outletTemperature"), "temp_source": number("inletTemperature"),
                    "temp_test": number("testConditionTemperature"),
                }));
            }
            assert!(!products.is_empty(), "{kind}");
            for (product, points) in products {
                let pump = json!({ "source_type": source_type, "test_data_EN14825": points });
                assert_eq!(found(pump.as_object().unwrap()), vec![], "{kind} {product}");
            }
            // Their powers, on a pump with no test points.
            let text = read_products(kind);
            let mut lines = text.lines();
            let headers: Vec<&str> = lines.next().unwrap().split(',').collect();
            for line in lines {
                let mut pump = Map::new();
                for (header, value) in headers.iter().zip(line.split(',')) {
                    let field = match *header {
                        "powerCrankcaseHeater" => "power_crankcase_heater",
                        "powerHeatingCirculationPump" => "power_heating_circ_pump",
                        "powerHeatingWarmAirFan" => "power_heating_warm_air_fan",
                        "powerOff" => "power_off",
                        "powerSourceCirculationPump" => "power_source_circ_pump",
                        "powerStandby" => "power_standby",
                        "powerMaximumBackup" => "power_max_backup",
                        _ => continue,
                    };
                    if let Some(kw) = crate::builder::parse_finite(value) {
                        pump.insert(field.into(), kw.into());
                    }
                }
                assert!(pump.len() >= 3, "{kind} {line}");
                assert_eq!(found(&pump), vec![], "{kind} {line}");
            }
        }
    }
}

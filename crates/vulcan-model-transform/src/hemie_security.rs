// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! A window's security risk, on every target that takes one: Yes on the ground floor of the building or
//! below it, No above it (method-note: epc-window-security-risk), unless the assessor chose one.
//!
//! HEM:FHS and a new build on HEM:EPC keep a window that is a risk shut at night. Their storey comes
//! from `storey_security_risk`.
//!
//! [`ground_floor`] alone finds the building's ground floor, for every target, the editor and its open step
//! (the WASM's `ground_floor`).
//!
//! On an existing building HEM:EPC takes a security risk for each window. Left blank, HEMIE takes Yes for a window in
//! storey 0 of its building part and No for a window in a roof (`window.py`, `roof.py`,
//! `dormer_window.py`). Storey 0 is the part's own lowest storey, so a flat above the ground floor,
//! or a part that starts above it, would take Yes. Vulcan sends each window's value: the one the
//! assessor chose, else No in a roof, as HEMIE, and otherwise Yes on the ground floor of the
//! building or below it and No above it. A window's storey is the floor its row is drawn on.

use super::*;

/// The extra_json key of the editor's mark that the assessor chose the window's security risk
/// (`overrideProvenance.ts`, `WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR`).
const CHOSEN: &str = "_security_risk_chosen";

/// The canvas floor that is the building's ground floor (0 is F1), from the model's rows by section. A house's is F1,
/// whatever its base height or basement; where its basement is drawn on F1, the floor over it. A flat's or
/// maisonette's is its lowest storey less its base storey: `base_height`, the ventilation zone base height where the
/// target finds the storey by it (an existing building), in HEMIE's storeys under a dwelling (`storey_below`, 2.45 m,
/// the inverse of HEMIE's estimate of the height from the base storey), to the nearest storey, else the storey of
/// dwelling. The ground of one on the ground storey or in the basement is no lower than a house's, whatever is drawn
/// under it.
pub(crate) fn ground_floor(csv: &Rows, base_height: Option<f64>) -> i64 {
    let drawn = Drawn::read(csv);
    let house = drawn.basement.map_or(0, |level| (level + 1).max(0));
    if is_house(csv) {
        return house;
    }
    let Some(base) = base_height.map(storeys_under).or_else(|| storey_under(csv)) else {
        return house;
    };
    let ground = drawn.lowest - base;
    if base <= 0 {
        ground.max(house)
    } else {
        ground
    }
}

/// What the release of 22 December 2026 took for an existing building, for the notice of what it sent
/// (`securityRisksOnOpen.ts`), and for nothing else: the floor over a basement, less the base storey, for a house too.
fn released_ground_floor(csv: &Rows, base_height: Option<f64>) -> i64 {
    let drawn = Drawn::read(csv);
    let first = drawn.basement.map_or(drawn.lowest, |level| level + 1);
    let base = match base_height {
        Some(height) => storeys_under(height),
        // A house took 0 m.
        None if is_house(csv) => 0,
        None => match storey_under(csv) {
            Some(base) => base,
            // The editor states no storey that the drawing gives: the two rules then agree.
            None => return ground_floor(csv, None),
        },
    };
    first - base
}

/// Whether the home is a house: one of a build type with no home over or under it, or of none and with no storey of
/// dwelling (the converter then works out a house's type from the party walls).
fn is_house(csv: &Rows) -> bool {
    match crate::builder::metadata_field_value(csv, "General_build_type") {
        None => storey_under(csv).is_none(),
        Some(build_type) => !matches!(build_type.as_str(), Some("flat" | "maisonette")),
    }
}

/// A base height in HEMIE's storeys under a dwelling, to the nearest storey.
fn storeys_under(height: f64) -> i64 {
    (height / defaults().storey_below).round() as i64
}

/// The storeys under a dwelling by its storey of dwelling, which counts the ground storey as 1.
fn storey_under(csv: &Rows) -> Option<i64> {
    let field = "General_storey_of_dwelling";
    let cell = crate::builder::metadata_field_value(csv, field);
    // The full merge reports a bad cell.
    let storey = crate::builder::parse_csv_number_cell(cell.as_ref(), field).ok()??;
    Some(storey as i64 - 1)
}

/// The storeys of a drawing: its lowest with a wall or a ground floor (F1 when it has none), and its basement's.
struct Drawn {
    lowest: i64,
    basement: Option<i64>,
}

impl Drawn {
    fn read(csv: &Rows) -> Self {
        let els = elements(csv);
        let walls: Vec<(&El, Kind)> = els
            .iter()
            .filter_map(|e| Some((e, wall_kind(e)?)))
            .collect();
        let floors = els.iter().filter(|e| e.ty == "BuildingElementGround");
        let lowest = (walls.iter().map(|(w, _)| w.level))
            .chain(floors.map(|e| e.level))
            .min()
            .unwrap_or(0);
        // On F1 with walls at the ground too, the basement is under part of the storey, which is then the ground floor.
        let basement = basement_level(&walls)
            .filter(|level| basement_floor_on(&els, *level).is_some())
            .filter(|level| {
                *level < 0
                    || (walls.iter())
                        .filter(|(w, _)| w.level == *level)
                        .all(|(w, _)| w.starts_below_ground())
            });
        Self { lowest, basement }
    }
}

/// [`ground_floor`] for the editor (the WASM's `ground_floor`): the model's rows by section, with the build type and
/// storey of dwelling as Metadata rows (`Field`, `Value`), and the base height where the target finds the storey by it.
/// Returns JSON `{"ground", "released"}`: the canvas floor, and the one the release of 22 December 2026 took
/// for an existing building. An error when the rows are not such a map.
pub fn ground_floor_json(rows_json: &str, base_height: Option<f64>) -> Result<String, String> {
    let csv = editor_rows(rows_json)?;
    Ok(json!({
        "ground": ground_floor(&csv, base_height),
        "released": released_ground_floor(&csv, base_height),
    })
    .to_string())
}

/// The risk of a window on canvas floor `level`, from its storey in the building, and that storey in words.
fn risk_at(level: i64, ground: i64) -> (bool, &'static str) {
    match level.cmp(&ground) {
        std::cmp::Ordering::Less => (true, "a basement"),
        std::cmp::Ordering::Equal => (true, "the ground floor"),
        std::cmp::Ordering::Greater => (false, "an upper floor"),
    }
}

/// method-note: fhs-window-security-risk
/// A window's security risk where the storey alone gives it: the risk its storey gives, that storey in
/// words, and the assessor's choice. As on an existing building, a value with no mark is no choice: an
/// earlier editor saved Yes on F1 and No on every other floor for a window nobody chose one for, under
/// a mark of its own.
pub(crate) fn storey_security_risk(
    level: i64,
    ground: i64,
    stated: Option<bool>,
    extra_json: Option<&Value>,
) -> (bool, &'static str, Option<bool>) {
    let marked = extra_json.is_some_and(|extra| extra[CHOSEN] == true);
    let (risk, from) = risk_at(level, ground);
    (risk, from, stated.filter(|_| marked))
}

/// The security risk HEM:EPC takes for window `e`: the assessor's choice, else No for a window in a
/// roof (converted with its room in the roof, dormer or roof, or at a roof's pitch), as HEMIE takes
/// it, else from its storey in the building. The derived value goes to the editor as the field's
/// default, and with a choice for the chip that goes back to it.
pub(super) fn security_risk(ctx: &mut Ctx, e: &El) -> Option<bool> {
    let stated = e.get("security_risk").and_then(Value::as_bool);
    let chosen = stated.filter(|_| e.flag(CHOSEN));
    let in_roof = ctx.in_roof
        || e.get("pitch")
            .and_then(Value::as_f64)
            .is_some_and(|p| p <= defaults().wall_pitch.roof_up_to);
    let (risk, from) = if in_roof {
        (false, "a window in a roof")
    } else {
        risk_at(e.level, ctx.ground_level)
    };
    let path = json_pointer(&["Window Elements", e.name]);
    if !ctx
        .derived
        .iter()
        .any(|d| d.path == path && d.field == "security_risk")
    {
        ctx.derived.push(crate::DerivedDefault {
            path,
            field: "security_risk".into(),
            value: json!(risk),
            from: Some(from.into()),
            stated: chosen.is_some(),
        });
    }
    Some(chosen.unwrap_or(risk))
}

#[cfg(test)]
mod tests {
    use super::super::tests::*;
    use serde_json::{json, Value};

    /// A 1 m window in the south wall of `level` (`W00` or `W10`), with `extra` in its extra_json.
    fn window(name: &str, level: i64, extra: &str) -> String {
        let base = if level == 0 { 0.9 } else { 3.7 };
        format!("{name},Z,BuildingElementTransparent,1.2,90,1,1.2,180,{base},FALSE,FALSE,W{level}0,\"1,0,{level}|2,0,{level}\",\"{{\"\"window_sections\"\":[{{\"\"window_type\"\":\"\"full opening\"\"}}]{extra}}}\"")
    }

    /// Each window's security risk as sent, by storey: the ground floor's walls come first.
    fn risks(model: &Value) -> Vec<Value> {
        model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|w| w["windows"].as_array().into_iter().flatten())
            .map(|w| w["is_security_risk"].clone())
            .collect()
    }

    fn two_windows(extra_up: &str, extra_down: &str) -> String {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(gable_roof());
        exposed.extend([window("Down", 0, extra_down), window("Up", 1, extra_up)]);
        let settings = format!("{SETTINGS}\nHEMIE_construction_window,\"{{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"single\"\"}}\"");
        csv(&settings, &exposed, &ground(&BOX))
    }

    #[test]
    fn a_window_on_the_ground_floor_is_a_security_risk_and_one_above_is_not() {
        let text = two_windows("", "");
        let (model, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(risks(&model), [json!(true), json!(false)]);
        // The editor shows each as the field's default, with where it comes from.
        let (derived, _) = run_derived(&text);
        let shown: Vec<_> = derived
            .iter()
            .filter(|d| d.field == "security_risk")
            .map(|d| (d.path.as_str(), d.value.clone(), d.from.as_deref()))
            .collect();
        assert_eq!(
            shown,
            [
                (
                    "/Window Elements/Down",
                    json!(true),
                    Some("the ground floor")
                ),
                ("/Window Elements/Up", json!(false), Some("an upper floor")),
            ]
        );
    }

    #[test]
    fn the_assessors_choice_wins_and_a_value_they_did_not_choose_does_not() {
        // The editor stores a value it filled without the mark; the mark is the assessor's choice.
        let chosen = r#",""security_risk"":true,""_security_risk_chosen"":true"#;
        let filled = r#",""security_risk"":true"#;
        let (model, errors, _) = run(&two_windows(filled, ""));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(risks(&model)[1], json!(false));
        let (model, _, _) = run(&two_windows(chosen, ""));
        assert_eq!(risks(&model)[1], json!(true));
        let secure = r#",""security_risk"":false,""_security_risk_chosen"":true"#;
        let (model, _, _) = run(&two_windows("", secure));
        assert_eq!(risks(&model)[0], json!(false));
        // With a choice, the editor gets the storey's value for the chip that goes back to it.
        let (derived, _) = run_derived(&two_windows(chosen, ""));
        let up = derived
            .iter()
            .find(|d| d.path == "/Window Elements/Up" && d.field == "security_risk")
            .unwrap();
        assert_eq!((&up.value, up.stated), (&json!(false), true));
    }

    /// A one-storey flat on canvas floor 0, over a party floor and under a party ceiling, with a
    /// window in its south wall.
    fn flat(storey: Option<i64>) -> String {
        let party = |name: &str, level: i64, pitch: f64| {
            let ring: Vec<String> = BOX
                .iter()
                .map(|p| format!("{},{},{level}", p[0], p[1]))
                .collect();
            format!(
                "{name},Z,BuildingElementAdjacentConditionedSpace,48,{pitch},,,,,\"{}\",\"{{\"\"_vulcan_ui_party_element\"\":true}}\"",
                ring.join("|")
            )
        };
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.push(window("Down", 0, ""));
        let storey = storey.map_or(String::new(), |s| {
            format!("\nGeneral_storey_of_dwelling,{s}")
        });
        let settings = format!("{SETTINGS}\nGeneral_build_type,flat{storey}\nHEMIE_construction_window,\"{{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"single\"\"}}\"");
        csv(
            &settings,
            &exposed,
            &format!(
                "Non-Exposed Elements\nName,Zone,Type,area,pitch,width,height,base_height,parent_element,coords,extra_json\n{}\n{}",
                party("Party floor", 0, 180.0),
                party("Party ceiling", 1, 0.0)
            ),
        )
    }

    #[test]
    fn a_flat_above_the_ground_floor_has_no_window_on_it() {
        // Its base height or storey puts it above the ground floor: No. A flat on the ground floor,
        // its floor up to one storey (2.45 m) up: Yes.
        for (height, storey, risk) in [
            (Some(5.6), None, false),
            (None, Some(3), false),
            (Some(1.0), None, true),
            (None, Some(1), true),
        ] {
            let mut input = full_input();
            input["General"] = json!({"build_type": "flat", "storey_of_dwelling": storey});
            let base = &mut input["InfiltrationVentilation"];
            match height {
                Some(h) => base["ventilation_zone_base_height"] = json!(h),
                None => {
                    base.as_object_mut()
                        .unwrap()
                        .remove("ventilation_zone_base_height");
                }
            }
            if height.is_some() {
                input["General"]
                    .as_object_mut()
                    .unwrap()
                    .remove("storey_of_dwelling");
            }
            let (model, errors, _) = run_on(&flat(storey), input);
            assert!(errors.is_empty(), "{height:?} {storey:?}: {errors:#?}");
            assert_eq!(risks(&model), [json!(risk)], "{height:?} {storey:?}");
        }
    }

    /// The ground floor (`ground_floor`) of a home (`build_type` blank: none stated) with a wall on each canvas floor of `levels`, over a basement floor
    /// on the lowest one where `basement` gives how far below the ground (m) its walls start.
    fn ground_of(
        build_type: &str,
        storey: Option<i64>,
        height: Option<f64>,
        levels: &[i64],
        basement: Option<f64>,
    ) -> i64 {
        let wall = |level: &i64| {
            let base = match basement {
                Some(sunk) if *level == levels[0] => -sunk,
                _ => 0.0,
            };
            json!({"Name": format!("W{level}"), "Zone": "Z", "Type": "BuildingElementOpaque", "pitch": 90,
                "base_height": base, "coords": format!("0,0,{level}|4,0,{level}")})
        };
        let mut metadata = Vec::new();
        if !build_type.is_empty() {
            metadata.push(json!({"Field": "General_build_type", "Value": build_type}));
        }
        if let Some(storey) = storey {
            metadata.push(json!({"Field": "General_storey_of_dwelling", "Value": storey}));
        }
        let floor_type = match basement {
            Some(_) => "Heated_basement",
            None => "Slab_no_edge_insulation",
        };
        let z = levels[0];
        let rows = json!({
            "Metadata": metadata,
            "Exposed Elements": levels.iter().map(wall).collect::<Vec<_>>(),
            "Ground Elements": [{"Name": "G", "Zone": "Z", "Type": "BuildingElementGround", "floor_type": floor_type,
                "coords": format!("0,0,{z}|4,0,{z}|4,4,{z}")}],
        });
        let answer = super::super::ground_floor_json(&rows.to_string(), height).unwrap();
        serde_json::from_str::<Value>(&answer).unwrap()["ground"]
            .as_i64()
            .unwrap()
    }

    #[test]
    fn a_houses_ground_floor_is_f1() {
        for height in [Some(0.0), Some(-2.4), None] {
            assert_eq!(ground_of("house", None, height, &[0, 1], None), 0);
            assert_eq!(ground_of("house", None, height, &[-1, 0, 1], Some(2.4)), 0);
            // Its basement drawn on F1: the floor over it.
            assert_eq!(ground_of("house", None, height, &[0, 1, 2], Some(2.4)), 1);
        }
        // Walls on F1 that start at the ground over a basement floor, F0 above the ground, and a storey left in the file.
        assert_eq!(ground_of("house", None, None, &[0, 1], Some(0.0)), 0);
        assert_eq!(ground_of("house", None, None, &[-1, 0], None), 0);
        assert_eq!(ground_of("detached", Some(3), None, &[0], None), 0);
        // With no build type and no storey the converter works out a house's; with a storey it is a flat.
        assert_eq!(ground_of("", None, Some(-2.4), &[0, 1], None), 0);
        assert_eq!(ground_of("", Some(2), None, &[0], None), -1);
    }

    #[test]
    fn a_flats_ground_floor_is_its_lowest_storey_less_its_base_storey() {
        // By the storey of dwelling (1 is the ground storey), drawn on F1 or on its own storey.
        let by_storey = |storey, levels: &[i64], basement| {
            ground_of("flat", Some(storey), None, levels, basement)
        };
        assert_eq!(by_storey(3, &[0], None), -2);
        assert_eq!(by_storey(3, &[1], None), -1);
        assert_eq!(by_storey(3, &[2], None), 0);
        assert_eq!(by_storey(1, &[0], None), 0);
        assert_eq!(by_storey(1, &[-1, 0], Some(2.4)), 0);
        assert_eq!(by_storey(2, &[0], None), -1);
        assert_eq!(by_storey(0, &[-1], Some(2.4)), 0);
        // A maisonette whose lower storey is drawn as F0: neither F0 nor F1 is the ground.
        assert_eq!(ground_of("maisonette", Some(2), None, &[-1, 0], None), -2);
        // By the base height, which comes first, in HEMIE's storeys of 2.45 m under a dwelling: the
        // inverse of the height HEMIE estimates from the base storey.
        // To the nearest storey: up to 1.225 m is the ground floor, so a measured 2.3 m is the
        // first floor, and 7.35 m is three storeys whatever its float error.
        let by_height =
            |storey, height, levels: &[i64]| ground_of("flat", storey, Some(height), levels, None);
        assert_eq!(by_height(Some(1), 5.6, &[0]), -2);
        assert_eq!(by_height(Some(3), 4.9, &[2]), 0);
        assert_eq!(by_height(Some(3), 1.0, &[0]), 0);
        assert_eq!(by_height(None, 1.2, &[0]), 0);
        assert_eq!(by_height(None, 1.25, &[0]), -1);
        assert_eq!(by_height(None, 2.3, &[0]), -1);
        assert_eq!(by_height(None, 7.35, &[0]), -3);
        // A basement flat drawn on F1, and a maisonette over a basement by each height it can state.
        assert_eq!(by_height(None, -2.0, &[0]), 1);
        for height in [Some(0.0), Some(-2.4)] {
            assert_eq!(
                ground_of("maisonette", None, height, &[-1, 0, 1], Some(2.4)),
                0
            );
        }
        // Neither: F1, as a house (on an existing building the storeys' own error stops the run).
        assert_eq!(ground_of("flat", None, None, &[2], None), 0);
    }
}

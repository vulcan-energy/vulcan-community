// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The floor calculation: a ground floor's U-value (W/m²K) from its construction resistance and
//! drawing, by BS EN ISO 13370:2017 as BR 443 (2019) "Conventions for U-value calculations"
//! §9-§10 directs. HEM takes `u_value` as the "steady-state thermal transmittance of floor,
//! including the effect of the ground" and uses the resistance only to split it
//! (`hem_engine_upstream/src/core/units.rs`), so a floor that states R without U needs U derived
//! by the method HEM names. This is the one implementation: the converter calls it, and the
//! editor reaches it through the web WASM (`wasm_wrapper::ground_floor_u_value`).
//!
//! Clause references are to BS EN ISO 13370:2017 unless marked BR 443.

use serde_json::{Map, Value};
use std::f64::consts::PI;
use vulcan_engine_facts::{floor_on_ground_u, underfloor_transmittance, Underfloor};

/// λ_g, thermal conductivity of the ground, W/(m·K): clay or silt, ISO 13370 §6.4.1 Table 7.
/// BR 443 §9: "The ground type in the UK is most commonly clay". HEM uses the same value
/// (`BuildingElementGround`, "same as BR 443 and SAP 10").
const LAMBDA_G: f64 = 1.5;
/// R_si for a floor (downward heat flow), m²K/W: ISO 13370 §6.4.3 takes it from ISO 6946
/// Table 7. BR 443 §9.1 (slab) and §9.2 (0.17 at both surfaces of a suspended deck). HEM's
/// ground element uses 0.17.
const R_SI_FLOOR: f64 = 0.17;
/// R_si for a basement wall (horizontal heat flow), m²K/W: ISO 6946 Table 7; BR 443 §10.1.
const R_SI_WALL: f64 = 0.13;
/// R_se, m²K/W: ISO 13370 §6.4.3 takes it from ISO 6946 Table 7 (0.04); RdSAP 10 uses the
/// same value in its transcription of ISO 13370.
const R_SE: f64 = 0.04;
/// Mean wind speed at 10 m over the heating season when the row gives none, m/s: BR 443 §9.2
/// "in the absence of specific information use the UK average of 5 m/s".
const DEFAULT_WIND_SPEED_MPS: f64 = 5.0;
/// Basement ventilation rate when no specific value is known, ach: ISO 13370 §7.4; BR 443 §10.2.
const BASEMENT_VENTILATION_RATE_ACH: f64 = 0.3;
/// ρc of air in the §7.4 ventilation term, Wh/(m³·K): ISO 13370 §7.4 (0.33·n·V). HEM uses the
/// same constant in its unheated-basement coefficients. In `fabric_values.json`: the editor's
/// floor calculation shows it.
fn air_heat_capacity_wh_per_m3k() -> f64 {
    crate::shared_tables::FABRIC.air_heat_capacity_wh_per_m3k
}

fn positive(value: f64) -> bool {
    value.is_finite() && value > 0.0
}

fn non_negative(value: f64) -> bool {
    value.is_finite() && value >= 0.0
}

fn number(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(n) => n.as_f64().filter(|n| n.is_finite()),
        Value::String(s) if !s.trim().is_empty() => crate::builder::parse_finite(s),
        _ => None,
    }
}

/// B', characteristic dimension of the floor, m: §6.7.1, B' = A / (0.5·P).
fn characteristic_dimension(area: f64, perimeter: f64) -> f64 {
    area / (0.5 * perimeter)
}

/// d_t, total equivalent thickness of a floor on the ground, m: §6.7.2,
/// d_t = w + λ·(R_si + R_f + R_se).
fn floor_equivalent_thickness(w: f64, r_f: f64) -> f64 {
    w + LAMBDA_G * (R_SI_FLOOR + r_f + R_SE)
}

/// Ψ_ge of one edge insulation, W/(m·K): Annex D. d' = R'·λ is the additional equivalent
/// thickness, where Annex D defines R' = R_n − d_n/λ (the edge insulation's resistance less that
/// of the ground it replaces) and d_n is the insulation's thickness. HEM's `EdgeInsulation` has
/// neither d_n nor λ_n; an editor entry may state them (`thickness`, m; `thermal_conductivity`,
/// W/(m·K)). R_n is `edge_thermal_resistance`, or d_n/λ_n. d_n is `thickness`, or R_n·λ_n. With
/// neither a thickness nor a conductivity, Annex D cannot be applied: None, so the floor has no
/// U-value (E068) rather than one with an assumed thickness.
/// - horizontal, width D (eq. D.5): Ψ = −λ/π · [ln(D/d_t + 1) − ln(D/(d_t + d') + 1)]
/// - vertical, depth D (eq. D.6):   Ψ = −λ/π · [ln(2D/d_t + 1) − ln(2D/(d_t + d') + 1)]
fn edge_psi(edge: &Value, d_t: f64) -> Option<f64> {
    let stated = |key: &str| number(edge.get(key)).filter(|v| positive(*v));
    let lambda_n = stated("thermal_conductivity");
    let (r_n, d_n) = match (stated("edge_thermal_resistance"), stated("thickness")) {
        (Some(r_n), Some(d_n)) => (r_n, d_n),
        (Some(r_n), None) => (r_n, r_n * lambda_n?),
        (None, Some(d_n)) => (d_n / lambda_n?, d_n),
        (None, None) => return None,
    };
    let d_extra = (r_n - d_n / LAMBDA_G) * LAMBDA_G;
    let (extent_key, factor) = match edge.get("type").and_then(Value::as_str)? {
        "horizontal" => ("width", 1.0),
        "vertical" => ("depth", 2.0),
        _ => return None,
    };
    let d = factor * stated(extent_key)?;
    if !positive(d_t + d_extra) {
        return None;
    }
    Some(-LAMBDA_G / PI * ((d / d_t + 1.0).ln() - (d / (d_t + d_extra) + 1.0).ln()))
}

/// U of a basement wall below ground, W/(m²K): §7.3.3, with d_w = λ·(R_si + R_w + R_se) and
/// U_bw = 2λ/(πz) · (1 + 0.5·d/(d + z)) · ln(z/d_w + 1), where d = d_t when d_w ≥ d_t and
/// d = d_w when d_w < d_t.
fn basement_wall_u(z: f64, r_w: f64, d_t: f64) -> f64 {
    let d_w = LAMBDA_G * (R_SI_WALL + r_w + R_SE);
    let d = d_w.min(d_t);
    2.0 * LAMBDA_G / (PI * z) * (1.0 + 0.5 * d / (d + z)) * (z / d_w + 1.0).ln()
}

fn shield_factor(location: Option<&Value>) -> f64 {
    // f_w, wind shielding factor: §7.2 (Sheltered 0.02, Average 0.05, Exposed 0.10). BR 443
    // §9.2: use Average "unless a local U-value is specifically required".
    match location.and_then(Value::as_str) {
        Some("Sheltered") => 0.02,
        Some("Exposed") => 0.1,
        _ => 0.05,
    }
}

/// The floor types the floor calculation takes: HEM's.
pub(crate) const FLOOR_TYPES: [&str; 5] = [
    "Slab_no_edge_insulation",
    "Slab_edge_insulation",
    "Suspended_floor",
    "Heated_basement",
    "Unheated_basement",
];

/// The floor calculation's inputs, by key: the label the editor gives the field, and whether it
/// must be above 0 (else 0 or more). The one list an error naming a refused input reads.
const INPUTS: [(&str, &str, bool); 12] = [
    ("total_area", "total area", true),
    ("perimeter", "exposed perimeter", true),
    ("thickness_walls", "wall thickness", true),
    (
        "thermal_resistance_floor_construction",
        CONSTRUCTION_RESISTANCE,
        false,
    ),
    ("height_upper_surface", "upper surface height", true),
    ("thermal_transm_walls", "wall thermal transmittance", true),
    ("area_per_perimeter_vent", "vent area per perimeter", false),
    (
        "thermal_resist_insul",
        "void base insulation thermal resistance",
        false,
    ),
    ("depth_basement_floor", "basement floor depth", true),
    (
        "thermal_resist_walls_base",
        "basement wall thermal resistance",
        false,
    ),
    (
        "thermal_transm_envi_base",
        "floor above basement thermal transmittance",
        true,
    ),
    (
        "height_basement_walls",
        "basement wall height above ground",
        true,
    ),
];

/// The editor's label of the floor's construction resistance.
pub(crate) const CONSTRUCTION_RESISTANCE: &str = "floor construction thermal resistance";

/// What an unreadable edge insulation entry lacks, for the error that names it.
const EDGE_INSULATION: &str =
    "width or depth, resistance, and thickness or thermal conductivity of each edge insulation";

/// Reads the floor calculation's inputs, keeping the label of each it refuses.
struct Inputs<'a> {
    element: &'a Map<String, Value>,
    refused: Vec<&'static str>,
}

impl Inputs<'_> {
    /// The input's value; a missing or out-of-range one is refused, and reads as NaN until the
    /// calculation returns the refused labels.
    fn get(&mut self, key: &str) -> f64 {
        let (_, label, above_zero) = INPUTS
            .iter()
            .find(|(k, _, _)| *k == key)
            .expect("a floor calculation input");
        match number(self.element.get(key)) {
            Some(v)
                if if *above_zero {
                    positive(v)
                } else {
                    non_negative(v)
                } =>
            {
                v
            }
            _ => {
                if !self.refused.contains(label) {
                    self.refused.push(label);
                }
                f64::NAN
            }
        }
    }
}

/// The inputs the floor calculation refuses for this floor, by their labels in the editor, for
/// the error that says it could not run. Empty when it refuses none (or has no floor type, which
/// the schema names).
pub(crate) fn refused_inputs(
    element: &Map<String, Value>,
    whole_basement: bool,
) -> Vec<&'static str> {
    calculate(element, None, whole_basement)
        .err()
        .unwrap_or_default()
}

/// The floor's U-value before rounding, or the labels of the inputs it refuses (none when the
/// inputs are all in range but give no U). `whole_basement`: a heated basement's U carries its
/// walls below ground (see `Heated_basement`).
fn calculate(
    element: &Map<String, Value>,
    wind_speed_mps: Option<f64>,
    whole_basement: bool,
) -> Result<f64, Vec<&'static str>> {
    // No floor type gives no U: the schema names a missing or unknown one.
    let floor_type = element
        .get("floor_type")
        .and_then(Value::as_str)
        .ok_or_else(Vec::new)?;
    let mut inputs = Inputs {
        element,
        refused: Vec::new(),
    };
    let area = inputs.get("total_area");
    let perimeter = inputs.get("perimeter");
    let w = inputs.get("thickness_walls");
    let r_f = inputs.get("thermal_resistance_floor_construction");
    let u = match floor_type {
        // §7.2. Valid for an underfloor space no more than 0.5 m below ground (BR 443 §9.2);
        // HEM carries no void depth, so this is not checked.
        "Suspended_floor" => {
            let h = inputs.get("height_upper_surface");
            let u_w = inputs.get("thermal_transm_walls");
            let epsilon = inputs.get("area_per_perimeter_vent");
            let r_g = inputs.get("thermal_resist_insul");
            refuse(&mut inputs)?;
            let v = wind_speed_mps.unwrap_or(DEFAULT_WIND_SPEED_MPS);
            if !non_negative(v) {
                return Err(Vec::new());
            }
            let b = characteristic_dimension(area, perimeter);
            // U_f, floor deck between inside and the underfloor space: 1/(R_si + R_f + R_si),
            // R_si = 0.17 at both surfaces (BR 443 §9.2).
            let u_f = 1.0 / (2.0 * R_SI_FLOOR + r_f);
            // d_g = w + λ·(R_si + R_g + R_se), R_g the insulation on the ground under the void.
            let d_g = w + LAMBDA_G * (R_SI_FLOOR + r_g + R_SE);
            let underfloor = underfloor_transmittance(&Underfloor {
                b,
                soil: LAMBDA_G,
                d_g,
                height: h,
                wall_u: u_w,
                vent_area: epsilon,
                wind_speed: v,
                shelter_factor: shield_factor(element.get("shield_fact_location")),
            });
            // 1/U = 1/U_f + 1/(U_g + U_x), the last two `underfloor_transmittance`.
            1.0 / (1.0 / u_f + 1.0 / underfloor)
        }
        // The basement floor, §7.3.2 (z the depth of the basement floor below ground). With
        // `whole_basement`, the floor and the walls below ground (§7.3.3) weighted by area:
        // U = (A·U_bf + z·P·U_bw)/(A + z·P). That weighting is DESNZ-defined for HEM:EPC's
        // `u_value`, and the walls below ground are then carried here, not as walls of their
        // own; the surface resistances stay this module's (R_se 0.04, not the DESNZ-defined 0).
        "Heated_basement" => {
            let z = inputs.get("depth_basement_floor");
            let r_w = whole_basement.then(|| inputs.get("thermal_resist_walls_base"));
            refuse(&mut inputs)?;
            let b = characteristic_dimension(area, perimeter);
            let d_t = floor_equivalent_thickness(w, r_f);
            let u_bf = floor_on_ground_u(LAMBDA_G, b, d_t + 0.5 * z);
            match r_w {
                None => u_bf,
                Some(r_w) => {
                    let u_bw = basement_wall_u(z, r_w, d_t);
                    (area * u_bf + z * perimeter * u_bw) / (area + z * perimeter)
                }
            }
        }
        // §7.4: 1/U = 1/U_f + A/(A·U_bf + z·P·U_bw + h·P·U_w + 0.33·n·V), U_f the floor over the
        // basement (`thermal_transm_envi_base`) and U_bf the basement floor's own U (§7.3.2).
        // V = A·(z + h), the basement air volume HEM uses for the same element
        // (`init_unheated_basement`). R_f is the element's own construction, the deck over the
        // basement (HEM's r_vi split takes it so); HEM's basement-floor term `d_eq` uses the same
        // R_f, and so do U_bf and U_bw here.
        "Unheated_basement" => {
            let z = inputs.get("depth_basement_floor");
            let u_f = inputs.get("thermal_transm_envi_base");
            let u_w = inputs.get("thermal_transm_walls");
            let h = inputs.get("height_basement_walls");
            let r_w = inputs.get("thermal_resist_walls_base");
            refuse(&mut inputs)?;
            let d_t = floor_equivalent_thickness(w, r_f);
            let u_bf = floor_on_ground_u(
                LAMBDA_G,
                characteristic_dimension(area, perimeter),
                d_t + 0.5 * z,
            );
            let u_bw = basement_wall_u(z, r_w, d_t);
            let volume = area * (z + h);
            let transfer = area * u_bf
                + z * perimeter * u_bw
                + h * perimeter * u_w
                + air_heat_capacity_wh_per_m3k() * BASEMENT_VENTILATION_RATE_ACH * volume;
            1.0 / (1.0 / u_f + area / transfer)
        }
        // §7.1, then Annex D for edge insulation: U = U_0 + 2·Ψ_ge/B'. Where horizontal and
        // vertical edge insulation are both given, only the one with the greater effect counts
        // (Annex D; BR 443 §9.1).
        "Slab_no_edge_insulation" | "Slab_edge_insulation" => {
            refuse(&mut inputs)?;
            let b = characteristic_dimension(area, perimeter);
            let d_t = floor_equivalent_thickness(w, r_f);
            let u_0 = floor_on_ground_u(LAMBDA_G, b, d_t);
            let psi = if floor_type == "Slab_edge_insulation" {
                element
                    .get("edge_insulation")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .map(|edge| edge_psi(edge, d_t))
                    // An entry the calculation cannot read leaves the floor without a U-value
                    // (E068), never with the U-value of a floor without that insulation.
                    .try_fold(0.0, |best: f64, psi| Some(best.min(psi?)))
                    .ok_or_else(|| vec![EDGE_INSULATION])?
            } else {
                0.0
            };
            u_0 + 2.0 * psi / b
        }
        _ => return Err(Vec::new()),
    };
    if positive(u) {
        Ok(u)
    } else {
        Err(Vec::new())
    }
}

/// Stops the calculation with the inputs it refused, if any.
fn refuse(inputs: &mut Inputs) -> Result<(), Vec<&'static str>> {
    if inputs.refused.is_empty() {
        Ok(())
    } else {
        Err(std::mem::take(&mut inputs.refused))
    }
}

/// The basement floor's own U, W/(m²K): §7.3.2, d = d_t + z/2, for a heated or an unheated
/// basement (HEM's `d_eq` uses the same R_f for both). None when an input it needs is missing.
pub(crate) fn basement_floor_u(element: &Map<String, Value>) -> Option<f64> {
    let field = |key: &str| number(element.get(key));
    let area = field("total_area").filter(|v| positive(*v))?;
    let perimeter = field("perimeter").filter(|v| positive(*v))?;
    let w = field("thickness_walls").filter(|v| positive(*v))?;
    let r_f = field("thermal_resistance_floor_construction").filter(|v| non_negative(*v))?;
    let z = field("depth_basement_floor").filter(|v| positive(*v))?;
    let d_t = floor_equivalent_thickness(w, r_f);
    let u = floor_on_ground_u(
        LAMBDA_G,
        characteristic_dimension(area, perimeter),
        d_t + 0.5 * z,
    );
    positive(u).then_some(u)
}

/// A heated basement's walls below ground: their area z·P, m², and U_bw by §7.3.3, W/(m²K).
/// None when an input it needs is missing or out of range.
pub(crate) fn heated_basement_walls(element: &Map<String, Value>) -> Option<(f64, f64)> {
    let field = |key: &str| number(element.get(key));
    let perimeter = field("perimeter").filter(|v| positive(*v))?;
    let w = field("thickness_walls").filter(|v| positive(*v))?;
    let r_f = field("thermal_resistance_floor_construction").filter(|v| non_negative(*v))?;
    let z = field("depth_basement_floor").filter(|v| positive(*v))?;
    let r_w = field("thermal_resist_walls_base").filter(|v| non_negative(*v))?;
    Some((
        z * perimeter,
        basement_wall_u(z, r_w, floor_equivalent_thickness(w, r_f)),
    ))
}

/// HEM's virtual ground layer, m²K/W: 1/U − R_si − R_f − R_gr (BS EN ISO 13370 F.1, as
/// `hem_engine_upstream/src/core/units.rs` `calculate_thermal_resistance_of_virtual_layer`,
/// R_gr = 0.5 m / λ). HEM stops the run when it is not more than 0.
pub(crate) fn virtual_layer_resistance(u: f64, r_f: f64) -> f64 {
    1.0 / u - R_SI_FLOOR - r_f - 0.5 / LAMBDA_G
}

/// A wall's construction resistance (no surface resistances) from its U-value, m²K/W.
pub(crate) fn wall_resistance_from_u(u: f64) -> f64 {
    1.0 / u - R_SI_WALL - R_SE
}

/// The element's U-value from the floor calculation, rounded to four decimals; None when an
/// input it needs is missing or out of range. `wind_speed_mps` is the row's own wind speed for a
/// suspended floor (not a HEM input). `whole_basement`: the target takes a heated basement's
/// U-value as the floor and its walls below ground (HEM:EPC), not the floor alone.
pub fn ground_floor_u_value(
    element: &Map<String, Value>,
    wind_speed_mps: Option<f64>,
    whole_basement: bool,
) -> Option<f64> {
    calculate(element, wind_speed_mps, whole_basement)
        .ok()
        .map(|u| (u * 1e4).round() / 1e4)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn exact(element: Value) -> Option<f64> {
        calculate(element.as_object().unwrap(), None, false).ok()
    }

    fn u(element: Value) -> Option<f64> {
        ground_floor_u_value(element.as_object().unwrap(), None, false)
    }

    /// On a target that takes a heated basement's U as the whole basement (HEM:EPC).
    fn exact_whole(element: Value) -> Option<f64> {
        calculate(element.as_object().unwrap(), None, true).ok()
    }

    fn slab(area: f64, perimeter: f64, r_f: f64) -> Value {
        json!({"floor_type": "Slab_no_edge_insulation", "total_area": area, "perimeter": perimeter,
            "thickness_walls": 0.3, "thermal_resistance_floor_construction": r_f})
    }

    #[test]
    fn slab_matches_the_rdsap_transcription_of_iso_13370() {
        // RdSAP 10 restates ISO 13370 §7.1 with the same constants; sap-calculator's
        // `inferred_ground_floor_u_value` implements it and gives 0.6705115590422333 for
        // A 80 m², P 36 m, w 0.25 m, no insulation.
        let floor = json!({"total_area": 80, "perimeter": 36, "thickness_walls": 0.25,
            "thermal_resistance_floor_construction": 0});
        // A floor with no type, or one HEM does not know, has no U (never a slab's).
        assert_eq!(exact(floor.clone()), None);
        let mut typed = floor.clone();
        typed["floor_type"] = json!("Slab_on_stilts");
        assert_eq!(exact(typed.clone()), None);
        typed["floor_type"] = json!("Slab_no_edge_insulation");
        assert!((exact(typed).unwrap() - 0.6705115590422333).abs() < 1e-12);
    }

    #[test]
    fn suspended_floor_matches_the_rdsap_transcription_of_iso_13370() {
        // RdSAP 10's suspended floor: R_f 0.2, h 0.3 m, U_w 1.5, ε 0.003 m²/m, v 5 m/s,
        // f_w 0.05; sap-calculator gives 0.697012152479731 for A 80 m², P 36 m, w 0.25 m.
        let floor = json!({"floor_type": "Suspended_floor", "total_area": 80, "perimeter": 36,
            "thickness_walls": 0.25, "thermal_resistance_floor_construction": 0.2,
            "height_upper_surface": 0.3, "thermal_transm_walls": 1.5,
            "area_per_perimeter_vent": 0.003, "shield_fact_location": "Average",
            "thermal_resist_insul": 0});
        assert!((exact(floor).unwrap() - 0.697012152479731).abs() < 1e-12);
    }

    #[test]
    fn slab_switches_to_the_well_insulated_equation_at_b() {
        // A 20 m², P 18 m: B' = 2.222 m. R_f 1.5 gives d_t = 0.3 + 1.5·1.71 = 2.865 ≥ B'.
        let b: f64 = 20.0 / 9.0;
        let d_t: f64 = 0.3 + 1.5 * (0.17 + 1.5 + 0.04);
        assert!(d_t >= b);
        assert!((exact(slab(20.0, 18.0, 1.5)).unwrap() - 1.5 / (0.457 * b + d_t)).abs() < 1e-12);
        // R_f 0.5: d_t = 1.365 < B', the logarithmic equation.
        let d_t: f64 = 0.3 + 1.5 * (0.17 + 0.5 + 0.04);
        let expected = 3.0 / (PI * b + d_t) * (PI * b / d_t + 1.0).ln();
        assert!((exact(slab(20.0, 18.0, 0.5)).unwrap() - expected).abs() < 1e-12);
        // The two equations meet closely at d_t = B' (ISO 13370 chose 0.457 for that).
        let at_b_log = 3.0 / (PI * b + b) * (PI + 1.0).ln();
        let at_b_insulated = 1.5 / (0.457 * b + b);
        assert!((at_b_log / at_b_insulated - 1.0).abs() < 0.01);
    }

    #[test]
    fn edge_insulation_lowers_u_by_two_psi_over_b() {
        let mut floor = slab(35.6, 25.8, 0.0);
        floor["floor_type"] = json!("Slab_edge_insulation");
        let u_0: f64 = exact(slab(35.6, 25.8, 0.0)).unwrap();
        let b: f64 = 35.6 / (0.5 * 25.8);
        let d_t: f64 = 0.3 + 1.5 * (0.17 + 0.04);
        // 60 mm of insulation, λ_n 0.04: R' = R_n − d_n/λ.
        let d_extra: f64 = (1.5 - 0.06 / 1.5) * 1.5;
        let psi_h = -1.5 / PI * ((1.0 / d_t + 1.0).ln() - (1.0 / (d_t + d_extra) + 1.0).ln());
        let psi_v = -1.5 / PI * ((2.0 / d_t + 1.0).ln() - (2.0 / (d_t + d_extra) + 1.0).ln());
        floor["edge_insulation"] = json!([
            {"type": "horizontal", "width": 1, "edge_thermal_resistance": 1.5, "thickness": 0.06}]);
        assert!((exact(floor.clone()).unwrap() - (u_0 + 2.0 * psi_h / b)).abs() < 1e-12);
        // Vertical insulation of the same D reaches twice as far (2D), so it wins when both are given.
        floor["edge_insulation"] = json!([
            {"type": "horizontal", "width": 1, "edge_thermal_resistance": 1.5, "thickness": 0.06},
            {"type": "vertical", "depth": 1, "edge_thermal_resistance": 1.5, "thickness": 0.06}]);
        assert!(psi_v < psi_h);
        assert!((exact(floor.clone()).unwrap() - (u_0 + 2.0 * psi_v / b)).abs() < 1e-12);
        // A thickness and conductivity with no resistance give R_n = d_n/λ_n.
        let with_thickness = |edge: Value| {
            let mut f = floor.clone();
            f["floor_type"] = json!("Slab_edge_insulation");
            f["edge_insulation"] = json!([edge]);
            exact(f).unwrap()
        };
        let stated_r = with_thickness(
            json!({"type": "horizontal", "width": 1, "edge_thermal_resistance": 1.5, "thickness": 0.06}),
        );
        assert!((stated_r - (u_0 + 2.0 * psi_h / b)).abs() < 1e-12);
        let from_lambda = with_thickness(
            json!({"type": "horizontal", "width": 1, "thickness": 0.06, "thermal_conductivity": 0.04}),
        );
        assert!((from_lambda - stated_r).abs() < 1e-12);
        // No thickness but a conductivity: d_n = R_n·λ_n (here 1.5 × 0.04 = 0.06 m).
        let thickness_from_lambda = with_thickness(
            json!({"type": "horizontal", "width": 1, "edge_thermal_resistance": 1.5, "thermal_conductivity": 0.04}),
        );
        assert!((thickness_from_lambda - stated_r).abs() < 1e-12);
        // Neither a thickness nor a conductivity: Annex D cannot be applied, so no U-value (E068).
        let mut no_thickness = floor.clone();
        no_thickness["floor_type"] = json!("Slab_edge_insulation");
        no_thickness["edge_insulation"] =
            json!([{"type": "horizontal", "width": 1, "edge_thermal_resistance": 1.5}]);
        assert_eq!(exact(no_thickness), None);
        // An entry it cannot read (no conductivity for a thickness, no width) gives no U-value.
        let mut unreadable = floor.clone();
        unreadable["floor_type"] = json!("Slab_edge_insulation");
        unreadable["edge_insulation"] = json!([{"type": "horizontal", "width": 1, "edge_thermal_resistance": 1.5, "thickness": 0.06},
            {"type": "vertical", "thickness": 0.05, "material": "EPS"}]);
        assert_eq!(exact(unreadable), None);
        // A slab without edge insulation ignores any listed.
        floor["floor_type"] = json!("Slab_no_edge_insulation");
        assert_eq!(exact(floor), Some(u_0));
    }

    #[test]
    fn suspended_floor_puts_ground_insulation_into_d_g() {
        let floor = |r_g: f64| {
            json!({"floor_type": "Suspended_floor", "total_area": 35.6,
            "perimeter": 25.8, "thickness_walls": 0.3, "thermal_resistance_floor_construction": 2.0,
            "height_upper_surface": 0.3, "thermal_transm_walls": 1.5, "area_per_perimeter_vent": 0.0015,
            "thermal_resist_insul": r_g})
        };
        let b: f64 = 35.6 / 12.9;
        let d_g: f64 = 0.3 + 1.5 * (0.17 + 1.0 + 0.04);
        let u_g = 3.0 / (PI * b + d_g) * (PI * b / d_g + 1.0).ln();
        let u_x = 2.0 * 0.3 * 1.5 / b + 1450.0 * 0.0015 * 5.0 * 0.05 / b;
        let expected = 1.0 / (0.34 + 2.0 + 1.0 / (u_g + u_x));
        assert!((exact(floor(1.0)).unwrap() - expected).abs() < 1e-12);
        assert!(exact(floor(1.0)).unwrap() < exact(floor(0.0)).unwrap());
        // The vent area and the ground insulation are inputs: missing, there is no U-value.
        for key in ["area_per_perimeter_vent", "thermal_resist_insul"] {
            let mut missing = floor(1.0);
            missing.as_object_mut().unwrap().remove(key);
            assert_eq!(exact(missing), None, "{key}");
        }
    }

    #[test]
    fn heated_basement_weights_floor_and_walls_below_ground_by_area() {
        let floor = |z: f64| {
            json!({"floor_type": "Heated_basement", "total_area": 100, "perimeter": 40,
            "thickness_walls": 0.3, "thermal_resistance_floor_construction": 0.05,
            "depth_basement_floor": z, "thermal_resist_walls_base": 0.5})
        };
        // U = (A·U_bf + z·P·U_bw)/(A + z·P): U_bf by §7.3.2 (d_t + z/2), U_bw by §7.3.3.
        let (a, p, z) = (100.0, 40.0, 2.0);
        let b: f64 = a / (0.5 * p);
        let d_t: f64 = 0.3 + 1.5 * (0.17 + 0.05 + 0.04);
        let u_bf = 3.0 / (PI * b + d_t + 1.0) * (PI * b / (d_t + 1.0) + 1.0).ln();
        let u_bw = basement_wall_u(z, 0.5, d_t);
        let expected = (a * u_bf + z * p * u_bw) / (a + z * p);
        assert!((exact_whole(floor(z)).unwrap() - expected).abs() < 1e-12);
        assert_eq!(
            ground_floor_u_value(floor(z).as_object().unwrap(), None, true),
            Some(0.4856)
        );
        // A depth that takes d_t + z/2 past B' uses the well-insulated floor equation.
        let z: f64 = 10.0;
        let u_bf = 1.5 / (0.457 * b + d_t + 5.0);
        let expected = (a * u_bf + z * p * basement_wall_u(z, 0.5, d_t)) / (a + z * p);
        assert!((exact_whole(floor(z)).unwrap() - expected).abs() < 1e-12);
        // As z → 0 the basement becomes the slab (§7.3.2 reduces to §7.1, the wall term vanishes).
        let mut slab = floor(1e-9);
        slab["floor_type"] = json!("Slab_no_edge_insulation");
        assert!((exact_whole(floor(1e-9)).unwrap() - exact(slab).unwrap()).abs() < 1e-6);
        // The basement wall resistance is an input: missing, there is no U-value.
        let mut missing = floor(2.0);
        missing
            .as_object_mut()
            .unwrap()
            .remove("thermal_resist_walls_base");
        assert_eq!(exact_whole(missing), None);
    }

    #[test]
    fn heated_basement_is_the_floor_alone_where_the_target_does_not_weight_its_walls() {
        let floor = json!({"floor_type": "Heated_basement", "total_area": 100, "perimeter": 40,
            "thickness_walls": 0.3, "thermal_resistance_floor_construction": 0.05,
            "depth_basement_floor": 2});
        // U_bf by §7.3.2 (d_t + z/2) alone; the basement wall resistance is not needed.
        let b: f64 = 100.0 / 20.0;
        let d_t: f64 = 0.3 + 1.5 * (0.17 + 0.05 + 0.04);
        let u_bf = 3.0 / (PI * b + d_t + 1.0) * (PI * b / (d_t + 1.0) + 1.0).ln();
        assert!((exact(floor.clone()).unwrap() - u_bf).abs() < 1e-12);
        assert_eq!(u(floor.clone()), Some(0.4021));
        // The same floor on a whole-basement target needs the wall resistance.
        assert_eq!(exact_whole(floor), None);
    }

    #[test]
    fn basement_wall_uses_the_smaller_equivalent_thickness() {
        let z: f64 = 2.0;
        // d_w = 1.5·(0.13 + 0.5 + 0.04) = 1.005 ≥ d_t = 0.615: the d_t form.
        let d_t: f64 = 0.3 + 1.5 * 0.21;
        let d_w: f64 = 1.5 * (0.13 + 0.5 + 0.04);
        let expected = 3.0 / (PI * z) * (1.0 + 0.5 * d_t / (d_t + z)) * (z / d_w + 1.0).ln();
        assert!((basement_wall_u(z, 0.5, d_t) - expected).abs() < 1e-12);
        // d_w < d_t: the d_w form.
        let d_t: f64 = 3.0;
        let d_w: f64 = 1.5 * 0.17;
        let expected = 3.0 / (PI * z) * (1.0 + 0.5 * d_w / (d_w + z)) * (z / d_w + 1.0).ln();
        assert!((basement_wall_u(z, 0.0, d_t) - expected).abs() < 1e-12);
    }

    #[test]
    fn unheated_basement_combines_the_section_7_4_paths() {
        let floor = json!({"floor_type": "Unheated_basement", "total_area": 35.6,
            "perimeter": 25.8, "thickness_walls": 0.3, "thermal_resistance_floor_construction": 0.0,
            "depth_basement_floor": 2, "thermal_transm_envi_base": 0.5, "thermal_transm_walls": 1.5,
            "height_basement_walls": 0.5, "thermal_resist_walls_base": 0.5});
        let (a, p, z, h) = (35.6, 25.8, 2.0, 0.5);
        let b: f64 = a / (0.5 * p);
        let d_t: f64 = 0.3 + 1.5 * 0.21;
        let u_bf = 3.0 / (PI * b + d_t + 1.0) * (PI * b / (d_t + 1.0) + 1.0).ln();
        let u_bw = basement_wall_u(z, 0.5, d_t);
        let transfer = a * u_bf + z * p * u_bw + h * p * 1.5 + 0.33 * 0.3 * a * (z + h);
        let expected = 1.0 / (1.0 / 0.5 + a / transfer);
        assert!((exact(floor).unwrap() - expected).abs() < 1e-12);
    }

    #[test]
    fn missing_inputs_give_none_and_results_round_to_four_decimals() {
        let mut floor = slab(35.6, 25.8, 4.5);
        assert_eq!(u(floor.clone()), Some(0.1739));
        floor.as_object_mut().unwrap().remove("perimeter");
        assert_eq!(u(floor), None);
        let mut floor = slab(35.6, 25.8, -1.0);
        assert_eq!(u(floor.clone()), None);
        floor["thermal_resistance_floor_construction"] = json!("0.5");
        assert!(u(floor).is_some());
        let suspended = json!({"floor_type": "Suspended_floor", "total_area": 35.6, "perimeter": 25.8,
            "thickness_walls": 0.3, "thermal_resistance_floor_construction": 2.0});
        assert_eq!(u(suspended.clone()), None);
        assert_eq!(
            refused_inputs(suspended.as_object().unwrap(), false),
            [
                "upper surface height",
                "wall thermal transmittance",
                "vent area per perimeter",
                "void base insulation thermal resistance"
            ]
        );
        let mut floor = slab(35.6, 25.8, 4.5);
        floor.as_object_mut().unwrap().remove("thickness_walls");
        assert_eq!(
            refused_inputs(floor.as_object().unwrap(), false),
            ["wall thickness"]
        );
    }
}

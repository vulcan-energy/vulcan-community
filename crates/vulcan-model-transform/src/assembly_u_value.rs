// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! An element's U-value, construction resistance and areal heat capacity from its applied
//! build-up (`extra_json.vulcan_assembly_v1`): the layers, inside to outside, each with the
//! conductivity λ (and density ρ and specific heat c) of its material as applied.
//!
//! BS EN ISO 6946:2017 combined method (§6.7.2): the mean of the lower limit (isothermal planes,
//! parallel paths within each bridged layer) and the upper limit (adiabatic strips, which needs
//! every bridged layer to share its area fractions), not valid when upper/lower exceeds 1.5
//! (§6.7.2.1). Surface resistances by pitch as HEM's (BS EN ISO 13789 Table 8,
//! `hem_engine` building_element.rs). A well-ventilated cavity ends the calculated layers and sets
//! R_se; an unventilated air gap takes the BR 443 conventions (0.17 for 15 mm or less, else 0.18;
//! a low-emissivity gap of at least 25 mm 0.44 / 0.34 / 0.50 by heat flow). Annex F corrections
//! (air voids, fasteners, inverted roof) as stated in `annexF_v1`. A party wall or a wall to a
//! heated space is half the construction.
//!
//! The final U is reported with two significant figures (§6.5.2) and R to two decimals. HEM
//! recomputes U from R with its own films, so where an Annex F ΔU or a ventilated-cavity R_se
//! applies, R is the one that reproduces the final U.
//!
//! This is the one implementation: the converter calls it, and the editor reaches it through the
//! web WASM (`wasm_wrapper::assembly_fabric`).

use serde::Serialize;
use serde_json::Value;

const FRAC_EPS: f64 = 1e-9;
const FRAC_ALIGN_EPS: f64 = 1e-5;
const MAX_UPPER_TO_LOWER_RATIO: f64 = 1.5;
const DEFAULT_R_SE: f64 = 0.04;
const DEFAULT_UNVENTILATED_GAP_M: f64 = 0.05;
/// The surface coefficients and the low emissivity cavity's smallest gap: `fabric_values.json`,
/// which the editor reads too.
fn low_emissivity_min_gap_m() -> f64 {
    crate::shared_tables::FABRIC.low_emissivity_min_gap_m
}

/// True for a number above zero (false for NaN, as the editor's `!(x > 0)` reads it).
fn positive(x: f64) -> bool {
    x > 0.0
}

fn non_negative(x: f64) -> bool {
    x >= 0.0
}

pub(crate) fn r_se_default() -> f64 {
    let c = &crate::shared_tables::FABRIC.surface_coefficients;
    1.0 / (c.h_ce + c.h_re)
}

/// R_si by pitch (degrees from horizontal).
pub(crate) fn r_si_for_pitch(pitch: f64) -> f64 {
    let c = &crate::shared_tables::FABRIC.surface_coefficients;
    if (c.pitch_limit_horiz_ceiling..=c.pitch_limit_horiz_floor).contains(&pitch) {
        1.0 / (c.h_ri + c.h_ci_horizontal)
    } else if pitch < c.pitch_limit_horiz_ceiling {
        1.0 / (c.h_ri + c.h_ci_upwards)
    } else {
        1.0 / (c.h_ri + c.h_ci_downwards)
    }
}

/// JavaScript's `Math.round`: halves go up.
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

fn round2(x: f64) -> f64 {
    js_round(x * 100.0) / 100.0
}

/// Two significant figures (ISO 6946 §6.5.2).
fn round_two_sf(u: f64) -> f64 {
    if !u.is_finite() || u == 0.0 {
        return u;
    }
    let sign = if u < 0.0 { -1.0 } else { 1.0 };
    let abs = u.abs();
    let exp = abs.log10().floor();
    let shift = 10f64.powf(1.0 - exp);
    sign * js_round(abs * shift) / shift
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum HeatFlow {
    Horizontal,
    Upwards,
    Downwards,
}

fn heat_flow(pitch: f64) -> HeatFlow {
    if (60.0..=120.0).contains(&pitch) {
        HeatFlow::Horizontal
    } else if pitch < 60.0 {
        HeatFlow::Upwards
    } else {
        HeatFlow::Downwards
    }
}

#[derive(Debug, Clone)]
struct Material {
    lambda: Option<f64>,
    density: Option<f64>,
    specific_heat: Option<f64>,
    volumetric_mj: Option<f64>,
}

impl Material {
    fn read(v: &Value) -> Self {
        let num = |k: &str| v.get(k).and_then(Value::as_f64);
        Self {
            lambda: num("lambda_W_mK"),
            density: num("density_kg_m3"),
            specific_heat: num("specific_heat_J_kg_K"),
            volumetric_mj: num("volumetric_heat_capacity_MJ_m3K"),
        }
    }
    /// λ when it is a usable conductivity.
    fn conductivity(&self) -> Option<f64> {
        self.lambda.filter(|l| *l > 0.0)
    }
    /// C_v = ρ·c (J/(m³·K)), or from a tabulated MJ/(m³·K).
    fn volumetric_heat_capacity(&self) -> Option<f64> {
        if let Some(cv) = self.volumetric_mj.filter(|v| *v > 0.0) {
            return Some(cv * 1e6);
        }
        match (self.density, self.specific_heat) {
            (Some(rho), Some(cp)) if rho > 0.0 && cp > 0.0 => Some(rho * cp),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
enum BridgeDefinition {
    Fraction(f64),
    SpacingWidth(f64, f64),
    Unknown,
}

#[derive(Debug, Clone)]
struct Bridge {
    has_material_id: bool,
    material: Material,
    definition: BridgeDefinition,
}

#[derive(Debug, Clone)]
struct Solid {
    thickness: f64,
    material: Material,
    bridges: Vec<Bridge>,
}

#[derive(Debug, Clone)]
struct Cavity {
    cavity_type: Option<String>,
    fixed_resistance: Option<f64>,
    ventilation: Option<String>,
    gap: Option<f64>,
    emissivity: Option<String>,
    air_void_override: Option<u8>,
}

#[derive(Debug, Clone)]
enum Layer {
    Solid(Solid),
    Cavity(Cavity),
}

fn finite_positive(v: Option<f64>) -> Option<f64> {
    v.filter(|x| x.is_finite() && *x > 0.0)
}

impl Cavity {
    fn is_explicit(&self) -> bool {
        let v = self.ventilation.as_deref();
        (v == Some("unventilated") || self.gap.is_some() || self.emissivity.is_some())
            && matches!(v, None | Some("unventilated") | Some("well_ventilated"))
            && matches!(self.emissivity.as_deref(), Some("high") | Some("low"))
    }
    fn is_explicit_unventilated(&self) -> bool {
        self.is_explicit()
            && self.ventilation.as_deref().unwrap_or("unventilated") == "unventilated"
    }
    fn is_explicit_well_ventilated(&self) -> bool {
        self.is_explicit() && self.ventilation.as_deref() == Some("well_ventilated")
    }
    fn physical_thickness(&self) -> Option<f64> {
        if let Some(gap) = finite_positive(self.gap) {
            return Some(gap);
        }
        match self.cavity_type.as_deref() {
            Some("plasterboard_on_dabs_15mm_airspace") => Some(0.015),
            Some("dry_lining_battens_22mm_airspace") => Some(0.022),
            Some(
                "unventilated_low_emissivity_horizontal"
                | "unventilated_low_emissivity_upwards"
                | "unventilated_low_emissivity_downwards",
            ) => Some(low_emissivity_min_gap_m()),
            Some("unventilated_wall_cavity_high_emissivity") => Some(DEFAULT_UNVENTILATED_GAP_M),
            other => (other.is_some_and(|t| !t.is_empty())
                || finite_positive(self.fixed_resistance).is_some())
            .then_some(DEFAULT_UNVENTILATED_GAP_M),
        }
    }
    /// A legacy preset cavity as an explicit one (the editor's `migrateLegacyCavityLayer`).
    fn migrated(self) -> Self {
        if self.is_explicit() {
            return Self {
                ventilation: Some(
                    self.ventilation
                        .clone()
                        .unwrap_or_else(|| "unventilated".into()),
                ),
                ..self
            };
        }
        let (gap, emissivity) = match self.cavity_type.as_deref() {
            Some("plasterboard_on_dabs_15mm_airspace") => (0.015, "high"),
            Some("dry_lining_battens_22mm_airspace") => (0.022, "high"),
            Some(
                "unventilated_low_emissivity_horizontal"
                | "unventilated_low_emissivity_upwards"
                | "unventilated_low_emissivity_downwards",
            ) => (low_emissivity_min_gap_m(), "low"),
            Some("unventilated_wall_cavity_high_emissivity") => {
                (DEFAULT_UNVENTILATED_GAP_M, "high")
            }
            _ => (
                self.physical_thickness()
                    .unwrap_or(DEFAULT_UNVENTILATED_GAP_M),
                "high",
            ),
        };
        Self {
            cavity_type: self.cavity_type,
            fixed_resistance: None,
            ventilation: Some("unventilated".into()),
            gap: Some(gap),
            emissivity: Some(emissivity.into()),
            air_void_override: self.air_void_override,
        }
    }
    fn unventilated_resistance(&self, pitch: f64) -> Result<f64, String> {
        let gap = finite_positive(self.gap)
            .ok_or_else(|| "Explicit cavity gap must be greater than zero.".to_string())?;
        match self.emissivity.as_deref() {
            Some("high") => Ok(if gap <= 0.0155 { 0.17 } else { 0.18 }),
            Some("low") => {
                if gap + 1e-9 < low_emissivity_min_gap_m() {
                    return Err("Low-emissivity cavities need a gap of at least 25 mm in the current BR 443-based convention.".into());
                }
                Ok(match heat_flow(pitch) {
                    HeatFlow::Horizontal => 0.44,
                    HeatFlow::Upwards => 0.34,
                    HeatFlow::Downwards => 0.5,
                })
            }
            _ => Err("Explicit cavity emissivity must be high or low.".into()),
        }
    }
    /// The cavity's layer resistance, or the error that leaves it at zero.
    fn resistance(&self, pitch: f64) -> (f64, Option<String>) {
        if self.is_explicit_well_ventilated() {
            return (
                0.0,
                Some(
                    "Well ventilated cavities do not contribute a layer resistance directly."
                        .into(),
                ),
            );
        }
        if self.is_explicit_unventilated() {
            return match self.unventilated_resistance(pitch) {
                Ok(r) => (r, None),
                Err(e) => (0.0, Some(e)),
            };
        }
        // Migrated layers are always explicit; a fixed resistance is all a raw one can give.
        match finite_positive(self.fixed_resistance) {
            Some(r) => (r, None),
            None => (
                0.0,
                Some(match &self.cavity_type {
                    Some(t) if !t.is_empty() => {
                        format!("Cavity \"{t}\" has no valid fixed resistance")
                    }
                    _ => "Cavity has no valid resistance definition.".into(),
                }),
            ),
        }
    }
    fn well_ventilated_r_se(&self, pitch: f64) -> Result<f64, String> {
        finite_positive(self.gap)
            .ok_or_else(|| "Ventilated cavity gap must be greater than zero.".to_string())?;
        let high = match self.emissivity.as_deref() {
            Some("high") => true,
            Some("low") => false,
            _ => return Err("Ventilated cavity emissivity must be high or low.".into()),
        };
        let flow = heat_flow(pitch);
        if flow == HeatFlow::Downwards {
            return Err("Well ventilated cavities are not supported for downward heat flow in the current BR 443-based model.".into());
        }
        let horizontal = flow == HeatFlow::Horizontal;
        Ok(match (high, horizontal) {
            (true, true) => 0.13,
            (true, false) => 0.1,
            (false, true) => 0.29,
            (false, false) => 0.17,
        })
    }
}

fn read_layer(v: &Value) -> Layer {
    let num = |k: &str| v.get(k).and_then(Value::as_f64);
    let text = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    if v.get("kind").and_then(Value::as_str) == Some("cavity") {
        return Layer::Cavity(
            Cavity {
                cavity_type: text("cavityType").filter(|t| !t.is_empty()),
                fixed_resistance: num("fixedResistance_m2K_W"),
                ventilation: text("ventilation"),
                gap: num("gap_thickness_m"),
                emissivity: text("surface_emissivity"),
                air_void_override: v
                    .get("annexFAirVoidLevelOverride")
                    .and_then(Value::as_u64)
                    .and_then(|l| u8::try_from(l).ok()),
            }
            .migrated(),
        );
    }
    let bridges = v
        .get("repeatingBridges")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .map(|b| {
                    let d = b.get("definition").unwrap_or(&Value::Null);
                    let dn = |k: &str| d.get(k).and_then(Value::as_f64).unwrap_or(f64::NAN);
                    Bridge {
                        has_material_id: b
                            .get("bridgeMaterialId")
                            .and_then(Value::as_str)
                            .is_some_and(|id| !id.trim().is_empty()),
                        material: Material::read(b),
                        definition: match d.get("mode").and_then(Value::as_str) {
                            Some("framing_fraction") => {
                                BridgeDefinition::Fraction(dn("framingFraction"))
                            }
                            Some("spacing_width") => {
                                BridgeDefinition::SpacingWidth(dn("spacing_m"), dn("width_m"))
                            }
                            _ => BridgeDefinition::Unknown,
                        },
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    Layer::Solid(Solid {
        thickness: num("thickness_m").unwrap_or(f64::NAN),
        material: Material::read(v),
        bridges,
    })
}

fn resistance_of(thickness: f64, lambda: f64) -> f64 {
    if !positive(thickness) || !positive(lambda) {
        return 0.0;
    }
    thickness / lambda
}

fn area_fraction(def: &BridgeDefinition) -> Result<f64, String> {
    match *def {
        BridgeDefinition::Fraction(f) => {
            if !positive(f) || f > 1.0 + FRAC_EPS {
                Err("Framing fraction must be greater than 0 and at most 1.".into())
            } else {
                Ok(f.min(1.0))
            }
        }
        BridgeDefinition::SpacingWidth(sp, w) => {
            if !positive(sp) || !positive(w) {
                Err("Spacing and width must be greater than zero.".into())
            } else if w > sp + FRAC_EPS {
                Err("Width must not exceed spacing.".into())
            } else {
                Ok(w / sp)
            }
        }
        // The editor's spacing-width branch, reached by any mode it does not name.
        BridgeDefinition::Unknown => Err("Spacing and width must be greater than zero.".into()),
    }
}

/// Each bridge's fraction and its value from `value` (a resistance or a heat capacity), or the
/// errors. `material_error` names a bridge whose material cannot give the value.
fn bridge_terms(
    bridges: &[Bridge],
    value: impl Fn(&Material) -> Option<f64>,
    material_error: &str,
) -> Result<Vec<(f64, f64)>, Vec<String>> {
    let mut errors = Vec::new();
    let mut terms = Vec::new();
    for (bi, b) in bridges.iter().enumerate() {
        let tag = format!("Repeating bridge {}", bi + 1);
        if !b.has_material_id {
            errors.push(format!("{tag}: choose a bridge material."));
            continue;
        }
        let Some(v) = value(&b.material) else {
            errors.push(format!("{tag}: {material_error}"));
            continue;
        };
        let f = match area_fraction(&b.definition) {
            Ok(f) => f,
            Err(e) => {
                errors.push(format!("{tag}: {e}"));
                continue;
            }
        };
        if !positive(f) {
            errors.push(format!("{tag}: fraction must be greater than zero."));
            continue;
        }
        terms.push((f, v));
    }
    if errors.is_empty() {
        Ok(terms)
    } else {
        Err(errors)
    }
}

const NO_CONDUCTIVITY: &str = "its material has no conductivity. Choose another material.";
const FRACTIONS_EXCEED: &str = "Total bridge fractions exceed 100% of the layer area.";

impl Solid {
    /// Parallel-path resistance of the layer (lower limit).
    fn equivalent_resistance(&self) -> (f64, Vec<String>) {
        let Some(lambda) = self.material.conductivity() else {
            return (0.0, vec![NO_CONDUCTIVITY.into()]);
        };
        let d = self.thickness;
        if !positive(d) {
            return (0.0, vec![]);
        }
        let r_clear = resistance_of(d, lambda);
        if self.bridges.is_empty() {
            return (r_clear, vec![]);
        }
        let (fractions, resistances) = match self.bridge_segments(d) {
            Ok(v) => v,
            Err(e) => return (0.0, e),
        };
        let sum_f: f64 = fractions.iter().sum();
        if sum_f > 1.0 + 1e-5 {
            return (0.0, vec![FRACTIONS_EXCEED.into()]);
        }
        let mut g = 0.0;
        for (f, r) in fractions.iter().zip(&resistances) {
            g += f / r;
        }
        let f_clear = (1.0 - sum_f).max(0.0);
        if f_clear > FRAC_EPS {
            g += f_clear / r_clear;
        }
        if g <= 0.0 {
            return (0.0, vec!["Could not compute parallel resistance.".into()]);
        }
        (1.0 / g, vec![])
    }

    /// Each bridge's fraction and resistance.
    fn bridge_segments(&self, d: f64) -> Result<(Vec<f64>, Vec<f64>), Vec<String>> {
        let terms = bridge_terms(
            &self.bridges,
            |m| m.conductivity().map(|l| resistance_of(d, l)),
            "unknown bridge material.",
        )?;
        let mut errors = Vec::new();
        let mut fractions = Vec::new();
        let mut resistances = Vec::new();
        for (bi, (f, rb)) in terms.into_iter().enumerate() {
            if !positive(rb) {
                errors.push(format!(
                    "Repeating bridge {}: invalid bridge resistance.",
                    bi + 1
                ));
                continue;
            }
            fractions.push(f);
            resistances.push(rb);
        }
        if errors.is_empty() {
            Ok((fractions, resistances))
        } else {
            Err(errors)
        }
    }

    /// In-plane strips (clear field first, then each bridge): fractions summing to 1 and resistances.
    fn segments(&self) -> Result<(Vec<f64>, Vec<f64>), Vec<String>> {
        let Some(lambda) = self.material.conductivity() else {
            return Err(vec![NO_CONDUCTIVITY.into()]);
        };
        let d = self.thickness;
        if !positive(d) {
            return Ok((vec![], vec![]));
        }
        let r_clear = resistance_of(d, lambda);
        if self.bridges.is_empty() {
            return Ok((vec![1.0], vec![r_clear]));
        }
        let (fractions, resistances) = self.bridge_segments(d)?;
        let sum_f: f64 = fractions.iter().sum();
        if sum_f > 1.0 + 1e-5 {
            return Err(vec![FRACTIONS_EXCEED.into()]);
        }
        let f_clear = (1.0 - sum_f).max(0.0);
        let mut out_f = Vec::new();
        let mut out_r = Vec::new();
        if f_clear > FRAC_EPS {
            out_f.push(f_clear);
            out_r.push(r_clear);
        }
        out_f.extend(fractions);
        out_r.extend(resistances);
        if out_f.is_empty() {
            return Err(vec!["Could not resolve bridged segments.".into()]);
        }
        Ok((out_f, out_r))
    }

    /// C'' = d·C_v, bridges area-weighted.
    fn areal_heat_capacity(&self) -> Result<f64, Vec<String>> {
        let Some(cv_clear) = self.material.volumetric_heat_capacity() else {
            return Err(vec![
                "Unknown material or missing density/specific heat (or volumetric heat capacity)."
                    .into(),
            ]);
        };
        let d = self.thickness;
        if !positive(d) {
            return Ok(0.0);
        }
        if self.bridges.is_empty() {
            return Ok(d * cv_clear);
        }
        let terms = bridge_terms(
            &self.bridges,
            Material::volumetric_heat_capacity,
            "unknown bridge material or missing ρ/c.",
        )?;
        let sum_f: f64 = terms.iter().map(|(f, _)| f).sum();
        if sum_f > 1.0 + 1e-5 {
            return Err(vec![FRACTIONS_EXCEED.into()]);
        }
        let mut weighted = 0.0;
        for (f, cv) in &terms {
            weighted += f * cv;
        }
        let f_clear = (1.0 - sum_f).max(0.0);
        if f_clear > FRAC_EPS {
            weighted += f_clear * cv_clear;
        }
        Ok(d * weighted)
    }
}

/// The layers heat passes through, and the external surface resistance: a well-ventilated cavity
/// ends them and gives R_se.
struct HeatTransfer<'a> {
    layers: &'a [Layer],
    r_se: f64,
    errors: Vec<String>,
}

fn well_ventilated_indices(layers: &[Layer]) -> Vec<usize> {
    layers
        .iter()
        .enumerate()
        .filter(|(_, l)| matches!(l, Layer::Cavity(c) if c.is_explicit_well_ventilated()))
        .map(|(i, _)| i)
        .collect()
}

fn heat_transfer(layers: &[Layer], pitch: f64) -> HeatTransfer<'_> {
    let indices = well_ventilated_indices(layers);
    match indices.as_slice() {
        [] => HeatTransfer {
            layers,
            r_se: DEFAULT_R_SE,
            errors: vec![],
        },
        [index] => {
            let Layer::Cavity(cavity) = &layers[*index] else {
                unreachable!()
            };
            let (r_se, errors) = match cavity.well_ventilated_r_se(pitch) {
                Ok(r) => (r, vec![]),
                Err(e) => (DEFAULT_R_SE, vec![e]),
            };
            HeatTransfer {
                layers: &layers[..*index],
                r_se,
                errors,
            }
        }
        [first, ..] => HeatTransfer {
            layers: &layers[..*first],
            r_se: DEFAULT_R_SE,
            errors: vec![
                "Only one well ventilated cavity is supported in a single assembly stack.".into(),
            ],
        },
    }
}

struct Sum {
    r: f64,
    layer_resistances: Vec<f64>,
    errors: Vec<String>,
}

/// ISO 6946 lower limit.
fn lower_limit(layers: &[Layer], pitch: f64, first: usize) -> Sum {
    let ht = heat_transfer(layers, pitch);
    let mut out = Sum {
        r: 0.0,
        layer_resistances: vec![],
        errors: ht.errors,
    };
    for (i, layer) in ht.layers.iter().enumerate() {
        let (r, errors) = match layer {
            Layer::Solid(s) => s.equivalent_resistance(),
            Layer::Cavity(c) => {
                let (r, e) = c.resistance(pitch);
                (r, e.into_iter().collect())
            }
        };
        out.errors.extend(
            errors
                .into_iter()
                .map(|e| format!("Layer {}: {e}", first + i)),
        );
        out.layer_resistances.push(r);
        out.r += r;
    }
    out
}

/// Layers in series, bridges ignored (Annex F's R₁ and R_tot, and the clear-field audit U). `lower_limit` says what is
/// wrong with a layer.
fn series_only(layers: &[Layer], pitch: f64) -> Sum {
    let layer_resistances: Vec<f64> = heat_transfer(layers, pitch)
        .layers
        .iter()
        .map(|layer| match layer {
            Layer::Solid(s) => s
                .material
                .conductivity()
                .map_or(0.0, |lambda| resistance_of(s.thickness, lambda)),
            Layer::Cavity(c) => c.resistance(pitch).0,
        })
        .collect();
    Sum {
        r: layer_resistances.iter().sum(),
        layer_resistances,
        errors: vec![],
    }
}

const UPPER_MISALIGNED: &str =
    "repeating-bridge fractions must match all other bridged layers (ISO 6946 upper limit).";

/// ISO 6946 upper limit.
fn upper_limit(layers: &[Layer], pitch: f64, first: usize) -> (f64, Vec<String>) {
    let ht = heat_transfer(layers, pitch);
    let mut errors = ht.errors;
    let mut reference: Option<Vec<f64>> = None;
    for (i, layer) in ht.layers.iter().enumerate() {
        let Layer::Solid(s) = layer else { continue };
        if s.bridges.is_empty() {
            continue;
        }
        match s.segments() {
            Err(e) => errors.extend(e.into_iter().map(|e| format!("Layer {}: {e}", first + i))),
            Ok((fractions, _)) => match &reference {
                None => reference = Some(fractions),
                Some(r) if !aligned(r, &fractions) => {
                    errors.push(format!("Layer {}: {UPPER_MISALIGNED}", first + i))
                }
                Some(_) => {}
            },
        }
    }
    if !errors.is_empty() {
        return (0.0, errors);
    }
    let unknown = |i: usize| format!("Layer {}: {NO_CONDUCTIVITY}", first + i);
    let Some(reference) = reference else {
        let mut sum = 0.0;
        for (i, layer) in ht.layers.iter().enumerate() {
            match layer {
                Layer::Solid(s) => match s.material.conductivity() {
                    None => errors.push(unknown(i)),
                    Some(l) => sum += resistance_of(s.thickness, l),
                },
                Layer::Cavity(c) => {
                    let (r, e) = c.resistance(pitch);
                    errors.extend(e);
                    sum += r;
                }
            }
        }
        return (sum, errors);
    };
    let k = reference.len();
    let mut columns = vec![0.0; k];
    for (i, layer) in ht.layers.iter().enumerate() {
        match layer {
            Layer::Solid(s) if s.bridges.is_empty() => match s.material.conductivity() {
                None => errors.push(unknown(i)),
                Some(l) => {
                    let r = resistance_of(s.thickness, l);
                    columns.iter_mut().for_each(|c| *c += r);
                }
            },
            Layer::Solid(s) => match s.segments() {
                Err(e) => errors.extend(e.into_iter().map(|e| format!("Layer {}: {e}", first + i))),
                Ok((fractions, _)) if !aligned(&reference, &fractions) => {
                    errors.push(format!("Layer {}: {UPPER_MISALIGNED}", first + i))
                }
                Ok((_, resistances)) => {
                    for (c, r) in columns
                        .iter_mut()
                        .zip(resistances.iter().chain(std::iter::repeat(&0.0)))
                    {
                        *c += r;
                    }
                }
            },
            Layer::Cavity(c) => {
                let (r, e) = c.resistance(pitch);
                errors.extend(e);
                columns.iter_mut().for_each(|col| *col += r);
            }
        }
    }
    if !errors.is_empty() {
        return (0.0, errors);
    }
    let mut g = 0.0;
    for (i, r) in columns.iter().enumerate() {
        if !positive(*r) {
            return (
                0.0,
                vec![format!(
                    "Upper limit: invalid column resistance (column {}).",
                    i + 1
                )],
            );
        }
        g += reference[i] / r;
    }
    if !positive(g) {
        return (
            0.0,
            vec!["Upper limit: could not combine column resistances.".into()],
        );
    }
    (1.0 / g, vec![])
}

fn aligned(a: &[f64], b: &[f64]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .all(|(x, y)| (x - y).abs() <= FRAC_ALIGN_EPS)
}

struct Combined {
    lower: f64,
    upper: f64,
    mean: f64,
    errors: Vec<String>,
}

/// ISO 6946 combined method: the mean of the limits. `first`: the number of the first of `layers` in the build-up.
fn combined(layers: &[Layer], pitch: f64, first: usize) -> Combined {
    let lower = lower_limit(layers, pitch, first);
    let (upper, upper_errors) = upper_limit(layers, pitch, first);
    // The upper limit reads the same layers, so it only says again what is wrong with one.
    let errors = if lower.errors.is_empty() {
        upper_errors
    } else {
        lower.errors
    };
    if !errors.is_empty() {
        return Combined {
            lower: 0.0,
            upper: 0.0,
            mean: 0.0,
            errors,
        };
    }
    let (rl, ru) = (lower.r, upper);
    if !positive(rl) || !positive(ru) {
        return Combined {
            lower: rl,
            upper: ru,
            mean: 0.0,
            errors: vec!["Invalid construction resistance limits.".into()],
        };
    }
    let ratio = ru / rl;
    let errors = if ratio > MAX_UPPER_TO_LOWER_RATIO {
        vec![format!("ISO 6946 §6.7.2.1: upper/lower construction resistance ratio ({ratio:.2}) exceeds {MAX_UPPER_TO_LOWER_RATIO}; the simplified combined method does not apply. Use a detailed calculation if you need a declared U-value.")]
    } else {
        vec![]
    };
    Combined {
        lower: rl,
        upper: ru,
        mean: (rl + ru) / 2.0,
        errors,
    }
}

/// `suspended`: a suspended floor, whose ventilated void can be the last layer, over bare ground. `assembly_fabric` says
/// what is wrong with the void of one.
fn layout_errors(layers: &[Layer], raw: &[Value], suspended: bool) -> Vec<String> {
    let mut errors = Vec::new();
    let n = layers.len();
    let is_cavity = |i: usize| matches!(layers[i], Layer::Cavity(_));
    if n == 0 {
        return vec!["Add at least one layer.".into()];
    }
    if n == 1 && is_cavity(0) && !suspended {
        return vec!["A cavity cannot be the only layer — add solid layers on the heated side and on the outside.".into()];
    }
    if is_cavity(0) && !(suspended && n == 1) {
        errors.push("The innermost layer cannot be a cavity — put a solid leaf against the heated space first.".into());
    }
    let void_above = !well_ventilated_indices(&layers[..n - 1]).is_empty();
    if is_cavity(n - 1) && (!suspended || void_above) {
        errors.push("The outermost layer cannot be a cavity — put a solid outer leaf last.".into());
    }
    if (0..n - 1).any(|i| is_cavity(i) && is_cavity(i + 1)) {
        errors.push("Two cavities cannot be adjacent — add a solid layer between them.".into());
    }
    for (i, layer) in layers.iter().enumerate() {
        match layer {
            Layer::Solid(s) => {
                let id = raw[i]
                    .get("materialId")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if id.trim().is_empty() {
                    errors.push(format!("Layer {}: choose a material.", i + 1));
                }
                if !positive(s.thickness) {
                    errors.push(format!(
                        "Layer {}: thickness must be greater than zero.",
                        i + 1
                    ));
                }
            }
            // The migrated cavity always states a positive gap and its emissivity; the raw
            // ventilation is the one to check.
            Layer::Cavity(c) => {
                if !matches!(
                    c.ventilation.as_deref(),
                    Some("unventilated") | Some("well_ventilated")
                ) {
                    errors.push(format!(
                        "Layer {}: cavity ventilation must be unventilated or well ventilated.",
                        i + 1
                    ));
                }
                if !positive(c.gap.unwrap_or(1.0)) {
                    errors.push(format!(
                        "Layer {}: cavity gap must be greater than zero.",
                        i + 1
                    ));
                }
            }
        }
    }
    let well = layers
        .iter()
        .filter(|l| matches!(l, Layer::Cavity(c) if c.ventilation.as_deref() == Some("well_ventilated")))
        .count();
    if well > 1 {
        errors.push(
            "Only one well ventilated cavity is supported in a single assembly stack.".into(),
        );
    }
    errors
}

/// The Annex F inputs a build-up states (`annexF_v1`), at the editor's defaults when absent.
struct AnnexInputs {
    fastener_nf: f64,
    fastener_chi: f64,
    inverted_roof: bool,
    p_mm_per_day: f64,
    f_times_x: f64,
}

impl AnnexInputs {
    fn read(annex: Option<&Value>) -> Self {
        let num = |k: &str, default: f64| {
            annex
                .and_then(|a| a.get(k))
                .and_then(Value::as_f64)
                .unwrap_or(default)
        };
        Self {
            fastener_nf: num("fastenerNf_per_m2", 0.0),
            fastener_chi: num("fastenerChi_W_per_m2K", 0.0),
            inverted_roof: annex
                .and_then(|a| a.get("invertedRoof"))
                .and_then(Value::as_bool)
                .unwrap_or(false),
            p_mm_per_day: num("p_mm_per_day", 2.5),
            f_times_x: num("f_times_x", 0.04),
        }
    }
}

/// Why a build-up's Annex F inputs cannot be used: a negative one (older editors could save one)
/// is refused, not read as no correction. Only the inputs the correction uses are checked, so an
/// unused one never blocks. Separate from the layer checks: a run keeps the stored values for an
/// invalid stack whose layers all have a material (`derive_assembly_row`) but refuses these.
pub(crate) fn annex_input_errors(envelope: &Value, element: AssemblyElement<'_>) -> Vec<String> {
    let layers: Vec<Layer> = envelope
        .pointer("/assemblySnapshot/layers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(read_layer)
        .collect();
    // A suspended floor's void takes the place of Annex F (`assembly_fabric`).
    let void = element.element_type == "BuildingElementGround"
        && element.floor_type == Some("Suspended_floor")
        && !well_ventilated_indices(&layers).is_empty();
    if void {
        return Vec::new();
    }
    let annex = AnnexInputs::read(envelope.get("annexF_v1"));
    let mut errors = Vec::new();
    let mut below = |value: f64, field: &str, fix: &str| {
        if value < 0.0 {
            errors.push(format!("{field} is below zero. {fix}"));
        }
    };
    let no_fasteners = "Enter 0 or more, or leave the value blank for no fasteners.";
    below(
        annex.fastener_nf,
        "Fasteners per square metre",
        no_fasteners,
    );
    below(annex.fastener_chi, "Heat loss per fastener", no_fasteners);
    if annex.inverted_roof && element.is_roof {
        below(
            annex.p_mm_per_day,
            "Heating-season rainfall",
            "Enter 0 or more, or leave the value blank for the default.",
        );
        below(
            annex.f_times_x,
            "Drainage / system factor (f×x)",
            "Enter 0 or more, or leave the value blank for no inverted roof.",
        );
    }
    errors
}

/// Which cavity drives the air-void correction and R₁: the only one, the one picked, or the first.
fn primary_cavity(layers: &[Layer], picked: Option<usize>) -> Option<usize> {
    let mut cavities = Vec::new();
    for (i, layer) in layers.iter().enumerate() {
        if let Layer::Cavity(c) = layer {
            if c.is_explicit_well_ventilated() {
                break;
            }
            cavities.push(i);
        }
    }
    match cavities.as_slice() {
        [] => None,
        [only] => Some(*only),
        [first, ..] => Some(picked.filter(|p| cavities.contains(p)).unwrap_or(*first)),
    }
}

/// R₁'s layer: the primary cavity, else the solid layer with the largest series resistance.
fn r1_layer(layers: &[Layer], series: &[f64], primary: Option<usize>) -> usize {
    if let Some(p) = primary {
        if matches!(layers.get(p), Some(Layer::Cavity(_))) {
            return p;
        }
    }
    let mut best = 0;
    let mut best_r = -1.0;
    for (i, layer) in layers.iter().enumerate() {
        if !matches!(layer, Layer::Solid(_)) {
            continue;
        }
        let r = series.get(i).copied().unwrap_or(0.0);
        if r > best_r {
            best_r = r;
            best = i;
        }
    }
    best
}

fn table_f1(level: u8) -> f64 {
    match level {
        1 => 0.01,
        2 => 0.04,
        _ => 0.0,
    }
}

fn u_of(r_layers: f64, pitch: f64, r_se: f64) -> (f64, f64) {
    let r_tot = r_si_for_pitch(pitch) + r_layers + r_se;
    (if r_tot > 0.0 { 1.0 / r_tot } else { 0.0 }, r_tot)
}

/// Annex F on the whole construction; the ΔU to add to the element's U (a half construction
/// takes half the corrected resistance), and the parts of the whole that fasteners and rain add.
#[allow(clippy::too_many_arguments)]
fn annex_f_delta_u(
    r_full_mean: f64,
    r_full_series: f64,
    pitch: f64,
    r_se: f64,
    half: bool,
    series_layer_r: &[f64],
    effective_len: usize,
    r1_index: usize,
    level: u8,
    annex: &AnnexInputs,
    is_roof: bool,
) -> (f64, f64, f64, f64) {
    let (u0, _) = u_of(r_full_mean, pitch, r_se);
    let (_, r_tot) = u_of(r_full_series, pitch, r_se);
    let idx = if effective_len == 0 {
        0
    } else {
        r1_index.min(effective_len - 1)
    };
    let r1 = series_layer_r.get(idx).copied().unwrap_or(0.0);
    let ratio_sq = |p: f64| p * (r1 / r_tot).powi(2);
    let du_g = {
        let d = table_f1(level);
        if !positive(r_tot) || !non_negative(r1) || !non_negative(d) {
            0.0
        } else {
            ratio_sq(d)
        }
    };
    let du_f = if annex.fastener_nf > 0.0 && annex.fastener_chi > 0.0 {
        annex.fastener_nf * annex.fastener_chi
    } else {
        0.0
    };
    let du_r = if annex.inverted_roof
        && is_roof
        && annex.p_mm_per_day > 0.0
        && annex.f_times_x > 0.0
        && r_tot > 0.0
        && r1 >= 0.0
    {
        ratio_sq(annex.p_mm_per_day * annex.f_times_x)
    } else {
        0.0
    };
    let total = du_g + du_f + du_r;
    let u_after = u0 + total;
    let for_element = if !half {
        total
    } else if total == 0.0 {
        0.0
    } else {
        let films = r_si_for_pitch(pitch) + r_se;
        let r_corrected_full = 1.0 / u_after - films;
        let u_half = |r: f64| u_of(r / 2.0, pitch, r_se).0;
        u_half(r_corrected_full) - u_half(r_full_mean)
    };
    (total, for_element, du_f, du_r)
}

/// What a build-up gives an element.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AssemblyFabric {
    /// The element's U (W/m²K), two significant figures; `None` for a ground floor (its U is the
    /// floor calculation's).
    pub u_value: Option<f64>,
    /// `thermal_resistance_construction` (a ground floor's `thermal_resistance_floor_construction`), m²K/W.
    pub thermal_resistance_construction: f64,
    /// The layers' areal heat capacity, J/(m²·K) (half for a half construction); `None` when a
    /// layer lacks ρ and c.
    pub areal_heat_capacity: Option<f64>,
    /// A suspended floor's insulation below the void (`thermal_resist_insul`), m²K/W.
    pub thermal_resist_insul: Option<f64>,
    /// A suspended floor's void height (`height_upper_surface`), m.
    pub height_upper_surface: Option<f64>,
    /// Unrounded working values, for audit and the parity test.
    pub detail: AssemblyFabricDetail,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AssemblyFabricDetail {
    pub r_lower: f64,
    pub r_upper: f64,
    pub r_mean: f64,
    pub r_series: f64,
    pub r_se: f64,
    pub u_before_rounding: f64,
    /// The ΔU added to the element's U (a half construction's share of the whole one's).
    pub delta_u_annex_f: f64,
    /// Annex F's ΔU for the whole construction; zero when no correction applies.
    pub delta_u_annex_f_total: f64,
    /// R₁'s layer and the air-void level Annex F used (`annexF_v1` states them); `None` for a
    /// suspended floor split at its void.
    pub annex_r1_index: Option<usize>,
    pub air_void_level: u8,
    /// Each calculated layer's own resistance (bridges ignored), inside to outside.
    pub layer_resistances: Vec<f64>,
}

/// The element's context the build-up's result depends on.
#[derive(Debug, Clone, Copy)]
pub struct AssemblyElement<'a> {
    /// HEM element type: a party wall or a wall to a heated space is half the construction.
    pub element_type: &'a str,
    /// Degrees from horizontal (a ground floor is 180).
    pub pitch: f64,
    /// A roof takes the inverted-roof correction.
    pub is_roof: bool,
    /// A ground floor's HEM `floor_type`: a suspended one splits at its ventilated void.
    pub floor_type: Option<&'a str>,
}

/// The fabric values of an applied build-up (`vulcan_assembly_v1`), or why it gives none: a layer
/// without its material's conductivity, an invalid stack, or a construction the simplified method
/// does not cover.
pub fn assembly_fabric(
    envelope: &Value,
    element: AssemblyElement<'_>,
) -> Result<AssemblyFabric, Vec<String>> {
    let raw: &[Value] = envelope
        .pointer("/assemblySnapshot/layers")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let annex = envelope.get("annexF_v1");
    let mut layers: Vec<Layer> = raw.iter().map(read_layer).collect();
    // The air-void level stated with the corrections sits on its cavity.
    if let Some(a) = annex {
        let index = a.get("airVoidLayerIndex").and_then(Value::as_u64);
        let level = a.get("airVoidLevel").and_then(Value::as_u64);
        if let (Some(i), Some(level)) = (index, level) {
            if let Some(Layer::Cavity(c)) = layers.get_mut(i as usize) {
                c.air_void_override = u8::try_from(level).ok();
            }
        }
    }
    let annex_inputs = AnnexInputs::read(annex);
    let picked = envelope
        .pointer("/assemblySnapshot/annexFPrimaryCavityLayerIndex")
        .map(|v| v.as_u64().map(|i| i as usize))
        .unwrap_or_else(|| {
            annex
                .and_then(|a| a.get("airVoidLayerIndex"))
                .and_then(Value::as_u64)
                .map(|i| i as usize)
        });

    let pitch = element.pitch;
    let ground = element.element_type == "BuildingElementGround";
    let half = matches!(
        element.element_type,
        "BuildingElementPartyWall" | "BuildingElementAdjacentConditionedSpace"
    );
    let suspended = ground && element.floor_type == Some("Suspended_floor");

    let mut errors = layout_errors(&layers, raw, suspended);
    // A suspended floor's ventilated void splits the deck (R_f) from the insulation below (R_g).
    let mut void_split: Option<(usize, Option<f64>)> = None;
    if suspended {
        let indices = well_ventilated_indices(&layers);
        match indices.first() {
            None => errors.push(
                "Suspended floors need one well ventilated cavity to mark the underfloor void."
                    .into(),
            ),
            Some(&index) => {
                let Layer::Cavity(c) = &layers[index] else {
                    unreachable!()
                };
                let height = c.physical_thickness();
                void_split = Some((index, height));
                if indices.len() > 1 {
                    errors.push("Only one ventilated underfloor void is supported in a suspended-floor assembly.".into());
                } else {
                    if index == 0 {
                        errors.push("Add at least one floor-construction layer above the ventilated underfloor void.".into());
                    }
                    if !height.is_some_and(|h| h > 0.0) {
                        errors.push("Enter a gap above 0 for the ventilated underfloor void: the gap gives the upper surface height.".into());
                    }
                }
            }
        }
    }
    // A layer the calculations cannot read is said once, here.
    if !errors.is_empty() {
        return Err(errors);
    }
    let calc_layers: &[Layer] = match void_split {
        Some((index, _)) => &layers[..index],
        None => &layers,
    };
    let ht = heat_transfer(calc_layers, pitch);
    let iso = combined(calc_layers, pitch, 1);
    let series = series_only(calc_layers, pitch);
    let mut all_errors = iso.errors;
    let (r_mean, r_series) = if half {
        (iso.mean / 2.0, series.r / 2.0)
    } else {
        (iso.mean, series.r)
    };
    let (u, _) = u_of(r_mean, pitch, ht.r_se);
    // Ground insulation below the void: the combined method on the layers below it.
    let mut r_g = 0.0;
    if let Some((index, _)) = void_split {
        let below = &layers[index + 1..];
        if !below.is_empty() {
            let g = combined(below, pitch, index + 2);
            all_errors.extend(g.errors.iter().cloned());
            r_g = g.mean;
        }
    }
    if !all_errors.is_empty() {
        return Err(all_errors);
    }
    if !positive(r_mean) || !positive(u) {
        return Err(vec!["Invalid U-value".into()]);
    }
    let annex_errors = annex_input_errors(envelope, element);
    if !annex_errors.is_empty() {
        return Err(annex_errors);
    }
    let mut annex_r1_index = None;
    let mut air_void_level = 0;
    let annex_f = if ground && void_split.is_some() {
        None
    } else {
        let primary = primary_cavity(&layers, picked);
        let level = primary
            .and_then(|p| match &layers[p] {
                Layer::Cavity(c) => Some(c.air_void_override.unwrap_or(0)),
                Layer::Solid(_) => None,
            })
            .unwrap_or(0);
        let r1 = r1_layer(&layers, &series.layer_resistances, primary);
        annex_r1_index = Some(r1);
        air_void_level = level;
        Some(annex_f_delta_u(
            iso.mean,
            series.r,
            pitch,
            ht.r_se,
            half,
            &series.layer_resistances,
            ht.layers.len(),
            r1,
            level,
            &annex_inputs,
            element.is_roof,
        ))
    };
    let (delta_u_total, delta_u, fasteners, rain) = annex_f.unwrap_or_default();

    // HEM convention: R reproduces the final U where a ΔU or a non-default R_se applies.
    let rounded_r = round2(r_mean);
    let hem_convention = delta_u != 0.0 || ht.r_se != DEFAULT_R_SE;
    let u_final = if hem_convention {
        u_of(r_mean, pitch, ht.r_se).0 + delta_u
    } else {
        u_of(rounded_r, pitch, ht.r_se).0
    };
    let r_write = if hem_convention {
        round2(1.0 / u_final - r_si_for_pitch(pitch) - r_se_default())
    } else {
        rounded_r
    };
    if !(r_write.is_finite() && r_write > 0.0) {
        // Layers that round to no resistance are at fault themselves; else the larger correction is.
        let is_corrected = rounded_r > 0.0 && fasteners.max(rain) > 0.0;
        return Err(vec![if is_corrected && fasteners >= rain {
            "The fasteners let through more heat than the layers hold back. Check the number of fasteners and the heat loss per fastener."
        } else if is_corrected {
            "The rain takes more heat than the layers hold back. Check the heating-season rainfall and the drainage factor."
        } else if calc_layers.len() == 1 {
            "Layer 1 holds back almost no heat. Check its thickness and conductivity, or add the other layers."
        } else {
            "The layers hold back almost no heat. Check the thickness and conductivity of each layer, or add the missing layers."
        }
        .into()]);
    }

    let areal = ht
        .layers
        .iter()
        .try_fold(0.0, |sum, layer| match layer {
            Layer::Solid(s) => s.areal_heat_capacity().map(|c| sum + c),
            Layer::Cavity(_) => Ok(sum),
        })
        .ok()
        .map(|c| if half { c / 2.0 } else { c });

    Ok(AssemblyFabric {
        u_value: (!ground).then(|| round_two_sf(u_final)),
        thermal_resistance_construction: r_write,
        areal_heat_capacity: areal,
        thermal_resist_insul: suspended.then(|| round2(r_g)),
        height_upper_surface: void_split.and_then(|(_, h)| h).map(round2),
        detail: AssemblyFabricDetail {
            r_lower: iso.lower,
            r_upper: iso.upper,
            r_mean,
            r_series,
            r_se: ht.r_se,
            u_before_rounding: u_final,
            delta_u_annex_f: delta_u,
            delta_u_annex_f_total: delta_u_total,
            annex_r1_index,
            air_void_level,
            layer_resistances: series.layer_resistances.clone(),
        },
    })
}

type Row = std::collections::BTreeMap<String, Value>;

fn cell_number(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => crate::builder::parse_finite(s),
        _ => None,
    }
}

/// The number of the first layer that has no material, or whose studs have none: the library does not
/// have it, or none is chosen yet (the editor's `lacksMaterial`).
pub(crate) fn layer_without_material(envelope: &Value) -> Option<usize> {
    let blank = |v: &Value, key: &str| {
        v.get(key)
            .and_then(Value::as_str)
            .is_none_or(|id| id.trim().is_empty())
    };
    envelope
        .pointer("/assemblySnapshot/layers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .position(|layer| {
            layer.get("kind").and_then(Value::as_str) != Some("cavity")
                && (blank(layer, "materialId")
                    || layer
                        .get("repeatingBridges")
                        .and_then(Value::as_array)
                        .is_some_and(|b| b.iter().any(|b| blank(b, "bridgeMaterialId"))))
        })
        .map(|index| index + 1)
}

/// The values an element row's applied build-up gives it, in its `extra_json`, in place of any it
/// stores: U and R (a ground floor's R_f, R_g and void height), the construction basis, and the
/// areal heat capacity as the target takes it (`areal`, `None` where no pinned wrapper was
/// checked). The converter's working copy of the build-up also takes the resistance and heat
/// capacity, for the existing-building wall layers. A layer with no
/// material is refused by its number: the row's own values are not those of its layers. A build-up
/// whose layers give no value for another reason (a material without its conductivity, an invalid
/// stack) leaves the row's own values; its heat capacity still follows the target's scale
/// (`derive_assembly_areal_heat_capacity`). A value the user typed sets the build-up aside
/// (`_vulcan_assembly_v1_overridden`), so this never sees it.
pub(crate) fn derive_assembly_row(
    row: &Row,
    areal: Option<crate::ArealHeatCapacityInput>,
) -> Result<Option<Row>, Vec<String>> {
    let Some(extra) = row.get("extra_json").and_then(Value::as_object) else {
        return Ok(None);
    };
    let Some(envelope) = extra.get("vulcan_assembly_v1") else {
        return Ok(None);
    };
    // The schema type, so an alias ("Floor", "Party") takes its element's rule.
    let element_type = crate::builder::map_csv_type_to_schema_type(
        row.get("Type").and_then(Value::as_str).unwrap_or_default(),
    );
    let element_type = element_type.as_str();
    let ground = element_type == "BuildingElementGround";
    let pitch = if ground {
        180.0
    } else {
        cell_number(row.get("pitch")).unwrap_or(90.0)
    };
    let floor_type = row
        .get("floor_type")
        .or_else(|| extra.get("floor_type"))
        .and_then(Value::as_str);
    let element = AssemblyElement {
        element_type,
        pitch,
        // The editor's `inferOpaqueSubtype`: below 60° heat flows upwards (a roof), and a flat
        // opaque element is a roof.
        is_roof: (pitch > 0.0 && pitch < 60.0)
            || (element_type == "BuildingElementOpaque" && pitch == 0.0),
        floor_type,
    };
    let annex_errors = annex_input_errors(envelope, element);
    if !annex_errors.is_empty() {
        return Err(annex_errors);
    }
    let fabric = match assembly_fabric(envelope, element) {
        Ok(fabric) => fabric,
        Err(errors) if layer_without_material(envelope).is_some() => return Err(errors),
        Err(_) => {
            return Ok(crate::target_mappings::derive_assembly_areal_heat_capacity(
                row,
                areal,
                element_type,
            ))
        }
    };
    let mut extra = extra.clone();
    if ground {
        extra.insert(
            "thermal_resistance_floor_construction".into(),
            fabric.thermal_resistance_construction.into(),
        );
        if let Some(r_g) = fabric.thermal_resist_insul {
            extra.insert("thermal_resist_insul".into(), r_g.into());
        }
        if let Some(h) = fabric.height_upper_surface {
            extra.insert("height_upper_surface".into(), h.into());
        }
    } else {
        let party = element_type == "BuildingElementPartyWall";
        if party {
            // HEM takes a party wall's R; a U without its meaning is an error on every target. A
            // stated whole-wall U is not the layers' to replace.
            if extra.get("u_value_interpretation").and_then(Value::as_str) != Some("whole_wall") {
                extra.remove("u_value");
            }
        } else if let Some(u) = fabric.u_value {
            extra.insert("u_value".into(), u.into());
        }
        extra.insert(
            "thermal_resistance_construction".into(),
            fabric.thermal_resistance_construction.into(),
        );
        let half = party || element_type == "BuildingElementAdjacentConditionedSpace";
        extra.insert(
            "construction_basis".into(),
            (if half { "half" } else { "full" }).into(),
        );
    }
    let mut working = envelope.clone();
    working["thermalResistanceConstruction_m2K_W"] = fabric.thermal_resistance_construction.into();
    if let Some(a) = fabric.areal_heat_capacity {
        working["arealHeatCapacity_J_m2K"] = round2(a).into();
        if let Some(input) = areal {
            let value = if input.takes_number(element_type) {
                Value::from(js_round(a) as i64)
            } else {
                Value::from(input.nearest_class(a))
            };
            extra.insert("areal_heat_capacity".into(), value);
        }
    }
    extra.insert("vulcan_assembly_v1".into(), working);
    let mut row = row.clone();
    row.insert("extra_json".into(), Value::Object(extra));
    Ok(Some(row))
}

/// The values `derive_assembly_row` replaces, with the words a notice names them by.
const DERIVED_VALUES: [(&str, &str); 6] = [
    ("u_value", "U-value"),
    ("thermal_resistance_construction", "construction resistance"),
    (
        "thermal_resistance_floor_construction",
        "floor construction resistance",
    ),
    (
        "thermal_resist_insul",
        "insulation resistance below the void",
    ),
    ("height_upper_surface", "void height"),
    ("areal_heat_capacity", "areal heat capacity"),
];

/// Marks the converter's working copy of an element whose build-up the run refuses (E074).
pub(crate) const BUILD_UP_REFUSED: &str = "_vulcan_build_up_refused";

/// Whether an element's `key` is its build-up, or a value its build-up gives it.
pub(crate) fn of_build_up(key: &str) -> bool {
    key == "vulcan_assembly_v1" || DERIVED_VALUES.iter().any(|(derived, _)| *derived == key)
}

fn shown(v: &Value) -> String {
    v.as_str().map_or_else(|| v.to_string(), str::to_string)
}

/// Every element row of the CSV with its build-up's values (`derive_assembly_row`). Returns a
/// warning for each element whose stored values differed, naming each change: the editor corrects
/// them on open, and a batch or CLI run would otherwise change them silently.
pub(crate) fn derive_assembly_rows(
    csv: &mut std::collections::BTreeMap<String, Vec<Row>>,
    areal: Option<crate::ArealHeatCapacityInput>,
) -> (
    Vec<crate::finalization::SchemaOmission>,
    Vec<(String, String, String)>,
) {
    let mut warnings = Vec::new();
    // (zone, element name, message) for each element whose layers or Annex F inputs the run refuses.
    let mut refused = Vec::new();
    for rows in csv.values_mut() {
        for row in rows.iter_mut() {
            let cell = |key| row.get(key).and_then(Value::as_str).unwrap_or_default();
            let derived = match derive_assembly_row(row, areal) {
                Ok(Some(derived)) => derived,
                Ok(None) => continue,
                Err(errors) => {
                    let (zone, name) = (cell("Zone"), cell("Name"));
                    for e in errors {
                        refused.push((zone.to_string(), name.to_string(), format!("{name}: {e}")));
                    }
                    // Nothing reads the refused build-up or a value stored from it, so no other
                    // message is about it.
                    if let Some(extra) = row.get_mut("extra_json").and_then(Value::as_object_mut) {
                        extra.retain(|key, _| !of_build_up(key));
                        extra.insert(BUILD_UP_REFUSED.into(), true.into());
                    }
                    continue;
                }
            };
            let changes: Vec<String> = DERIVED_VALUES
                .iter()
                .filter_map(|(key, label)| {
                    let old = row.get("extra_json")?.get(*key)?;
                    let new = derived["extra_json"].get(*key)?;
                    let same = match (cell_number(Some(old)), cell_number(Some(new))) {
                        (Some(a), Some(b)) => (a - b).abs() <= 1e-6,
                        _ => old == new,
                    };
                    (!same).then(|| format!("{label} {} → {}", shown(old), shown(new)))
                })
                .collect();
            if !changes.is_empty() {
                let (name, zone) = (cell("Name"), cell("Zone"));
                warnings.push(crate::finalization::SchemaOmission { row_path: None, condition: None,
                    label: None,
                    code: crate::target_mappings::TARGET_INPUT_WARNING.into(),
                    path: crate::json_pointer(&["Zone", zone, "BuildingElement", name]),
                    message: format!(
                        "{name} takes its values from its layers, not the stored ones: {}. Open and save the model to store the values from the layers.",
                        changes.join(", ")
                    ),
                });
            }
            *row = derived;
        }
    }
    (warnings, refused)
}

#[cfg(test)]
mod tests {
    //! The host repository holds the parity table against the editor's TypeScript; these check
    //! the rule on worked cases.
    use super::*;
    use serde_json::json;

    fn layer(lambda: f64, thickness: f64) -> Value {
        json!({"kind": "solid", "materialId": "m", "thickness_m": thickness, "lambda_W_mK": lambda,
            "density_kg_m3": 1000.0, "specific_heat_J_kg_K": 1000.0})
    }

    fn envelope(layers: Vec<Value>) -> Value {
        json!({"schemaVersion": 1, "assemblySnapshot": {"layers": layers}})
    }

    fn element(element_type: &str) -> AssemblyElement<'_> {
        AssemblyElement {
            element_type,
            pitch: 90.0,
            is_roof: false,
            floor_type: None,
        }
    }

    const WALL: [(f64, f64); 3] = [(0.25, 0.0125), (0.04, 0.1), (0.8, 0.1)];

    fn wall() -> Value {
        envelope(WALL.iter().map(|(l, t)| layer(*l, *t)).collect())
    }

    #[test]
    fn layers_in_series_give_r_to_two_decimals_and_u_to_two_figures() {
        // R = 0.05 + 2.5 + 0.125 = 2.675 → 2.68; U = 1 / (1/7.63 + 2.68 + 0.04) = 0.3507 → 0.35.
        let fabric = assembly_fabric(&wall(), element("BuildingElementOpaque")).unwrap();
        assert_eq!(fabric.thermal_resistance_construction, 2.68);
        assert_eq!(fabric.u_value, Some(0.35));
        // ρ·c = 1e6 J/(m³·K) over 0.2125 m.
        assert!((fabric.areal_heat_capacity.unwrap() - 212_500.0).abs() < 1e-6);
    }

    #[test]
    fn a_party_wall_is_half_the_construction() {
        let fabric = assembly_fabric(&wall(), element("BuildingElementPartyWall")).unwrap();
        assert_eq!(fabric.thermal_resistance_construction, 1.34);
        assert!((fabric.areal_heat_capacity.unwrap() - 106_250.0).abs() < 1e-6);
    }

    #[test]
    fn a_ventilated_cavity_sets_r_se_and_r_reproduces_the_final_u() {
        let mut layers: Vec<Value> = WALL[..2].iter().map(|(l, t)| layer(*l, *t)).collect();
        layers.push(json!({"kind": "cavity", "ventilation": "well_ventilated", "gap_thickness_m": 0.05, "surface_emissivity": "high"}));
        layers.push(layer(0.8, 0.1));
        let fabric = assembly_fabric(&envelope(layers), element("BuildingElementOpaque")).unwrap();
        // R = 2.55 with R_se 0.13: U = 1 / (1/7.63 + 2.55 + 0.13); HEM's R_se is 1/24.14.
        let u = 1.0 / (1.0 / 7.63 + 2.55 + 0.13);
        assert_eq!(fabric.u_value, Some(round_two_sf(u)));
        assert_eq!(
            fabric.thermal_resistance_construction,
            round2(1.0 / u - 1.0 / 7.63 - 1.0 / 24.14)
        );
    }

    #[test]
    fn a_negative_annex_input_is_refused_by_name() {
        let with = |annex: Value| {
            let mut e = wall();
            e["annexF_v1"] = annex;
            e
        };
        let roof = || AssemblyElement {
            is_roof: true,
            pitch: 30.0,
            ..element("BuildingElementOpaque")
        };
        let wall_el = || element("BuildingElementOpaque");
        let err = |e: &Value, el| assembly_fabric(e, el).unwrap_err();
        assert_eq!(
            err(&with(json!({"fastenerNf_per_m2": -1.0})), wall_el()),
            ["Fasteners per square metre is below zero. Enter 0 or more, or leave the value blank for no fasteners."]
        );
        assert_eq!(
            err(&with(json!({"fastenerChi_W_per_m2K": -0.1})), wall_el()),
            ["Heat loss per fastener is below zero. Enter 0 or more, or leave the value blank for no fasteners."]
        );
        let inverted = |k: &str| with(json!({"invertedRoof": true, k: -1.0}));
        assert_eq!(
            err(&inverted("p_mm_per_day"), roof()),
            ["Heating-season rainfall is below zero. Enter 0 or more, or leave the value blank for the default."]
        );
        assert_eq!(
            err(&inverted("f_times_x"), roof()),
            ["Drainage / system factor (f×x) is below zero. Enter 0 or more, or leave the value blank for no inverted roof."]
        );
        // Unused: not an inverted roof, or not a roof. Zero is valid.
        assert!(assembly_fabric(&with(json!({"p_mm_per_day": -1.0})), roof()).is_ok());
        assert!(assembly_fabric(&inverted("f_times_x"), wall_el()).is_ok());
        assert!(assembly_fabric(&with(json!({"fastenerNf_per_m2": 0.0})), wall_el()).is_ok());
    }

    fn row(extra: Value) -> Row {
        [
            ("Type".to_string(), json!("BuildingElementOpaque")),
            ("pitch".to_string(), json!("90")),
            ("extra_json".to_string(), extra),
        ]
        .into_iter()
        .collect()
    }

    #[test]
    fn the_converter_takes_the_layers_values_over_stored_ones() {
        let input = crate::ConversionProfile::PythonFhsA9.areal_heat_capacity_input();
        let stored = json!({"u_value": 0.8, "thermal_resistance_construction": 0.44,
            "areal_heat_capacity": "Light", "vulcan_assembly_v1": wall()});
        let derived = derive_assembly_row(&row(stored), input).unwrap().unwrap();
        let extra = &derived["extra_json"];
        assert_eq!(extra["u_value"], json!(0.35));
        assert_eq!(extra["thermal_resistance_construction"], json!(2.68));
        assert_eq!(extra["construction_basis"], json!("full"));
        // 212 500 J/(m²K) is nearest the full-depth "Very light" (240 000).
        assert_eq!(extra["areal_heat_capacity"], json!("Very light"));
    }

    fn typed_row(element_type: &str, pitch: &str, extra: Value) -> Row {
        let mut row = row(extra);
        row.insert("Type".into(), json!(element_type));
        row.insert("pitch".into(), json!(pitch));
        row
    }

    #[test]
    fn a_ground_floor_takes_r_f_r_g_and_void_height_from_its_layers() {
        // Deck 0.1 m of λ 0.5 (R 0.2), a 0.3 m ventilated void, 0.1 m of λ 0.04 below (R 2.5).
        let layers = vec![
            layer(0.5, 0.1),
            json!({"kind": "cavity", "ventilation": "well_ventilated", "gap_thickness_m": 0.3, "surface_emissivity": "high"}),
            layer(0.04, 0.1),
        ];
        let stored = json!({"thermal_resistance_floor_construction": 1.0, "thermal_resist_insul": 1.0,
            "height_upper_surface": 0.5, "floor_type": "Suspended_floor", "vulcan_assembly_v1": envelope(layers)});
        // "Floor" is the CSV alias of a ground floor.
        for element_type in ["BuildingElementGround", "Floor"] {
            let derived = derive_assembly_row(&typed_row(element_type, "", stored.clone()), None)
                .unwrap()
                .unwrap();
            let extra = &derived["extra_json"];
            assert_eq!(extra["thermal_resistance_floor_construction"], json!(0.2));
            assert_eq!(extra["thermal_resist_insul"], json!(2.5));
            assert_eq!(extra["height_upper_surface"], json!(0.3));
            assert!(extra.get("u_value").is_none(), "{extra}");
        }
    }

    fn csv_of(row: Row) -> std::collections::BTreeMap<String, Vec<Row>> {
        let mut row = row;
        row.insert("Zone".into(), json!("Zone 1"));
        row.insert("Name".into(), json!("Wall (2)"));
        [("Exposed Elements".to_string(), vec![row])]
            .into_iter()
            .collect()
    }

    /// A timber floor over bare ground: 20 mm at λ 0.13 is R 0.15, and nothing holds back heat below the void.
    #[test]
    fn a_suspended_floor_can_end_at_its_void() {
        let void = |ventilation: &str| json!({"kind": "cavity", "ventilation": ventilation, "gap_thickness_m": 0.18, "surface_emissivity": "high"});
        let floor = AssemblyElement {
            pitch: 180.0,
            floor_type: Some("Suspended_floor"),
            ..element("BuildingElementGround")
        };
        let of = |layers: Vec<Value>, element| assembly_fabric(&envelope(layers), element);
        let deck = || layer(0.13, 0.02);
        let fabric = of(vec![deck(), void("well_ventilated")], floor).unwrap();
        assert_eq!(fabric.thermal_resistance_construction, 0.15);
        assert_eq!(fabric.thermal_resist_insul, Some(0.0));
        assert_eq!(fabric.height_upper_surface, Some(0.18));
        // The deck is the same with a layer on the ground.
        let covered = of(
            vec![deck(), void("well_ventilated"), layer(0.035, 0.06)],
            floor,
        )
        .unwrap();
        assert_eq!(covered.thermal_resistance_construction, 0.15);

        // Told what is wrong, and never to put a layer below the void.
        assert_eq!(
            of(vec![deck(), void("unventilated")], floor).unwrap_err(),
            ["Suspended floors need one well ventilated cavity to mark the underfloor void."]
        );
        assert_eq!(
            of(vec![void("well_ventilated")], floor).unwrap_err()[0],
            "Add at least one floor-construction layer above the ventilated underfloor void."
        );
        let outer = "The outermost layer cannot be a cavity — put a solid outer leaf last.";
        let below = vec![
            deck(),
            void("well_ventilated"),
            deck(),
            void("unventilated"),
        ];
        assert!(of(below, floor).unwrap_err().iter().any(|e| e == outer));
        let wall = of(
            vec![deck(), void("well_ventilated")],
            element("BuildingElementOpaque"),
        );
        assert!(wall.unwrap_err().iter().any(|e| e == outer));
    }

    /// 1 mm of concrete (λ 2) is 0.0005 m²K/W, which is 0 to the two decimals that HEM takes.
    #[test]
    fn layers_that_hold_back_no_heat_say_what_to_check() {
        let thin = || layer(2.0, 0.001);
        let of = |layers: Vec<Value>, annex: Value, element: AssemblyElement<'_>| {
            let mut wall = envelope(layers);
            wall["annexF_v1"] = annex;
            assembly_fabric(&wall, element).unwrap_err().join(" ")
        };
        assert_eq!(
            of(vec![thin()], json!({}), element("BuildingElementOpaque")),
            "Layer 1 holds back almost no heat. Check its thickness and conductivity, or add the other layers."
        );
        assert_eq!(
            of(vec![thin(), thin()], json!({}), element("BuildingElementOpaque")),
            "The layers hold back almost no heat. Check the thickness and conductivity of each layer, or add the missing layers."
        );
        // 0.1 m at λ 0.5 is 0.2 m²K/W, U 2.7; 10 fasteners of 1 W/K add 10, and R is below 0.
        assert!(of(
            vec![layer(0.5, 0.1)],
            json!({"fastenerNf_per_m2": 10.0, "fastenerChi_W_per_m2K": 1.0}),
            element("BuildingElementOpaque")
        )
        .starts_with("The fasteners let through more heat"));
        assert!(of(
            vec![layer(0.5, 0.1)],
            json!({"invertedRoof": true, "p_mm_per_day": 100.0, "f_times_x": 1.0, "fastenerNf_per_m2": 4.0, "fastenerChi_W_per_m2K": 0.001}),
            AssemblyElement {
                pitch: 0.0,
                is_roof: true,
                ..element("BuildingElementOpaque")
            }
        )
        .starts_with("The rain takes more heat"));
    }

    #[test]
    fn a_saved_negative_annex_input_refuses_the_run_and_names_the_element() {
        let mut stored_wall = wall();
        stored_wall["annexF_v1"] = json!({"fastenerChi_W_per_m2K": -0.1});
        let stored = json!({"u_value": 0.8, "vulcan_assembly_v1": stored_wall});
        let mut csv = csv_of(row(stored));
        let (_, refused) = derive_assembly_rows(&mut csv, None);
        assert_eq!(
            refused,
            [(
                "Zone 1".to_string(),
                "Wall (2)".to_string(),
                "Wall (2): Heat loss per fastener is below zero. Enter 0 or more, or leave the value blank for no fasteners.".to_string()
            )]
        );
        // The same wall with an invalid stack still keeps its stored U, as before.
        let mut invalid = wall();
        invalid["assemblySnapshot"]["layers"][1]
            .as_object_mut()
            .unwrap()
            .remove("lambda_W_mK");
        let mut csv = csv_of(row(json!({"u_value": 0.8, "vulcan_assembly_v1": invalid})));
        assert!(derive_assembly_rows(&mut csv, None).1.is_empty());
    }

    #[test]
    fn a_negative_annex_input_on_a_suspended_floor_with_a_void_is_not_refused() {
        let layers = vec![
            layer(0.5, 0.1),
            json!({"kind": "cavity", "ventilation": "well_ventilated", "gap_thickness_m": 0.3, "surface_emissivity": "high"}),
            layer(0.04, 0.1),
        ];
        let mut envelope = envelope(layers);
        envelope["annexF_v1"] = json!({"fastenerNf_per_m2": -5.0});
        let stored = json!({"floor_type": "Suspended_floor", "vulcan_assembly_v1": envelope});
        let mut csv = csv_of(typed_row("BuildingElementGround", "", stored));
        let (_, refused) = derive_assembly_rows(&mut csv, None);
        assert!(refused.is_empty(), "{refused:?}");
    }

    #[test]
    fn a_party_wall_takes_half_r_and_no_u_value() {
        let stored = json!({"u_value": 0.8, "thermal_resistance_construction": 0.44, "vulcan_assembly_v1": wall()});
        let derived =
            derive_assembly_row(&typed_row("BuildingElementPartyWall", "90", stored), None)
                .unwrap()
                .unwrap();
        let extra = derived["extra_json"].as_object().unwrap();
        assert_eq!(extra["thermal_resistance_construction"], json!(1.34));
        assert_eq!(extra["construction_basis"], json!("half"));
        // HEM takes its R; a U without its meaning would be an error.
        assert!(!extra.contains_key("u_value"), "{extra:?}");
        // A stated whole-wall U is not the layers' to replace.
        let whole = json!({"u_value": 0.5, "u_value_interpretation": "whole_wall", "vulcan_assembly_v1": wall()});
        let derived =
            derive_assembly_row(&typed_row("BuildingElementPartyWall", "90", whole), None)
                .unwrap()
                .unwrap();
        assert_eq!(derived["extra_json"]["u_value"], json!(0.5));
    }

    #[test]
    fn a_csv_alias_takes_its_elements_rule() {
        // "Party" is a partition next to heated space: half the construction.
        let derived = derive_assembly_row(
            &typed_row("Party", "90", json!({"vulcan_assembly_v1": wall()})),
            None,
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            derived["extra_json"]["thermal_resistance_construction"],
            json!(1.34)
        );
        assert_eq!(derived["extra_json"]["construction_basis"], json!("half"));
    }

    #[test]
    fn a_build_up_without_conductivities_keeps_the_stored_values() {
        let mut envelope = wall();
        envelope["assemblySnapshot"]["layers"][1]
            .as_object_mut()
            .unwrap()
            .remove("lambda_W_mK");
        let stored = json!({"u_value": 0.8, "vulcan_assembly_v1": envelope});
        assert!(derive_assembly_row(&row(stored), None).unwrap().is_none());
    }

    #[test]
    fn a_layer_with_one_fault_is_said_once() {
        let errors = |change: &dyn Fn(&mut serde_json::Map<String, Value>)| {
            let mut layers: Vec<Value> = WALL.iter().map(|(l, t)| layer(*l, *t)).collect();
            change(layers[1].as_object_mut().unwrap());
            assembly_fabric(&envelope(layers), element("BuildingElementOpaque"))
                .err()
                .unwrap()
        };
        assert_eq!(
            errors(&|l| {
                l.remove("lambda_W_mK");
                l.insert("materialId".into(), json!(""));
            }),
            ["Layer 2: choose a material."]
        );
        assert_eq!(
            errors(&|l| {
                l.remove("lambda_W_mK");
            }),
            ["Layer 2: its material has no conductivity. Choose another material."]
        );
        let bridge = errors(&|l| {
            l.insert(
                "repeatingBridges".into(),
                json!([{"definition": {"mode": "fraction", "fraction": 0.15}}]),
            );
        });
        assert_eq!(
            bridge,
            ["Layer 2: Repeating bridge 1: choose a bridge material."]
        );
        // Under a floor's void, a layer keeps its number in the build-up.
        let mut layers: Vec<Value> = [(0.13, 0.02), (0.04, 0.1)]
            .iter()
            .map(|(l, t)| layer(*l, *t))
            .collect();
        layers[1].as_object_mut().unwrap().remove("lambda_W_mK");
        layers.insert(
            1,
            json!({"kind": "cavity", "ventilation": "well_ventilated", "gap_thickness_m": 0.2, "surface_emissivity": "high"}),
        );
        let floor = AssemblyElement {
            pitch: 180.0,
            floor_type: Some("Suspended_floor"),
            ..element("BuildingElementGround")
        };
        assert_eq!(
            assembly_fabric(&envelope(layers), floor).err().unwrap(),
            ["Layer 3: its material has no conductivity. Choose another material."]
        );
    }
}

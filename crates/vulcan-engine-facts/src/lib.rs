// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Values the pinned HEM:EPC engine owns, read from the extracts its own code wrote
//! (`data/engine-facts/<fact>.json`), and HEMIE's U-value of a ground floor that states none, from
//! them. The converter and the address estimate (`property-estimate`) call it, so neither holds a
//! hand copy and neither needs the engine. Each
//! extract names its `target` and `engine`. Vulcan's maintainers write them with a script that is
//! not in this repository (`PATH_RIGHTS.md`): do not edit them by hand. The converter has one
//! HEM:EPC target; a second with other pins needs a choice of extract here.

use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::f64::consts::PI;
use std::sync::OnceLock;

#[derive(Deserialize)]
pub struct FloorLimits {
    /// What HEM takes off 1/U beside the floor's construction resistance (m²K/W): the inside
    /// surface and its fixed ground layer. The rest, its virtual layer, must be above 0.
    resistances_off_one_over_u: f64,
    /// HEMIE's construction resistance of each floor type without insulation (m²K/W).
    construction_resistance: BTreeMap<String, f64>,
    /// HEMIE's conductivity of a floor's insulation when none is stated (W/m.K).
    pub insulation_thermal_conductivity: f64,
    pub soil_thermal_conductivity: f64,
    slab: Slab,
    suspended: Suspended,
    #[cfg(test)]
    cases: Vec<tests::Case>,
}

/// The surface resistances (m²K/W) in HEMIE's U-value of a slab.
#[derive(Deserialize)]
struct Slab {
    internal_surface_resistance: f64,
    external_surface_resistance: f64,
}

/// The values in HEMIE's U-value of a suspended floor.
#[derive(Deserialize)]
struct Suspended {
    internal_surface_resistance: f64,
    external_surface_resistance: f64,
    ground_insulation_resistance: f64,
    height: f64,
    vent_area_per_perimeter: f64,
    wind_speed: f64,
    shelter_factor: BTreeMap<String, f64>,
    shelter_default: String,
    /// What HEMIE adds to a wall's layers for the mean wall U-value under the floor (m²K/W).
    wall_surface_resistances: f64,
}

#[derive(Deserialize)]
struct WallLayers {
    thermal_conductivity: BTreeMap<String, f64>,
    added_insulation: Value,
    /// Region, wall type, age band: HEMIE's default layers, inside to outside.
    layers: BTreeMap<String, BTreeMap<String, BTreeMap<String, Vec<Value>>>>,
}

/// HEMIE's defaults for a blank input, and the pitches the EPC wrapper takes on a wall. The editor also
/// gets the joist or rafter depth by age band, the timber share of that layer and the mass
/// distribution class of each construction type (`defaults_json`, `hemie_band_defaults`).
#[derive(Deserialize)]
pub struct Defaults {
    /// By age band A to M: the roof insulation thickness by table column (mm).
    pub roof_insulation_mm: BTreeMap<String, Vec<f64>>,
    /// The `roof_insulation_mm` column each roof model reads.
    pub roof_insulation_column: BTreeMap<String, String>,
    /// The insulation locations that make a flat or a pitched roof cold; any other makes it warm.
    pub cold_roof_locations: BTreeMap<String, Vec<String>>,
    /// By age band A to M: a floor's insulation thickness (mm).
    pub floor_insulation_mm: Vec<f64>,
    /// By age band A to M: a roof's joist or rafter depth (mm).
    pub beam_depth_mm: Vec<f64>,
    /// The timber share of the joist or rafter layer (%).
    pub timber_area_percent: f64,
    pub heat_loss: HeatLoss,
    /// The height between storeys that is in no storey's ceiling height (m).
    pub storey_gap: f64,
    /// The distance from a window's top to its storey's ceiling (m).
    pub window_to_ceiling: f64,
    /// The floor-to-floor height of each storey below the dwelling (m).
    pub storey_below: f64,
    pub door: Door,
    /// A fully underground basement's depth (m); half of it for one partly underground.
    pub basement_depth: f64,
    /// A conservatory roof's pitch (degrees).
    pub conservatory_pitch: f64,
    /// The thermal resistance behind a wall next to a roof void (m²K/W).
    pub roof_void_resistance: f64,
    /// A heated pitched roof's areal heat capacity (J/m²K).
    pub heated_pitched_roof_heat_capacity: f64,
    pub wall_pitch: WallPitch,
    /// The design flow temperature (°C) by emitter type, as the extract writes it.
    pub design_flow_temp: BTreeMap<String, Value>,
    /// The design temperature drop over the emitters (K) by heat source type, as written.
    pub temp_diff_emit_dsgn: BTreeMap<String, Value>,
    /// The peak power (kW) of a PV array per m² of array.
    pub pv_peak_power_per_area: f64,
    /// A solar collector's aperture over its gross area, by collector type.
    pub aperture_ratio: BTreeMap<String, f64>,
}

/// What HEM's heat loss takes for a surface that states no U-value (W/m²K; resistances m²K/W).
#[derive(Deserialize)]
pub struct HeatLoss {
    /// The surface that the thermal bridges of every home are over (m²).
    pub bridged_area: f64,
    /// By age band A to M: thermal bridging over that surface.
    pub bridging: Vec<f64>,
    pub bridging_park_home: Vec<f64>,
    pub park_home_wall_u: Vec<f64>,
    pub park_home_floor_u: Vec<f64>,
    pub park_home_roof_u: Vec<f64>,
    /// A wet plastered party wall whose cavity is not both filled and sealed.
    pub party_cavity_u: f64,
    /// A door to an unheated space.
    pub sheltered_door_u: f64,
    pub curtains: f64,
    /// Both surfaces of a floor over a space, and of a roof.
    pub floor_surfaces: f64,
    pub roof_surfaces: f64,
    pub plasterboard: f64,
    /// Over the insulation of a pitched roof, and of a warm flat roof.
    pub loft_air: f64,
    pub warm_flat_air: f64,
    /// The conductivity of roof timber (W/m.K).
    pub timber: f64,
}

/// method-note: epc-uninsulated-roof. A roof with no insulation: a flat roof or loft with no
/// insulation location (HEMIE's "no insulation"), or with 0 mm stated, or with no thickness where
/// HEMIE's age-band default (`roof_insulation_mm`) is 0 (bands A to D on a flat roof,
/// a warm loft or a room-in-roof slope). HEMIE stops on a cold flat roof or a loft with 0 mm between
/// its joists or rafters (`roof.py` `lower_limit_thermal_resistance` divides by that layer's
/// resistance), gives a warm flat roof U 2.78 W/m²K, and builds a room-in-roof slope from the
/// plasterboard and the surface resistances only: about 4.9 W/m²K (5.0 with 0 mm stated). RdSAP 10
/// gives every roof with no insulation, except a thatched one, U 2.3 W/m²K, so the converter output
/// alone states this U-value for such a roof (W/m²K); HEMIE then does not calculate the roof. A
/// thatched roof, and a bay roof with no thickness (which HEMIE takes as uninsulated in every
/// band), keep HEMIE's value; a bay roof with 0 mm stated takes this one. It is never an assessor
/// value.
pub const NO_INSULATION_ROOF_U: f64 = 2.3;

/// A door's size (m) when none is stated.
#[derive(Deserialize)]
pub struct Door {
    pub width: f64,
    pub height: f64,
}

/// Wall pitches (degrees) in the EPC wrapper's schema.
#[derive(Deserialize)]
pub struct WallPitch {
    /// Up to this pitch the wrapper asks an opaque element for `is_unheated_pitched_roof`.
    pub roof_up_to: f64,
    /// A party wall's pitch, from `party_least` to `party_most`.
    pub party_least: f64,
    pub party_most: f64,
}

/// The defaults extract as written, so a value passed on keeps the extract's number form.
pub fn defaults_json() -> &'static Value {
    static FACTS: OnceLock<Value> = OnceLock::new();
    FACTS.get_or_init(|| {
        serde_json::from_str(include_str!("../../../data/engine-facts/defaults.json"))
            .expect("the engine's defaults extract")
    })
}

pub fn defaults() -> &'static Defaults {
    static FACTS: OnceLock<Defaults> = OnceLock::new();
    FACTS.get_or_init(|| {
        Defaults::deserialize(defaults_json()).expect("the engine's defaults extract")
    })
}

/// HEMIE's thermal conductivity (W/m.K) of a wall layer material.
pub fn material_conductivity(material: &str) -> Option<f64> {
    wall_layers().thermal_conductivity.get(material).copied()
}

pub fn floor_limits() -> &'static FloorLimits {
    static FACTS: OnceLock<FloorLimits> = OnceLock::new();
    FACTS.get_or_init(|| {
        serde_json::from_str(include_str!("../../../data/engine-facts/floor_limits.json"))
            .expect("the engine's floor limits extract")
    })
}

fn wall_layers() -> &'static WallLayers {
    static FACTS: OnceLock<WallLayers> = OnceLock::new();
    FACTS.get_or_init(|| {
        serde_json::from_str(include_str!("../../../data/engine-facts/wall_layers.json"))
            .expect("the engine's wall layers extract")
    })
}

/// The walls round a ground floor, as HEMIE averages them over their lengths.
pub struct WallMean {
    pub u_value: f64,
    /// m
    pub thickness: f64,
}

impl FloorLimits {
    /// HEMIE's construction resistance of a ground floor type without insulation (m²K/W).
    pub fn deck_resistance(&self, floor_type: &str) -> f64 {
        *self
            .construction_resistance
            .get(floor_type)
            .expect("the extract has every ground floor type the converter writes")
    }

    /// The U-value a ground floor must be below for HEM to take it with construction resistance `r`.
    pub fn u_value_limit(&self, r: f64) -> f64 {
        1.0 / (self.resistances_off_one_over_u + r)
    }

    /// The U-value HEMIE gives a slab that states none. Edge insulation does not change it.
    pub fn slab_u_value(&self, area: f64, perimeter: f64, walls: &WallMean, r: f64) -> f64 {
        let s = &self.slab;
        let surfaces = s.internal_surface_resistance + s.external_surface_resistance;
        floor_on_ground_u(
            self.soil_thermal_conductivity,
            2.0 * area / perimeter,
            walls.thickness + self.soil_thermal_conductivity * (surfaces + r),
        )
    }

    /// The U-value HEMIE gives a suspended floor that states none. `shelter`: the Geometry's
    /// `wind_sheltering_level`, HEMIE's default when it states none.
    pub fn suspended_u_value(
        &self,
        area: f64,
        perimeter: f64,
        walls: &WallMean,
        shelter: Option<&str>,
        r: f64,
    ) -> f64 {
        let s = &self.suspended;
        let underfloor = underfloor_transmittance(&Underfloor {
            b: 2.0 * area / perimeter,
            soil: self.soil_thermal_conductivity,
            d_g: walls.thickness
                + self.soil_thermal_conductivity
                    * (s.internal_surface_resistance
                        + s.ground_insulation_resistance
                        + s.external_surface_resistance),
            height: s.height,
            wall_u: walls.u_value,
            vent_area: s.vent_area_per_perimeter,
            wind_speed: s.wind_speed,
            shelter_factor: s.shelter_factor[shelter.unwrap_or(&s.shelter_default)],
        });
        1.0 / (r + s.internal_surface_resistance + s.external_surface_resistance + 1.0 / underfloor)
    }
}

/// The U-value and thickness (m) HEMIE reads from an external or sheltered wall's construction for
/// the floor inside it: its layers', stated or HEMIE's own, with a stated U-value in place of
/// theirs. None when the construction lacks what HEMIE needs, which the wall's own check names.
pub fn wall(construction: &Value, age_band: &str, region: &str) -> Option<WallMean> {
    let facts = wall_layers();
    let mut layers: Vec<&Value> = match construction.get("layers").and_then(Value::as_array) {
        Some(stated) => stated.iter().collect(),
        None => facts
            .layers
            .get(region)?
            .get(construction["wall_construction_type"].as_str()?)?
            .get(age_band)?
            .iter()
            .collect(),
    };
    if construction.get("layers").is_none() && construction["retrofit_insulation"] == true {
        layers.push(&facts.added_insulation);
    }
    let (mut thickness, mut r) = (0.0, 0.0);
    for layer in layers {
        let t = layer["thickness_mm"].as_f64()? / 1000.0;
        thickness += t;
        r += match layer["thermal_resistance_construction"].as_f64() {
            Some(stated) => stated,
            None => {
                let conductivity = layer["thermal_conductivity"].as_f64().or_else(|| {
                    facts
                        .thermal_conductivity
                        .get(layer["material"].as_str()?)
                        .copied()
                })?;
                t / conductivity
            }
        };
    }
    let u_value = construction["u_value"]
        .as_f64()
        .unwrap_or(1.0 / (r + floor_limits().suspended.wall_surface_resistances));
    Some(WallMean { u_value, thickness })
}

/// U of a floor on the ground from B' and an equivalent thickness d, W/(m²K). §7.1 for a slab
/// (d = d_t); §7.3.2 for a basement floor (d = d_t + 0.5·z).
/// - d < B' (uninsulated or moderately insulated): U = 2λ/(πB' + d) · ln(πB'/d + 1)
/// - d ≥ B' (well insulated): U = λ/(0.457·B' + d)
///
/// `soil` is λ. The existing-building check reads it with the engine's own value.
pub fn floor_on_ground_u(soil: f64, b: f64, d: f64) -> f64 {
    if d < b {
        2.0 * soil / (PI * b + d) * ((PI * b) / d + 1.0).ln()
    } else {
        soil / (0.457 * b + d)
    }
}

/// What `underfloor_transmittance` reads, in m, W/(m·K), W/(m²K), m²/m and m/s.
pub struct Underfloor {
    /// B', the floor's characteristic dimension.
    pub b: f64,
    /// λ, the ground's conductivity.
    pub soil: f64,
    /// d_g, the ground's equivalent thickness under the void.
    pub d_g: f64,
    pub height: f64,
    pub wall_u: f64,
    pub vent_area: f64,
    pub wind_speed: f64,
    pub shelter_factor: f64,
}

/// U_g + U_x, the heat a suspended floor's void loses to the ground and to its walls and vents,
/// W/(m²K): §7.2. The existing-building check reads it with the engine's own values
/// (`engine_facts`), the floor calculation with this module's.
pub fn underfloor_transmittance(v: &Underfloor) -> f64 {
    let b = v.b;
    // U_g = 2λ/(πB' + d_g) · ln(πB'/d_g + 1) (eq. 10, as BR 443 §9.2 cites it).
    let u_g = 2.0 * v.soil / (PI * b + v.d_g) * ((PI * b) / v.d_g + 1.0).ln();
    // U_x = 2·h·U_w/B' + 1450·ε·v·f_w/B'.
    let u_x =
        2.0 * v.height * v.wall_u / b + 1450.0 * v.vent_area * v.wind_speed * v.shelter_factor / b;
    u_g + u_x
}

const AGE_BANDS: &str = "ABCDEFGHIJKLM";

/// The index of age band `band` (A is 0) in HEMIE's age-band defaults; None for any other text.
pub fn band_index(band: &str) -> Option<usize> {
    (band.len() == 1).then(|| AGE_BANDS.find(band)).flatten()
}

/// method-note: epc-uninsulated-floor. A solid or basement
/// floor of age band A to H with no stated insulation has construction resistance 0 in HEMIE (no
/// insulation by age band, no material resistance), which the EPC wrapper and HEM reject. The
/// converter output alone gives such a floor this insulation thickness (mm): the smallest the
/// wrapper accepts for any insulation conductivity up to 1 W/m.K, under 0.02% of the floor's
/// equivalent thickness. It is never an assessor value. If DESNZ gives these floors a material
/// resistance instead, results change and this is deleted.
pub const UNINSULATED_FLOOR_MM: f64 = 0.001;

/// The construction resistance (m²K/W) HEMIE builds for a ground floor: its type's own and its
/// insulation's, by age band when the construction states none.
pub fn floor_resistance(construction: &Value, floor_type: &str, band: Option<&str>) -> Option<f64> {
    let stated = |key: &str| construction.get(key).and_then(Value::as_f64);
    let mm = stated("insulation_thickness").or_else(|| {
        band.and_then(band_index)
            .map(|i| defaults().floor_insulation_mm[i])
    })?;
    let lambda = stated("insulation_thermal_conductivity")
        .unwrap_or(floor_limits().insulation_thermal_conductivity);
    Some(floor_limits().deck_resistance(floor_type) + mm / 1000.0 / lambda)
}

/// method-note: epc-suspended-floor-shelter. A suspended floor's wind
/// sheltering level follows the shield class, Shielded to Sheltered, Normal to Average, Open to
/// Exposed, and the shield class follows the terrain class when not stated. DESNZ's method states
/// both maps; HEMIE codes only the second and otherwise sends Average. If DESNZ keeps Average,
/// delete this and the Geometry takes HEMIE's default again.
pub fn wind_sheltering_level(ventilation: &Value) -> Option<&'static str> {
    let shield = match ventilation["shield_class"].as_str() {
        Some(stated) => stated,
        None => match ventilation["terrain_class"].as_str()? {
            "OpenField" | "OpenWater" => "Open",
            "Suburban" => "Normal",
            "Urban" => "Shielded",
            _ => return None,
        },
    };
    match shield {
        "Shielded" => Some("Sheltered"),
        "Normal" => Some("Average"),
        "Open" => Some("Exposed"),
        _ => None,
    }
}
/// The U-value HEMIE works out for a slab or suspended ground floor that states none, and the U-value HEM needs
/// it to be below (W/m²K).
pub struct GroundFloorU {
    pub u_value: f64,
    pub limit: f64,
}

/// `area` (m²) and `perimeter` (m) are the floor's building part's, `walls` the part's outside walls on its lowest
/// storey, `r` the floor's construction resistance (`floor_resistance`). From the limit up, HEMIE's U-value does not
/// run (DESNZ question E145).
pub fn ground_floor_u_value(
    suspended: bool,
    area: f64,
    perimeter: f64,
    walls: &WallMean,
    shelter: Option<&str>,
    r: f64,
) -> GroundFloorU {
    let limits = floor_limits();
    GroundFloorU {
        u_value: if suspended {
            limits.suspended_u_value(area, perimeter, walls, shelter, r)
        } else {
            limits.slab_u_value(area, perimeter, walls, r)
        },
        limit: limits.u_value_limit(r),
    }
}

/// The limit of `ground_floor_u_value` when HEMIE's U-value does not run, for the address estimate; None when it runs.
pub fn small_ground_floor_limit(
    suspended: bool,
    area: f64,
    perimeter: f64,
    walls: &WallMean,
    shelter: Option<&str>,
    r: f64,
) -> Option<f64> {
    let floor = ground_floor_u_value(suspended, area, perimeter, walls, shelter, r);
    (floor.u_value >= floor.limit).then_some(floor.limit)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use serde_json::json;

    /// A whole answer of the pinned engine.
    #[derive(Deserialize)]
    pub struct Case {
        floor_type: String,
        area: f64,
        perimeter: f64,
        wall_u_value: f64,
        wall_thickness: f64,
        wind_sheltering_level: String,
        construction_resistance: f64,
        u_value: f64,
        runs: bool,
    }

    /// The converter's arithmetic over the facts gives the engine's own U-value and its own
    /// answer to whether the floor runs, for small and large floors, thick and thin walls.
    #[test]
    fn a_ground_floor_gets_the_engines_own_answers() {
        let facts = floor_limits();
        for kind in ["slab", "suspended"] {
            for runs in [true, false] {
                assert!(facts
                    .cases
                    .iter()
                    .any(|c| c.floor_type.starts_with(kind) && c.runs == runs));
            }
        }
        for c in &facts.cases {
            let walls = WallMean {
                u_value: c.wall_u_value,
                thickness: c.wall_thickness,
            };
            let r = c.construction_resistance;
            let u = match c.floor_type.as_str() {
                "suspended" => facts.suspended_u_value(
                    c.area,
                    c.perimeter,
                    &walls,
                    Some(&c.wind_sheltering_level),
                    r,
                ),
                _ => facts.slab_u_value(c.area, c.perimeter, &walls, r),
            };
            assert!((u - c.u_value).abs() < 1e-9, "{u} for {}", c.u_value);
            assert_eq!(u < facts.u_value_limit(r), c.runs, "U {u}, R {r}");
        }
    }

    /// The walls of question E145's floor: solid brick, band B.
    #[test]
    fn a_walls_u_value_and_thickness_are_its_layers() {
        let of = |construction: Value| {
            let w = wall(&construction, "B", "England").unwrap();
            (
                (w.u_value * 1000.0).round() / 1000.0,
                (w.thickness * 1e6).round() / 1e6,
            )
        };
        let brick = json!({"wall_construction_type": "solid brick"});
        assert_eq!(of(brick.clone()), (1.813, 0.25));
        let mut stated = brick.clone();
        stated["u_value"] = json!(0.5);
        assert_eq!(of(stated), (0.5, 0.25));
        let mut added = brick;
        added["retrofit_insulation"] = json!(true);
        assert_eq!(of(added), (0.555, 0.3));
        assert_eq!(
            of(
                json!({"layers": [{"material": "Brick", "thickness_mm": 385.0},
                {"thickness_mm": 25.0, "thermal_resistance_construction": 0.18, "areal_heat_capacity": 0.0}]})
            ),
            (1.176, 0.41)
        );
        assert!(wall(&json!({}), "B", "England").is_none());
    }
}

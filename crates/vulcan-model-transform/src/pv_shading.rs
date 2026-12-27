// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Close shading of a solar panel array from the drawing (method-note: pv-close-shading). The one
//! owner of the rule: the converter sends these items, and the editor shows them from
//! `TransformOutput::pv_shading`. It also owns the share of sky that HEM shading blocks, which
//! sets the SAP overshading bands of the arrays and the windows ([`southern_sky_blocked`],
//! [`windows_sky_blocked`]).
//!
//! HEM takes a panel's shading as on a window: the array is a vertical rectangle facing its bearing
//! (`hem_engine_upstream` `external_conditions.rs` `direct_shading_reduction_factor`). A side fin
//! there is a full-height plane `depth` out from that face, `distance` from its side edge, and
//! shades `depth × tan(azimuth − orientation) − distance` of the width whatever the sun's height.
//! An obstacle is an endless wall `distance` in front, `height` above the ground. A drawn wall is
//! neither: a dormer cheek stands on the sloped roof, and its height above the panel changes along
//! the slope. So Vulcan works out, for a year of hourly sun positions, the direct sun the drawn wall
//! keeps off the array (its shadow on the array's plane), and gives the HEM item the depth (fin) or
//! distance (obstacle) that keeps off the same, weighted by the direct sun on the array.
//!
//! - A wall that runs out from the array's face, beside it (a dormer cheek, a taller wall of the
//!   house, a side parapet): a side fin, `distance` the gap to the array's side edge.
//! - A wall across the array's face, in front of it and as wide as the array (a front parapet): an
//!   obstacle, `height` its top. A narrower one (a dormer front) gives none: HEM's obstacle is
//!   endless.
//! - Eaves cannot shade: the editor refuses a roof drawn past its walls.
//!
//! One item of each kind on each array (left fin, right fin, obstacle): the one that keeps off the
//! most sun. HEM takes the largest fin on each side and the deepest obstacle shade each hour, so the
//! others change nothing it does; and with one of each, its diffuse step (which reads only the last
//! combination of items it builds) reads the right one.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// The Vulcan field on an array that lists the sources the assessor switched off.
pub(crate) const OFF_KEY: &str = "_pv_shading_off";

/// One shading item worked out for an array.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PvShadingItem {
    /// The element it comes from, by its name.
    pub source: String,
    /// The HEM window shading object: `{"type": "sidefinleft" | "sidefinright", "depth",
    /// "distance"}` or `{"type": "obstacle", "height", "distance", "transparency": 0}`.
    pub shading: Value,
    /// The share of the array's direct sun the drawn wall keeps off over the year, 0 to 1.
    pub shaded: f64,
    /// The assessor switched it off (`_pv_shading_off`): not sent.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub off: bool,
}

/// Adds a drawn item to the shading an array sends, after the items its row states. A drawn fin
/// on a side where the row states one keeps the larger of the two, so HEM takes one fin a side:
/// the one that reaches further across the sky beside the array (the greater angle of its depth
/// over its distance).
// ponytail: compares the fins at the array's edge, not across its width; a wide array beside a
// deep, distant fin and a shallow, close one can take the one that shades less.
pub(crate) fn add_drawn(list: &mut Vec<Value>, item: &Value) {
    let angle = |v: &Value| {
        let n = |k: &str| v.get(k).and_then(Value::as_f64);
        Some(n("depth")?.atan2(n("distance")?))
    };
    let kind = item.get("type").and_then(Value::as_str);
    let stated = matches!(kind, Some("sidefinleft" | "sidefinright"))
        .then(|| {
            list.iter_mut()
                .find(|s| s.get("type").and_then(Value::as_str) == kind)
        })
        .flatten();
    match stated {
        Some(stated) => {
            if let (Some(drawn), Some(given)) = (angle(item), angle(stated)) {
                if drawn > given {
                    *stated = item.clone();
                }
            } else {
                list.push(item.clone());
            }
        }
        None => list.push(item.clone()),
    }
}

/// SAP's overshading band for a solar panel array, from the share of its southern sky (east to
/// west through south) that obstructions block.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SapPvOvershading {
    NoneOrVeryLittle,
    Modest,
    Significant,
    Heavy,
    Severe,
}

impl SapPvOvershading {
    /// SAP 10.2's bands: under 10%, 10% to 25%, 25% to 60%, over 60% to 80%, over 80%. A share of
    /// exactly 25% is in both of the middle two bands as SAP states them; it takes the lower one.
    pub fn of(blocked: f64) -> Self {
        match blocked {
            b if b > 0.8 => Self::Severe,
            b if b > 0.6 => Self::Heavy,
            b if b > 0.25 => Self::Significant,
            b if b >= 0.1 => Self::Modest,
            _ => Self::NoneOrVeryLittle,
        }
    }
}

/// The share of a solar panel array's southern sky (true bearings 90° to 270°) that its HEM inputs
/// block: its close shading (`shading`) and the model's distant shading (`shading_segments`), as
/// HEM takes them. Measured by angle, on a horizon chart of bearing against elevation in equal
/// steps: the mean over one-degree bearing steps of the highest obstruction's elevation over 90°,
/// averaged over nine points on the array (the middles of a 3 by 3 grid of it).
///
/// The array is HEM's: a vertical rectangle `width` by `height × sin(pitch)` from `base_height`,
/// facing `orientation360`. A side fin is a full-height strip `depth` out from that face, `distance`
/// from its side edge (a right fin on the right as you look out); it blocks the sky to the zenith
/// over the bearings it covers. An obstacle is `distance` in front, `height` above the ground, and
/// blocks to elevation atan((height − point) / distance) at every bearing in front of the array:
/// HEM's obstacle shades the sun below that elevation whatever its bearing
/// (`obstacle_shading_height`). A distant obstacle is the same at its segment's bearings, round the
/// dwelling. An overhang shades from above, not from the horizon up, so it counts for none.
/// Transparency is not taken off: a part-clear obstruction still blocks the sky. Input HEM cannot
/// read (an item or segment without its numbers, a type HEM has not) is refused by name.
pub fn southern_sky_blocked(pv: &Value, shading_segments: &[Value]) -> Result<f64, String> {
    sky_blocked(
        pv,
        shading_segments,
        "the solar panel array",
        90.0,
        Blockers::ObstaclesAndFins,
    )
}

/// What blocks the sky in [`sky_blocked`]: for a solar panel array, obstacles and side fins; for a
/// window, obstacles only, as SAP's window overshading counts the sky that obstacles block.
#[derive(Clone, Copy, PartialEq)]
enum Blockers {
    ObstaclesAndFins,
    Obstacles,
}

/// A window under this pitch (°) is a roof window. SAP gives a roof window its own fixed solar
/// access factor, outside the window overshading band; the SAP XML converter refuses one
/// (`sap_xml_converter.rs`).
pub const SAP_ROOF_WINDOW_PITCH_BELOW: f64 = 75.0;

/// SAP's overshading category for a dwelling's windows, from the share of the sky its windows see
/// that obstructions block (SAP 10.2 solar and light access factors: one category for all the
/// glazing).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SapWindowsOvershading {
    VeryLittle,
    AverageOrUnknown,
    MoreThanAverage,
    Heavy,
}

impl SapWindowsOvershading {
    /// SAP 10.2's bands: under 20%, 20% to 60%, over 60% to 80%, over 80%.
    pub fn of(blocked: f64) -> Self {
        match blocked {
            b if b > 0.8 => Self::Heavy,
            b if b > 0.6 => Self::MoreThanAverage,
            b if b >= 0.2 => Self::AverageOrUnknown,
            _ => Self::VeryLittle,
        }
    }
}

/// The share of the sky a vertical window sees (the half in front of it, 90° each side of its
/// bearing) that obstacles block, its close ones and the distant ones, measured as
/// [`southern_sky_blocked`] measures an array's southern sky (method-note:
/// sap-windows-overshading). Side fins, reveals and overhangs count for none. `what` names the
/// window in a refusal.
fn window_sky_blocked(
    window: &Value,
    shading_segments: &[Value],
    what: &str,
) -> Result<f64, String> {
    let facing = window
        .get("orientation360")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
        .ok_or_else(|| format!("{what} has no orientation360"))?;
    sky_blocked(
        window,
        shading_segments,
        what,
        facing - 90.0,
        Blockers::Obstacles,
    )
}

/// The share of sky a dwelling's windows see that obstacles block: each window's share
/// ([`window_sky_blocked`]), weighted by its area (`width` × `height`). SAP takes one overshading
/// category for all the glazing in walls; a roof window (pitch under
/// [`SAP_ROOF_WINDOW_PITCH_BELOW`]) is left out. None when the dwelling has no window in a wall. A
/// window that cannot be placed is refused by name.
pub fn windows_sky_blocked(
    windows: &[(&str, &Value)],
    shading_segments: &[Value],
) -> Result<Option<f64>, String> {
    let (mut blocked, mut area) = (0.0, 0.0);
    for (name, window) in windows {
        let what = format!("window '{name}'");
        let size = |key: &str| {
            window
                .get(key)
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
                .ok_or_else(|| format!("{what} has no {key}"))
        };
        if size("pitch")? < SAP_ROOF_WINDOW_PITCH_BELOW {
            continue;
        }
        let a = size("width")? * size("height")?;
        blocked += a * window_sky_blocked(window, shading_segments, &what)?;
        area += a;
    }
    Ok((area > 0.0).then(|| blocked / area))
}

/// The share of the sky over the 180° of bearings clockwise from `from` that a vertical
/// rectangle's HEM inputs block (`surface`: a solar panel array or a window, `what` its name in a
/// refusal; `blockers` what counts). See [`southern_sky_blocked`].
fn sky_blocked(
    surface: &Value,
    shading_segments: &[Value],
    what: &str,
    from: f64,
    blockers: Blockers,
) -> Result<f64, String> {
    let field = |key: &str| {
        surface
            .get(key)
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .ok_or_else(|| format!("{what} has no {key}"))
    };
    let (facing, base, width, height, pitch) = (
        field("orientation360")?,
        field("base_height")?,
        field("width")?,
        field("height")?,
        field("pitch")?,
    );
    let rise = height * pitch.to_radians().sin();
    let number = |v: &Value, k: &str| v.get(k).and_then(Value::as_f64).filter(|v| v.is_finite());
    // Each close shading item as (kind, distance, depth or height).
    let mut items = Vec::new();
    let listed = surface.get("shading").and_then(Value::as_array);
    for item in listed.ok_or_else(|| format!("{what} has no shading list"))? {
        let Some(kind) = item.get("type").and_then(Value::as_str) else {
            return Err(format!("{what} has a shading item with no type"));
        };
        let size = match kind {
            "overhang" | "sidefinleft" | "sidefinright" => "depth",
            // A window may have a reveal; it counts for none, as its fins do.
            "reveal" if blockers == Blockers::Obstacles => "depth",
            "obstacle" => "height",
            other => return Err(format!("{what} has a shading item of type '{other}'")),
        };
        let (Some(d), Some(v)) = (number(item, "distance"), number(item, size)) else {
            return Err(format!("{what}'s {kind} has no distance or {size}"));
        };
        if kind == "obstacle" || (blockers == Blockers::ObstaclesAndFins && kind != "overhang") {
            items.push((kind, d, v));
        }
    }
    // Each distant obstacle as (from, to, height, distance); an overhang counts for none.
    let mut distant = Vec::new();
    for segment in shading_segments {
        let (Some(from), Some(to)) = (number(segment, "start360"), number(segment, "end360"))
        else {
            return Err("a distant shading segment has no start360 or end360".to_string());
        };
        // HEM refuses a segment that ends before it starts.
        if to < from {
            return Err(format!(
                "the distant shading segment from {from}° ends before it starts, at {to}°"
            ));
        }
        let listed = match segment.get("shading") {
            None => &[][..],
            Some(Value::Array(listed)) => listed,
            Some(_) => {
                return Err(format!(
                    "the distant shading segment from {from}° has shading that is not a list"
                ))
            }
        };
        for obstacle in listed {
            let Some(kind) = obstacle.get("type").and_then(Value::as_str) else {
                return Err(format!(
                    "the distant shading segment from {from}° has a shading item with no type"
                ));
            };
            if !matches!(kind, "obstacle" | "overhang") {
                return Err(format!(
                    "the distant shading segment from {from}° has a shading item of type '{kind}'"
                ));
            }
            let (Some(h), Some(d)) = (number(obstacle, "height"), number(obstacle, "distance"))
            else {
                return Err(format!(
                    "the distant shading segment from {from}° has an {kind} with no height or distance"
                ));
            };
            if kind == "obstacle" {
                distant.push((from, to, h, d));
            }
        }
    }
    let steps = 180;
    let mut blocked = 0.0;
    for across in [1.0, 3.0, 5.0] {
        let across = across / 6.0;
        for up in [1.0, 3.0, 5.0] {
            let z = base + rise * up / 6.0;
            for i in 0..steps {
                let bearing = (from + 0.5 + i as f64).rem_euclid(360.0);
                // Off the facing, -180 to 180: positive to the right as you look out.
                let off = (bearing - facing + 540.0).rem_euclid(360.0) - 180.0;
                let front = off.abs() < 90.0;
                let mut top = 0.0_f64;
                for &(kind, d, size) in &items {
                    if !front {
                        continue;
                    }
                    if kind == "obstacle" {
                        top = top.max((size - z).atan2(d));
                    } else if (off > 0.0) == (kind == "sidefinright") {
                        let gap = d + width * if off > 0.0 { 1.0 - across } else { across };
                        if off.abs().to_radians() >= gap.atan2(size) {
                            top = std::f64::consts::FRAC_PI_2;
                        }
                    }
                }
                for &(from, to, h, d) in &distant {
                    if from <= bearing && bearing < to {
                        top = top.max((h - z).atan2(d));
                    }
                }
                blocked += top.max(0.0) / std::f64::consts::FRAC_PI_2;
            }
        }
    }
    Ok(blocked / (9 * steps) as f64)
}

type Csv = BTreeMap<String, Vec<BTreeMap<String, Value>>>;
type P3 = [f64; 3];

/// Latitude of the sun positions (degrees north): the middle of England.
const LATITUDE: f64 = 52.0;
/// Below this share of the array's direct sun kept off, a wall gives no item.
const MIN_SHADED: f64 = 0.002;

/// The array in its own frame: x to the right looking out from its face, y out from the face (down
/// the slope), z up; metres, plan origin.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Array {
    pub x0: f64,
    pub x1: f64,
    /// Back (top) edge.
    pub yb: f64,
    /// Front (low) edge.
    pub yf: f64,
    /// Height of the front edge.
    pub z: f64,
    pub tan_pitch: f64,
    /// Engine's vertical height of the array (`projected_height`, at least 0.01 m).
    pub projected_height: f64,
}

impl Array {
    fn width(&self) -> f64 {
        self.x1 - self.x0
    }
    /// Height of a point above the array's plane.
    fn above(&self, q: P3) -> f64 {
        q[2] - (self.z + (self.yf - q[1]) * self.tan_pitch)
    }
}

/// A sun position the array sees: its direction in the array's frame and its weight (the direct
/// sun on the array, kW/m² per kW/m² of a clear-sky beam).
#[derive(Debug, Clone, Copy)]
pub(crate) struct Sun {
    pub dir: P3,
    pub weight: f64,
}

impl Sun {
    /// Angle of the sun from the array's facing in plan, positive clockwise (to the right).
    pub fn azimuth_tan(&self) -> f64 {
        self.dir[0] / self.dir[1]
    }
    pub fn altitude_tan(&self) -> f64 {
        self.dir[2] / self.dir[0].hypot(self.dir[1])
    }
}

/// Hourly sun positions of a year (solar time, mid-hour) that fall on the array's face as HEM takes
/// it: sun above the horizon, within 90° of its bearing in plan (`outside_solar_beam`) and in front
/// of its plane. `bearing` is the array's true bearing, degrees clockwise from north.
pub(crate) fn suns(bearing: f64, pitch: f64) -> Vec<Sun> {
    let lat = LATITUDE.to_radians();
    let (sin_p, cos_p) = pitch.to_radians().sin_cos();
    let mut out = Vec::new();
    for day in 1..=365 {
        let decl =
            (23.45_f64 * (360.0 / 365.0 * (284.0 + day as f64)).to_radians().sin()).to_radians();
        for hour in 0..24 {
            let omega = (15.0 * (hour as f64 + 0.5 - 12.0)).to_radians();
            let up = lat.sin() * decl.sin() + lat.cos() * decl.cos() * omega.cos();
            if up <= 0.0 {
                continue;
            }
            let east = -decl.cos() * omega.sin();
            let north = lat.cos() * decl.sin() - lat.sin() * decl.cos() * omega.cos();
            // Into the array's frame: y along its bearing, x clockwise from it.
            let (sin_b, cos_b) = bearing.to_radians().sin_cos();
            let y = east * sin_b + north * cos_b;
            let x = east * cos_b - north * sin_b;
            if y <= 0.0 {
                continue;
            }
            let cos_incidence = y * sin_p + up * cos_p;
            if cos_incidence <= 0.0 {
                continue;
            }
            // Clear-sky beam (Meinel): weaker through more air.
            let air_mass = 1.0 / up.max(0.02);
            let beam = 0.7_f64.powf(air_mass.powf(0.678));
            out.push(Sun {
                dir: [x, y, up],
                weight: beam * cos_incidence,
            });
        }
    }
    out
}

/// Share of the array a vertical face keeps the sun off: the face above the array's plane, cast
/// along the sun onto that plane, over the array's area.
pub(crate) fn face_shade(array: &Array, face: &[P3], sun: &Sun) -> f64 {
    let above: Vec<P3> = clip(face, |q| array.above(q));
    if above.len() < 3 {
        return 0.0;
    }
    let [sx, sy, sz] = sun.dir;
    let towards_plane = sz + sy * array.tan_pitch;
    if towards_plane <= 0.0 {
        return 0.0;
    }
    let mut shadow: Vec<P3> = above
        .iter()
        .map(|&q| {
            let t = array.above(q).max(0.0) / towards_plane;
            [q[0] - t * sx, q[1] - t * sy, 0.0]
        })
        .collect();
    for (axis, bound, keep_above) in [
        (0, array.x0, true),
        (0, array.x1, false),
        (1, array.yb, true),
        (1, array.yf, false),
    ] {
        shadow = clip(&shadow, |q| {
            if keep_above {
                q[axis] - bound
            } else {
                bound - q[axis]
            }
        });
    }
    plan_area(&shadow) / (array.width() * (array.yf - array.yb))
}

/// The polygon's part where `side` is not negative (Sutherland-Hodgman; `side` linear).
fn clip(poly: &[P3], side: impl Fn(P3) -> f64) -> Vec<P3> {
    let mut out = Vec::new();
    for (i, &a) in poly.iter().enumerate() {
        let b = poly[(i + 1) % poly.len()];
        let (sa, sb) = (side(a), side(b));
        if sa >= 0.0 {
            out.push(a);
        }
        if (sa >= 0.0) != (sb >= 0.0) {
            let t = sa / (sa - sb);
            out.push([0, 1, 2].map(|k| a[k] + t * (b[k] - a[k])));
        }
    }
    out
}

fn plan_area(poly: &[P3]) -> f64 {
    let twice: f64 = (0..poly.len())
        .map(|i| {
            let (a, b) = (poly[i], poly[(i + 1) % poly.len()]);
            a[0] * b[1] - b[0] * a[1]
        })
        .sum();
    twice.abs() / 2.0
}

/// HEM's direct shade from a side fin, as a share of the width. HEM's right fin today shades no
/// direct sun; this is the fin as HEM intends it, mirrored.
pub(crate) fn fin_shade(array: &Array, depth: f64, distance: f64, left: bool, sun: &Sun) -> f64 {
    let tan = sun.azimuth_tan();
    if (tan < 0.0) != left || tan == 0.0 {
        return 0.0;
    }
    (depth * tan.abs() - distance).clamp(0.0, array.width()) / array.width()
}

/// HEM's direct shade from an obstacle `height` above the array's foot, as a share of its height.
pub(crate) fn obstacle_shade(array: &Array, rise: f64, distance: f64, sun: &Sun) -> f64 {
    (rise - distance * sun.altitude_tan()).clamp(0.0, array.projected_height)
        / array.projected_height
}

fn weighted(suns: &[Sun], shade: impl Fn(&Sun) -> f64) -> f64 {
    let total: f64 = suns.iter().map(|s| s.weight).sum();
    suns.iter().map(|s| s.weight * shade(s)).sum::<f64>() / total
}

/// The value in `[low, high]` at which `f` (monotonic) reaches `target`.
fn solve(target: f64, mut low: f64, mut high: f64, f: impl Fn(f64) -> f64) -> f64 {
    let rising = f(high) > f(low);
    for _ in 0..60 {
        let mid = (low + high) / 2.0;
        if (f(mid) < target) == rising {
            low = mid;
        } else {
            high = mid;
        }
    }
    (low + high) / 2.0
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// What one drawn face gives an array: its kind (`sidefinleft`, `sidefinright` or `obstacle`)
/// and its item, with the share of direct sun it keeps off. `ground_shift` takes a drawn height to
/// HEM's (above the ground).
pub(crate) fn item_for(
    array: &Array,
    face: &[P3],
    suns: &[Sun],
    ground_shift: f64,
) -> Option<(&'static str, Value, f64)> {
    let (first, other) = (
        face.first()?,
        face.iter()
            .find(|q| (q[0] - face[0][0]).hypot(q[1] - face[0][1]) > 1e-6)?,
    );
    let (dx, dy) = (other[0] - first[0], other[1] - first[1]);
    let extent = |axis: usize| {
        face.iter()
            .map(|q| q[axis])
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), v| {
                (a.min(v), b.max(v))
            })
    };
    let shaded =
        || Some(weighted(suns, |s| face_shade(array, face, s))).filter(|s| *s >= MIN_SHADED);
    if dy.abs() >= dx.abs() {
        // Runs out from the face: a side fin, beside the array.
        let x = face.iter().map(|q| q[0]).sum::<f64>() / face.len() as f64;
        let (left, distance) = if x <= array.x0 + 1e-6 {
            (true, (array.x0 - x).max(0.0))
        } else if x >= array.x1 - 1e-6 {
            (false, (x - array.x1).max(0.0))
        } else {
            return None;
        };
        let shaded = shaded()?;
        let depth = solve(shaded, 0.0, 100.0, |d| {
            weighted(suns, |s| fin_shade(array, d, distance, left, s))
        });
        let kind = if left { "sidefinleft" } else { "sidefinright" };
        let item =
            json!({"type": kind, "depth": round2(depth).max(0.01), "distance": round2(distance)});
        return Some((kind, item, shaded));
    }
    // Across the face: an obstacle, in front of the array and as wide as it.
    let (x_min, x_max) = extent(0);
    let (y_min, _) = extent(1);
    let (_, top) = extent(2);
    if y_min < array.yf - 1e-6 || x_min > array.x0 + 1e-6 || x_max < array.x1 - 1e-6 {
        return None;
    }
    let shaded = shaded()?;
    let rise = top - array.z;
    let distance = solve(shaded, 0.0, 200.0, |d| {
        weighted(suns, |s| obstacle_shade(array, rise, d, s))
    });
    let item = json!({
        "type": "obstacle",
        "height": round2(top + ground_shift),
        "distance": round2(distance),
        "transparency": 0,
    });
    Some(("obstacle", item, shaded))
}

fn number(row: &BTreeMap<String, Value>, key: &str) -> Option<f64> {
    let cell = |v: &Value| match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => crate::builder::parse_finite(s.trim()),
        _ => None,
    };
    row.get(key)
        .and_then(cell)
        .or_else(|| row.get("extra_json")?.get(key).and_then(cell))
}

/// The vertical faces the drawing has: each wall's outline in metres (a dormer cheek's drawn
/// face, a wall's shaped top, else its line from its base to its height), by name.
fn faces(csv: &Csv) -> Vec<(String, Vec<P3>)> {
    let mut out = Vec::new();
    for row in csv.get("Exposed Elements").into_iter().flatten() {
        let (Some(name), Some("BuildingElementOpaque")) = (
            row.get("Name").and_then(Value::as_str),
            row.get("Type").and_then(Value::as_str),
        ) else {
            continue;
        };
        let door = matches!(row.get("is_external_door"), Some(Value::Bool(true)))
            || row
                .get("is_external_door")
                .and_then(Value::as_str)
                .is_some_and(|s| s.eq_ignore_ascii_case("true"));
        let line = crate::builder::coords_of(row);
        if door || line.len() != 2 {
            continue;
        }
        let face = row.get("extra_json").and_then(|e| e.get("geometry_face"));
        let drawn: Option<Vec<P3>> = face
            .and_then(|f| f.get("points"))
            .and_then(Value::as_array)
            .map(|points| {
                points
                    .iter()
                    .filter_map(|p| {
                        Some([
                            p.get("x")?.as_f64()?,
                            p.get("y")?.as_f64()?,
                            p.get("z")?.as_f64()?,
                        ])
                    })
                    .collect()
            });
        let Some(base) = number(row, "base_height") else {
            continue;
        };
        let (a, b) = (line[0], line[1]);
        let along = |t: f64, h: f64| [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, base + h];
        let profile = |key: &str| -> Option<Vec<(f64, f64)>> {
            let mut points: Vec<(f64, f64)> = face?
                .get(key)?
                .as_array()?
                .iter()
                .map(|p| Some((p.get("t")?.as_f64()?, p.get("h")?.as_f64()?)))
                .collect::<Option<_>>()?;
            points.sort_by(|p, q| p.0.total_cmp(&q.0));
            (points.len() >= 2).then_some(points)
        };
        let outline = match (drawn, profile("top_profile")) {
            (Some(points), _) if points.len() >= 3 => points,
            (_, Some(top)) => {
                let bottom = profile("bottom_profile").unwrap_or(vec![(0.0, 0.0), (1.0, 0.0)]);
                top.iter()
                    .map(|&(t, h)| along(t, h))
                    .chain(bottom.iter().rev().map(|&(t, h)| along(t, h)))
                    .collect()
            }
            _ => {
                let Some(height) = number(row, "height") else {
                    continue;
                };
                vec![
                    along(0.0, 0.0),
                    along(1.0, 0.0),
                    along(1.0, height),
                    along(0.0, height),
                ]
            }
        };
        out.push((name.to_string(), outline));
    }
    out
}

/// Each array's items, by array name. `north_offset` turns a true bearing into a plan one;
/// `ground_shift` takes a drawn height to HEM's. An Off list that is not a list of names is E055.
pub(crate) fn derive(
    csv: &Csv,
    north_offset: f64,
    ground_shift: f64,
) -> Result<BTreeMap<String, Vec<PvShadingItem>>, crate::builder::BuildError> {
    let faces = faces(csv);
    let mut out = BTreeMap::new();
    for row in csv.get("On-Site Generation").into_iter().flatten() {
        let Some(name) = row.get("Name").and_then(Value::as_str) else {
            continue;
        };
        let off: Vec<&str> = match row.get("extra_json").and_then(|e| e.get(OFF_KEY)) {
            None | Some(Value::Null) => Some(Vec::new()),
            Some(Value::Array(names)) => names.iter().map(Value::as_str).collect::<Option<_>>(),
            Some(_) => None,
        }
        .ok_or_else(|| {
            crate::builder::BuildError::new(
                "E055",
                &format!(
                    "The saved file holds a list of turned-off close shading for solar panel \
                     array '{name}' that Vulcan cannot read. Delete the array and draw the array again."
                ),
            )
        })?;
        let (Some(bearing), Some(pitch), Some(base)) = (
            number(row, "orientation360"),
            number(row, "pitch"),
            number(row, "base_height"),
        ) else {
            continue;
        };
        let plan = crate::builder::coords_of(row);
        if plan.len() < 3 {
            continue;
        }
        let (sin_b, cos_b) = (bearing + north_offset).to_radians().sin_cos();
        let to_frame = |q: P3| {
            [
                q[0] * cos_b - q[1] * sin_b,
                q[0] * sin_b + q[1] * cos_b,
                q[2],
            ]
        };
        let xs = plan.iter().map(|p| to_frame([p.x, p.y, 0.0]));
        let (mut x0, mut x1, mut yb, mut yf) = (f64::MAX, f64::MIN, f64::MAX, f64::MIN);
        for [x, y, _] in xs {
            (x0, x1, yb, yf) = (x0.min(x), x1.max(x), yb.min(y), yf.max(y));
        }
        let pitch = pitch.clamp(0.0, 90.0);
        let slope_length = (yf - yb) / pitch.to_radians().cos().max(1e-9);
        let array = Array {
            x0,
            x1,
            yb,
            yf,
            z: base,
            tan_pitch: pitch.to_radians().tan(),
            projected_height: (slope_length * pitch.to_radians().sin()).max(0.01),
        };
        if array.width() <= 0.0 || yf - yb <= 0.0 {
            continue;
        }
        let suns = suns(bearing, pitch);
        // Per kind: the switched-off items, and the one on item that keeps off the most.
        let mut kept: BTreeMap<&str, PvShadingItem> = BTreeMap::new();
        let mut items = Vec::new();
        for (source, face) in &faces {
            let face: Vec<P3> = face.iter().map(|&q| to_frame(q)).collect();
            let Some((kind, shading, shaded)) = item_for(&array, &face, &suns, ground_shift) else {
                continue;
            };
            let item = PvShadingItem {
                source: source.clone(),
                shading,
                shaded: (shaded * 1e4).round() / 1e4,
                off: off.contains(&source.as_str()),
            };
            if item.off {
                items.push(item);
            } else if kept.get(kind).is_none_or(|k| k.shaded < item.shaded) {
                kept.insert(kind, item);
            }
        }
        items.extend(kept.into_values());
        if !items.is_empty() {
            out.insert(name.to_string(), items);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser::CSVParser;

    fn derive(
        csv: &Csv,
        north_offset: f64,
        ground_shift: f64,
    ) -> BTreeMap<String, Vec<PvShadingItem>> {
        super::derive(csv, north_offset, ground_shift).unwrap()
    }

    /// A bungalow with a flat dormer on its south roof (30°, eaves 2.4 m at y = -4.66), as the
    /// editor saves it.
    const DORMER: &str =
        include_str!("../../../apps/cli/src/__tests__/fixtures/bungalow_flat_dormer.csv");
    const LEFT_CHEEK: &str = "Roof 1 Wall (S) slope Flat Dormer Left Cheek";
    const RIGHT_CHEEK: &str = "Roof 1 Wall (S) slope Flat Dormer Right Cheek";

    fn parse(csv: &str) -> Csv {
        CSVParser::new().parse_csv(csv).expect("CSV parses")
    }

    fn pv_row(
        name: &str,
        pitch: f64,
        bearing: f64,
        base: f64,
        corners: &[(f64, f64)],
        extra: &str,
    ) -> String {
        let coords: Vec<String> = corners
            .iter()
            .map(|(x, y)| format!("{x:.3},{y:.3},1.000"))
            .collect();
        format!(
            "{name},OnSiteGeneration,PhotovoltaicSystem,{pitch},{bearing},{base},2,\"{}\",\"{{\"\"shading\"\":[]{extra}}}\"\n",
            coords.join("|")
        )
    }

    fn with_pv(csv: &str, rows: &[String]) -> Csv {
        parse(&format!(
            "{csv}\nOn-Site Generation\nName,Type,generation_type,pitch,orientation360,base_height,peak_power,coords,extra_json\n{}",
            rows.concat()
        ))
    }

    /// Height of the south roof slope at plan y.
    fn roof_z(y: f64) -> f64 {
        2.4 + (y + 4.66) * 30_f64.to_radians().tan()
    }

    fn west_of_dormer(extra: &str) -> String {
        pv_row(
            "PV West",
            30.0,
            180.0,
            roof_z(-4.4),
            &[(-4.0, -4.4), (-1.3, -4.4), (-1.3, -2.0), (-4.0, -2.0)],
            extra,
        )
    }

    /// Direct geometry, independent of `face_shade`: for each sun position, cast a ray from each
    /// point of a grid on the array towards the sun and count the points whose ray meets a drawn
    /// face. World axes: plan x, plan y (north offset 0), height. Returns, per sun position, the
    /// share of the array in shadow.
    fn ray_cast(
        bearing: f64,
        pitch: f64,
        base: f64,
        corners: &[(f64, f64)],
        faces: &[Vec<P3>],
        suns: &[Sun],
    ) -> Vec<f64> {
        let (sin_b, cos_b) = bearing.to_radians().sin_cos();
        // The array's corners along its contour (u, to its right) and its facing (v).
        let to_uv = |x: f64, y: f64| (x * cos_b - y * sin_b, x * sin_b + y * cos_b);
        let uv: Vec<(f64, f64)> = corners.iter().map(|&(x, y)| to_uv(x, y)).collect();
        let (u0, u1) = (
            uv.iter().map(|p| p.0).fold(f64::MAX, f64::min),
            uv.iter().map(|p| p.0).fold(f64::MIN, f64::max),
        );
        let (v0, v1) = (
            uv.iter().map(|p| p.1).fold(f64::MAX, f64::min),
            uv.iter().map(|p| p.1).fold(f64::MIN, f64::max),
        );
        let tan_p = pitch.to_radians().tan();
        let n = 40;
        let points: Vec<P3> = (0..n)
            .flat_map(|i| (0..n).map(move |j| (i, j)))
            .map(|(i, j)| {
                let u = u0 + (u1 - u0) * (i as f64 + 0.5) / n as f64;
                let v = v0 + (v1 - v0) * (j as f64 + 0.5) / n as f64;
                [
                    u * cos_b + v * sin_b,
                    -u * sin_b + v * cos_b,
                    base + (v1 - v) * tan_p,
                ]
            })
            .collect();
        let hits = |p: P3, s: P3, face: &[P3]| -> bool {
            // The face is vertical: two points far apart in plan give its line, and its normal
            // is level, square to that line.
            let a = face[0];
            let plan = |q: &P3| (q[0] - a[0]).hypot(q[1] - a[1]);
            let b = *face
                .iter()
                .max_by(|p, q| plan(p).total_cmp(&plan(q)))
                .unwrap();
            let normal = [b[1] - a[1], a[0] - b[0], 0.0];
            let dot = |p: P3, q: P3| p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
            let across = dot(normal, s);
            if across.abs() < 1e-12 {
                return false;
            }
            let t = dot(normal, [a[0] - p[0], a[1] - p[1], a[2] - p[2]]) / across;
            if t <= 1e-9 {
                return false;
            }
            let hit = [p[0] + t * s[0], p[1] + t * s[1], p[2] + t * s[2]];
            // Even-odd test in the face's own plane: (along its plan line, height).
            let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
            let len = dx.hypot(dy).max(1e-9);
            let flat = |q: P3| (((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / len, q[2]);
            let (hx, hz) = flat(hit);
            let mut inside = false;
            for k in 0..face.len() {
                let (p1, p2) = (flat(face[k]), flat(face[(k + 1) % face.len()]));
                if (p1.1 > hz) != (p2.1 > hz)
                    && hx < p1.0 + (hz - p1.1) * (p2.0 - p1.0) / (p2.1 - p1.1)
                {
                    inside = !inside;
                }
            }
            inside
        };
        suns.iter()
            .map(|sun| {
                let [x, y, z] = sun.dir;
                let world = [x * cos_b + y * sin_b, -x * sin_b + y * cos_b, z];
                let shaded = points
                    .iter()
                    .filter(|&&p| faces.iter().any(|f| hits(p, world, f)))
                    .count();
                shaded as f64 / points.len() as f64
            })
            .collect()
    }

    /// HEM's direct shading reduction for these items at one sun position, transcribed from
    /// `direct_shading_reduction_factor` (fins and obstacles), with the right fin's angle taken as
    /// its absolute value: the left fin mirrored. The engine itself gives a right fin no direct
    /// shade, so the parity a right fin is checked for is with the mirrored fin.
    /// Returns the shaded share, 1 − factor.
    fn hem_shaded(items: &[Value], width: f64, projected_height: f64, base: f64, sun: &Sun) -> f64 {
        let azimuth = (-sun.dir[0]).atan2(sun.dir[1]); // HEM: anticlockwise from the facing
        let altitude = sun.dir[2].atan2(sun.dir[0].hypot(sun.dir[1]));
        let (mut wfinl, mut wfinr, mut hobst) = (0.0_f64, 0.0_f64, 0.0_f64);
        for item in items {
            let num = |k: &str| item[k].as_f64().unwrap();
            match item["type"].as_str().unwrap() {
                "sidefinleft" if azimuth >= 0.0 => {
                    wfinl = wfinl.max(num("depth") * azimuth.tan() - num("distance"))
                }
                "sidefinright" if azimuth <= 0.0 => {
                    wfinr = wfinr.max(num("depth") * azimuth.tan().abs() - num("distance"))
                }
                "obstacle" => {
                    hobst = hobst.max(num("height") - base - num("distance") * altitude.tan())
                }
                _ => {}
            }
        }
        let h_sun = (projected_height - hobst.clamp(0.0, projected_height)).max(0.0);
        let w_sun = (width - wfinl.clamp(0.0, width) - wfinr.clamp(0.0, width)).max(0.0);
        1.0 - h_sun * w_sun / (projected_height * width)
    }

    struct Match {
        drawn: f64,
        hem: f64,
        hourly_rms: f64,
    }

    /// The drawn faces' direct shade against HEM's from the items, weighted by direct sun.
    fn compare(
        bearing: f64,
        pitch: f64,
        base: f64,
        corners: &[(f64, f64)],
        faces: &[Vec<P3>],
        items: &[Value],
    ) -> Match {
        let suns = suns(bearing, pitch);
        let drawn = ray_cast(bearing, pitch, base, corners, faces, &suns);
        let (sin_b, cos_b) = bearing.to_radians().sin_cos();
        let extent = |f: &dyn Fn(f64, f64) -> f64| {
            let v: Vec<f64> = corners.iter().map(|&(x, y)| f(x, y)).collect();
            v.iter().cloned().fold(f64::MIN, f64::max) - v.iter().cloned().fold(f64::MAX, f64::min)
        };
        let width = extent(&|x, y| x * cos_b - y * sin_b);
        let slope = extent(&|x, y| x * sin_b + y * cos_b) / pitch.to_radians().cos();
        let projected = (slope * pitch.to_radians().sin()).max(0.01);
        let hem: Vec<f64> = suns
            .iter()
            .map(|s| hem_shaded(items, width, projected, base, s))
            .collect();
        let total: f64 = suns.iter().map(|s| s.weight).sum();
        let mean = |v: &[f64]| suns.iter().zip(v).map(|(s, x)| s.weight * x).sum::<f64>() / total;
        let square: Vec<f64> = drawn
            .iter()
            .zip(&hem)
            .map(|(a, b)| (a - b).powi(2))
            .collect();
        Match {
            drawn: mean(&drawn),
            hem: mean(&hem),
            hourly_rms: mean(&square).sqrt(),
        }
    }

    fn face_of(csv: &Csv, name: &str) -> Vec<P3> {
        faces(csv).into_iter().find(|(n, _)| n == name).unwrap().1
    }

    fn items(
        derived: &BTreeMap<String, Vec<PvShadingItem>>,
        array: &str,
    ) -> Vec<(String, Value, bool)> {
        derived[array]
            .iter()
            .map(|i| (i.source.clone(), i.shading.clone(), i.off))
            .collect()
    }

    #[test]
    fn a_dormer_cheek_beside_the_array_is_a_left_fin_that_keeps_off_the_cheeks_sun() {
        let csv = with_pv(DORMER, &[west_of_dormer("")]);
        let derived = derive(&csv, 0.0, 0.0);
        let got = items(&derived, "PV West");
        // The far cheek and the dormer front give nothing the near cheek does not.
        assert_eq!(got.len(), 1, "{got:?}");
        let (source, item, off) = &got[0];
        assert_eq!((source.as_str(), *off), (LEFT_CHEEK, false));
        assert_eq!(item["type"], "sidefinleft");
        assert_eq!(item["distance"], 0.3);
        let corners = [(-4.0, -4.4), (-1.3, -4.4), (-1.3, -2.0), (-4.0, -2.0)];
        let m = compare(
            180.0,
            30.0,
            roof_z(-4.4),
            &corners,
            &[face_of(&csv, LEFT_CHEEK)],
            std::slice::from_ref(item),
        );
        println!(
            "cheek → {item}: drawn {:.4}, HEM {:.4}, hourly RMS {:.4}",
            m.drawn, m.hem, m.hourly_rms
        );
        assert!(m.drawn > 0.01, "the cheek shades the array: {}", m.drawn);
        assert!(
            (m.drawn - m.hem).abs() <= 0.005,
            "drawn {} HEM {}",
            m.drawn,
            m.hem
        );
        // HEM's full-height fin as deep as the cheek's run in front of the array's top edge would
        // keep off more than the cheek does.
        let full = compare(
            180.0,
            30.0,
            roof_z(-4.4),
            &corners,
            &[face_of(&csv, LEFT_CHEEK)],
            &[json!({"type": "sidefinleft", "depth": 1.5, "distance": 0.3})],
        );
        assert!(
            full.hem > m.drawn + 0.01,
            "full height {} drawn {}",
            full.hem,
            m.drawn
        );
    }

    #[test]
    fn a_dormer_cheek_on_the_arrays_right_is_a_right_fin() {
        let east = pv_row(
            "PV East",
            30.0,
            180.0,
            roof_z(-4.4),
            &[(1.3, -4.4), (4.0, -4.4), (4.0, -2.0), (1.3, -2.0)],
            "",
        );
        let csv = with_pv(DORMER, &[east]);
        let derived = derive(&csv, 0.0, 0.0);
        let got = items(&derived, "PV East");
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(got[0].0, RIGHT_CHEEK);
        assert_eq!(got[0].1["type"], "sidefinright");
        // Parity with the mirrored left fin: the engine gives a right fin no direct shade.
        let corners = [(1.3, -4.4), (4.0, -4.4), (4.0, -2.0), (1.3, -2.0)];
        let m = compare(
            180.0,
            30.0,
            roof_z(-4.4),
            &corners,
            &[face_of(&csv, RIGHT_CHEEK)],
            &[got[0].1.clone()],
        );
        println!(
            "right cheek → {}: drawn {:.4}, HEM {:.4}, hourly RMS {:.4}",
            got[0].1, m.drawn, m.hem, m.hourly_rms
        );
        assert!(
            (m.drawn - m.hem).abs() <= 0.005,
            "drawn {} HEM {}",
            m.drawn,
            m.hem
        );
    }

    /// A two-storey house's east wall beside a single-storey extension's south roof.
    const TALL_WALL: &str = "Zone
Name,Type,volume,floor_area
Zone 1,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
House Wall (E),Zone 1,BuildingElementOpaque,33.6,90,6,5.6,90,0,FALSE,FALSE,,\"0.000,-6.000,0.000|0.000,0.000,0.000\",
Extension Wall (S),Zone 1,BuildingElementOpaque,10.5,90,4,2.6,180,0,FALSE,FALSE,,\"0.000,-6.000,0.000|4.000,-6.000,0.000\",
";

    #[test]
    fn a_taller_wall_beside_the_array_is_a_fin_that_keeps_off_the_walls_sun() {
        let corners = [(0.4, -5.6), (3.4, -5.6), (3.4, -3.6), (0.4, -3.6)];
        let base = 2.6 + 0.4 * 35_f64.to_radians().tan();
        let csv = with_pv(TALL_WALL, &[pv_row("PV", 35.0, 180.0, base, &corners, "")]);
        let got = items(&derive(&csv, 0.0, 0.0), "PV");
        // South-facing: the house to the west is on the array's right.
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(
            (got[0].0.as_str(), got[0].1["type"].as_str()),
            ("House Wall (E)", Some("sidefinright"))
        );
        assert_eq!(got[0].1["distance"], 0.4);
        let m = compare(
            180.0,
            35.0,
            base,
            &corners,
            &[face_of(&csv, "House Wall (E)")],
            &[got[0].1.clone()],
        );
        println!(
            "tall wall → {}: drawn {:.4}, HEM {:.4}, hourly RMS {:.4}",
            got[0].1, m.drawn, m.hem, m.hourly_rms
        );
        assert!(
            (m.drawn - m.hem).abs() <= 0.005,
            "drawn {} HEM {}",
            m.drawn,
            m.hem
        );
    }

    /// A flat roof deck at 3 m inside a 0.6 m parapet, 6 m square, and a short post in front.
    const PARAPET: &str = "Zone
Name,Type,volume,floor_area
Zone 1,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Parapet (S),Zone 1,BuildingElementOpaque,3.6,90,6,0.6,180,3,FALSE,FALSE,,\"0.000,0.000,1.000|6.000,0.000,1.000\",
Parapet (E),Zone 1,BuildingElementOpaque,3.6,90,6,0.6,90,3,FALSE,FALSE,,\"6.000,0.000,1.000|6.000,6.000,1.000\",
Parapet (N),Zone 1,BuildingElementOpaque,3.6,90,6,0.6,0,3,FALSE,FALSE,,\"6.000,6.000,1.000|0.000,6.000,1.000\",
Parapet (W),Zone 1,BuildingElementOpaque,3.6,90,6,0.6,270,3,FALSE,FALSE,,\"0.000,6.000,1.000|0.000,0.000,1.000\",
";

    #[test]
    fn a_parapet_is_an_obstacle_in_front_and_fins_at_the_sides() {
        // The array lies low on the deck, 0.3 m in from the side parapets.
        let corners = [(0.3, 1.0), (5.7, 1.0), (5.7, 2.5), (0.3, 2.5)];
        let csv = with_pv(PARAPET, &[pv_row("PV", 15.0, 180.0, 3.05, &corners, "")]);
        let derived = derive(&csv, 0.0, 0.5);
        let got = items(&derived, "PV");
        let kinds: Vec<(&str, &str)> = got
            .iter()
            .map(|(s, i, _)| (s.as_str(), i["type"].as_str().unwrap()))
            .collect();
        // Facing south: east is on the array's left. The north parapet is behind it.
        assert_eq!(
            kinds,
            [
                ("Parapet (S)", "obstacle"),
                ("Parapet (E)", "sidefinleft"),
                ("Parapet (W)", "sidefinright")
            ],
            "{got:?}"
        );
        let obstacle = &got[0].1;
        // Its top above the ground: the drawn 3.6 m and the ground shift.
        assert_eq!(obstacle["height"], 4.1);
        assert_eq!(obstacle["transparency"], 0);
        for (source, item, _) in &got {
            // HEM's heights in this check are the drawn ones.
            let mut drawn_item = item.clone();
            if item["type"] == "obstacle" {
                drawn_item["height"] = json!(item["height"].as_f64().unwrap() - 0.5);
            }
            let m = compare(
                180.0,
                15.0,
                3.05,
                &corners,
                &[face_of(&csv, source)],
                &[drawn_item],
            );
            println!(
                "{source} → {item}: drawn {:.4}, HEM {:.4}, hourly RMS {:.4}",
                m.drawn, m.hem, m.hourly_rms
            );
            assert!(
                (m.drawn - m.hem).abs() <= 0.005,
                "{source}: drawn {} HEM {}",
                m.drawn,
                m.hem
            );
        }
        let all: Vec<Vec<P3>> = got.iter().map(|(s, _, _)| face_of(&csv, s)).collect();
        let mut sent: Vec<Value> = got.iter().map(|(_, i, _)| i.clone()).collect();
        sent[0]["height"] = json!(3.6);
        let m = compare(180.0, 15.0, 3.05, &corners, &all, &sent);
        println!(
            "parapet together: drawn {:.4}, HEM {:.4}, hourly RMS {:.4}",
            m.drawn, m.hem, m.hourly_rms
        );
        assert!(
            (m.drawn - m.hem).abs() <= 0.01,
            "together: drawn {} HEM {}",
            m.drawn,
            m.hem
        );
    }

    #[test]
    fn a_wall_in_front_narrower_than_the_array_and_a_wall_behind_give_none() {
        let corners = [(1.0, 1.0), (5.0, 1.0), (5.0, 2.5), (1.0, 2.5)];
        let csv = PARAPET
            .lines()
            .filter(|l| !l.starts_with("Parapet (E)") && !l.starts_with("Parapet (W)"))
            .collect::<Vec<_>>()
            .join("\n")
            .replace(
                "0.000,0.000,1.000|6.000,0.000,1.000",
                "2.500,0.000,1.000|3.500,0.000,1.000",
            );
        let derived = derive(
            &with_pv(&csv, &[pv_row("PV", 15.0, 180.0, 3.2, &corners, "")]),
            0.0,
            0.0,
        );
        assert!(derived.is_empty(), "{derived:?}");
    }

    #[test]
    fn off_keeps_the_item_listed_and_marks_it_off() {
        let csv = with_pv(
            DORMER,
            &[west_of_dormer(&format!(
                ",\"\"{OFF_KEY}\"\":[\"\"{LEFT_CHEEK}\"\"]"
            ))],
        );
        let got = items(&derive(&csv, 0.0, 0.0), "PV West");
        let listed: Vec<(&str, bool)> = got.iter().map(|(s, _, off)| (s.as_str(), *off)).collect();
        // The far cheek, 2.3 m off, keeps off too little sun to give an item of its own.
        assert_eq!(listed, [(LEFT_CHEEK, true)]);
    }

    #[test]
    fn an_off_list_that_is_not_names_is_refused() {
        for off in ["[3]", "\"\"Wall\"\""] {
            let csv = with_pv(
                DORMER,
                &[west_of_dormer(&format!(",\"\"{OFF_KEY}\"\":{off}"))],
            );
            let error = super::derive(&csv, 0.0, 0.0).unwrap_err();
            assert_eq!(error.code, "E055");
            assert!(
                error
                    .message
                    .contains("solar panel array 'PV West' that Vulcan cannot read"),
                "{}",
                error.message
            );
        }
    }

    #[test]
    fn a_plan_at_a_bearing_gives_the_same_items() {
        // The dormer and the array turned 37° in plan, rounded to the centimetre, with the north
        // offset that keeps their true bearing.
        let turn = 37.0_f64;
        let (sin, cos) = turn.to_radians().sin_cos();
        let rotate = |x: f64, y: f64| ((x * cos + y * sin) * 100.0).round() / 100.0;
        let rotate_y = |x: f64, y: f64| ((-x * sin + y * cos) * 100.0).round() / 100.0;
        let mut csv = with_pv(DORMER, &[west_of_dormer("")]);
        for rows in csv.values_mut() {
            for row in rows {
                if let Some(Value::String(coords)) = row.get_mut("coords") {
                    *coords = coords
                        .split('|')
                        .map(|p| {
                            let v: Vec<f64> = p
                                .split(',')
                                .map(|n| crate::builder::parse_finite(n.trim()).unwrap())
                                .collect();
                            format!("{},{},{}", rotate(v[0], v[1]), rotate_y(v[0], v[1]), v[2])
                        })
                        .collect::<Vec<_>>()
                        .join("|");
                }
                if let Some(points) = row
                    .get_mut("extra_json")
                    .and_then(|e| e.get_mut("geometry_face"))
                    .and_then(|f| f.get_mut("points"))
                    .and_then(Value::as_array_mut)
                {
                    for p in points {
                        let (x, y) = (p["x"].as_f64().unwrap(), p["y"].as_f64().unwrap());
                        p["x"] = json!(rotate(x, y));
                        p["y"] = json!(rotate_y(x, y));
                    }
                }
            }
        }
        let straight = items(
            &derive(&with_pv(DORMER, &[west_of_dormer("")]), 0.0, 0.0),
            "PV West",
        );
        let turned = items(&derive(&csv, turn, 0.0), "PV West");
        assert_eq!(turned.len(), 1);
        assert_eq!(turned[0].0, straight[0].0);
        for key in ["depth", "distance"] {
            let (a, b) = (
                straight[0].1[key].as_f64().unwrap(),
                turned[0].1[key].as_f64().unwrap(),
            );
            assert!((a - b).abs() <= 0.03, "{key}: {a} vs {b}");
        }
        // The share of the southern sky follows the true bearing, not the plan's.
        let share = |items: &[(String, Value, bool)]| {
            let shading: Vec<Value> = items.iter().map(|i| i.1.clone()).collect();
            southern_sky_blocked(&hem_pv(180.0, 30.0, 2.7, 2.4, 1.0, &shading), &[]).unwrap()
        };
        assert!((share(&straight) - share(&turned)).abs() < 2e-3);
    }

    /// A HEM solar panel array: `slope` the length up the slope, as HEM's `height`.
    fn hem_pv(
        facing: f64,
        pitch: f64,
        width: f64,
        slope: f64,
        base: f64,
        shading: &[Value],
    ) -> Value {
        json!({"orientation360": facing, "pitch": pitch, "width": width, "height": slope,
               "base_height": base, "shading": shading})
    }

    /// The share and band of an array's southern sky from the items derived for it.
    fn sky(
        derived: &BTreeMap<String, Vec<PvShadingItem>>,
        name: &str,
        pv: impl Fn(&[Value]) -> Value,
        segments: &[Value],
    ) -> (f64, SapPvOvershading) {
        let shading: Vec<Value> = derived
            .get(name)
            .into_iter()
            .flatten()
            .map(|i| i.shading.clone())
            .collect();
        let blocked = southern_sky_blocked(&pv(&shading), segments).unwrap();
        println!("{name}: {blocked:.4} of the southern sky blocked, from {shading:?}");
        (blocked, SapPvOvershading::of(blocked))
    }

    #[test]
    fn a_dormer_cheek_beside_the_array_blocks_very_little_southern_sky() {
        let derived = derive(&with_pv(DORMER, &[west_of_dormer("")]), 0.0, 0.0);
        let slope = 2.4 / 30_f64.to_radians().cos();
        let pv = |s: &[Value]| hem_pv(180.0, 30.0, 2.7, slope, roof_z(-4.4), s);
        let (blocked, band) = sky(&derived, "PV West", pv, &[]);
        assert!(blocked > 0.0, "the cheek blocks some sky");
        assert_eq!(band, SapPvOvershading::NoneOrVeryLittle);
    }

    #[test]
    fn a_taller_wall_beside_the_array_is_modest_overshading() {
        let corners = [(0.4, -5.6), (3.4, -5.6), (3.4, -3.6), (0.4, -3.6)];
        let base = 2.6 + 0.4 * 35_f64.to_radians().tan();
        let csv = with_pv(TALL_WALL, &[pv_row("PV", 35.0, 180.0, base, &corners, "")]);
        let slope = 2.0 / 35_f64.to_radians().cos();
        let pv = |s: &[Value]| hem_pv(180.0, 35.0, 3.0, slope, base, s);
        let (_, band) = sky(&derive(&csv, 0.0, 0.0), "PV", pv, &[]);
        assert_eq!(band, SapPvOvershading::Modest);
    }

    #[test]
    fn a_ten_metre_wall_a_metre_south_of_the_array_is_heavy_as_hem_takes_it() {
        // The drawn wall, 10 m wide, blocks 61% of the southern sky seen from the array. HEM takes
        // it as the endless obstacle that keeps off the same direct sun, 6.3 m away, which blocks
        // the sun below the same elevation at every bearing: 60.4%, so the band is the same.
        let csv = "Zone
Name,Type,volume,floor_area
Zone 1,Zone,100,50

Exposed Elements
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Tower (N),Zone 1,BuildingElementOpaque,100,90,10,10,0,0,FALSE,FALSE,,\"-5.000,-1.000,0.000|5.000,-1.000,0.000\",
";
        let corners = [(-1.5, 0.0), (1.5, 0.0), (1.5, 2.0), (-1.5, 2.0)];
        let csv = with_pv(csv, &[pv_row("PV", 10.0, 180.0, 1.0, &corners, "")]);
        let slope = 2.0 / 10_f64.to_radians().cos();
        let pv = |s: &[Value]| hem_pv(180.0, 10.0, 3.0, slope, 1.0, s);
        let (blocked, band) = sky(&derive(&csv, 0.0, 0.0), "PV", pv, &[]);
        assert_eq!(band, SapPvOvershading::Heavy, "{blocked}");
    }

    #[test]
    fn a_tall_neighbour_to_the_south_in_the_distant_shading_alone_sets_the_band() {
        // A 20 m neighbour 10 m away across 90 degrees of the southern sky.
        let segments = [
            json!({"start360": 0, "end360": 135}),
            json!({"start360": 135, "end360": 225, "shading": [
                {"type": "obstacle", "height": 20.0, "distance": 10.0}
            ]}),
            json!({"start360": 225, "end360": 360}),
        ];
        let pv = hem_pv(180.0, 30.0, 3.0, 2.0 / 30_f64.to_radians().cos(), 3.5, &[]);
        let blocked = southern_sky_blocked(&pv, &segments).unwrap();
        // Half the southern bearings, each blocked up to atan((20 - height above ground) / 10).
        let rise = 2.0 * 30_f64.to_radians().tan();
        let expected = [1.0, 3.0, 5.0]
            .iter()
            .map(|f| {
                let z = 3.5 + rise * f / 6.0;
                0.5 * ((20.0 - z) / 10.0_f64).atan() / std::f64::consts::FRAC_PI_2 / 3.0
            })
            .sum::<f64>();
        println!("neighbour: {blocked:.4} of the southern sky blocked");
        assert!((blocked - expected).abs() < 1e-9, "{blocked} vs {expected}");
        assert_eq!(SapPvOvershading::of(blocked), SapPvOvershading::Significant);
    }

    #[test]
    fn shading_hem_cannot_read_is_refused_by_name() {
        let pv = hem_pv(180.0, 30.0, 3.0, 2.0, 3.5, &[]);
        let refused = |segments: &[Value]| southern_sky_blocked(&pv, segments).unwrap_err();
        assert_eq!(
            refused(&[json!({"start360": 0})]),
            "a distant shading segment has no start360 or end360"
        );
        let with = |item: Value| [json!({"start360": 0, "end360": 360, "shading": [item]})];
        assert_eq!(
            refused(&with(
                json!({"type": "obstacle", "height": "20", "distance": 10.0})
            )),
            "the distant shading segment from 0° has an obstacle with no height or distance"
        );
        assert_eq!(
            refused(&with(json!({"type": "overhang", "height": 2.0}))),
            "the distant shading segment from 0° has an overhang with no height or distance"
        );
        assert_eq!(
            refused(&[json!({"start360": 90, "end360": 45})]),
            "the distant shading segment from 90° ends before it starts, at 45°"
        );
        assert_eq!(
            refused(&[json!({"start360": 0, "end360": 360, "shading": {}})]),
            "the distant shading segment from 0° has shading that is not a list"
        );
        assert_eq!(
            refused(&with(json!({"height": 2.0, "distance": 5.0}))),
            "the distant shading segment from 0° has a shading item with no type"
        );
        let untyped = [json!({"depth": 0.5, "distance": 1.0})];
        assert_eq!(
            southern_sky_blocked(&hem_pv(180.0, 30.0, 3.0, 2.0, 3.5, &untyped), &[]).unwrap_err(),
            "the solar panel array has a shading item with no type"
        );
        let overhang = [json!({"type": "overhang", "depth": 0.5})];
        assert_eq!(
            southern_sky_blocked(&hem_pv(180.0, 30.0, 3.0, 2.0, 3.5, &overhang), &[]).unwrap_err(),
            "the solar panel array's overhang has no distance or depth"
        );
    }

    #[test]
    fn a_fin_blocks_the_sky_to_the_zenith_on_its_own_side_only() {
        // A right fin as deep as its distance, beside a 1 m wide south-facing array: from the
        // array's middle points it covers bearings from atan(gap / depth) to 90° west of south.
        let fin = [json!({"type": "sidefinright", "depth": 1.0, "distance": 1.0})];
        let blocked = southern_sky_blocked(&hem_pv(180.0, 90.0, 1.0, 1.0, 0.0, &fin), &[]).unwrap();
        let expected = [5.0, 3.0, 1.0]
            .iter()
            .map(|f: &f64| (90.0 - (1.0 + f / 6.0_f64).atan().to_degrees()) / 180.0 / 3.0)
            .sum::<f64>();
        assert!((blocked - expected).abs() < 3e-3, "{blocked} vs {expected}");
        // Turned to face north, the fin's side has no southern sky beyond due east.
        let north = southern_sky_blocked(&hem_pv(0.0, 90.0, 1.0, 1.0, 0.0, &fin), &[]).unwrap();
        assert_eq!(north, 0.0);
    }

    #[test]
    fn a_drawn_fin_on_a_side_the_row_states_keeps_the_larger() {
        let stated = json!({"type": "sidefinleft", "depth": 0.5, "distance": 1.0});
        let deeper = json!({"type": "sidefinleft", "depth": 1.0, "distance": 1.0});
        let mut list = vec![stated.clone()];
        add_drawn(&mut list, &deeper);
        assert_eq!(list, std::slice::from_ref(&deeper));
        add_drawn(&mut list, &stated);
        assert_eq!(list, std::slice::from_ref(&deeper));
        let right = json!({"type": "sidefinright", "depth": 0.2, "distance": 0.0});
        add_drawn(&mut list, &right);
        assert_eq!(list, [deeper, right]);
    }

    /// A HEM window, `height` tall from `base`, facing `facing`.
    fn hem_window(facing: f64, width: f64, height: f64, base: f64, shading: &[Value]) -> Value {
        json!({"orientation360": facing, "pitch": 90.0, "width": width, "height": height,
               "base_height": base, "shading": shading})
    }

    #[test]
    fn a_window_sees_the_sky_in_front_of_it_and_a_neighbour_there_blocks_it() {
        // A 20 m neighbour 10 m away across the 90 degrees north of north-east to north-west.
        let segments = [
            json!({"start360": 0, "end360": 45, "shading": [
                {"type": "obstacle", "height": 20.0, "distance": 10.0}
            ]}),
            json!({"start360": 45, "end360": 315}),
            json!({"start360": 315, "end360": 360, "shading": [
                {"type": "obstacle", "height": 20.0, "distance": 10.0}
            ]}),
        ];
        let window = |facing: f64| hem_window(facing, 1.0, 1.2, 0.9, &[]);
        // Facing north, half the sky in front is behind the neighbour, up to
        // atan((20 − height of the point) / 10) at each of three heights on the window.
        let north = window_sky_blocked(&window(0.0), &segments, "the window").unwrap();
        let expected = [1.0, 3.0, 5.0]
            .iter()
            .map(|f| {
                let z = 0.9 + 1.2 * f / 6.0;
                0.5 * ((20.0 - z) / 10.0_f64).atan() / std::f64::consts::FRAC_PI_2 / 3.0
            })
            .sum::<f64>();
        assert!((north - expected).abs() < 1e-9, "{north} vs {expected}");
        assert_eq!(
            SapWindowsOvershading::of(north),
            SapWindowsOvershading::AverageOrUnknown
        );
        // Facing south, the neighbour is behind the window: it blocks none of its sky.
        assert_eq!(
            window_sky_blocked(&window(180.0), &segments, "the window").unwrap(),
            0.0
        );
    }

    #[test]
    fn the_dwellings_share_is_its_windows_weighted_by_area() {
        // A wall 2 m in front of the window, 10 m above its foot, blocks most of its sky.
        let blocked = [json!({"type": "obstacle", "height": 10.9, "distance": 2.0})];
        let shaded = hem_window(180.0, 3.0, 1.0, 0.9, &blocked);
        let open = hem_window(0.0, 1.0, 1.0, 0.9, &[]);
        let alone = window_sky_blocked(&shaded, &[], "the window").unwrap();
        assert!(alone > 0.8, "{alone}");
        let both = windows_sky_blocked(&[("Big", &shaded), ("Small", &open)], &[])
            .unwrap()
            .unwrap();
        assert!((both - alone * 0.75).abs() < 1e-12, "{both}");
        // A roof window takes SAP's own factor, outside the band: it is left out.
        let mut roof = shaded.clone();
        roof["pitch"] = json!(30.0);
        let with_roof = windows_sky_blocked(&[("Roof", &roof), ("Small", &open)], &[]).unwrap();
        assert_eq!(with_roof, Some(0.0));
        // With no window in a wall there is no share, not a share of none.
        assert_eq!(windows_sky_blocked(&[], &[]).unwrap(), None);
        assert_eq!(windows_sky_blocked(&[("Roof", &roof)], &[]).unwrap(), None);
        // A window that cannot be placed is refused by name.
        let no_width = json!({"orientation360": 0.0, "pitch": 90.0, "height": 1.0,
                              "base_height": 0.9, "shading": []});
        assert_eq!(
            windows_sky_blocked(&[("Kitchen", &no_width)], &[]).unwrap_err(),
            "window 'Kitchen' has no width"
        );
    }

    #[test]
    fn only_obstacles_block_a_windows_sky_and_fins_reveals_and_overhangs_count_for_none() {
        // SAP's window band counts the sky that obstacles block.
        let share = |s: &[Value]| {
            window_sky_blocked(&hem_window(90.0, 1.0, 1.2, 0.9, s), &[], "the window")
        };
        for item in [
            json!({"type": "sidefinleft", "depth": 0.5, "distance": 0.0}),
            json!({"type": "sidefinright", "depth": 0.5, "distance": 0.0}),
            json!({"type": "reveal", "depth": 0.3, "distance": 0.0}),
            json!({"type": "overhang", "depth": 0.5, "distance": 0.2}),
        ] {
            assert_eq!(share(std::slice::from_ref(&item)).unwrap(), 0.0, "{item}");
        }
        let wall = [json!({"type": "obstacle", "height": 5.0, "distance": 3.0})];
        assert!(share(&wall).unwrap() > 0.0);
        // A reveal still needs its numbers, as HEM does.
        let bare = [json!({"type": "reveal", "depth": 0.3})];
        assert_eq!(
            share(&bare).unwrap_err(),
            "the window's reveal has no distance or depth"
        );
        // A solar panel array's fins still count, and HEM gives it no reveal (#2038).
        let array = |s: &[Value]| southern_sky_blocked(&hem_window(180.0, 1.0, 1.2, 0.9, s), &[]);
        let fin = [json!({"type": "sidefinleft", "depth": 0.5, "distance": 0.0})];
        assert!(array(&fin).unwrap() > 0.0);
        let reveal = [json!({"type": "reveal", "depth": 0.3, "distance": 0.0})];
        assert_eq!(
            array(&reveal).unwrap_err(),
            "the solar panel array has a shading item of type 'reveal'"
        );
    }

    #[test]
    fn the_sap_window_bands_follow_the_share_of_sky_blocked() {
        use SapWindowsOvershading::*;
        for (blocked, band) in [
            (0.0, VeryLittle),
            (0.1999, VeryLittle),
            (0.2, AverageOrUnknown),
            (0.6, AverageOrUnknown),
            (0.6001, MoreThanAverage),
            (0.8, MoreThanAverage),
            (0.8001, Heavy),
        ] {
            assert_eq!(SapWindowsOvershading::of(blocked), band, "{blocked}");
        }
    }

    #[test]
    fn the_sap_bands_follow_the_share_of_southern_sky_blocked() {
        use SapPvOvershading::*;
        for (blocked, band) in [
            (0.0, NoneOrVeryLittle),
            (0.0999, NoneOrVeryLittle),
            (0.1, Modest),
            (0.25, Modest),
            (0.2501, Significant),
            (0.6, Significant),
            (0.6001, Heavy),
            (0.8, Heavy),
            (0.8001, Severe),
        ] {
            assert_eq!(SapPvOvershading::of(blocked), band, "{blocked}");
        }
    }
}

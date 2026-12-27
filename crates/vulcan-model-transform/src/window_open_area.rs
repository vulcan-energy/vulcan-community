// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The open area of a part that opens: its Approved Document O equivalent area, from Tables D1
//! to D9 (Approved Document O, 2021 edition, Appendix D). The one owner of the rule: the
//! converter reads it for `max_window_open_area`, and the editor and overheating call it through
//! the web WASM (`window_open_area`).
//!
//! The tables give the equivalent area of an opening of height h (the hinge length) and width w,
//! opened to an angle of 10° to 90° (Diagram D1, a side hung window). Appendix D gives no rule
//! between the listed sizes, so Vulcan interpolates linearly in h and w. Outside the listed
//! sizes there is no value: the assessor types one (no extrapolation, no clamp).
//!
//! HEM applies its own discharge coefficient (0.67) to the open area; an equivalent area is already
//! relative to a sharp-edged orifice (Cd 0.62). Asked as DESNZ question E111.
//!
//! method-note: fhs-openable-windows, fhs-window-discharge-coefficient

/// How the part opens: a window's or a part's `extra_json` key (the overheating keys, kept). The
/// keys are in `model_file_words.json`, which the editor reads too.
pub fn opening_style_key() -> &'static str {
    &crate::shared_tables::MODEL_FILE.keys.opening_style
}
/// The angle the part opens to, in degrees: one of the tables' 10° steps.
pub fn opening_angle_key() -> &'static str {
    &crate::shared_tables::MODEL_FILE.keys.opening_angle
}
/// The part's width as a share of the window width, above 0 and at most 1.
pub fn width_fraction_key() -> &'static str {
    &crate::shared_tables::MODEL_FILE.keys.width_fraction
}
/// Which part of the window opens: `whole` (or none), `top` or `bottom`. It places the mid height.
pub const OPENING_PART_KEY: &str = "_vulcan_ui_opening_part";

/// The angles Tables D1 (10°) to D9 (90°) list.
pub const ANGLES: [u32; 9] = [10, 20, 30, 40, 50, 60, 70, 80, 90];
/// The opening heights h (rows), in metres.
const HEIGHTS: [f64; 11] = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.25, 2.5, 2.75, 3.0];
/// The opening widths w (columns), in metres.
const WIDTHS: [f64; 5] = [0.5, 0.75, 1.0, 1.25, 1.5];

/// Tables D1 (10°) to D9 (90°) as printed: rows h = 0.5 to 3 m, columns w = 0.5 to 1.5 m.
const TABLES: [[[f64; 5]; 11]; 9] = [
    [
        [0.08, 0.14, 0.18, 0.28, 0.34],
        [0.11, 0.17, 0.27, 0.34, 0.41],
        [0.14, 0.23, 0.30, 0.45, 0.54],
        [0.18, 0.28, 0.38, 0.47, 0.68],
        [0.21, 0.32, 0.45, 0.57, 0.68],
        [0.25, 0.37, 0.53, 0.66, 0.79],
        [0.28, 0.42, 0.56, 0.75, 0.91],
        [0.32, 0.47, 0.63, 0.85, 1.02],
        [0.35, 0.53, 0.70, 0.88, 1.13],
        [0.39, 0.58, 0.77, 0.96, 1.25],
        [0.42, 0.63, 0.84, 1.05, 1.26],
    ],
    [
        [0.13, 0.22, 0.29, 0.43, 0.52],
        [0.19, 0.28, 0.44, 0.55, 0.66],
        [0.24, 0.38, 0.50, 0.73, 0.88],
        [0.29, 0.47, 0.63, 0.79, 1.10],
        [0.35, 0.53, 0.76, 0.94, 1.13],
        [0.41, 0.62, 0.88, 1.10, 1.32],
        [0.47, 0.71, 0.94, 1.26, 1.51],
        [0.53, 0.80, 1.06, 1.42, 1.70],
        [0.59, 0.88, 1.18, 1.47, 1.89],
        [0.65, 0.97, 1.30, 1.62, 2.08],
        [0.71, 1.06, 1.42, 1.77, 2.12],
    ],
    [
        [0.16, 0.27, 0.36, 0.52, 0.62],
        [0.24, 0.36, 0.54, 0.68, 0.81],
        [0.30, 0.48, 0.64, 0.90, 1.08],
        [0.38, 0.60, 0.80, 1.00, 1.36],
        [0.45, 0.68, 0.96, 1.20, 1.43],
        [0.53, 0.79, 1.12, 1.40, 1.67],
        [0.60, 0.90, 1.21, 1.59, 1.91],
        [0.68, 1.02, 1.36, 1.79, 2.15],
        [0.75, 1.13, 1.51, 1.88, 2.39],
        [0.83, 1.24, 1.66, 2.07, 2.63],
        [0.90, 1.36, 1.81, 2.26, 2.71],
    ],
    [
        [0.18, 0.30, 0.40, 0.56, 0.67],
        [0.27, 0.41, 0.61, 0.76, 0.91],
        [0.35, 0.55, 0.73, 1.01, 1.21],
        [0.43, 0.68, 0.91, 1.14, 1.52],
        [0.52, 0.78, 1.09, 1.36, 1.64],
        [0.61, 0.91, 1.27, 1.59, 1.91],
        [0.69, 1.04, 1.38, 1.82, 2.18],
        [0.78, 1.17, 1.56, 2.05, 2.46],
        [0.86, 1.30, 1.73, 2.16, 2.73],
        [0.95, 1.43, 1.90, 2.38, 3.00],
        [1.04, 1.56, 2.08, 2.59, 3.11],
    ],
    [
        [0.20, 0.32, 0.43, 0.59, 0.70],
        [0.30, 0.44, 0.65, 0.81, 0.97],
        [0.38, 0.59, 0.79, 1.08, 1.29],
        [0.47, 0.74, 0.98, 1.23, 1.62],
        [0.56, 0.85, 1.18, 1.48, 1.77],
        [0.66, 0.99, 1.38, 1.72, 2.07],
        [0.75, 1.13, 1.51, 1.97, 2.36],
        [0.85, 1.27, 1.69, 2.21, 2.66],
        [0.94, 1.41, 1.88, 2.35, 2.95],
        [1.04, 1.55, 2.07, 2.59, 3.25],
        [1.13, 1.69, 2.26, 2.82, 3.39],
    ],
    [
        [0.21, 0.34, 0.45, 0.60, 0.72],
        [0.31, 0.47, 0.67, 0.84, 1.01],
        [0.40, 0.62, 0.83, 1.12, 1.34],
        [0.50, 0.78, 1.03, 1.29, 1.68],
        [0.60, 0.89, 1.24, 1.55, 1.86],
        [0.70, 1.04, 1.45, 1.81, 2.17],
        [0.79, 1.19, 1.59, 2.07, 2.48],
        [0.89, 1.34, 1.79, 2.33, 2.79],
        [0.99, 1.49, 1.99, 2.48, 3.10],
        [1.09, 1.64, 2.19, 2.73, 3.41],
        [1.19, 1.79, 2.38, 2.98, 3.58],
    ],
    [
        [0.21, 0.34, 0.46, 0.61, 0.73],
        [0.32, 0.48, 0.69, 0.86, 1.03],
        [0.41, 0.64, 0.85, 1.15, 1.37],
        [0.51, 0.80, 1.07, 1.33, 1.72],
        [0.62, 0.93, 1.28, 1.60, 1.92],
        [0.72, 1.08, 1.49, 1.87, 2.24],
        [0.82, 1.23, 1.65, 2.13, 2.56],
        [0.93, 1.39, 1.85, 2.40, 2.88],
        [1.03, 1.54, 2.06, 2.57, 3.20],
        [1.13, 1.70, 2.26, 2.83, 3.52],
        [1.23, 1.85, 2.47, 3.09, 3.70],
    ],
    [
        [0.22, 0.35, 0.46, 0.61, 0.73],
        [0.33, 0.49, 0.70, 0.87, 1.04],
        [0.42, 0.65, 0.87, 1.16, 1.39],
        [0.53, 0.82, 1.09, 1.36, 1.74],
        [0.63, 0.95, 1.31, 1.63, 1.96],
        [0.74, 1.11, 1.53, 1.91, 2.29],
        [0.84, 1.26, 1.68, 2.18, 2.61],
        [0.95, 1.42, 1.90, 2.45, 2.94],
        [1.05, 1.58, 2.11, 2.63, 3.27],
        [1.16, 1.74, 2.32, 2.90, 3.60],
        [1.26, 1.90, 2.53, 3.16, 3.79],
    ],
    [
        [0.22, 0.35, 0.47, 0.61, 0.74],
        [0.33, 0.50, 0.70, 0.88, 1.05],
        [0.43, 0.66, 0.88, 1.17, 1.40],
        [0.53, 0.83, 1.10, 1.38, 1.76],
        [0.64, 0.96, 1.33, 1.66, 1.99],
        [0.75, 1.12, 1.55, 1.93, 2.32],
        [0.86, 1.28, 1.71, 2.21, 2.65],
        [0.96, 1.44, 1.93, 2.48, 2.98],
        [1.07, 1.60, 2.14, 2.67, 3.31],
        [1.18, 1.76, 2.35, 2.94, 3.64],
        [1.28, 1.93, 2.57, 3.21, 3.85],
    ],
];

/// How a part opens (AD O D3 names the types the tables cover).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpeningStyle {
    SideHung,
    TopHung,
    BottomHung,
    CentrePivot,
    Sash,
    Sliding,
    TiltAndTurn,
}

impl OpeningStyle {
    /// The style a saved `_vulcan_overheating_opening_style` value names; None for any other.
    pub fn from_key(value: &str) -> Option<Self> {
        Some(match value {
            "side_hung" => Self::SideHung,
            "top_hung" => Self::TopHung,
            "bottom_hung" => Self::BottomHung,
            "centre_pivot" => Self::CentrePivot,
            "sash" => Self::Sash,
            "sliding" => Self::Sliding,
            "tilt_and_turn" => Self::TiltAndTurn,
            _ => return None,
        })
    }

    /// A hinged part opens to an angle (Opens to); a sash, sliding or tilt-and-turn part has none.
    pub fn hinged(self) -> bool {
        matches!(
            self,
            Self::SideHung | Self::TopHung | Self::BottomHung | Self::CentrePivot
        )
    }
}

/// A table value: the equivalent area in m² (to 0.01) and the table it is read from (1 to 9).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TableArea {
    pub area_m2: f64,
    pub table: u8,
}

/// Why the tables give no value for a part. Each is its own message.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum NoTableArea {
    /// A hinged part with no listed Opens to angle.
    NoAngle,
    /// A sliding or tilt-and-turn part: AD O D3 has no table for it.
    TypedOnly,
    /// The part's size is outside the tables: `width_m` by `height_m`, the size looked up (for a
    /// centre pivot part, one section: half the free area height).
    OutsideTables { width_m: f64, height_m: f64 },
    /// The part has no width or no free area height above 0.
    NoSize,
}

/// The equivalent area of a part `width_m` wide with a free area height of `height_m` that opens
/// the `style` way to `angle` degrees (AD O D3):
/// - side hung: h is the free area height, w the width;
/// - top and bottom hung: "the 'h' and 'w' should be reversed" (D3 a);
/// - centre pivot: two sections, each the full width and half the free area height, hinged along
///   the width (a horizontal pivot), each assessed as a top or bottom hung window (D3 b);
/// - sash: Table D9, "assuming an opening angle of 90 degrees" (D3 c), whatever the angle;
/// - sliding and tilt-and-turn: no table.
///
/// The angle must be one the tables list.
pub fn equivalent_area(
    style: OpeningStyle,
    angle: Option<f64>,
    width_m: f64,
    height_m: f64,
) -> Result<TableArea, NoTableArea> {
    if !(width_m > 0.0 && height_m > 0.0 && width_m.is_finite() && height_m.is_finite()) {
        return Err(NoTableArea::NoSize);
    }
    let outside = NoTableArea::OutsideTables { width_m, height_m };
    let table = match style {
        OpeningStyle::Sliding | OpeningStyle::TiltAndTurn => return Err(NoTableArea::TypedOnly),
        OpeningStyle::Sash => 9,
        _ => angle.and_then(listed_table).ok_or(NoTableArea::NoAngle)?,
    };
    let area_m2 = match style {
        OpeningStyle::SideHung | OpeningStyle::Sash => {
            table_value(table, height_m, width_m).ok_or(outside)?
        }
        OpeningStyle::TopHung | OpeningStyle::BottomHung => {
            table_value(table, width_m, height_m).ok_or(outside)?
        }
        OpeningStyle::CentrePivot => round2(
            2.0 * table_value(table, width_m, height_m / 2.0).ok_or(
                NoTableArea::OutsideTables {
                    width_m,
                    height_m: height_m / 2.0,
                },
            )?,
        ),
        OpeningStyle::Sliding | OpeningStyle::TiltAndTurn => unreachable!(),
    };
    Ok(TableArea { area_m2, table })
}

/// The table (1 to 9) a listed angle is read from; None for an angle the tables do not list.
fn listed_table(angle: f64) -> Option<u8> {
    ANGLES
        .iter()
        .position(|listed| (angle - f64::from(*listed)).abs() < 1e-9)
        .map(|index| index as u8 + 1)
}

/// Where `value` falls on a listed axis: the index at or below it and the fraction of the way to
/// the next; None outside the axis.
fn axis_position(listed: &[f64], value: f64) -> Option<(usize, f64)> {
    let last = listed.len() - 1;
    if value < listed[0] - 1e-9 || value > listed[last] + 1e-9 {
        return None;
    }
    if value >= listed[last] - 1e-9 {
        return Some((last, 0.0));
    }
    let index = (0..last)
        .rev()
        .find(|i| listed[*i] <= value + 1e-9)
        .unwrap_or(0);
    let fraction = ((value - listed[index]) / (listed[index + 1] - listed[index])).max(0.0);
    Some((index, fraction))
}

/// True when a part `width_m` wide with a free area height of `height_m` is a size the tables list,
/// read as a side hung or sash part (h is the free area height) or as a top or bottom hung part (h
/// and w reversed, AD O D3 a). For a reader that no longer knows how the part opens (a scenario on
/// the HEM model): a size outside both readings is outside the tables for every style but a centre
/// pivot, whose half sections `equivalent_area` checks itself.
pub fn size_in_tables(width_m: f64, height_m: f64) -> bool {
    let listed = |h: f64, w: f64| {
        axis_position(&HEIGHTS, h).is_some() && axis_position(&WIDTHS, w).is_some()
    };
    width_m.is_finite()
        && height_m.is_finite()
        && (listed(height_m, width_m) || listed(width_m, height_m))
}

/// One value of Table D`table` for hinge length h and width w, linear in both between the listed
/// sizes, to the tables' 0.01 m²; None outside them.
fn table_value(table: u8, h: f64, w: f64) -> Option<f64> {
    let (row, row_fraction) = axis_position(&HEIGHTS, h)?;
    let (column, column_fraction) = axis_position(&WIDTHS, w)?;
    let grid = &TABLES[usize::from(table) - 1];
    let at = |r: usize, c: usize| grid[r.min(HEIGHTS.len() - 1)][c.min(WIDTHS.len() - 1)];
    let along = |r: usize| at(r, column) + column_fraction * (at(r, column + 1) - at(r, column));
    Some(round2(
        along(row) + row_fraction * (along(row + 1) - along(row)),
    ))
}

/// `equivalent_area` for a host (the web WASM's `window_open_area`): `{"style", "angle",
/// "width_m", "height_m"}` in, `{"area_m2", "table"}` or `{"none": <why>}` out, where why is
/// `no_style` (no style or one Vulcan does not know), `no_angle`, `typed_only`, `outside_tables`
/// or `no_size`. An error when the input is not a JSON object.
pub fn window_open_area_json(input_json: &str) -> Result<String, String> {
    let input: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(input_json).map_err(|e| format!("not a JSON object: {e}"))?;
    let number = |key: &str| input.get(key).and_then(serde_json::Value::as_f64);
    let style = input
        .get("style")
        .and_then(serde_json::Value::as_str)
        .and_then(OpeningStyle::from_key);
    let answer = match style {
        None => serde_json::json!({ "none": "no_style" }),
        Some(style) => match equivalent_area(
            style,
            number("angle"),
            number("width_m").unwrap_or(0.0),
            number("height_m").unwrap_or(0.0),
        ) {
            Ok(TableArea { area_m2, table }) => {
                serde_json::json!({ "area_m2": area_m2, "table": table })
            }
            Err(why) => serde_json::json!({ "none": why.code() }),
        },
    };
    Ok(answer.to_string())
}

impl NoTableArea {
    /// The reason's name, as hosts read it.
    pub fn code(self) -> &'static str {
        match self {
            Self::NoAngle => "no_angle",
            Self::TypedOnly => "typed_only",
            Self::OutsideTables { .. } => "outside_tables",
            Self::NoSize => "no_size",
        }
    }
}

/// Which part of a window opens. It places the opening's mid height.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpeningPart {
    Whole,
    Top,
    Bottom,
}

impl OpeningPart {
    /// The part a saved `_vulcan_ui_opening_part` names: none is Whole; None for another value.
    pub fn from_key(value: Option<&str>) -> Option<Self> {
        match value {
            None | Some("whole") => Some(Self::Whole),
            Some("top") => Some(Self::Top),
            Some("bottom") => Some(Self::Bottom),
            Some(_) => None,
        }
    }
}

/// The mid height of the part that opens, to 0.01 m: the window's base `base_m` plus the
/// distance up the window to the centre of the part (half the height for Whole; for Top, the
/// height less half the free area height; for Bottom, half the free area height), times how far
/// the window rises per metre (1 upright, sin(pitch) for a roof window, whose height runs up the
/// slope). A free area height that is blank or above the height is the height. None without a
/// height above 0. The one owner of the rule: the converter derives a blank mid height with it, and
/// the editor calls it through the WASM (`window_mid_height`).
pub fn opening_mid_height(
    base_m: f64,
    height_m: f64,
    part: OpeningPart,
    free_m: Option<f64>,
    pitch: Option<f64>,
) -> Option<f64> {
    if !(base_m.is_finite() && height_m.is_finite() && height_m > 0.0) {
        return None;
    }
    let free = free_m
        .filter(|f| f.is_finite() && *f > 0.0)
        .map_or(height_m, |f| f.min(height_m));
    let along = match part {
        OpeningPart::Whole => height_m / 2.0,
        OpeningPart::Top => height_m - free / 2.0,
        OpeningPart::Bottom => free / 2.0,
    };
    let rise = match pitch {
        Some(p)
            if p.is_finite()
                && p >= 0.0
                && crate::builder::pitch_facing(p) == crate::builder::PitchFacing::Up =>
        {
            p.to_radians().sin()
        }
        _ => 1.0,
    };
    Some(round2(base_m + along * rise))
}

/// `opening_mid_height` for a host (the web WASM's `window_mid_height`): `{"base_m", "height_m",
/// "part", "free_m", "pitch"}` in, the mid height or `null` out. An error when the input is not a
/// JSON object or names a part Vulcan does not know.
pub fn window_mid_height_json(input_json: &str) -> Result<String, String> {
    let input: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(input_json).map_err(|e| format!("not a JSON object: {e}"))?;
    let number = |key: &str| input.get(key).and_then(serde_json::Value::as_f64);
    let part = OpeningPart::from_key(input.get("part").and_then(serde_json::Value::as_str))
        .ok_or_else(|| format!("unknown part {:?}", input.get("part")))?;
    let mid = opening_mid_height(
        number("base_m").unwrap_or(f64::NAN),
        number("height_m").unwrap_or(f64::NAN),
        part,
        number("free_m"),
        number("pitch"),
    );
    Ok(serde_json::json!(mid).to_string())
}

/// Whether a stated open area is the one the editor wrote before it took the open area from
/// Approved Document O: the width (to 0.01 m) × the free area height (no more than the height
/// when the height is above 0), down to 0.001 m² (`openAreaOf`, windowOpenings.ts, before 4 Dec
/// 2026), within the 0.005 m² the editor kept in step. Detection only: no value is worked out
/// from it. The one owner of the check: the converter warns with it, and the editor calls it
/// through the WASM (`window_old_rule_open_area`).
pub fn is_old_rule_open_area(
    width_m: f64,
    height_m: Option<f64>,
    free_m: f64,
    area_m2: f64,
) -> bool {
    if !(width_m.is_finite() && free_m.is_finite() && area_m2.is_finite())
        || width_m <= 0.0
        || free_m <= 0.0
    {
        return false;
    }
    let open = height_m
        .filter(|h| h.is_finite() && *h > 0.0)
        .map_or(free_m, |h| free_m.min(h));
    let old = (round2(width_m) * open * 1000.0 + 1e-6).floor() / 1000.0;
    (area_m2 - old).abs() <= 0.005 + 1e-9
}

/// `is_old_rule_open_area` for a host (the web WASM's `window_old_rule_open_area`): `{"area",
/// "free_area_height", "height", "widths": [...]}` in, `{"old_rule": true}` when the area is the
/// old rule's value for any of the widths (a part is checked against its own width and the whole
/// window's: an earlier "Add opening" copied the window's value into the first part), else
/// `{"old_rule": false}`. A blank area, free area height or width is not the old rule. An error
/// when the input is not a JSON object.
pub fn window_old_rule_open_area_json(input_json: &str) -> Result<String, String> {
    let input: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(input_json).map_err(|e| format!("not a JSON object: {e}"))?;
    let number = |key: &str| input.get(key).and_then(serde_json::Value::as_f64);
    let old_rule = match (number("area"), number("free_area_height")) {
        (Some(area), Some(free)) => input
            .get("widths")
            .and_then(serde_json::Value::as_array)
            .is_some_and(|widths| {
                widths
                    .iter()
                    .filter_map(serde_json::Value::as_f64)
                    .any(|width| is_old_rule_open_area(width, number("height"), free, area))
            }),
        _ => false,
    };
    Ok(serde_json::json!({ "old_rule": old_rule }).to_string())
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {

    #[test]
    fn size_in_tables_reads_the_tables_either_way_round() {
        assert!(size_in_tables(1.0, 1.0));
        // 2 m wide by 0.6 m: outside side hung, inside top hung (h and w reversed).
        assert!(size_in_tables(2.0, 0.6));
        assert!(!size_in_tables(0.4, 0.6));
        assert!(!size_in_tables(2.0, 2.0));
        assert!(!size_in_tables(f64::NAN, 1.0));
    }

    use super::*;
    use OpeningStyle::*;

    fn area(style: OpeningStyle, angle: Option<f64>, w: f64, h: f64) -> f64 {
        equivalent_area(style, angle, w, h).unwrap().area_m2
    }

    #[test]
    fn every_listed_size_reads_its_table_value() {
        for (t, angle) in ANGLES.iter().enumerate() {
            for (r, h) in HEIGHTS.iter().enumerate() {
                for (c, w) in WIDTHS.iter().enumerate() {
                    let got = equivalent_area(SideHung, Some(f64::from(*angle)), *w, *h).unwrap();
                    assert_eq!((got.area_m2, got.table), (TABLES[t][r][c], t as u8 + 1));
                }
            }
        }
    }

    #[test]
    fn the_tables_rise_with_the_angle_and_with_the_height() {
        // A typing slip in the copied tables breaks one of these (checked against AD O 2021).
        for (t, pair) in TABLES.windows(2).enumerate() {
            for (r, (lower, higher)) in pair[0].iter().zip(&pair[1]).enumerate() {
                for (c, (a, b)) in lower.iter().zip(higher).enumerate() {
                    assert!(b >= a, "D{} r{r} c{c}", t + 2);
                }
            }
        }
        for grid in TABLES {
            for rows in grid.windows(2) {
                for (a, b) in rows[0].iter().zip(&rows[1]) {
                    assert!(b >= a);
                }
            }
        }
        // Spot values as printed: D1 h 0.5 w 0.5, D3 h 1.0 w 1.0, D5 h 2.0 w 1.25, D9 h 3.0 w 1.5.
        assert_eq!(TABLES[0][0][0], 0.08);
        assert_eq!(TABLES[2][2][2], 0.64);
        assert_eq!(TABLES[4][6][3], 1.97);
        assert_eq!(TABLES[8][10][4], 3.85);
    }

    #[test]
    fn corners_of_each_table() {
        for (t, angle) in ANGLES.iter().enumerate() {
            let grid = TABLES[t];
            let a = Some(f64::from(*angle));
            assert_eq!(area(SideHung, a, 0.5, 0.5), grid[0][0]);
            assert_eq!(area(SideHung, a, 1.5, 0.5), grid[0][4]);
            assert_eq!(area(SideHung, a, 0.5, 3.0), grid[10][0]);
            assert_eq!(area(SideHung, a, 1.5, 3.0), grid[10][4]);
        }
    }

    #[test]
    fn interpolates_linearly_between_listed_sizes() {
        // D3, h 1.10 between 1.0 (0.96 at w 1.25 ... ) and 1.25: the design's example window,
        // 1.20 m wide with a 1.10 m free area height, side hung to 30°.
        // w 1.20 is 0.8 of the way from 1.0 to 1.25; h 1.10 is 0.4 of the way from 1.0 to 1.25.
        // Row h 1.0: 0.64 + 0.8 x (0.90 - 0.64) = 0.848; row h 1.25: 0.80 + 0.8 x (1.00 - 0.80) = 0.96.
        // 0.848 + 0.4 x (0.96 - 0.848) = 0.8928 -> 0.89.
        assert_eq!(area(SideHung, Some(30.0), 1.2, 1.1), 0.89);
        // Halfway along one axis: D1 h 0.5, w 0.625 = (0.08 + 0.14) / 2.
        assert_eq!(area(SideHung, Some(10.0), 0.625, 0.5), 0.11);
        // Halfway along the other: D9 w 1.5, h 2.875 = (3.64 + 3.85) / 2 = 3.745 -> 3.75 (float: 3.74).
        let mid = area(SideHung, Some(90.0), 1.5, 2.875);
        assert!((mid - 3.745).abs() <= 0.0051, "{mid}");
    }

    #[test]
    fn outside_the_tables_there_is_no_value() {
        let outside = |w: f64, h: f64| NoTableArea::OutsideTables {
            width_m: w,
            height_m: h,
        };
        assert_eq!(
            equivalent_area(SideHung, Some(30.0), 0.49, 1.0),
            Err(outside(0.49, 1.0))
        );
        assert_eq!(
            equivalent_area(SideHung, Some(30.0), 1.51, 1.0),
            Err(outside(1.51, 1.0))
        );
        assert_eq!(
            equivalent_area(SideHung, Some(30.0), 1.0, 0.49),
            Err(outside(1.0, 0.49))
        );
        assert_eq!(
            equivalent_area(SideHung, Some(30.0), 1.0, 3.01),
            Err(outside(1.0, 3.01))
        );
        // A top-hung fanlight 1.20 m wide and 0.40 m high: w 0.40 is below the tables.
        assert_eq!(
            equivalent_area(TopHung, Some(30.0), 1.2, 0.4),
            Err(outside(1.2, 0.4))
        );
        // The listed edges are inside.
        assert!(equivalent_area(SideHung, Some(30.0), 0.5, 0.5).is_ok());
        assert!(equivalent_area(SideHung, Some(30.0), 1.5, 3.0).is_ok());
    }

    #[test]
    fn top_and_bottom_hung_swap_h_and_w() {
        // A top-hung part 2.0 m wide, 1.0 m high: h = 2.0 (the hinge), w = 1.0: D3 row 2.0, column 1.0.
        assert_eq!(area(TopHung, Some(30.0), 2.0, 1.0), 1.21);
        assert_eq!(area(BottomHung, Some(30.0), 2.0, 1.0), 1.21);
        // Side hung, the same part is 2.0 m wide: outside the tables' 1.5 m.
        assert!(equivalent_area(SideHung, Some(30.0), 2.0, 1.0).is_err());
    }

    #[test]
    fn centre_pivot_is_two_top_hung_sections_of_half_the_height() {
        // 1.0 m wide, 1.2 m high: two sections h 1.0 (the width), w 0.6, D3.
        // Row h 1.0: 0.30 + 0.4 x (0.48 - 0.30) = 0.372 -> 0.37; x 2 = 0.74.
        assert_eq!(area(CentrePivot, Some(30.0), 1.0, 1.2), 0.74);
        // A centre-pivot roof window 0.98 m high: each section 0.49 m, below the tables.
        assert!(matches!(
            equivalent_area(CentrePivot, Some(30.0), 1.14, 0.98),
            Err(NoTableArea::OutsideTables { .. })
        ));
    }

    #[test]
    fn sash_reads_table_d9_at_90_degrees_whatever_the_angle() {
        let d9 = equivalent_area(Sash, None, 1.0, 1.0).unwrap();
        assert_eq!((d9.area_m2, d9.table), (0.88, 9));
        assert_eq!(equivalent_area(Sash, Some(30.0), 1.0, 1.0).unwrap(), d9);
    }

    #[test]
    fn sliding_and_tilt_and_turn_must_be_typed() {
        assert_eq!(
            equivalent_area(Sliding, Some(30.0), 1.0, 1.0),
            Err(NoTableArea::TypedOnly)
        );
        assert_eq!(
            equivalent_area(TiltAndTurn, None, 1.0, 1.0),
            Err(NoTableArea::TypedOnly)
        );
    }

    #[test]
    fn a_hinged_part_needs_a_listed_angle() {
        assert_eq!(
            equivalent_area(SideHung, None, 1.0, 1.0),
            Err(NoTableArea::NoAngle)
        );
        assert_eq!(
            equivalent_area(SideHung, Some(35.0), 1.0, 1.0),
            Err(NoTableArea::NoAngle)
        );
    }

    #[test]
    fn the_mid_height_is_the_centre_of_the_part_that_opens() {
        use OpeningPart::*;
        // A 1.30 m window on a 1.00 m sill, free area height 0.40 m.
        assert_eq!(
            opening_mid_height(1.0, 1.3, Whole, Some(0.4), None),
            Some(1.65)
        );
        assert_eq!(
            opening_mid_height(1.0, 1.3, Top, Some(0.4), None),
            Some(2.1)
        );
        assert_eq!(
            opening_mid_height(1.0, 1.3, Bottom, Some(0.4), None),
            Some(1.2)
        );
        // A blank free area height, or one above the height, is the height.
        assert_eq!(opening_mid_height(1.0, 1.3, Top, None, None), Some(1.65));
        assert_eq!(
            opening_mid_height(1.0, 1.3, Bottom, Some(2.0), None),
            Some(1.65)
        );
        // A roof window at 30°: its height runs up the slope, so it rises half as far.
        assert_eq!(
            opening_mid_height(3.0, 1.2, Whole, None, Some(30.0)),
            Some(3.3)
        );
        // Upright (90°) and downward pitches rise one for one.
        assert_eq!(
            opening_mid_height(1.0, 1.0, Whole, None, Some(90.0)),
            Some(1.5)
        );
        assert_eq!(opening_mid_height(1.0, 0.0, Whole, None, None), None);
        assert_eq!(OpeningPart::from_key(Some("side")), None);
    }

    #[test]
    fn a_part_with_no_size_has_no_value() {
        assert_eq!(
            equivalent_area(SideHung, Some(30.0), 0.0, 1.0),
            Err(NoTableArea::NoSize)
        );
    }

    #[test]
    fn every_table_value_is_less_than_its_opening() {
        // So a part's table value never exceeds its width by its free area height, and the parts'
        // sum never exceeds the window when their widths do not.
        for grid in TABLES {
            for (r, h) in HEIGHTS.iter().enumerate() {
                for (c, w) in WIDTHS.iter().enumerate() {
                    assert!(grid[r][c] < w * h, "{} >= {w} x {h}", grid[r][c]);
                }
            }
        }
    }
}

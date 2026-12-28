// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! HEMIE shading for existing buildings. HEMIE takes categories, not measured objects:
//! - Distant shading: four 90° segments centred on the reference orientation (segment 1) and
//!   clockwise from it, each with a level of sky blocked and whether the roof is shaded. Per
//!   segment: the `HEMIE_distant_shading` setting's stated level, else the level the drawn
//!   Context Shading gives, else very light (nothing drawn).
//! - Close shading: a category per kind on each window (`overhang`, `side_fin_left`,
//!   `side_fin_right`, `obstacle`), stated on the window row. A measured Window Shading row
//!   needs the category of its kind. Reveals are left out (see `NO_REVEAL`).

use super::{default_shown, error, notice, quoted, storey_gap, Ctx, El, Settings, SETTING};
use crate::finalization::SchemaOmission;
use crate::ValidationError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

/// HEMIE's segment keys, segment 1 to 4.
const SEGMENTS: [&str; 4] = [
    "shading_segment_reference_orientation",
    "reference_segment_reference_orientation_plus_90",
    "reference_segment_reference_orientation_plus_180",
    "reference_segment_reference_orientation_plus_270",
];

/// DESNZ-defined: the level for a fraction of sky blocked. Bands: very heavy over 90%, heavy
/// 60–90%, average ("Moderate" in HEMIE) 40–60%, light 10–40%, very light under 10% (open sky
/// included: there is no "none"). ours: a fraction on a shared bound takes the heavier level.
fn level(blocked: f64) -> &'static str {
    match blocked {
        f if f > 0.9 => "Very heavy",
        f if f >= 0.6 => "Heavy",
        f if f >= 0.4 => "Moderate",
        f if f >= 0.1 => "Light",
        _ => "Very light",
    }
}

/// HEMIE's share of a segment's sky for each level (its virtual object's blocked elevation over
/// 90°).
fn level_fraction(level: &str) -> f64 {
    match level {
        "Very heavy" => 0.9,
        "Heavy" => 0.75,
        "Moderate" => 0.5,
        "Light" => 0.25,
        _ => 0.1,
    }
}

/// ours, an assumption derived from HEMIE's own shading model: the share of the roof's sky above
/// which a drawn segment's roof is sent as shaded. HEMIE builds one virtual obstacle per segment
/// whose top subtends the level's angle (fraction × 90°) from the base; with roof shading its
/// height is 25 times the dwelling's, so from the roof it subtends atan(24/25 × tan(fraction ×
/// 90°)): about 10%, 24%, 49%, 74% and 90% of the roof's sky from very light to very heavy.
/// Without roof shading it stops at the dwelling height and the roof sees none of it. The roof is
/// shaded when the drawing blocks at least half of what HEMIE's shaded roof would get at the level
/// sent (4.8%, 12%, 24%, 37%, 45%): whichever of HEMIE's two values is nearer the drawing.
fn roof_shading_threshold(level: &str) -> f64 {
    let wall = (level_fraction(level) * 90.0).to_radians();
    let roof = (24.0 / 25.0 * wall.tan()).atan().to_degrees() / 90.0;
    roof / 2.0
}

fn num(row: &super::Row, keys: &[&str]) -> Option<f64> {
    let value = keys.iter().find_map(|k| row.get(*k))?;
    value
        .as_f64()
        .or_else(|| crate::builder::parse_finite(value.as_str()?))
        .filter(|v: &f64| v.is_finite())
}

fn text<'r>(row: &'r super::Row, keys: &[&str]) -> Option<&'r str> {
    keys.iter()
        .find_map(|k| row.get(*k)?.as_str())
        .filter(|s| !s.is_empty())
}

/// A drawn Context Shading object as the sky sees it from the lowest storey.
struct Object<'r> {
    name: &'r str,
    start: f64,
    end: f64,
    /// Elevation (°) of its top (obstacle) or of its underside (overhang).
    angle: f64,
    overhang: bool,
    /// Height above the ventilation zone base.
    height: f64,
    distance: f64,
}

impl Object<'_> {
    fn covers(&self, azimuth: f64) -> bool {
        let span = self.end - self.start;
        span.abs() >= 360.0 || (azimuth - self.start).rem_euclid(360.0) < span.rem_euclid(360.0)
    }
}

/// The fraction of the sky dome from the horizon to overhead blocked at one azimuth: an obstacle
/// blocks up to its angle, an overhang above its angle.
fn blocked_at(objects: &[Object], azimuth: f64) -> f64 {
    let (mut below, mut above) = (0.0_f64, 90.0_f64);
    for o in objects.iter().filter(|o| o.covers(azimuth)) {
        if o.overhang {
            above = above.min(o.angle);
        } else {
            below = below.max(o.angle);
        }
    }
    ((below + 90.0 - above) / 90.0).min(1.0)
}

/// The azimuths where what shades a segment can change: its bounds and each object's start and
/// end inside it, in order.
fn cuts(objects: &[Object], centre: f64) -> Vec<f64> {
    let lo = centre - 45.0;
    let mut cuts = vec![lo, lo + 90.0];
    for o in objects {
        for a in [o.start, o.end] {
            let a = lo + (a - lo).rem_euclid(360.0);
            if a < lo + 90.0 {
                cuts.push(a);
            }
        }
    }
    cuts.sort_by(f64::total_cmp);
    cuts
}

/// method-note: epc-distant-shading-bands
/// DESNZ-defined: the share of a segment's sky dome the objects block, the mean of the blocked
/// elevation over the segment's azimuths. Exact: the blocked elevation changes only at a cut.
fn blocked(objects: &[Object], centre: f64) -> f64 {
    cuts(objects, centre)
        .windows(2)
        .map(|w| (w[1] - w[0]) * blocked_at(objects, (w[0] + w[1]) / 2.0))
        .sum::<f64>()
        / 90.0
}

/// One distant shading segment as converted, for the editor's quadrant view.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HemieQuadrant {
    /// HEMIE's segment key, which the stated setting is keyed by.
    pub key: String,
    /// "Front", "Right", "Back" or "Left", as seen looking out of the front door.
    pub name: String,
    /// Bearing of the segment's centre (°).
    pub centre: f64,
    /// The level sent, and where it comes from: "stated", "drawn" or "none" (nothing drawn).
    pub shading_fraction: String,
    /// The level sent, in the words the editor shows (`plain`).
    pub level_label: String,
    pub source: String,
    /// The level the drawing gives; absent when nothing is drawn in the segment.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drawn: Option<String>,
    /// The drawing's level in the words the editor shows (`plain`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drawn_label: Option<String>,
    /// Roof shading sent, and its source as for the level.
    pub roof_shading: bool,
    pub roof_source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drawn_roof: Option<bool>,
}

/// An existing building's distant shading as converted, for the editor.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct HemieShading {
    /// The bearing segment 1 faces: out of the front-door wall (°).
    pub reference_orientation: f64,
    pub quadrants: Vec<HemieQuadrant>,
    /// Context Shading rows wholly in stated segments: they change nothing sent, so the editor
    /// fades them and their own issues are not raised.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unused_objects: Vec<String>,
}

const LEVELS: [&str; 5] = ["Very heavy", "Heavy", "Moderate", "Light", "Very light"];
const NAMES: [&str; 4] = ["Front", "Right", "Back", "Left"];
const SHADING_POINTER: &str = "/ExternalConditions/shading_segments";

/// Plain words for a level, DESNZ-defined: HEMIE's "Moderate" reads "Average".
fn plain(level: &str) -> &str {
    if level == "Moderate" {
        "Average"
    } else {
        level
    }
}

/// The stated segments: `HEMIE_distant_shading`, a JSON object keyed by HEMIE's segment keys,
/// each with an optional `shading_fraction` and `roof_shading`, and the `reference_orientation`
/// that segment was stated against (the front door then).
/// Boxed: `ValidationError` is too large to return unboxed (`clippy::result_large_err`).
pub(super) fn stated(settings: &Settings) -> Result<Map<String, Value>, Box<ValidationError>> {
    let field = format!("{SETTING}distant_shading");
    let Some(raw) = settings.raw(&field) else {
        return Ok(Map::new());
    };
    let parsed = match raw {
        Value::String(s) => serde_json::from_str::<Map<String, Value>>(s).ok(),
        Value::Object(map) => Some(map.clone()),
        _ => None,
    };
    let valid = parsed.filter(|map| {
        map.iter().all(|(key, value)| {
            SEGMENTS.contains(&key.as_str())
                && value.as_object().is_some_and(|v| {
                    v.iter().all(|(k, x)| match k.as_str() {
                        "shading_fraction" => x.as_str().is_some_and(|l| LEVELS.contains(&l)),
                        "roof_shading" => x.is_boolean(),
                        "reference_orientation" => x.is_number(),
                        _ => false,
                    })
                })
        })
    });
    valid.ok_or_else(|| Box::new(error("SHADING", "/Metadata".into(), "Vulcan cannot read the distant shading in the model. Choose each side's band again on the canvas.".to_string())))
}

/// HEMIE's distant shading input and the editor's view of it. Per segment, the level and roof
/// shading are each the stated value, else what the Context Shading drawn around `geometry`
/// gives, else very light and not shaded (nothing drawn). Notices name each segment's source,
/// and warn where a stated value is far from the drawing or the front door has moved since.
/// Without `sides` (no front door, so none is stated) the notices name no side.
pub(super) fn distant(
    settings: &Settings,
    geometry: &Value,
    sides: bool,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
) -> Option<(Value, HemieShading)> {
    let stated = match stated(settings) {
        Ok(stated) => stated,
        Err(e) => {
            errors.push(*e);
            return None;
        }
    };
    let rows = settings
        .csv
        .get("Context Shading")
        .map_or(&[][..], Vec::as_slice);

    // Measured from the lowest storey (DESNZ-defined): the ventilation zone base height.
    let base = geometry["ventilation_zone_base_height"]
        .as_f64()
        .expect("Geometry states a base height");
    // As HEMIE derives the dwelling height: the tallest part's storeys and the gaps between them.
    let dwelling_height = geometry["building_parts"]
        .as_object()
        .into_iter()
        .flat_map(|parts| parts.values())
        .map(|part| {
            let ceilings: Vec<f64> = part["storeys"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|s| s["ceiling_height"].as_f64())
                .collect();
            ceilings.iter().sum::<f64>() + storey_gap() * (ceilings.len() as f64 - 1.0)
        })
        .fold(0.0, f64::max);
    let orientation = geometry["reference_orientation"]
        .as_f64()
        .expect("Geometry states its reference orientation");
    // As HEMIE centres the segments: on the whole degrees of the reference orientation.
    let reference = orientation.trunc();
    let centre = |k: usize| (reference + 90.0 * k as f64).rem_euclid(360.0);
    let in_segment = |start: f64, end: f64, k: usize| {
        let probe = Object {
            name: "",
            start,
            end,
            angle: 0.0,
            overhang: false,
            height: 0.0,
            distance: 0.0,
        };
        cuts(std::slice::from_ref(&probe), centre(k))
            .windows(2)
            .any(|w| probe.covers((w[0] + w[1]) / 2.0))
    };
    let is_stated = |k: usize| stated.contains_key(SEGMENTS[k]);

    let mut objects = Vec::new();
    let mut unused = Vec::new();
    let mut below = false;
    for row in rows
        .iter()
        .filter(|row| !crate::builder::context_shading_left_out(row))
    {
        let name = text(row, &["Name"]).unwrap_or_default();
        let kind = text(row, &["shading_type", "Type"]);
        let (Some(start), Some(end), Some(kind @ ("obstacle" | "overhang"))) = (
            num(row, &["start_angle", "start angle"]),
            num(row, &["end_angle", "end angle"]),
            kind,
        ) else {
            continue; // the full-input converter reports the row (E027)
        };
        // A row wholly in stated segments changes nothing sent (its drawn level is still shown),
        // so its own issues are not raised.
        // A row in no segment (start = end) is not wholly stated: its issues are still raised.
        let mut covered = (0..4).filter(|&k| in_segment(start, end, k)).peekable();
        let wholly_stated = covered.peek().is_some() && covered.all(is_stated);
        if wholly_stated {
            unused.push(name.to_string());
        }
        // Each part is its own object; a row whose parts do not fit it is the full-input
        // converter's E027. The arcs keep their stored angles: HEMIE takes a mean over each
        // 90° quadrant and sends only a band, so nothing needs whole degrees. FHS and HEM:EPC
        // round to whole degrees because their segment bounds are integers in the schema.
        let arcs: Vec<(f64, f64, Option<f64>)> =
            match crate::builder::context_shading_parts(row, name, start, end) {
                Some(Err(_)) => continue,
                Some(Ok(parts)) => parts
                    .iter()
                    .map(|p| (p.start, p.end, Some(p.distance)))
                    .collect(),
                None => vec![(start, end, num(row, &["distance"]))],
            };
        let distances: Option<Vec<f64>> = arcs.iter().map(|a| a.2.filter(|d| *d > 0.0)).collect();
        let (Some(height), Some(distances)) = (num(row, &["height"]), distances) else {
            if wholly_stated {
                continue;
            }
            errors.push(error("SHADING", super::json_pointer(&["Context Shading", name]), format!("External shading '{name}' has no height, or no distance above 0, so Vulcan cannot measure its distant shading. Give both, or choose the band of each side that the shading lies in.")));
            continue;
        };
        // DESNZ-defined: objects below the lowest storey are ignored, an overhang as well as an
        // obstacle.
        let height = height - base;
        if height <= 0.0 {
            below = true;
            continue;
        }
        for ((start, end, _), distance) in arcs.into_iter().zip(distances) {
            objects.push(Object {
                name,
                start,
                end,
                angle: height.atan2(distance).to_degrees(),
                overhang: kind == "overhang",
                height,
                distance,
            });
        }
    }

    // Each stated segment faces the front door it was stated against: warn on each one the
    // front door has turned from since (by more than half a degree, either way round).
    for (k, key) in SEGMENTS.iter().enumerate() {
        let against = stated
            .get(*key)
            .and_then(|v| v.get("reference_orientation"))
            .and_then(Value::as_f64);
        let turned = against.is_none_or(|r| {
            let d = (r - orientation).rem_euclid(360.0);
            d.min(360.0 - d) > 0.5
        });
        if stated.contains_key(*key) && turned {
            let name = NAMES[k];
            notices.push(notice(&format!("{SHADING_POINTER}/{name}"), format!("Front door changed: check the stated band of {name}. It is relative to the front door, so it now faces another compass direction. Choose the band again, or reset the band to the drawing.")));
        }
    }

    let mut segments = Map::new();
    let mut quadrants = Vec::new();
    let mut described = Vec::new();
    for (k, key) in SEGMENTS.iter().enumerate() {
        let name = NAMES[k];
        let path = format!("{SHADING_POINTER}/{name}");
        let centre = centre(k);
        let cuts = cuts(&objects, centre);
        let inside: Vec<&Object> = objects
            .iter()
            .filter(|o| cuts.windows(2).any(|w| o.covers((w[0] + w[1]) / 2.0)))
            .collect();
        let fraction = blocked(&objects, centre);
        let drawn = (!inside.is_empty()).then(|| level(fraction).to_string());
        let given = stated.get(*key);
        let given_level = given.and_then(|g| g["shading_fraction"].as_str());
        let given_roof = given.and_then(|g| g["roof_shading"].as_bool());

        let (shading, source) = match (given_level, &drawn) {
            (Some(l), _) => (l.to_string(), "stated"),
            (None, Some(d)) => (d.clone(), "drawn"),
            // DESNZ-defined: open sky is very light.
            (None, None) => ("Very light".to_string(), "none"),
        };
        // What shades the roof: obstacles that rise above the dwelling, and overhangs (a canopy)
        // over it, seen from the dwelling height. An overhang whose underside is below the roof
        // covers all of the roof's sky where it is.
        let over_roof = |o: &Object| o.height > dwelling_height || o.overhang;
        let tall: Vec<&str> = inside
            .iter()
            .filter(|o| over_roof(o))
            .map(|o| o.name)
            .collect();
        let roof_objects: Vec<Object> = objects
            .iter()
            .filter(|o| over_roof(o))
            .map(|o| Object {
                angle: (o.height - dwelling_height)
                    .atan2(o.distance)
                    .to_degrees()
                    .max(0.0),
                height: (o.height - dwelling_height).max(0.0),
                ..*o
            })
            .collect();
        let roof_fraction = blocked(&roof_objects, centre);
        let drawn_roof = drawn
            .is_some()
            .then_some(roof_fraction >= roof_shading_threshold(&shading));
        let (roof, roof_source) = match (given_roof, drawn_roof) {
            (Some(r), _) => (r, "stated"),
            (None, Some(r)) => (r, "drawn"),
            (None, None) => (false, "none"),
        };
        if let (Some(l), Some(d)) = (given_level, &drawn) {
            let rank = |x: &str| LEVELS.iter().position(|y| *y == x).expect("level");
            if rank(l).abs_diff(rank(d)) >= 2 {
                notices.push(notice(&path, format!("{name}: stated {}, the drawing gives {}. Check the band or reset to the drawing.", plain(l), plain(d))));
            }
        }
        if let (Some(r), Some(d)) = (given_roof, drawn_roof) {
            if r != d {
                let says = |shaded: bool| {
                    if shaded {
                        "roof shaded"
                    } else {
                        "roof not shaded"
                    }
                };
                notices.push(notice(&path, format!("{name}: stated {}, the drawing gives {}. Check the roof shading, or reset the roof shading to the drawing.", says(r), says(d))));
            }
        }
        segments.insert(
            (*key).into(),
            json!({"shading_fraction": shading, "roof_shading": roof}),
        );
        let range = format!(
            "{:.0}–{:.0}°",
            (centre - 45.0).rem_euclid(360.0),
            (centre + 45.0).rem_euclid(360.0)
        );
        described.push(format!(
            "{} {}, {}; roof {}, {}",
            if sides {
                format!("{name} ({range})")
            } else {
                range
            },
            plain(&shading),
            match source {
                "drawn" => format!("from drawing ({:.0}% of the sky blocked)", fraction * 100.0),
                "none" => "nothing drawn".to_string(),
                s => s.to_string(),
            },
            if roof { "shaded" } else { "not shaded" },
            match (roof_source, tall.is_empty()) {
                ("drawn", false) => format!(
                    "from drawing ({}: {:.0}% of the roof's sky)",
                    quoted(&tall),
                    roof_fraction * 100.0
                ),
                ("drawn", true) => "from drawing".to_string(),
                ("none", _) => "nothing drawn".to_string(),
                (s, _) => s.to_string(),
            },
        ));
        quadrants.push(HemieQuadrant {
            key: (*key).into(),
            name: name.into(),
            centre,
            level_label: plain(&shading).to_string(),
            shading_fraction: shading,
            source: source.into(),
            drawn_label: drawn.as_deref().map(|level| plain(level).to_string()),
            drawn,
            roof_shading: roof,
            roof_source: roof_source.into(),
            drawn_roof,
        });
    }
    let nothing_anywhere = quadrants
        .iter()
        .all(|q| q.source == "none" && q.roof_source == "none");
    // Objects all below the dwelling are said to be left out, which nothing else shows.
    if nothing_anywhere && below {
        let message = if sides {
            "Everything drawn sits below the dwelling, so Vulcan leaves it out of distant shading, and each side stays Very light. Draw what shades a side, or choose its band."
        } else {
            "Everything drawn sits below the dwelling, so Vulcan leaves it out of distant shading, which stays Very light all round. Draw what shades the home."
        };
        notices.push(notice(SHADING_POINTER, message.into()));
    } else if !nothing_anywhere {
        let replace = if sides && quadrants.iter().any(|q| q.source == "drawn") {
            " Choose a side's band to replace what the drawing gives."
        } else {
            ""
        };
        notices.push(notice(SHADING_POINTER, format!("Vulcan measures distant shading from {base:.2} m (the lowest storey). It shades the roof when the drawing blocks at least half of the roof's sky above the dwelling's {dwelling_height:.2} m height: {}.{replace}", described.join("; "))));
    }
    // The sides the assessor left unset (no band chosen, nothing drawn), on the Site row. A side
    // chosen as very light is their answer and is not named.
    let unset: Vec<String> = quadrants
        .iter()
        .filter(|q| q.source == "none")
        .map(|q| q.name.to_lowercase())
        .collect();
    if !sides {
        if unset.len() == SEGMENTS.len() && !below {
            notices.push(default_shown(
                &format!("/Metadata/{SETTING}distant_shading"),
                "Distant shading is not set, so it is Very light (open sky) all round.".into(),
            ));
        }
    } else if let (Some((last, rest)), false) = (unset.split_last(), nothing_anywhere && below) {
        let (sides, they) = if rest.is_empty() {
            (format!("{last} side"), "it takes")
        } else {
            (format!("{} and {last} sides", rest.join(", ")), "they take")
        };
        notices.push(default_shown(
            &format!("/Metadata/{SETTING}distant_shading"),
            format!("Distant shading on the {sides} is not set, so {they} Very light (open sky)."),
        ));
    }
    Some((
        json!({"model_type": "hemie", "DwellingShadingSegments": segments}),
        HemieShading {
            reference_orientation: orientation,
            quadrants,
            unused_objects: unused,
        },
    ))
}

/// The HEMIE field for a measured Window Shading type, and the categories it takes.
const KINDS: [(&str, &str, &str); 4] = [
    (
        "overhang",
        "overhang",
        "roof eaves overhang, open porch, canopy or veranda, or balcony above",
    ),
    (
        "sidefinleft",
        "side_fin_left",
        "opaque, frosted glass or bars",
    ),
    (
        "sidefinright",
        "side_fin_right",
        "opaque, frosted glass or bars",
    ),
    ("object", "obstacle", "balcony front"),
];

/// Why a reveal is left out: HEMIE 0.18.1's only reveal category ("deep window") expands to a
/// window shading object of type "reveal", which the pinned EPC wrapper rejects ("Invalid
/// WindowShadingType: reveal": its daylight step does not ask HEM Core to expand reveals). No
/// other category matches a reveal's size, so a drawn or stated reveal is left out with a notice.
/// method-note: epc-window-reveals
const NO_REVEAL: &str = "HEM:EPC does not take a reveal, so the run leaves it out";

/// The window's close-shading categories. Stated categories are the assessor's; a measured
/// Window Shading row needs the category of its kind (what the feature is: a canopy or a
/// balcony, opaque or frosted, is not in the drawing). Reveals are left out (`NO_REVEAL`).
pub(super) fn close(ctx: &mut Ctx, e: &El, w: &mut Value) {
    for field in ["overhang", "side_fin_left", "side_fin_right", "obstacle"] {
        if let Some(category) = e.get(field) {
            w[field] = category.clone();
        }
    }
    let mut shown = Vec::new();
    if let Some(stated) = e.get("reveal") {
        shown.push(format!("reveal {stated}: {NO_REVEAL}"));
    }
    for row in ctx
        .settings
        .csv
        .get("Window Shading")
        .into_iter()
        .flatten()
        .filter(|r| text(r, &["linked_window"]) == Some(e.name))
    {
        let kind = text(row, &["Type", "shading_type"]).unwrap_or("object");
        let depth = num(row, &["depth"]);
        let measured = match depth {
            Some(d) => format!("{kind} {d} m deep"),
            None => kind.to_string(),
        };
        if kind == "reveal" {
            shown.push(format!("{measured}: {NO_REVEAL}"));
            continue;
        }
        let Some((_, field, choices)) = KINDS.iter().find(|(k, _, _)| *k == kind) else {
            ctx.errors.push(error("SHADING", 
                e.path(),
                format!(
                    "Window '{}' has Window Shading of type '{kind}', which HEM:EPC does not take. Change the type to overhang, side fin or object.",
                    e.name
                ),
            ));
            continue;
        };
        let what = match *field {
            "side_fin_left" => "left side fin",
            "side_fin_right" => "right side fin",
            "obstacle" => "balcony front",
            other => other,
        };
        match w.get(*field) {
            Some(stated) => shown.push(format!(
                "the drawn {measured} takes the stated {what} {stated}"
            )),
            None => ctx.errors.push(error(
                "SHADING",
                format!("{}/{field}", e.path()),
                format!(
                    "Window '{}' has a drawn {measured}. Choose what the {what} is: {choices}.",
                    e.name
                ),
            )),
        }
    }
    if !shown.is_empty() {
        ctx.notices.push(notice(
            &e.path(),
            format!("Window '{}' close shading: {}.", e.name, shown.join("; ")),
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{box_walls, csv, gable_roof, ground, house, run, BOX, SETTINGS};
    use super::*;

    fn geometry(reference: f64, base: f64) -> Value {
        json!({"reference_orientation": reference, "ventilation_zone_base_height": base,
            "building_parts": {"Main": {"storeys": [{"ceiling_height": 2.5}, {"ceiling_height": 2.5}]}}})
    }

    struct Out {
        segments: Value,
        shading: HemieShading,
        errors: Vec<ValidationError>,
        notices: Vec<String>,
        paths: Vec<String>,
    }

    impl Out {
        fn level(&self, k: usize) -> &str {
            self.segments[SEGMENTS[k]]["shading_fraction"]
                .as_str()
                .unwrap()
        }
        fn roof(&self, k: usize) -> bool {
            self.segments[SEGMENTS[k]]["roof_shading"]
                .as_bool()
                .unwrap()
        }
        fn notice(&self, text: &str) -> bool {
            self.notices.iter().any(|n| n.contains(text))
        }
    }

    /// Context Shading rows (Name, Type, shading_type, start, end, distance, height) around a
    /// dwelling 5.25 m high; `stated` is the `HEMIE_distant_shading` JSON, or "".
    fn derive_all(rows: &[&str], reference: f64, base: f64, stated: &str) -> Out {
        let metadata = if stated.is_empty() {
            String::new()
        } else {
            format!(
                "Metadata,,\nHEMIE_distant_shading,\"{}\"\n\n",
                stated.replace('"', "\"\"")
            )
        };
        let text = format!(
            "{metadata}Context Shading\nName,Type,shading_type,start_angle,end_angle,distance,height,extra_json\n{}\n",
            rows.join("\n")
        );
        let csv = crate::parser::CSVParser::new()
            .parse_csv(&text)
            .expect("csv");
        let settings = Settings {
            csv: &csv,
            missing: Default::default(),
            needed_by: Default::default(),
        };
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        let (value, shading) = distant(
            &settings,
            &geometry(reference, base),
            true,
            &mut errors,
            &mut notices,
        )
        .unwrap_or_default();
        Out {
            segments: value["DwellingShadingSegments"].clone(),
            shading,
            errors,
            paths: notices.iter().map(|n| n.path.clone()).collect(),
            notices: notices.into_iter().map(|n| n.message).collect(),
        }
    }

    fn derive(rows: &[&str], reference: f64) -> Out {
        derive_all(rows, reference, 0.0, "")
    }

    #[test]
    fn an_object_left_out_of_the_run_counts_toward_no_band() {
        // The block alone makes the front Moderate and shades the roof.
        let row = "Block,ContextShading,obstacle,135,225,10,10";
        assert_eq!(derive(&[row], 180.0).level(0), "Moderate");
        // Left out (a tree Vulcan found), the front is as with nothing drawn.
        let out = derive(&[&format!(r#"{row},"{{""_in_run"":false}}""#)], 180.0);
        assert_eq!((out.level(0), out.roof(0)), ("Very light", false));
        assert!(out.errors.is_empty(), "{:?}", out.errors);
        // Included by the assessor, it counts again.
        let out = derive(&[&format!(r#"{row},"{{""_in_run"":true}}""#)], 180.0);
        assert_eq!((out.level(0), out.roof(0)), ("Moderate", true));
    }

    #[test]
    fn a_full_width_obstacle_blocks_its_angle_over_90_degrees() {
        // 10 m high at 10 m: 45° of 90°, half the sky, across the whole front (south) segment.
        let out = derive(&["Block,ContextShading,obstacle,135,225,10,10"], 180.0);
        assert_eq!(out.level(0), "Moderate");
        // It rises 4.75 m above the 5.25 m dwelling, atan(4.75 / 10) = 25.4° of the roof's sky
        // (28%), so the roof is shaded.
        assert!(out.roof(0));
        for k in 1..4 {
            assert_eq!((out.level(k), out.roof(k)), ("Very light", false));
        }
        assert_eq!(out.shading.quadrants[0].source, "drawn");
        assert!(out.notice("Front (135–225°) Average, from drawing (50% of the sky blocked); roof shaded, from drawing ('Block': 28% of the roof's sky)"), "{:?}", out.notices);
    }

    #[test]
    fn the_roof_is_shaded_where_the_drawing_is_nearer_hemies_shaded_roof_than_its_open_one() {
        // HEMIE's shaded roof at each level, and half of it (the threshold).
        for (level, threshold) in [
            ("Very light", 0.048),
            ("Light", 0.1205),
            ("Moderate", 0.2435),
            ("Heavy", 0.3703),
            ("Very heavy", 0.448),
        ] {
            assert!(
                (roof_shading_threshold(level) - threshold).abs() < 5e-4,
                "{level}"
            );
        }
        // A wall 10.85 m high at 10 m, 125.8–234.2°, around a 5.25 m dwelling: from the roof its
        // top is atan(5.6 / 10) = 29.25° up.
        let out = derive(
            &["Wall,ContextShading,obstacle,125.8,234.2,10,10.85"],
            180.0,
        );
        // Front (135–225°), wholly behind it: Moderate, 29.25 / 90 = 32.5% of the roof's sky.
        assert_eq!(out.level(0), "Moderate");
        assert!(out.roof(0));
        // Left (45–135°) and Right (225–315°) each see 9.2° of it: Very light, 9.2 / 90 ×
        // 29.25 / 90 = 3.3% of the roof's sky, under 4.8%. Sent as shaded, HEMIE would give the
        // roof about 10%.
        for k in [1, 3] {
            assert_eq!(
                out.shading.quadrants[k].drawn.as_deref(),
                Some("Very light")
            );
            assert!(!out.roof(k), "{}", out.shading.quadrants[k].name);
        }
        assert!(out.notice("Left (45–135°) Very light, from drawing (5% of the sky blocked); roof not shaded, from drawing ('Wall': 3% of the roof's sky)"), "{:?}", out.notices);
        // Full-width walls, each side of the Light threshold (12%), at 20 m: 10 m high is Light
        // (26.6°, 30%) with 14.8% of the roof's sky; 8 m high is Light (24%) with 8.7%.
        let full = |distance: u32, height: u32| {
            derive(
                &[&format!(
                    "Wall,ContextShading,obstacle,135,225,{distance},{height}"
                )],
                180.0,
            )
        };
        let out = full(20, 10);
        assert_eq!((out.level(0), out.roof(0)), ("Light", true));
        let out = full(20, 8);
        assert_eq!((out.level(0), out.roof(0)), ("Light", false));
        // Each side of the Moderate threshold (24%), at 10 m: 12 m high is Moderate (56%) with
        // 37.8%; 9 m high is Moderate (47%) with 22.8%, which a flat 10% would have shaded.
        let out = full(10, 12);
        assert_eq!((out.level(0), out.roof(0)), ("Moderate", true));
        let out = full(10, 9);
        assert_eq!((out.level(0), out.roof(0)), ("Moderate", false));
    }

    #[test]
    fn a_canopy_over_the_roof_shades_it_though_its_underside_is_below_the_roof() {
        // A tree canopy across the front at 3 m, its underside 4 m up (below the 5.25 m roof):
        // the roof sees none of its sky there.
        let out = derive(&["Tree,ContextShading,overhang,135,225,3,4"], 180.0);
        assert!(out.roof(0));
        assert!(
            out.notice("roof shaded, from drawing ('Tree': 100% of the roof's sky)"),
            "{:?}",
            out.notices
        );
    }

    #[test]
    fn a_narrow_obstacle_counts_for_its_share_of_the_segment() {
        // 45° high over 60° of the 90° segment: a third of the sky.
        let out = derive(&["Block,ContextShading,obstacle,330,30,10,10"], 0.0);
        assert_eq!(out.level(0), "Light");
        // A low wall shades the walls only.
        assert!(!derive(&["Wall,ContextShading,obstacle,135,225,8,3"], 180.0).roof(0));
        // Segments follow the reference orientation clockwise: east is the right from north.
        let out = derive(&["Hill,ContextShading,obstacle,45,135,100,1000"], 0.0);
        assert_eq!(
            (out.level(1), out.shading.quadrants[1].name.as_str()),
            ("Very heavy", "Right")
        );
    }

    #[test]
    fn an_overhang_blocks_the_sky_above_it_and_objects_below_the_storey_are_ignored() {
        assert_eq!(
            derive(&["Canopy,ContextShading,overhang,135,225,10,10"], 180.0).level(0),
            "Moderate"
        );
        assert_eq!(
            derive(&["Fence,ContextShading,obstacle,135,225,3,0"], 180.0).level(0),
            "Very light"
        );
        // A canopy below an upper-floor flat shades nothing above its lowest storey.
        let out = derive_all(
            &["Canopy,ContextShading,overhang,135,225,2,2.5"],
            180.0,
            3.0,
            "",
        );
        assert_eq!(out.level(0), "Very light");
    }

    #[test]
    fn segments_centre_on_the_whole_degrees_of_the_reference() {
        let out = derive(&[], 180.7);
        assert_eq!(out.shading.quadrants[0].centre, 180.0);
        assert_eq!(out.shading.reference_orientation, 180.7);
    }

    #[test]
    fn the_editor_gets_each_level_in_its_words_moderate_reads_average() {
        let out = derive_all(
            &["Block,ContextShading,obstacle,135,225,10,10"],
            180.0,
            0.0,
            r#"{"shading_segment_reference_orientation":{"shading_fraction":"Light","reference_orientation":180}}"#,
        );
        let q = &out.shading.quadrants[0];
        assert_eq!(
            (q.drawn.as_deref(), q.drawn_label.as_deref()),
            (Some("Moderate"), Some("Average"))
        );
        assert_eq!(q.level_label, "Light");
    }

    #[test]
    fn a_stated_level_wins_per_segment_and_the_drawn_one_is_kept_for_the_editor() {
        let stated = r#"{"shading_segment_reference_orientation":{"shading_fraction":"Light","reference_orientation":180},"reference_segment_reference_orientation_plus_90":{"shading_fraction":"Heavy","roof_shading":true,"reference_orientation":180}}"#;
        let out = derive_all(
            &["Block,ContextShading,obstacle,135,225,10,10"],
            180.0,
            0.0,
            stated,
        );
        let q = &out.shading.quadrants;
        assert_eq!(
            (out.level(0), q[0].source.as_str(), q[0].drawn.as_deref()),
            ("Light", "stated", Some("Moderate"))
        );
        // The roof is not stated in front, so the drawing gives it.
        assert_eq!((out.roof(0), q[0].roof_source.as_str()), (true, "drawn"));
        assert_eq!(
            (
                out.level(1),
                out.roof(1),
                q[1].source.as_str(),
                q[1].drawn.as_deref()
            ),
            ("Heavy", true, "stated", None)
        );
        assert_eq!(
            (q[2].source.as_str(), out.level(2), q[2].centre),
            ("none", "Very light", 0.0)
        );
        assert!(
            out.notice("Right (225–315°) Heavy, stated; roof shaded, stated"),
            "{:?}",
            out.notices
        );
    }

    #[test]
    fn a_malformed_statement_fails() {
        for bad in [
            r#"{"shading_segment_reference_orientation":{"shading_fraction":"Average"}}"#,
            r#"{"front":{"shading_fraction":"Light"}}"#,
        ] {
            let out = derive_all(&[], 0.0, 0.0, bad);
            assert!(
                out.errors
                    .iter()
                    .any(|e| e.message.contains("cannot read the distant shading")),
                "{:?}",
                out.errors
            );
        }
    }

    #[test]
    fn a_stated_band_two_or_more_from_the_drawing_is_a_warning() {
        let stated = |level: &str| {
            format!(
                r#"{{"shading_segment_reference_orientation":{{"shading_fraction":"{level}","reference_orientation":180}}}}"#
            )
        };
        // The drawing gives Heavy (a 30 m wall at 10 m, 72° of 90°).
        let rows = ["Wall,ContextShading,obstacle,135,225,10,30"];
        let out = derive_all(&rows, 180.0, 0.0, &stated("Very light"));
        assert!(out.notice("Front: stated Very light, the drawing gives Heavy. Check the band or reset to the drawing."), "{:?}", out.notices);
        let out = derive_all(&rows, 180.0, 0.0, &stated("Moderate"));
        assert!(!out.notice("Front: stated"), "{:?}", out.notices);
    }

    #[test]
    fn stated_roof_shading_that_differs_from_the_drawing_is_a_warning() {
        let stated = r#"{"shading_segment_reference_orientation":{"roof_shading":false,"reference_orientation":180}}"#;
        let out = derive_all(
            &["Tower,ContextShading,obstacle,135,225,10,30"],
            180.0,
            0.0,
            stated,
        );
        assert!(!out.roof(0));
        assert_eq!(out.shading.quadrants[0].drawn_roof, Some(true));
        assert!(
            out.notice("Front: stated roof not shaded, the drawing gives roof shaded."),
            "{:?}",
            out.notices
        );
    }

    #[test]
    fn a_moved_front_door_warns_on_each_band_until_it_is_stated_again() {
        // Front and Back stated against the front door at 180°; Right confirmed at 90°.
        let stated = |front: f64| {
            format!(
                r#"{{"shading_segment_reference_orientation":{{"shading_fraction":"Light","reference_orientation":{front}}},"reference_segment_reference_orientation_plus_90":{{"shading_fraction":"Heavy","reference_orientation":90}},"reference_segment_reference_orientation_plus_180":{{"roof_shading":true,"reference_orientation":180}}}}"#
            )
        };
        let out = derive_all(&[], 90.0, 0.0, &stated(180.0));
        assert!(
            out.notice("Front door changed: check the stated band of Front."),
            "{:?}",
            out.notices
        );
        assert!(out.notice("Front door changed: check the stated band of Back."));
        assert!(!out.notice("Front door changed: check the stated band of Right."));
        // Choosing Front again confirms Front only: Back still warns.
        let out = derive_all(&[], 90.0, 0.0, &stated(90.0));
        assert!(!out.notice("Front door changed: check the stated band of Front."));
        assert!(out.notice("Front door changed: check the stated band of Back."));
        // Bearings compare either way round north.
        let near = r#"{"shading_segment_reference_orientation":{"shading_fraction":"Light","reference_orientation":359.9}}"#;
        assert!(!derive_all(&[], 0.1, 0.0, near).notice("Front door changed"));
        // A band with no front door recorded is checked too.
        let bare = r#"{"shading_segment_reference_orientation":{"shading_fraction":"Light"}}"#;
        assert!(derive_all(&[], 90.0, 0.0, bare)
            .notice("Front door changed: check the stated band of Front."));
        // With nothing stated there is nothing to check.
        assert!(!derive(&[], 90.0).notice("Front door changed"));
    }

    #[test]
    fn an_object_in_no_segment_is_not_wholly_stated() {
        let stated = r#"{"shading_segment_reference_orientation":{"shading_fraction":"Light","reference_orientation":180},"reference_segment_reference_orientation_plus_90":{"shading_fraction":"Light","reference_orientation":180},"reference_segment_reference_orientation_plus_180":{"shading_fraction":"Light","reference_orientation":180},"reference_segment_reference_orientation_plus_270":{"shading_fraction":"Light","reference_orientation":180}}"#;
        let out = derive_all(
            &["Post,ContextShading,obstacle,200,200,,"],
            180.0,
            0.0,
            stated,
        );
        assert!(
            out.shading.unused_objects.is_empty(),
            "{:?}",
            out.shading.unused_objects
        );
    }

    #[test]
    fn objects_all_below_the_dwelling_are_said_to_be_left_out() {
        let out = derive_all(
            &["Low,ContextShading,obstacle,135,225,10,2"],
            180.0,
            3.0,
            "",
        );
        assert!(
            out.notice("Everything drawn sits below the dwelling, so Vulcan leaves it out of distant shading, and each side stays Very light"),
            "{:?}",
            out.notices
        );
        assert!(!out.notice("nothing is drawn"), "{:?}", out.notices);
    }

    #[test]
    fn nothing_drawn_and_nothing_stated_assumes_very_light() {
        let out = derive(&[], 180.0);
        // Every side very light, and one notice names the sides left unset, on the Site row.
        assert_eq!(
            out.notices,
            ["Distant shading on the front, right, back and left sides is not set, so they take Very light (open sky)."]
        );
        assert_eq!(out.paths, ["/Metadata/HEMIE_distant_shading"]);
    }

    #[test]
    fn a_side_chosen_as_very_light_is_not_named_as_unset() {
        let very_light = |key: &str| {
            format!(r#""{key}":{{"shading_fraction":"Very light","reference_orientation":180}}"#)
        };
        // Front and right chosen as very light; back and left left unset.
        let stated = format!(
            "{{{},{}}}",
            very_light(SEGMENTS[0]),
            very_light(SEGMENTS[1])
        );
        let out = derive_all(&[], 180.0, 0.0, &stated);
        let unset: Vec<&String> = out
            .notices
            .iter()
            .filter(|n| n.contains("is not set"))
            .collect();
        assert_eq!(
            unset,
            ["Distant shading on the back and left sides is not set, so they take Very light (open sky)."],
            "{:?}",
            out.notices
        );
        // Every side chosen: no notice says a side is unset.
        let all = format!("{{{}}}", SEGMENTS.map(very_light).join(","));
        let out = derive_all(&[], 180.0, 0.0, &all);
        assert!(!out.notice("is not set"), "{:?}", out.notices);
        // A drawn side is not unset either: one side left, named in the singular.
        let stated = format!(
            "{{{},{}}}",
            very_light(SEGMENTS[1]),
            very_light(SEGMENTS[2])
        );
        let out = derive_all(
            &["Block,ContextShading,obstacle,135,225,10,10"],
            180.0,
            0.0,
            &stated,
        );
        assert!(
            out.notice(
                "Distant shading on the left side is not set, so it takes Very light (open sky)."
            ),
            "{:?}",
            out.notices
        );
        assert!(!out.notice("very light is assumed"), "{:?}", out.notices);
    }

    #[test]
    fn an_object_wholly_in_stated_segments_raises_no_issue() {
        let rows = [
            "NoHeight,ContextShading,obstacle,150,210,10,",
            "Zero,ContextShading,obstacle,150,250,0,5",
        ];
        let out = derive(&rows, 180.0);
        assert_eq!(out.errors.len(), 2, "{:?}", out.errors);
        assert!(out.errors[0]
            .message
            .contains("'NoHeight' has no height, or no distance above 0"));
        // Front stated: NoHeight lies wholly in it and is unused; Zero crosses into the right.
        let stated = r#"{"shading_segment_reference_orientation":{"shading_fraction":"Light","reference_orientation":180}}"#;
        let out = derive_all(&rows, 180.0, 0.0, stated);
        assert_eq!(out.errors.len(), 1, "{:?}", out.errors);
        assert!(out.errors[0].path.ends_with("/Zero"));
        assert_eq!(out.shading.unused_objects, vec!["NoHeight".to_string()]);
    }

    #[test]
    fn each_part_of_an_object_is_its_own_object() {
        let derive_parts = |row: &str| {
            let text = format!(
                "Context Shading\nName,Type,shading_type,start_angle,end_angle,distance,height,parts\n{row}\n"
            );
            let csv = crate::parser::CSVParser::new()
                .parse_csv(&text)
                .expect("csv");
            let settings = Settings {
                csv: &csv,
                missing: Default::default(),
                needed_by: Default::default(),
            };
            let (mut errors, mut notices) = (Vec::new(), Vec::new());
            let (value, _) = distant(
                &settings,
                &geometry(180.0, 0.0),
                true,
                &mut errors,
                &mut notices,
            )
            .unwrap_or_default();
            (
                value["DwellingShadingSegments"][SEGMENTS[0]]["shading_fraction"].clone(),
                errors,
            )
        };
        // 135-225 at 10 m is 50% of the front's sky; with the right half 1000 m away it is about
        // a quarter.
        let (level, errors) = derive_parts("Block,ContextShading,obstacle,135,225,10,10,");
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(level, "Moderate");
        let (level, errors) =
            derive_parts("Block,ContextShading,obstacle,135,225,10,10,135:180:10;180:225:1000");
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(level, "Light");
        // A part with no distance above 0 is one error for the row.
        let (_, errors) =
            derive_parts("Block,ContextShading,obstacle,135,225,0,10,135:180:0;180:225:0");
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert!(errors[0]
            .message
            .contains("'Block' has no height, or no distance above 0"));
        // Parts that do not fit the row are the full-input converter's E027: nothing here.
        let (level, errors) =
            derive_parts("Block,ContextShading,obstacle,135,225,10,10,135:180:10");
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(level, "Very light");
    }

    #[test]
    fn levels_follow_the_desnz_bands() {
        assert_eq!(
            [0.0, 0.09, 0.1, 0.39, 0.4, 0.59, 0.6, 0.9, 0.91].map(level),
            [
                "Very light",
                "Very light",
                "Light",
                "Light",
                "Moderate",
                "Moderate",
                "Heavy",
                "Heavy",
                "Very heavy"
            ]
        );
    }

    fn window_house(window_extra: &str, shading_rows: &str) -> String {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(gable_roof());
        exposed.push(format!(
            "W1,Z,BuildingElementTransparent,2,90,1,1.2,180,1,FALSE,FALSE,W00,\"1,0,0|2,0,0\",\"{{\"\"window_sections\"\":[{{\"\"window_type\"\":\"\"full opening\"\"}}]{}}}\"",
            window_extra.replace('"', "\"\"")
        ));
        let settings = format!("{SETTINGS}\nHEMIE_construction_window,\"{{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"single\"\",\"\"areal_heat_capacity\"\":0}}\"");
        let extra = format!(
            "{}\n\nWindow Shading\nName,Zone,Type,linked_window,depth,height,distance,transparency\n{shading_rows}",
            ground(&BOX)
        );
        csv(&settings, &exposed, &extra)
    }

    fn window_of(model: &Value) -> Value {
        model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|w| w["windows"].as_array().cloned().unwrap_or_default())
            .next()
            .expect("window")
    }

    #[test]
    fn a_drawn_or_stated_reveal_is_left_out_with_a_notice_as_the_epc_wrapper_rejects_it() {
        let (model, errors, notices) = run(&window_house("", "R,Z,reveal,W1,0.2,,0.03,"));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(window_of(&model).get("reveal").is_none());
        assert!(notices.iter().any(|n| n.message
            == "Window 'W1' close shading: reveal 0.2 m deep: HEM:EPC does not take a reveal, so the run leaves it out."));
        let (model, errors, notices) = run(&window_house(r#","reveal":"deep window""#, ""));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(window_of(&model).get("reveal").is_none());
        assert!(notices.iter().any(|n| n.message
            == "Window 'W1' close shading: reveal \"deep window\": HEM:EPC does not take a reveal, so the run leaves it out."));
    }

    #[test]
    fn a_measured_overhang_needs_its_stated_category() {
        let (_, errors, _) = run(&window_house("", "C,Z,overhang,W1,0.6,,0.1,"));
        assert!(
            errors
                .iter()
                .any(|e| e.path == "/Zone/Z/BuildingElement/W1/overhang"
                    && e.message.contains("drawn overhang 0.6 m deep")
                    && e.message.contains("Choose what the overhang is:")),
            "{errors:#?}"
        );
        let (model, errors, notices) = run(&window_house(
            r#","overhang":"small fixed canopy","side_fin_left":"opaque""#,
            "C,Z,overhang,W1,0.6,,0.1,",
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let w = window_of(&model);
        assert_eq!(w["overhang"], "small fixed canopy");
        assert_eq!(w["side_fin_left"], "opaque");
        assert!(notices.iter().any(|n| n.message.contains(
            "the drawn overhang 0.6 m deep takes the stated overhang \"small fixed canopy\""
        )));
    }

    #[test]
    fn the_model_takes_hemie_distant_shading() {
        let (model, errors, _) = run(&house(gable_roof()));
        assert!(errors.is_empty(), "{errors:#?}");
        let shading = &model["ExternalConditions"]["shading_segments"];
        assert_eq!(shading["model_type"], "hemie");
        assert_eq!(
            shading["DwellingShadingSegments"][SEGMENTS[2]]["shading_fraction"],
            "Very light"
        );
    }
}

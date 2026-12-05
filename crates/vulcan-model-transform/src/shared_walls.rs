// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! A wall on the line where two treated floors of one storey meet is inside the dwelling.
//!
//! Drawing the house and an extension as two rooms gives each its own walls, so the line between
//! them carries a wall from each room; an extension drawn against an existing wall leaves that
//! wall's length along the extension in place. Neither length loses heat. Before the zones are
//! built, each external or unheated-space wall loses the length that lies on such a line: a wall
//! wholly on it is not sent, and a wall partly on it keeps only its outside length (the line it is
//! drawn on, its width and its area). Both the FHS-family zones and an existing building's
//! building parts read the rows after this pass, so the part outlines meet at a shared edge with
//! no wall, as HEMIE takes it.

use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

type Row = BTreeMap<String, Value>;
type Rows = BTreeMap<String, Vec<Row>>;
type P = [f64; 2];
/// A line where two floors meet: storey, ends, the floors' names, and the height up to which it
/// is inside the dwelling (the lower side's walls; none when either side has no plain wall).
type Shared = (i64, P, P, [String; 2], Option<f64>);

/// Plan distance within which a wall lies on a floor's edge, in metres.
const ON_LINE_M: f64 = 0.05;
/// Shorter lengths are drawing noise, not a shared or remaining length, in metres.
const MIN_LENGTH_M: f64 = 0.05;

const FLOOR_TYPES: [&str; 5] = [
    "BuildingElementOpaque",
    "BuildingElementTransparent",
    "BuildingElementAdjacentConditionedSpace",
    "BuildingElementAdjacentUnconditionedSpace_Simple",
    "BuildingElementPartyWall",
];

/// How a wall changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Change {
    /// Wholly between the floors: not sent.
    Removed,
    /// Its outside length is one line, which it is now drawn on.
    Shortened,
    /// Its outside length is two or more lines on either side of the shared one: it keeps its
    /// drawn line, with the width and area of its outside length.
    Split,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SharedWall {
    pub zone: String,
    pub name: String,
    pub change: Change,
    pub length_m: f64,
    pub inside_m: f64,
    /// The face taken out, m² (up to the lower side's height).
    pub inside_area: f64,
    /// The two floors whose shared edge the wall lies on.
    pub floors: [String; 2],
}

/// A wall the pass leaves as drawn, with the reason it cannot change it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Blocked {
    pub zone: String,
    pub name: String,
    pub message: String,
}

#[derive(Debug, Default)]
pub(crate) struct Outcome {
    pub walls: Vec<SharedWall>,
    pub blocked: Vec<Blocked>,
}

fn text<'a>(row: &'a Row, key: &str) -> &'a str {
    row.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
}

fn number(row: &Row, key: &str) -> Option<f64> {
    match row.get(key)? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => crate::builder::parse_finite(s),
        _ => None,
    }
    .filter(|v: &f64| v.is_finite())
}

fn flag(row: &Row, key: &str) -> bool {
    match row.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s.trim().eq_ignore_ascii_case("true"),
        _ => false,
    }
}

fn extra<'a>(row: &'a Row, key: &str) -> Option<&'a Value> {
    row.get("extra_json")?.get(key).filter(|v| !v.is_null())
}

/// Plan points and the storey (the first point's z for a line, the lowest z for a polygon).
fn plan(row: &Row) -> Option<(Vec<P>, i64, f64)> {
    let points = crate::builder::coords_of(row);
    if points.is_empty() {
        return None;
    }
    let pts: Vec<P> = points.iter().map(|p| [p.x, p.y]).collect();
    let zs: Vec<f64> = points.iter().map(|p| p.z).collect();
    let z = if pts.len() == 2 {
        zs[0]
    } else {
        zs.iter().copied().fold(f64::INFINITY, f64::min)
    };
    Some((pts, z.floor() as i64, zs[0]))
}

/// A vertical line wall (any type but a door), whose storey says a storey lies below a floor.
fn line_wall(row: &Row) -> bool {
    const TYPES: [&str; 4] = [
        "BuildingElementOpaque",
        "BuildingElementAdjacentConditionedSpace",
        "BuildingElementAdjacentUnconditionedSpace_Simple",
        "BuildingElementPartyWall",
    ];
    TYPES.contains(&text(row, "Type"))
        && !flag(row, "is_external_door")
        && number(row, "pitch").is_none_or(crate::builder::is_vertical_pitch)
        && plan(row).is_some_and(|(pts, ..)| pts.len() == 2)
}

/// The treated floors of each storey, by the editor's rule (`sharedEdgeFloors` in the geometry
/// editor's `groundExposedPerimeter.ts`; the two must agree):
/// - a ground floor;
/// - a floor, ceiling-to-space, party or exposed polygon drawn facing down (pitch 180);
/// - an internal floor (adjacent conditioned space, not party) drawn facing up or with no pitch,
///   with a ground floor or a wall on a storey below it.
///
/// A bay's or conservatory's floor is not one of them: its host wall meets it by the bundle's own
/// rules.
fn floors(csv: &Rows) -> Vec<(String, i64, Vec<P>)> {
    const SECTIONS: [&str; 3] = [
        "Ground Elements",
        "Exposed Elements",
        "Non-Exposed Elements",
    ];
    let rows = || {
        SECTIONS.iter().flat_map(|section| {
            csv.get(*section)
                .into_iter()
                .flatten()
                .map(move |r| (*section, r))
        })
    };
    let lowest_storey_below = rows()
        .filter(|(section, row)| {
            let ground =
                *section == "Ground Elements" && plan(row).is_some_and(|(pts, ..)| pts.len() >= 3);
            ground || line_wall(row)
        })
        .filter_map(|(_, row)| plan(row).map(|(_, level, _)| level))
        .min();
    let mut out = Vec::new();
    for (section, row) in rows() {
        let Some((pts, level, _)) = plan(row) else {
            continue;
        };
        if pts.len() < 3 || extra(row, "hemie_bundle").is_some() {
            continue;
        }
        let ty = text(row, "Type");
        let pitch = number(row, "pitch");
        let ground = section == "Ground Elements";
        let facing_down = FLOOR_TYPES.contains(&ty)
            && pitch.is_some_and(|p| p == 180.0)
            && !flag(row, "is_unheated_pitched_roof");
        let internal = ty == "BuildingElementAdjacentConditionedSpace"
            && pitch.is_none_or(|p| p == 0.0)
            && extra(row, "_vulcan_ui_party_element") != Some(&Value::Bool(true))
            && lowest_storey_below.is_some_and(|below| below < level);
        if ground || facing_down || internal {
            out.push((text(row, "Name").to_string(), level, pts));
        }
    }
    out
}

fn sub(a: P, b: P) -> P {
    [a[0] - b[0], a[1] - b[1]]
}

fn dot(a: P, b: P) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn len(a: P) -> f64 {
    dot(a, a).sqrt()
}

/// The stretch of `[c, d]` along `[a, b]`, as distances from `a`, when the two lie on one line.
fn along(a: P, b: P, c: P, d: P) -> Option<(f64, f64)> {
    let l = len(sub(b, a));
    if l < MIN_LENGTH_M {
        return None;
    }
    let u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    let off = |p: P| (u[0] * (p[1] - a[1]) - u[1] * (p[0] - a[0])).abs();
    if off(c) > ON_LINE_M || off(d) > ON_LINE_M {
        return None;
    }
    let (s, e) = (dot(sub(c, a), u), dot(sub(d, a), u));
    let (s, e) = (s.min(e).max(0.0), s.max(e).min(l));
    (e - s > MIN_LENGTH_M).then_some((s, e))
}

fn edges(ring: &[P]) -> impl Iterator<Item = (P, P)> + '_ {
    (0..ring.len()).map(move |i| (ring[i], ring[(i + 1) % ring.len()]))
}

fn inside(p: P, ring: &[P]) -> bool {
    let mut odd = false;
    for (a, b) in edges(ring) {
        if (a[1] > p[1]) != (b[1] > p[1])
            && p[0] < a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
        {
            odd = !odd;
        }
    }
    odd
}

/// Distance off a shared line at which each floor's interior is looked for, in metres.
const SIDE_PROBE_M: f64 = 0.1;

/// The lines where two floors of one storey meet, each with the two floors' names: a stretch of
/// edge the two have in common, with one floor on each side of it. Two floors drawn over each
/// other (an overhang's floor on a full storey floor) share an outer edge on the same side, which
/// is the dwelling's outline, not a line inside it.
fn shared_edges(floors: &[(String, i64, Vec<P>)]) -> Vec<(i64, P, P, [String; 2])> {
    let mut out = Vec::new();
    for (i, (name_a, level, ring_a)) in floors.iter().enumerate() {
        for (name_b, level_b, ring_b) in &floors[i + 1..] {
            if level != level_b {
                continue;
            }
            for (a, b) in edges(ring_a) {
                for (c, d) in edges(ring_b) {
                    let Some((s, e)) = along(a, b, c, d) else {
                        continue;
                    };
                    let l = len(sub(b, a));
                    let at = |t: f64| [a[0] + (b[0] - a[0]) * t / l, a[1] + (b[1] - a[1]) * t / l];
                    let m = at((s + e) / 2.0);
                    let n = [
                        -(b[1] - a[1]) / l * SIDE_PROBE_M,
                        (b[0] - a[0]) / l * SIDE_PROBE_M,
                    ];
                    let (left, right) = ([m[0] + n[0], m[1] + n[1]], [m[0] - n[0], m[1] - n[1]]);
                    let a_left = inside(left, ring_a);
                    let opposite = a_left != inside(right, ring_a)
                        && inside(left, ring_b) != inside(right, ring_b)
                        && a_left != inside(left, ring_b);
                    if opposite {
                        out.push((*level, at(s), at(e), [name_a.clone(), name_b.clone()]));
                    }
                }
            }
        }
    }
    out
}

fn merged(mut spans: Vec<(f64, f64)>) -> Vec<(f64, f64)> {
    spans.sort_by(|x, y| x.0.total_cmp(&y.0));
    let mut out: Vec<(f64, f64)> = Vec::new();
    for (s, e) in spans {
        match out.last_mut() {
            Some(last) if s <= last.1 + MIN_LENGTH_M => last.1 = last.1.max(e),
            _ => out.push((s, e)),
        }
    }
    out
}

/// An external or unheated-space wall that is one straight line.
fn envelope_wall(section: &str, row: &Row) -> bool {
    let ty = text(row, "Type");
    let kind = match section {
        "Exposed Elements" => ty == "BuildingElementOpaque" && !flag(row, "is_external_door"),
        "Non-Exposed Elements" => ty == "BuildingElementAdjacentUnconditionedSpace_Simple",
        _ => false,
    };
    let vertical = number(row, "pitch").is_none_or(|p| p > 60.0 && p < 120.0);
    kind && vertical
        && extra(row, "hemie_bundle").is_none()
        && extra(row, "dormer_bundle").is_none()
}

fn round(v: f64) -> Value {
    Value::from((v * 1e6).round() / 1e6)
}

fn coords_cell(a: P, b: P, z: f64) -> Value {
    Value::from(format!(
        "{:.3},{:.3},{z}|{:.3},{:.3},{z}",
        a[0], a[1], b[0], b[1]
    ))
}

/// The openings each wall holds, by name: windows name it as `linked_wall`, doors as
/// `parent_element`.
fn openings(csv: &Rows) -> BTreeMap<String, Vec<(String, Vec<P>)>> {
    let mut out: BTreeMap<String, Vec<(String, Vec<P>)>> = BTreeMap::new();
    for section in ["Exposed Elements", "Window Elements"] {
        for row in csv.get(section).into_iter().flatten() {
            let host = Some(text(row, "linked_wall"))
                .filter(|h| !h.is_empty())
                .unwrap_or_else(|| text(row, "parent_element"));
            if host.is_empty() {
                continue;
            }
            let pts = plan(row).map(|(pts, _, _)| pts).unwrap_or_default();
            out.entry(host.to_string())
                .or_default()
                .push((text(row, "Name").to_string(), pts));
        }
    }
    out
}

/// Takes the length of each envelope wall that lies between two treated floors of its storey out
/// of the rows (see the module comment). A wall that holds an opening on that length is left as
/// drawn and reported.
/// method-note: fhs-storey-height
/// The height of each floor's own walls: the tallest plain wall standing on its outline off the
/// lines it shares. Above the lower side's height, a wall on a shared line faces outside.
fn floor_heights(
    csv: &Rows,
    floors: &[(String, i64, Vec<P>)],
    shared: &[(i64, P, P, [String; 2])],
) -> BTreeMap<(String, i64), f64> {
    let mut out: BTreeMap<(String, i64), f64> = BTreeMap::new();
    for section in ["Exposed Elements", "Non-Exposed Elements"] {
        for row in csv.get(section).into_iter().flatten() {
            if !line_wall(row) || Face::of(row).is_some() {
                continue;
            }
            let (Some((pts, level, _)), Some(height)) = (plan(row), number(row, "height")) else {
                continue;
            };
            let (a, b) = (pts[0], pts[1]);
            let on_shared = shared
                .iter()
                .any(|(l, c, d, _)| *l == level && along(a, b, *c, *d).is_some());
            if on_shared {
                continue;
            }
            for (name, floor_level, ring) in floors {
                if *floor_level == level && edges(ring).any(|(c, d)| along(c, d, a, b).is_some()) {
                    let entry = out.entry((name.clone(), level)).or_insert(height);
                    *entry = entry.max(height);
                }
            }
        }
    }
    out
}

/// Takes the length of each envelope wall that lies between two treated floors of its storey out
/// of the rows (see the module comment), up to the height of the lower side's walls. On an existing
/// building (`whole_height`) the parts' outlines take the whole wall away: HEMIE gives each part
/// its own ceiling.
pub(crate) fn take_out_shared_walls(csv: &mut Rows, whole_height: bool) -> Outcome {
    let floors = floors(csv);
    let lines = shared_edges(&floors);
    let mut outcome = Outcome::default();
    if lines.is_empty() {
        return outcome;
    }
    let heights = floor_heights(csv, &floors, &lines);
    let shared: Vec<Shared> = lines
        .into_iter()
        .map(|(level, c, d, names)| {
            let side = |name: &String| heights.get(&(name.clone(), level)).copied();
            let cap = match (side(&names[0]), side(&names[1])) {
                (Some(x), Some(y)) if !whole_height => Some(x.min(y)),
                _ => None,
            };
            (level, c, d, names, cap)
        })
        .collect();
    let held = openings(csv);
    for section in ["Exposed Elements", "Non-Exposed Elements"] {
        let Some(rows) = csv.get_mut(section) else {
            continue;
        };
        let mut keep = Vec::with_capacity(rows.len());
        for mut row in std::mem::take(rows) {
            let change = envelope_wall(section, &row)
                .then(|| shorten(&mut row, &shared, &held))
                .flatten();
            match change {
                Some(Ok(wall)) => {
                    let removed = wall.change == Change::Removed;
                    outcome.walls.push(wall);
                    if removed {
                        continue;
                    }
                }
                Some(Err(blocked)) => outcome.blocked.push(blocked),
                None => {}
            }
            keep.push(row);
        }
        *rows = keep;
    }
    outcome
}

fn shorten(
    row: &mut Row,
    shared: &[Shared],
    held: &BTreeMap<String, Vec<(String, Vec<P>)>>,
) -> Option<Result<SharedWall, Blocked>> {
    let (pts, level, z) = plan(row)?;
    if pts.len() != 2 {
        return None;
    }
    let (a, b) = (pts[0], pts[1]);
    let length = len(sub(b, a));
    let mut between = None;
    let spans: Vec<(f64, f64, Option<f64>)> = shared
        .iter()
        .filter(|(l, ..)| *l == level)
        .filter_map(|(_, c, d, names, cap)| {
            let (s, e) = along(a, b, *c, *d)?;
            between.get_or_insert_with(|| names.clone());
            Some((s, e, *cap))
        })
        .collect();
    let inside = merged(spans.iter().map(|(s, e, _)| (*s, *e)).collect());
    let floors = between?;
    // Each inside stretch is inside up to the lowest height any line over it gives.
    let caps: Vec<Option<f64>> = inside
        .iter()
        .map(|&(s, e)| {
            spans
                .iter()
                .filter(|(ss, se, _)| *ss < e && *se > s)
                .map(|(.., cap)| *cap)
                .reduce(|x, y| match (x, y) {
                    (Some(x), Some(y)) => Some(x.min(y)),
                    (x, y) => x.or(y),
                })
                .flatten()
        })
        .collect();
    let inside_m: f64 = inside.iter().map(|(s, e)| e - s).sum();
    let mut outside = Vec::new();
    let mut at = 0.0;
    for &(s, e) in &inside {
        if s - at > MIN_LENGTH_M {
            outside.push((at, s));
        }
        at = e;
    }
    if length - at > MIN_LENGTH_M {
        outside.push((at, length));
    }
    let name = text(row, "Name").to_string();
    let zone = text(row, "Zone").to_string();
    // An opening point strictly inside a shared length (its ends may touch the wall's corner).
    let on_inside = |p: P| {
        let u = sub(b, a);
        let t = dot(sub(p, a), u) / length;
        let off = (u[0] * (p[1] - a[1]) - u[1] * (p[0] - a[0])).abs() / length;
        off <= ON_LINE_M
            && inside
                .iter()
                .any(|&(s, e)| t > s + ON_LINE_M && t < e - ON_LINE_M)
    };
    let wall_openings = held.get(&name).map(Vec::as_slice).unwrap_or_default();
    let stranded: Vec<&str> = wall_openings
        .iter()
        .filter(|(_, pts)| outside.is_empty() || pts.iter().any(|p| on_inside(*p)))
        .map(|(n, _)| n.as_str())
        .collect();
    if !stranded.is_empty() {
        return Some(Err(Blocked {
            zone,
            message: format!(
                "Wall '{name}' lies on the line where floors '{}' and '{}' meet, inside the dwelling, but holds {} there. Move the opening onto an outside wall, or make the wall internal.",
                floors[0],
                floors[1],
                stranded.iter().map(|n| format!("'{n}'")).collect::<Vec<_>>().join(", ")
            ),
            name,
        }));
    }
    // The wall's area is net of its openings, which all lie on its outside length, so the inside
    // length takes its full face out: its height, or the face between its drawn top and bottom
    // profiles over that stretch.
    let face = Face::of(row);
    // (inside, above): the face over the inside stretches below their height, and above it.
    let areas = match (&face, number(row, "height").filter(|h| *h > 0.0)) {
        (Some(Ok(face)), _) => Some(inside.iter().zip(&caps).fold(
            (0.0, 0.0),
            |(i, o), (&(s, e), cap)| {
                let whole = face.area(s / length, e / length, None) * length;
                let below = face.area(s / length, e / length, *cap) * length;
                (i + below, o + whole - below)
            },
        )),
        (Some(Err(())), _) => None,
        (None, height) => height.map(|h| {
            inside
                .iter()
                .zip(&caps)
                .fold((0.0, 0.0), |(i, o), (&(s, e), cap)| {
                    let below = cap.map_or(h, |c| c.min(h));
                    (i + (e - s) * below, o + (e - s) * (h - below))
                })
        }),
    };
    let (inside_area, above_area) = match areas {
        Some(areas) => areas,
        // Wholly inside, it is not sent, so its area does not matter.
        None if outside.is_empty() => (0.0, 0.0),
        None => {
            return Some(Err(Blocked {
                zone,
                message: format!(
                    "Wall '{name}' lies on the line where floors '{}' and '{}' meet, inside the dwelling, but has {}, so its length there cannot be taken out of its area. Give it {}.",
                    floors[0],
                    floors[1],
                    if face.is_some() { "a drawn shape that cannot be read" } else { "no height" },
                    if face.is_some() { "its shape again" } else { "a height" },
                ),
                name,
            }));
        }
    };
    let outside_m: f64 = outside.iter().map(|(s, e)| e - s).sum();
    // Above a lower neighbour the wall still faces outside along its whole line.
    let rises = above_area > 1e-6;
    let change = match outside.as_slice() {
        _ if rises => Change::Split,
        [] => Change::Removed,
        [(s, e)] => {
            let at = |t: f64| {
                [
                    a[0] + (b[0] - a[0]) * t / length,
                    a[1] + (b[1] - a[1]) * t / length,
                ]
            };
            row.insert("coords".into(), coords_cell(at(*s), at(*e), z));
            // A drawn shape runs along the line it is drawn on: it follows the shorter line.
            if let Some(Ok(face)) = &face {
                face.clip_into(row, s / length, e / length);
            }
            Change::Shortened
        }
        _ => Change::Split,
    };
    if change != Change::Removed {
        let fraction = if rises { 1.0 } else { outside_m / length };
        if let Some(width) = number(row, "width") {
            row.insert("width".into(), round(width * fraction));
        }
        if let Some(area) = number(row, "area") {
            row.insert("area".into(), round(area - inside_area));
        }
    }
    Some(Ok(SharedWall {
        zone,
        name,
        change,
        length_m: length,
        inside_m,
        inside_area,
        floors,
    }))
}

/// A wall drawn with a shaped top or bottom (a gable fitted under a roof): its `geometry_face`
/// profiles, each a list of heights at fractions `t` (0 to 1) along the wall's line, straight
/// between them.
struct Face {
    top: Vec<(f64, f64)>,
    bottom: Vec<(f64, f64)>,
}

impl Face {
    /// None for a wall with no drawn shape; an error for a shape whose points cannot be read.
    fn of(row: &Row) -> Option<Result<Face, ()>> {
        let face = extra(row, "geometry_face")?;
        let profile = |key: &str| -> Result<Vec<(f64, f64)>, ()> {
            let Some(points) = face.get(key) else {
                return Ok(vec![(0.0, 0.0), (1.0, 0.0)]);
            };
            let mut out = points
                .as_array()
                .ok_or(())?
                .iter()
                .map(|p| Some((p.get("t")?.as_f64()?, p.get("h")?.as_f64()?)))
                .collect::<Option<Vec<_>>>()
                .ok_or(())?;
            out.sort_by(|a, b| a.0.total_cmp(&b.0));
            (out.len() >= 2).then_some(out).ok_or(())
        };
        Some(profile("top_profile").and_then(|top| {
            face.get("top_profile").ok_or(())?;
            Ok(Face {
                top,
                bottom: profile("bottom_profile")?,
            })
        }))
    }

    fn height(profile: &[(f64, f64)], t: f64) -> f64 {
        let first = profile[0];
        let last = profile[profile.len() - 1];
        if t <= first.0 {
            return first.1;
        }
        for pair in profile.windows(2) {
            let ((t0, h0), (t1, h1)) = (pair[0], pair[1]);
            if t <= t1 {
                return if t1 - t0 < 1e-12 {
                    h1
                } else {
                    h0 + (h1 - h0) * (t - t0) / (t1 - t0)
                };
            }
        }
        last.1
    }

    fn bends(&self, from: f64, to: f64) -> Vec<f64> {
        let mut ts: Vec<f64> = self
            .top
            .iter()
            .chain(&self.bottom)
            .map(|p| p.0)
            .filter(|t| *t > from && *t < to)
            .chain([from, to])
            .collect();
        ts.sort_by(f64::total_cmp);
        ts.dedup_by(|a, b| (*a - *b).abs() < 1e-12);
        ts
    }

    /// The face's area per unit length of wall between `from` and `to` (fractions of its line):
    /// the mean of top less bottom, times the stretch.
    fn area(&self, from: f64, to: f64, cap: Option<f64>) -> f64 {
        let top = |t: f64| {
            let h = Self::height(&self.top, t);
            cap.map_or(h, |c| h.min(c))
        };
        let gap = |t: f64| (top(t) - Self::height(&self.bottom, t)).max(0.0);
        let mut ts = self.bends(from, to);
        // Where the top crosses the cap, the capped face bends.
        if let Some(c) = cap {
            let crossings: Vec<f64> = ts
                .windows(2)
                .filter_map(|w| {
                    let (h0, h1) = (Self::height(&self.top, w[0]), Self::height(&self.top, w[1]));
                    ((h0 - c) * (h1 - c) < 0.0).then(|| w[0] + (w[1] - w[0]) * (c - h0) / (h1 - h0))
                })
                .collect();
            ts.extend(crossings);
            ts.sort_by(f64::total_cmp);
        }
        ts.windows(2)
            .map(|w| (w[1] - w[0]) * (gap(w[0]) + gap(w[1])) / 2.0)
            .sum()
    }

    /// Writes the profiles of the stretch `from`..`to` back, as fractions of that stretch.
    fn clip_into(&self, row: &mut Row, from: f64, to: f64) {
        let clip = |profile: &[(f64, f64)]| -> Value {
            self.bends(from, to)
                .into_iter()
                .map(|t| {
                    serde_json::json!({
                        "t": ((t - from) / (to - from) * 1e9).round() / 1e9,
                        "h": (Self::height(profile, t) * 1e9).round() / 1e9,
                    })
                })
                .collect()
        };
        let (top, bottom) = (clip(&self.top), clip(&self.bottom));
        if let Some(face) = row
            .get_mut("extra_json")
            .and_then(|extra| extra.get_mut("geometry_face"))
            .and_then(Value::as_object_mut)
        {
            face.insert("top_profile".into(), top);
            if face.contains_key("bottom_profile") {
                face.insert("bottom_profile".into(), bottom);
            }
        }
    }
}

/// One sentence per wall the pass changed, for the conversion's notices.
pub(crate) fn notice(wall: &SharedWall) -> String {
    let m = |v: f64| (v * 100.0).round() / 100.0;
    let [a, b] = &wall.floors;
    match wall.change {
        Change::Removed => format!(
            "Wall '{}' lies on the line where floors '{a}' and '{b}' meet, inside the dwelling, so it is not sent: that line loses no heat.",
            wall.name
        ),
        _ => format!(
            "{} m of wall '{}' ({} m long) lies on the line where floors '{a}' and '{b}' meet, inside the dwelling, so {} m² of it below the lower side's walls is not sent.",
            m(wall.inside_m),
            wall.name,
            m(wall.length_m),
            m(wall.inside_area)
        ),
    }
}

/// The inputs that make up a ground floor's own construction. Wall-derived inputs
/// (`thickness_walls`, `thermal_transm_walls`), the wall-floor junction and the basement inputs
/// are not compared: the floor's values stand for the whole slab.
const FLOOR_BUILD_UP: [&str; 10] = [
    "floor_type",
    "u_value",
    "thermal_resistance_floor_construction",
    "areal_heat_capacity",
    "mass_distribution_class",
    "edge_insulation",
    "height_upper_surface",
    "shield_fact_location",
    "thermal_resist_insul",
    "area_per_perimeter_vent",
];

/// A floor row's build-up: each [`FLOOR_BUILD_UP`] input, from its cell or `extra_json`, else the
/// defaults' ground floor (`template`), which the merge fills it from. Blank and absent are the
/// same; a number compares as a number, rounded.
fn build_up(row: &Row, template: Option<&Value>) -> Vec<Option<Value>> {
    let set = |v: &&Value| !v.is_null() && *v != "";
    FLOOR_BUILD_UP
        .iter()
        .map(|key| {
            let v = row
                .get(*key)
                .filter(set)
                .or_else(|| extra(row, key).filter(set))
                .or_else(|| template?.get(*key).filter(set))?;
            Some(match v {
                Value::Number(n) => n.as_f64().map_or_else(|| v.clone(), round),
                Value::String(s) => {
                    crate::builder::parse_finite(s).map_or_else(|| v.clone(), round)
                }
                _ => v.clone(),
            })
        })
        .collect()
}

/// A bay floor with the construction of the floor it extends: each floor input (cell or
/// `extra_json`) the bay floor leaves blank takes the floor's. What the user typed on the bay floor
/// stays. Not the floor's own measures (its total area, a typed perimeter) or the editor's marks.
/// The editor shows the same fill (`bayFloorConstruction` and `FLOOR_FIELDS` in hemieBundles.ts):
/// keep the two in step.
fn with_floor_construction(bay: &Row, floor: &Row) -> Row {
    let set = |v: &Value| !v.is_null() && *v != "";
    let mut out = bay.clone();
    for key in FLOOR_BUILD_UP
        .iter()
        .chain(&["depth_basement_floor", "thickness_walls"])
    {
        if let Some(v) = floor.get(*key).filter(|v| set(v)) {
            if !out.get(*key).is_some_and(set) {
                out.insert((*key).into(), v.clone());
            }
        }
    }
    let Some(from) = floor.get("extra_json").and_then(Value::as_object) else {
        return out;
    };
    let mut extra = bay
        .get("extra_json")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    for (key, v) in from {
        // A bay takes no preset the floor names: it follows its own (`fabric_preset::follow`).
        let own = key == "hemie_bundle"
            || key == "total_area"
            || key == crate::fabric_preset::PRESET_ID_KEY
            || key.starts_with('_');
        if !own && set(v) && !extra.get(key).is_some_and(set) {
            extra.insert(key.clone(), v.clone());
        }
    }
    out.insert("extra_json".into(), Value::Object(extra));
    out
}

/// What [`join_bay_floors`] did, for the builder to report. Each entry starts with the zone.
#[derive(Debug, Default)]
pub(crate) struct BayFloors {
    /// (zone, bay floor, floor): the bay floor is part of the floor.
    pub joined: Vec<[String; 3]>,
    /// (zone, floor, message): a typed value of a joined floor that is not added.
    pub notices: Vec<[String; 3]>,
    /// (zone, floor, code, message): a bay floor under 5 m² that cannot join a floor, or a
    /// conservatory floor under 5 m².
    pub refused: Vec<[String; 4]>,
}

/// Outside an existing building, a bay's ground floor is part of the ground floor it extends: one
/// slab, so HEM takes one area and exposed perimeter for it. A bay's own small slab would take its
/// own (a very high floor U-value), and the schema refuses one under 5 m². An existing building's
/// HEMIE bay holds its own floor, so this pass does not run there.
///
/// The bay floor joins the ground floor of its zone and storey that shares the longest stretch of
/// its opening (the editor's `bayFloorGround` chooses the same floor; `tests/fixtures/bay_floor_ground.json`
/// keeps the two in step), when the two have the same build-up ([`FLOOR_BUILD_UP`]) and both state an area
/// and a perimeter. Its area joins the floor's, and so does its exposed perimeter, less the edge
/// the two share, which is inside the slab. Each floor's exposed perimeter counts the edges under
/// an external or unheated-space wall (`groundExposedPerimeter.ts` in the geometry editor), so a
/// wall across the opening (a low bay's strip of wall over it) was counted by both floors and
/// comes off twice; an open stretch was counted by neither. A typed exposed perimeter on the floor
/// is not added to: the floor keeps its own, with a notice. One typed on the bay floor alone adds
/// as a derived one does. A typed total area on the floor stays;
/// one on the bay floor is not used, with a notice, as the floor's total area includes the bay.
///
/// A bay floor that cannot join stays as drawn when the target takes it as a floor of its own.
/// `smallest_floor_m2` is the target's smallest floor (`ModelProfile::smallest_floor_m2`: HEM:FHS
/// only, 5 m²). A smaller one there is refused with one message saying why, and its row goes, so
/// the schema does not also refuse its size. A target with no smallest floor refuses none. With
/// an area or perimeter missing it stays, so its own errors say so.
/// method-note: fhs-bay-floor
pub(crate) fn join_bay_floors(
    csv: &mut Rows,
    template: Option<&Value>,
    smallest_floor_m2: Option<f64>,
) -> BayFloors {
    let mut out = BayFloors::default();
    let Some(rows) = csv.get("Ground Elements") else {
        return out;
    };
    let bay_floor = |row: &Row| {
        extra(row, "hemie_bundle").is_some_and(|b| {
            b.get("kind").and_then(Value::as_str) == Some("bay")
                && b.get("role").and_then(Value::as_str) == Some("floor")
        })
    };
    let slab = |row: &Row| plan(row).filter(|(pts, ..)| pts.len() >= 3);
    let stated = |row: &Row| number(row, "area").is_some() && number(row, "perimeter").is_some();
    let mut joins = Vec::new();
    let mut gone = BTreeSet::new();
    // A conservatory open to the dwelling has a floor of its own: where the target sets a smallest
    // floor, one under it is refused with one message naming that rule, and its row goes, so the
    // schema does not also refuse its size.
    for (i, row) in rows.iter().enumerate() {
        let conservatory_floor = extra(row, "hemie_bundle").is_some_and(|b| {
            b.get("kind").and_then(Value::as_str) == Some("conservatory")
                && b.get("role").and_then(Value::as_str) == Some("floor")
        });
        if let Some(area) = number(row, "area")
            .filter(|a| conservatory_floor && smallest_floor_m2.is_some_and(|m| *a < m))
        {
            let (zone, name) = (text(row, "Zone"), text(row, "Name"));
            out.refused.push([
                zone.into(),
                name.into(),
                "E_CONSERVATORY_FLOOR_SMALL".into(),
                format!("Conservatory floor '{name}' is {area} m². HEM takes no floor under 5 m². Make the conservatory larger."),
            ]);
            gone.insert(i);
        }
    }
    // Bay floors that stay as floors of their own beside the floor they extend.
    let mut apart = Vec::new();
    let mut filled = Vec::new();
    for (i, bay) in rows.iter().enumerate().filter(|(_, row)| bay_floor(row)) {
        let Some((ring, level, _)) = slab(bay) else {
            continue;
        };
        let (zone, name) = (text(bay, "Zone"), text(bay, "Name"));
        let host = rows
            .iter()
            .enumerate()
            .filter_map(|(j, row)| {
                if extra(row, "hemie_bundle").is_some() || text(row, "Zone") != zone {
                    return None;
                }
                let (host_ring, ..) = slab(row).filter(|(_, l, _)| *l == level)?;
                let lines = shared_edges(&[
                    (String::new(), level, host_ring),
                    (String::new(), level, ring.clone()),
                ]);
                let shared: f64 = lines.iter().map(|(_, c, d, _)| len(sub(*d, *c))).sum();
                (shared > 0.0).then_some((j, lines, shared))
            })
            .max_by(|a, b| a.2.total_cmp(&b.2));
        let small = number(bay, "area").is_some_and(|a| smallest_floor_m2.is_some_and(|m| a < m));
        let mut refuse = |code: &str, message: String| {
            if small {
                out.refused
                    .push([zone.into(), name.into(), code.into(), message]);
                gone.insert(i);
            }
        };
        let Some((j, lines, _)) = host else {
            refuse(
                "E_BAY_FLOOR_NO_FLOOR",
                format!("No ground floor of zone '{zone}' on the same storey runs along the opening of bay floor '{name}', so the bay floor is a floor of its own. HEM takes no floor under 5 m². Draw the ground floor up to the bay's opening."),
            );
            continue;
        };
        let host = &rows[j];
        // Its construction is the floor's, but for what the user typed on the bay floor itself.
        let bay = &with_floor_construction(bay, host);
        filled.push((i, bay.clone()));
        if !stated(bay) || !stated(host) {
            continue;
        }
        let floor = text(host, "Name");
        if build_up(bay, template) != build_up(host, template) {
            if !small {
                apart.push((i, j, lines.clone()));
            }
            refuse(
                "E_BAY_FLOOR_BUILD_UP",
                format!("Bay floor '{name}' has a different floor type or build-up from '{floor}', the ground floor it extends, so it is a floor of its own. HEM takes no floor under 5 m². Give '{name}' the same floor type and build-up as '{floor}'."),
            );
            continue;
        }
        joins.push((i, j, lines));
        gone.insert(i);
    }
    let walls: Vec<(i64, P, P)> = ["Exposed Elements", "Non-Exposed Elements"]
        .iter()
        .flat_map(|section| {
            csv.get(*section)
                .into_iter()
                .flatten()
                .filter(|row| envelope_wall(section, row))
        })
        .filter_map(|row| {
            let (pts, level, _) = plan(row).filter(|(pts, ..)| pts.len() == 2)?;
            Some((level, pts[0], pts[1]))
        })
        .collect();
    let rows = csv
        .get_mut("Ground Elements")
        .expect("ground rows read above");
    for (i, row) in filled {
        rows[i] = row;
    }
    let typed = |row: &Row| {
        extra(row, crate::parser::GROUND_PERIMETER_TYPED_MARKER) == Some(&Value::Bool(true))
    };
    let walled_along = |lines: &Vec<(i64, P, P, [String; 2])>| -> f64 {
        lines
            .iter()
            .map(|(level, c, d, _)| {
                let spans = walls
                    .iter()
                    .filter(|(l, ..)| l == level)
                    .filter_map(|(_, a, b)| along(*c, *d, *a, *b))
                    .collect();
                merged(spans).iter().map(|(s, e)| e - s).sum::<f64>()
            })
            .sum()
    };
    // A bay floor that stays apart is still inside the dwelling along the walled stretch of its
    // opening, which each floor counted: it comes off each one's derived exposed perimeter, so
    // HEM and the whole floor's U take only the edges that lose heat.
    for (i, j, lines) in &apart {
        let walled = walled_along(lines);
        for k in [*i, *j] {
            if walled > 0.0 && !typed(&rows[k]) {
                if let Some(p) = number(&rows[k], "perimeter") {
                    rows[k].insert("perimeter".into(), round(p - walled));
                }
            }
        }
    }
    for (i, j, lines) in &joins {
        let walled = walled_along(lines);
        let bay = rows[*i].clone();
        let host = &mut rows[*j];
        let [zone, name, floor] =
            [text(&bay, "Zone"), text(&bay, "Name"), text(host, "Name")].map(String::from);
        let (x, y) = (number(host, "area"), number(&bay, "area"));
        let area = round(x.expect("stated") + y.expect("stated"));
        let mut notice = Vec::new();
        // A typed perimeter on the bay floor alone is its exposed edges: it adds as a derived one.
        let who = match (typed(host), typed(&bay)) {
            (false, _) => None,
            (true, false) => Some(format!("'{floor}' has")),
            (true, true) => Some(format!("'{floor}' and bay floor '{name}' have")),
        };
        let (p, q) = (number(host, "perimeter"), number(&bay, "perimeter"));
        if let Some(who) = who {
            notice.push(format!("{who} a typed exposed perimeter, so '{floor}' keeps its exposed perimeter of {} m. Make sure it includes the exposed edges of the bay floor.", p.expect("stated")));
        } else {
            host.insert(
                "perimeter".into(),
                round(p.expect("stated") + q.expect("stated") - 2.0 * walled),
            );
        }
        if number(&bay, "total_area").is_some() || extra(&bay, "total_area").is_some() {
            notice.push(format!("The total area typed for bay floor '{name}' is not used: the total area of '{floor}' includes the bay floor."));
        }
        host.insert("area".into(), area);
        if !notice.is_empty() {
            out.notices.push([
                zone.clone(),
                floor.clone(),
                format!(
                    "Bay floor '{name}' is part of '{floor}'. {}",
                    notice.join(" ")
                ),
            ]);
        }
        out.joined.push([zone, name, floor]);
    }
    let mut index = 0;
    rows.retain(|_| {
        index += 1;
        !gone.contains(&(index - 1))
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEADER: &str = "Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json";

    fn wall(name: &str, a: P, b: P, height: f64) -> String {
        let width = len(sub(b, a));
        format!(
            "{name},Z,BuildingElementOpaque,{},90,{width},{height},0,0,FALSE,FALSE,,\"{},{},0|{},{},0\",",
            width * height,
            a[0],
            a[1],
            b[0],
            b[1]
        )
    }

    fn ground(name: &str, ring: &[P]) -> String {
        let coords: Vec<String> = ring
            .iter()
            .map(|p| format!("{},{},0", p[0], p[1]))
            .collect();
        format!(
            "{name},Z,BuildingElementGround,1,0,0,1,Slab_no_edge_insulation,,0.3,,\"{}\",",
            coords.join("|")
        )
    }

    fn rows(walls: &[String], grounds: &[String], windows: &[String]) -> Rows {
        let text = format!(
            "Zone\nName,Type,volume,floor_area\nZ,Zone,100,40\n\nExposed Elements\n{HEADER}\n{}\n\nWindow Elements\nName,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,coords,extra_json\n{}\n\nGround Elements\nName,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json\n{}\n",
            walls.join("\n"),
            windows.join("\n"),
            grounds.join("\n")
        );
        crate::parser::CSVParser::new().parse_csv(&text).unwrap()
    }

    const MAIN: [P; 4] = [[0.0, 0.0], [8.0, 0.0], [8.0, 6.0], [0.0, 6.0]];
    const EXT: [P; 4] = [[0.0, 6.0], [4.0, 6.0], [4.0, 9.0], [0.0, 9.0]];

    fn ring_walls(prefix: &str, ring: &[P]) -> Vec<String> {
        (0..ring.len())
            .map(|i| {
                wall(
                    &format!("{prefix} {i}"),
                    ring[i],
                    ring[(i + 1) % ring.len()],
                    2.65,
                )
            })
            .collect()
    }

    fn sent_wall_area(csv: &Rows) -> f64 {
        csv["Exposed Elements"]
            .iter()
            .map(|row| number(row, "area").unwrap())
            .sum()
    }

    /// Main 8 x 6 m and an extension 4 x 3 m on its north side, each drawn as a room with its own
    /// four walls at 2.65 m. By hand, the outline is 8 + 6 + 4 + 3 + 4 + 9 = 34 m of wall,
    /// 34 x 2.65 = 90.1 m²; as drawn, 42 m (111.3 m²).
    #[test]
    fn two_rooms_drawn_side_by_side_send_only_their_outline() {
        let mut walls = ring_walls("main", &MAIN);
        walls.extend(ring_walls("ext", &EXT));
        let mut csv = rows(
            &walls,
            &[ground("Main floor", &MAIN), ground("Ext floor", &EXT)],
            &[],
        );
        assert!((sent_wall_area(&csv) - 111.3).abs() < 1e-9);
        let outcome = take_out_shared_walls(&mut csv, false);
        assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
        assert!(
            (sent_wall_area(&csv) - 90.1).abs() < 1e-6,
            "{}",
            sent_wall_area(&csv)
        );
        let main_n = csv["Exposed Elements"]
            .iter()
            .find(|r| text(r, "Name") == "main 2")
            .unwrap();
        assert_eq!(text(main_n, "coords"), "8.000,6.000,0|4.000,6.000,0");
        assert_eq!(number(main_n, "width"), Some(4.0));
        assert!(csv["Exposed Elements"]
            .iter()
            .all(|r| text(r, "Name") != "ext 0"));
        let changes: Vec<(&str, Change)> = outcome
            .walls
            .iter()
            .map(|w| (w.name.as_str(), w.change))
            .collect();
        assert_eq!(
            changes,
            vec![("main 2", Change::Shortened), ("ext 0", Change::Removed)]
        );
        assert_eq!(
            notice(&outcome.walls[0]),
            "4 m of wall 'main 2' (8 m long) lies on the line where floors 'Main floor' and 'Ext floor' meet, inside the dwelling, so 10.6 m² of it below the lower side's walls is not sent."
        );
    }

    /// The extension drawn as three walls against the main house's north wall: 4 m of that 8 m
    /// wall is inside. By hand, 34 m of wall as above.
    #[test]
    fn a_wall_an_extension_is_drawn_against_keeps_its_outside_length() {
        let mut walls = ring_walls("main", &MAIN);
        walls.extend((1..4).map(|i| wall(&format!("ext {i}"), EXT[i], EXT[(i + 1) % 4], 2.65)));
        let mut csv = rows(
            &walls,
            &[ground("Main floor", &MAIN), ground("Ext floor", &EXT)],
            &[],
        );
        take_out_shared_walls(&mut csv, false);
        assert!(
            (sent_wall_area(&csv) - 90.1).abs() < 1e-6,
            "{}",
            sent_wall_area(&csv)
        );
    }

    /// An extension centred on the main house's north wall leaves that wall outside on both sides.
    #[test]
    fn a_wall_with_outside_length_on_both_sides_keeps_its_line() {
        let ext: [P; 4] = [[2.0, 6.0], [6.0, 6.0], [6.0, 9.0], [2.0, 9.0]];
        let mut walls = ring_walls("main", &MAIN);
        walls.extend(ring_walls("ext", &ext));
        let mut csv = rows(
            &walls,
            &[ground("Main floor", &MAIN), ground("Ext floor", &ext)],
            &[],
        );
        let outcome = take_out_shared_walls(&mut csv, false);
        let main_n = csv["Exposed Elements"]
            .iter()
            .find(|r| text(r, "Name") == "main 2")
            .unwrap();
        assert_eq!(text(main_n, "coords"), "8,6,0|0,6,0");
        assert_eq!(number(main_n, "width"), Some(4.0));
        assert_eq!(outcome.walls[0].change, Change::Split);
        assert!((sent_wall_area(&csv) - 90.1).abs() < 1e-6);
    }

    /// One floor drawn for both rooms has no shared edge, and a model of one room none at all.
    #[test]
    fn a_wall_on_the_outline_of_one_floor_is_untouched() {
        let mut csv = rows(
            &ring_walls("main", &MAIN),
            &[ground("Main floor", &MAIN)],
            &[],
        );
        let before = csv.clone();
        let outcome = take_out_shared_walls(&mut csv, false);
        assert!(outcome.walls.is_empty() && outcome.blocked.is_empty());
        assert_eq!(csv, before);
    }

    /// A window on the length between the floors stops the change and names itself.
    #[test]
    fn an_opening_between_the_floors_leaves_its_wall_and_is_named() {
        let mut walls = ring_walls("main", &MAIN);
        walls.extend(ring_walls("ext", &EXT));
        let window =
            "W,Z,BuildingElementTransparent,1,90,1,1,0,1,main 2,\"3,6,0|2,6,0\",".to_string();
        let mut csv = rows(
            &walls,
            &[ground("Main floor", &MAIN), ground("Ext floor", &EXT)],
            &[window],
        );
        let outcome = take_out_shared_walls(&mut csv, false);
        assert_eq!(outcome.blocked.len(), 1);
        assert_eq!(outcome.blocked[0].name, "main 2");
        assert!(
            outcome.blocked[0].message.contains("'W'"),
            "{:?}",
            outcome.blocked
        );
        let main_n = csv["Exposed Elements"]
            .iter()
            .find(|r| text(r, "Name") == "main 2")
            .unwrap();
        assert_eq!(number(main_n, "width"), Some(8.0));
    }

    fn storey_wall(name: &str, a: P, b: P, z: u8) -> String {
        format!(
            "{name},Z,BuildingElementOpaque,21.2,90,{w},2.65,0,0,FALSE,FALSE,,\"{},{},{z}|{},{},{z}\",",
            a[0],
            a[1],
            b[0],
            b[1],
            w = len(sub(b, a))
        )
    }

    fn polygon(name: &str, ty: &str, pitch: &str, ring: &[P], z: u8) -> String {
        let coords: Vec<String> = ring
            .iter()
            .map(|p| format!("{},{},{z}", p[0], p[1]))
            .collect();
        format!("{name},Z,{ty},1,{pitch},,,0,,\"{}\",", coords.join("|"))
    }

    fn with_non_exposed(mut csv: Rows, rows: &[String]) -> Rows {
        let text = format!(
            "Zone\nName,Type,volume,floor_area\nZ,Zone,100,40\n\nNon-Exposed Elements\nName,Zone,Type,area,pitch,width,height,base_height,parent_element,coords,extra_json\n{}\n",
            rows.join("\n")
        );
        let parsed = crate::parser::CSVParser::new().parse_csv(&text).unwrap();
        csv.extend(parsed);
        csv
    }

    fn names(csv: &Rows) -> Vec<String> {
        csv["Exposed Elements"]
            .iter()
            .map(|r| text(r, "Name").to_string())
            .collect()
    }

    /// The editor's Room tool, used twice (house 8 x 6 m, extension 4 x 3 m, 2.65 m), with a
    /// 2.4 m² window on the outside half of the house's north wall: the editor exports that wall's
    /// area net of the window, 21.2 - 2.4 = 18.8 m². By hand its outside 4 m is 4 x 2.65 - 2.4 =
    /// 8.2 m² (scaling the net area by the outside half gave 9.4 m²).
    #[test]
    fn a_shortened_wall_keeps_its_openings_out_of_its_area() {
        let mut csv = crate::parser::CSVParser::new()
            .parse_csv(include_str!(
                "../tests/fixtures/building_parts/room_tool_two_rooms_fhs.csv"
            ))
            .unwrap();
        let outcome = take_out_shared_walls(&mut csv, false);
        assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
        let north = csv["Exposed Elements"]
            .iter()
            .find(|r| text(r, "Name") == "Main 2")
            .unwrap();
        assert!((number(north, "area").unwrap() - 8.2).abs() < 1e-6);
        assert!(!names(&csv).contains(&"Ext 0".to_string()));
    }

    /// The first storey of two rooms drawn side by side, each with an internal floor drawn facing
    /// up (the editor's default pitch 0, as `example_house_2.csv` has it), over walls below.
    #[test]
    fn an_internal_floor_facing_up_is_a_treated_floor() {
        let ext: [P; 4] = EXT;
        let mut walls = Vec::new();
        for (prefix, ring) in [("up main", &MAIN), ("up ext", &ext)] {
            for i in 0..4 {
                walls.push(storey_wall(
                    &format!("{prefix} {i}"),
                    ring[i],
                    ring[(i + 1) % 4],
                    1,
                ));
            }
        }
        walls.extend(ring_walls("main", &MAIN));
        let csv = rows(&walls, &[ground("Main floor", &MAIN)], &[]);
        let mut csv = with_non_exposed(
            csv,
            &[
                polygon(
                    "Up main floor",
                    "BuildingElementAdjacentConditionedSpace",
                    "0",
                    &MAIN,
                    1,
                ),
                polygon(
                    "Up ext floor",
                    "BuildingElementAdjacentConditionedSpace",
                    "",
                    &ext,
                    1,
                ),
            ],
        );
        let outcome = take_out_shared_walls(&mut csv, false);
        let changed: Vec<&str> = outcome.walls.iter().map(|w| w.name.as_str()).collect();
        assert_eq!(changed, ["up main 2", "up ext 0"]);
    }

    /// An overhang's exposed floor drawn over part of a full storey floor shares the storey's
    /// outer edge on the same side: that edge is the outline, and its wall stays external.
    #[test]
    fn floors_drawn_over_each_other_share_no_line() {
        let overhang: [P; 4] = [[0.0, 0.0], [8.0, 0.0], [8.0, 1.0], [0.0, 1.0]];
        let mut walls: Vec<String> = (0..4)
            .map(|i| storey_wall(&format!("up {i}"), MAIN[i], MAIN[(i + 1) % 4], 1))
            .collect();
        walls.extend(ring_walls("main", &MAIN));
        let coords: Vec<String> = overhang
            .iter()
            .map(|p| format!("{},{},1", p[0], p[1]))
            .collect();
        walls.push(format!(
            "Overhang,Z,BuildingElementOpaque,8,180,,,0,2.65,FALSE,FALSE,,\"{}\",",
            coords.join("|")
        ));
        let csv = rows(&walls, &[ground("Main floor", &MAIN)], &[]);
        let mut csv = with_non_exposed(
            csv,
            &[polygon(
                "Up floor",
                "BuildingElementAdjacentConditionedSpace",
                "180",
                &MAIN,
                1,
            )],
        );
        let before = csv.clone();
        let outcome = take_out_shared_walls(&mut csv, false);
        assert!(outcome.walls.is_empty(), "{:?}", outcome.walls);
        assert_eq!(csv, before);
    }

    fn gable_beside_extension() -> Rows {
        let gable = r#"{""geometry_face"":{""kind"":""profiled-line-face"",""top_profile"":[{""t"":0,""h"":2.4},{""t"":0.5,""h"":4.4},{""t"":1,""h"":2.4}],""bottom_profile"":[{""t"":0,""h"":0},{""t"":1,""h"":0}]}}"#;
        let ext: [P; 4] = [[8.0, 0.0], [11.0, 0.0], [11.0, 3.0], [8.0, 3.0]];
        let mut walls: Vec<String> = [0, 2, 3]
            .iter()
            .map(|&i| wall(&format!("house {i}"), MAIN[i], MAIN[(i + 1) % 4], 2.4))
            .collect();
        walls.push(format!(
            "Gable,Z,BuildingElementOpaque,20.4,90,6,3.4,0,0,FALSE,FALSE,,\"8,0,0|8,6,0\",\"{gable}\""
        ));
        walls.extend((0..3).map(|i| wall(&format!("ext {i}"), ext[i], ext[i + 1], 2.4)));
        rows(
            &walls,
            &[ground("House floor", &MAIN), ground("Ext floor", &ext)],
            &[],
        )
    }

    fn gable(csv: &Rows) -> &Row {
        csv["Exposed Elements"]
            .iter()
            .find(|r| text(r, "Name") == "Gable")
            .unwrap()
    }

    /// A bungalow's east gable (6 m, eaves 2.4 m, ridge 4.4 m at its middle: 6 x 3.4 = 20.4 m²)
    /// with a 2.4 m side extension (3 x 3 m) against its southern half. By hand the inside face is
    /// that half below 2.4 m, 3 x 2.4 = 7.2 m²; the triangle above the extension's walls,
    /// 3 x (4.4 - 2.4) / 2 = 3.0 m², still faces outside, so 20.4 - 7.2 = 13.2 m² is sent, on the
    /// gable's whole line.
    #[test]
    fn a_shaped_gable_keeps_its_face_above_a_lower_extension() {
        let mut csv = gable_beside_extension();
        let outcome = take_out_shared_walls(&mut csv, false);
        assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
        let row = gable(&csv);
        assert!(
            (number(row, "area").unwrap() - 13.2).abs() < 1e-6,
            "{row:?}"
        );
        assert_eq!(number(row, "width"), Some(6.0));
        assert_eq!(text(row, "coords"), "8,0,0|8,6,0");
    }

    /// An existing building's parts each take their own ceiling, so the shared stretch goes
    /// whole: 6 x 0.5 x (2.4 + 4.4) / 2 = 10.2 m² of the gable leaves, and the rest is drawn on
    /// the northern half's line with the gable's shape along it.
    #[test]
    fn an_existing_building_takes_the_whole_shared_stretch_of_a_gable() {
        let mut csv = gable_beside_extension();
        take_out_shared_walls(&mut csv, true);
        let row = gable(&csv);
        assert!(
            (number(row, "area").unwrap() - 10.2).abs() < 1e-6,
            "{row:?}"
        );
        assert_eq!(text(row, "coords"), "8.000,3.000,0|8.000,6.000,0");
        let top: Vec<(f64, f64)> = extra(row, "geometry_face").unwrap()["top_profile"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| (p["t"].as_f64().unwrap(), p["h"].as_f64().unwrap()))
            .collect();
        assert_eq!(top, [(0.0, 4.4), (1.0, 2.4)]);
    }

    /// The house (2.65 m) and a 2.4 m extension drawn as two rooms. By hand: the house's 24 m of
    /// outline at 2.65 m (63.6 m²), the extension's 10 m at 2.4 m (24 m²), and the house's north
    /// wall above the extension's walls, 4 x 0.25 = 1.0 m², which faces outside: 88.6 m².
    #[test]
    fn a_wall_taller_than_its_neighbour_keeps_its_strip_above() {
        let mut walls = ring_walls("main", &MAIN);
        walls.extend((0..4).map(|i| wall(&format!("ext {i}"), EXT[i], EXT[(i + 1) % 4], 2.4)));
        let mut csv = rows(
            &walls,
            &[ground("Main floor", &MAIN), ground("Ext floor", &EXT)],
            &[],
        );
        take_out_shared_walls(&mut csv, false);
        assert!(
            (sent_wall_area(&csv) - 88.6).abs() < 1e-6,
            "{}",
            sent_wall_area(&csv)
        );
        assert!(!names(&csv).contains(&"ext 0".to_string()));
        let north = csv["Exposed Elements"]
            .iter()
            .find(|r| text(r, "Name") == "main 2")
            .unwrap();
        assert!((number(north, "area").unwrap() - 11.6).abs() < 1e-6);
        assert_eq!(number(north, "width"), Some(8.0));
    }

    /// The ground floor each bay floor extends, from the fixture the editor's `bayFloorGround` test
    /// also reads, so the two choose the same floor (each floor's floor type is its name).
    #[test]
    fn bay_floor_takes_the_floor_the_editor_names() {
        let fixture: Value =
            serde_json::from_str(include_str!("../tests/fixtures/bay_floor_ground.json")).unwrap();
        let coords = |v: &Value| {
            v.as_array()
                .unwrap()
                .iter()
                .map(|p| {
                    let p: Vec<String> =
                        p.as_array().unwrap().iter().map(Value::to_string).collect();
                    p.join(",")
                })
                .collect::<Vec<_>>()
                .join("|")
        };
        let row = |pairs: Vec<(&str, Value)>| -> Row {
            pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
        };
        for case in fixture["cases"].as_array().unwrap() {
            let mut grounds: Vec<Row> = case["floors"]
                .as_array()
                .unwrap()
                .iter()
                .map(|f| {
                    row(vec![
                        ("Name", f["name"].clone()),
                        ("Zone", f["zone"].clone()),
                        ("Type", "BuildingElementGround".into()),
                        ("floor_type", f["name"].clone()),
                        ("coords", coords(&f["coords"]).into()),
                    ])
                })
                .collect();
            let bay = &case["bay"];
            grounds.push(row(vec![
                ("Name", "Bay floor".into()),
                ("Zone", bay["zone"].clone()),
                ("Type", "BuildingElementGround".into()),
                ("coords", coords(&bay["coords"]).into()),
                (
                    "extra_json",
                    serde_json::json!({ "hemie_bundle": { "kind": "bay", "role": "floor", "bundle_id": "b" } }),
                ),
            ]));
            let mut csv: Rows = [("Ground Elements".to_string(), grounds)].into();
            join_bay_floors(&mut csv, None, Some(5.0));
            let chosen = csv["Ground Elements"]
                .iter()
                .find(|r| text(r, "Name") == "Bay floor")
                .map(|r| text(r, "floor_type").to_string())
                .filter(|t| !t.is_empty());
            assert_eq!(
                chosen.as_deref(),
                case["ground"].as_str(),
                "{}",
                case["case"]
            );
        }
    }
}

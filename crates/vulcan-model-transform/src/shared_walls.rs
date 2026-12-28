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
//!
//! The floors may stop at the wall's line, at its inner faces or at its outer faces ([`floor_reach_m`]).
//!
//! A storey wall of a higher part also faces inside where the heated space under a lower part's
//! roof is against it: a room in the roof has no floor on the plan, so no line is shared there
//! ([`HeatedRoofs`]). The FHS-family zones take that area out of the wall; an existing building's
//! part outline takes it as a length of the storey's edge with no wall (`hemie.rs`).

use crate::hemie::{roof_step, shared_ground, signed_area};
use crate::shared_tables::GEOMETRY;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

type Row = BTreeMap<String, Value>;
type Rows = BTreeMap<String, Vec<Row>>;
type P = [f64; 2];
/// A stretch of a wall between two floors: storey, ends on the wall's line, the floors' names, and
/// the height up to which it is inside the dwelling (the lower side's, [`room_height`]; none when
/// either side has no plain wall of its own).
type Shared = (i64, P, P, [String; 2], Option<f64>);

/// The last digits of a sum, in metres: a plan in whole centimetres that is just at a limit goes one
/// way at every bearing (`geometry_tolerances.json`; the editor's `EXACT_M`).
fn exact_m() -> f64 {
    crate::shared_tables::GEOMETRY.exact_m
}
/// Plan distance within which a wall lies on a floor's edge, in metres.
const ON_LINE_M: f64 = 0.05;
fn on_line_m() -> f64 {
    ON_LINE_M + exact_m()
}
/// Two lines whose way differs by more than this (the sine of the angle) are not one wall and its
/// floor's edge (`geometry_tolerances.json`, which the editor reads too).
fn along_edge_sine() -> f64 {
    crate::shared_tables::GEOMETRY.wall_along_edge_sine
}

/// How far a floor's edge may be from the line of its wall, in metres, drawn to the wall's line or
/// to either face (`geometry_tolerances.json`; the editor's `FLOOR_REACH_M`).
fn floor_reach_m() -> f64 {
    crate::shared_tables::GEOMETRY.floor_reach_m
}

/// Shorter lengths are drawing noise, not a shared or remaining length, in metres.
const MIN_LENGTH_M: f64 = 0.05;
fn min_length_m() -> f64 {
    MIN_LENGTH_M + exact_m()
}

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
    pub doubled_floors: Vec<Blocked>,
    /// Zone, wall and notice for each opening behind the heated space under a lower roof.
    pub against_roofs: Vec<[String; 3]>,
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

/// A wall or floor between two rooms of the dwelling: not a party one.
fn is_internal(row: &Row) -> bool {
    text(row, "Type") == "BuildingElementAdjacentConditionedSpace"
        && extra(row, "_vulcan_ui_party_element") != Some(&Value::Bool(true))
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

/// The lowest foot of each storey's external walls.
fn wall_bases(csv: &Rows) -> BTreeMap<i64, f64> {
    let mut bases: BTreeMap<i64, f64> = BTreeMap::new();
    let walls = csv.get("Exposed Elements").into_iter().flatten();
    for row in walls.filter(|row| line_wall(row)) {
        if let (Some((_, level, _)), Some(base)) = (plan(row), number(row, "base_height")) {
            let least = bases.entry(level).or_insert(base);
            *least = least.min(base);
        }
    }
    bases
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
    floor_rows(csv)
        .into_iter()
        .map(|(row, level, pts)| (text(row, "Name").to_string(), level, pts))
        .collect()
}

fn floor_rows(csv: &Rows) -> Vec<(&Row, i64, Vec<P>)> {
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
        let pitch = number(row, "pitch");
        let ground = section == "Ground Elements";
        let facing_down = FLOOR_TYPES.contains(&text(row, "Type"))
            && pitch.is_some_and(|p| p == 180.0)
            && !flag(row, "is_unheated_pitched_roof");
        let internal = is_internal(row)
            && pitch.is_none_or(|p| p == 0.0)
            && lowest_storey_below.is_some_and(|below| below < level);
        if ground || facing_down || internal {
            out.push((row, level, pts));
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
    if l < min_length_m() {
        return None;
    }
    let u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    let off = |p: P| (u[0] * (p[1] - a[1]) - u[1] * (p[0] - a[0])).abs();
    if off(c) > on_line_m() || off(d) > on_line_m() {
        return None;
    }
    let (s, e) = (dot(sub(c, a), u), dot(sub(d, a), u));
    let (s, e) = (s.min(e).max(0.0), s.max(e).min(l));
    (e - s > min_length_m()).then_some((s, e))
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

/// Distance off a shared line at which each floor's interior is looked for, in metres
/// (`geometry_tolerances.json`, which the editor reads too).
fn side_probe_m() -> f64 {
    crate::shared_tables::GEOMETRY.shared_line_side_probe_m
}

/// The lines where two floors' own edges meet (a bay floor and the floor it extends), each with the
/// two floors' names: a stretch of edge the two have in common, with one floor on each side of it. Two floors drawn over each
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
                        -(b[1] - a[1]) / l * side_probe_m(),
                        (b[0] - a[0]) / l * side_probe_m(),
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

/// The stretch of `[a, b]` (distances from `a`) that `[c, d]` runs beside within `reach`, with the
/// distance of `[c, d]` from the line of `[a, b]` (left is positive) at the middle of the stretch.
fn beside(a: P, b: P, c: P, d: P, reach: f64) -> Option<(f64, f64, f64)> {
    let l = len(sub(b, a));
    let m = len(sub(d, c));
    if l < min_length_m() || m < min_length_m() {
        return None;
    }
    let u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    let at = |p: P| {
        let v = sub(p, a);
        (dot(v, u), u[0] * v[1] - u[1] * v[0])
    };
    let (mut p, mut q) = (at(c), at(d));
    if p.0 > q.0 {
        std::mem::swap(&mut p, &mut q);
    }
    let on_line = p.1.abs() <= on_line_m() && q.1.abs() <= on_line_m();
    if q.0 - p.0 < 1e-9 || !on_line && (q.1 - p.1).abs() > along_edge_sine() * m {
        return None;
    }
    let off = |t: f64| p.1 + (q.1 - p.1) * (t - p.0) / (q.0 - p.0);
    let (s, e) = (p.0.max(0.0), q.0.min(l));
    let near = |t: f64| off(t).abs() <= reach + exact_m();
    (e - s > min_length_m() && near(s) && near(e)).then(|| (s, e, off((s + e) / 2.0)))
}

/// A wall drawn as one line: its storey and ends, and whether it is inside the dwelling by its
/// type (an internal wall).
struct Line {
    level: i64,
    ends: (P, P),
    internal: bool,
}

fn lines(csv: &Rows) -> Vec<Line> {
    let mut out = Vec::new();
    for section in ["Exposed Elements", "Non-Exposed Elements"] {
        for row in csv.get(section).into_iter().flatten() {
            let Some((pts, level, _)) = plan(row).filter(|(pts, ..)| pts.len() == 2) else {
                continue;
            };
            if envelope_wall(section, row) || line_wall(row) {
                out.push(Line {
                    level,
                    ends: (pts[0], pts[1]),
                    internal: text(row, "Type") == "BuildingElementAdjacentConditionedSpace"
                        && extra(row, "_vulcan_ui_party_element") != Some(&Value::Bool(true)),
                });
            }
        }
    }
    out
}

/// Where the wall `v` meets the line of `[a, b]`.
struct Meeting {
    /// Along `[a, b]`, from `a`, in metres.
    along: f64,
    /// How far `v` runs to the left and to the right of the line, in metres.
    left: f64,
    right: f64,
}

impl Meeting {
    /// How far the wall runs to `side` (1 left, -1 right) of the line.
    fn runs(&self, side: f64) -> f64 {
        if side > 0.0 {
            self.left
        } else {
            self.right
        }
    }
}

/// Where `v` meets the line of `[a, b]`: it runs across the line, or ends within the reach of it.
fn meeting((a, b): (P, P), (c, d): (P, P)) -> Option<Meeting> {
    let l = len(sub(b, a));
    let u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    let on_axes = |p: P| {
        let v = sub(p, a);
        (dot(v, u), u[0] * v[1] - u[1] * v[0])
    };
    let (p, q) = (on_axes(c), on_axes(d));
    if (q.1 - p.1).abs() <= along_edge_sine() * len(sub(d, c)) {
        return None;
    }
    let at = (p.1 / (p.1 - q.1)).clamp(0.0, 1.0);
    let off = p.1 + (q.1 - p.1) * at;
    (off.abs() <= floor_reach_m() + exact_m()).then(|| Meeting {
        along: p.0 + (q.0 - p.0) * at,
        left: p.1.max(q.1),
        right: -p.1.min(q.1),
    })
}

/// A stretch of a wall with a floor on one side of it: the floor, and the ends along the wall.
type Beside = (usize, f64, f64);

/// The stretches `here` of floors on the `side` of wall `w`, each run to where its own room ends
/// ([`to_corner`]).
fn to_corners(w: &Line, side: f64, here: &[Beside], walls: &[Line]) -> Vec<Beside> {
    let l = len(sub(w.ends.1, w.ends.0));
    let reach = floor_reach_m() + exact_m();
    // The walls that meet `w`: where, whether each runs to this side, and whether it is internal.
    let meets: Vec<(f64, bool, bool)> = walls
        .iter()
        .filter(|v| v.level == w.level)
        .filter_map(|v| Some((meeting(w.ends, v.ends)?, v.internal)))
        .filter(|(m, _)| m.along >= -reach && m.along <= l + reach)
        .map(|(m, internal)| (m.along.clamp(0.0, l), m.runs(side) > on_line_m(), internal))
        .collect();
    here.iter()
        .map(|&(i, s, e)| {
            let others = || here.iter().filter(move |other| other.0 != i);
            let starts: Vec<f64> = others().map(|other| other.1).collect();
            let ends: Vec<f64> = others().map(|other| other.2).collect();
            (
                i,
                to_corner(s, l, &meets, &ends),
                to_corner(e, l, &meets, &starts),
            )
        })
        .collect()
}

/// The end `t` of a floor's stretch along a wall of length `l`, moved to where the room ends. A
/// floor drawn to the faces of its walls stops short of that corner, or runs past it. The corner is
/// the nearest within reach of:
/// - the room's own walls: those that meet this wall from the floor's side. An internal wall is one
///   only where the next floor (`next`: the ends that face this one) is on its other side, so that
///   the thickness of a wall between two rooms is not a gap;
/// - with none, any wall that meets this one and is not internal, or this wall's own ends.
fn to_corner(t: f64, l: f64, meets: &[(f64, bool, bool)], next: &[f64]) -> f64 {
    let within = |x: f64, y: f64| (x - y).abs() <= floor_reach_m() + exact_m();
    // Of two as near, the first.
    let nearest = |corners: &mut dyn Iterator<Item = f64>| {
        corners
            .filter(|corner| within(*corner, t))
            .reduce(|best, corner| {
                if (corner - t).abs() < (best - t).abs() - exact_m() {
                    corner
                } else {
                    best
                }
            })
    };
    let own = |&&(at, this_side, internal): &&(f64, bool, bool)| {
        this_side && (!internal || next.iter().any(|end| within(*end, at)))
    };
    nearest(&mut meets.iter().filter(own).map(|m| m.0))
        .or_else(|| {
            let others = meets.iter().filter(|m| !m.2).map(|m| m.0);
            nearest(&mut [0.0, l].into_iter().chain(others))
        })
        .unwrap_or(t)
}

/// Whether the boxes round two sets of points come within the reach of each other: a quick test
/// before the work on each edge.
fn near(p: &[P], q: &[P]) -> bool {
    let span = |points: &[P], i: usize| {
        let values = points.iter().map(move |p| p[i]);
        values.fold((f64::MAX, f64::MIN), |(lo, hi), v| (lo.min(v), hi.max(v)))
    };
    (0..2).all(|i| {
        let (p, q) = (span(p, i), span(q, i));
        let reach = floor_reach_m() + on_line_m();
        p.0 <= q.1 + reach && q.0 <= p.1 + reach
    })
}

/// The stretches of `w` (distances from its start) with the heated floor `ring` on its `side` (1 left,
/// -1 right): an edge of the floor runs beside the wall within [`floor_reach_m`], the floor lies on
/// that side of the edge, and it goes on past the wall. A floor whose edge is off the wall's line
/// must go on past the reach: a strip of floor that ends sooner stops at this wall, its outer one.
fn floor_beside(w: &Line, ring: &[P], side: f64) -> Vec<(f64, f64)> {
    let (a, b) = w.ends;
    if !near(&[a, b], ring) {
        return Vec::new();
    }
    let way = sub(b, a);
    let l = len(way);
    let u = [way[0] / l, way[1] / l];
    let turn: f64 = edges(ring).map(|(p, q)| p[0] * q[1] - q[0] * p[1]).sum();
    let mut out = Vec::new();
    for (c, d) in edges(ring) {
        let Some((s, e, off)) = beside(a, b, c, d, floor_reach_m()) else {
            continue;
        };
        if turn * dot(sub(d, c), u) * side <= 0.0 {
            continue;
        }
        let on_line = off.abs() <= on_line_m();
        let past = side * (side_probe_m() + if on_line { 0.0 } else { floor_reach_m() });
        // The floor's depth can change at each of its corners.
        let mut cuts: Vec<f64> = ring.iter().map(|p| dot(sub(*p, a), u)).collect();
        cuts.retain(|t| *t > s && *t < e);
        cuts.extend([s, e]);
        cuts.sort_by(f64::total_cmp);
        for t in cuts.windows(2) {
            let m = (t[0] + t[1]) / 2.0;
            let probe = [a[0] + u[0] * m - u[1] * past, a[1] + u[1] * m + u[0] * past];
            if inside(probe, ring) {
                out.push((t[0], t[1]));
            }
        }
    }
    merged(out)
}

/// A stretch of a wall between two floors: its ends, and the floors on its left and right.
struct Between {
    level: i64,
    ends: (P, P),
    floors: [usize; 2],
}

/// The point `t` metres along a line.
fn point_on((a, b): (P, P), t: f64) -> P {
    let l = len(sub(b, a));
    [a[0] + (b[0] - a[0]) * t / l, a[1] + (b[1] - a[1]) * t / l]
}

/// The stretches of each wall that lie between two floors of its storey, one on each side of the
/// wall's own line ([`floor_beside`]), each run to where its room ends ([`to_corners`]). The editor's
/// `wallStretchesBetweenFloors` (`groundExposedPerimeter.ts`) states the same rule for a host with
/// no WASM; `tests/fixtures/walls_between_floors.json` holds both.
/// method-note: wall-between-floors
fn between_floors(walls: &[Line], floors: &[(String, i64, Vec<P>)]) -> Vec<Between> {
    let mut out = Vec::new();
    for w in walls {
        if len(sub(w.ends.1, w.ends.0)) < min_length_m() {
            continue;
        }
        let on = |side: f64| -> Vec<Beside> {
            let here = floors.iter().enumerate().filter(|(_, f)| f.1 == w.level);
            here.flat_map(|(i, f)| {
                let found = floor_beside(w, &f.2, side);
                found.into_iter().map(move |(s, e)| (i, s, e))
            })
            .collect()
        };
        let (left, right) = (on(1.0), on(-1.0));
        if left.is_empty() || right.is_empty() {
            continue;
        }
        let right = to_corners(w, -1.0, &right, walls);
        for (i, s1, e1) in to_corners(w, 1.0, &left, walls) {
            for &(j, s2, e2) in &right {
                let (s, e) = (s1.max(s2), e1.min(e2));
                if i != j && e - s > min_length_m() {
                    out.push(Between {
                        level: w.level,
                        ends: (point_on(w.ends, s), point_on(w.ends, e)),
                        floors: [i, j],
                    });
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
            Some(last) if s <= last.1 + min_length_m() => last.1 = last.1.max(e),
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

/// The length of `[a, b]` that the edges of `ring` run beside, within the reach.
fn length_beside(a: P, b: P, ring: &[P]) -> f64 {
    if !near(&[a, b], ring) {
        return 0.0;
    }
    let spans = edges(ring).filter_map(|(c, d)| beside(a, b, c, d, floor_reach_m()));
    merged(spans.map(|(s, e, _)| (s, e)).collect())
        .iter()
        .map(|(s, e)| e - s)
        .sum()
}

/// The plain walls off the lines between floors, each with its storey, ends and height.
fn plain_walls(csv: &Rows, shared: &[Between]) -> Vec<(i64, (P, P), f64)> {
    let mut out = Vec::new();
    for section in ["Exposed Elements", "Non-Exposed Elements"] {
        for row in csv.get(section).into_iter().flatten() {
            if !line_wall(row) || Face::of(row).is_some() {
                continue;
            }
            let (Some((pts, level, _)), Some(height)) = (plan(row), number(row, "height")) else {
                continue;
            };
            let ends = (pts[0], pts[1]);
            let on_shared = shared.iter().any(|stretch| {
                let (c, d) = stretch.ends;
                stretch.level == level && along(ends.0, ends.1, c, d).is_some()
            });
            if !on_shared {
                out.push((level, ends, height));
            }
        }
    }
    out
}

/// The height of a room: its tallest own wall. Above the lower side's height, a wall on a shared
/// line faces outside. A room's own walls run along its floor's edge for more than the reach (a
/// short wall: for most of its length); the end of a neighbour's wall that the floor touches is not
/// one. None for a room with none.
/// method-note: fhs-storey-height
fn room_height(
    walls: &[(i64, (P, P), f64)],
    (_, level, ring): &(String, i64, Vec<P>),
) -> Option<f64> {
    let own = walls.iter().filter(|(storey, (a, b), _)| {
        let least = (floor_reach_m() + min_length_m()).min(len(sub(*b, *a)) / 2.0);
        storey == level && length_beside(*a, *b, ring) > least + exact_m()
    });
    own.map(|w| w.2).reduce(f64::max)
}

/// Takes the length of each envelope wall that lies between two treated floors of its storey out
/// of the rows (see the module comment), up to the height of the lower side's walls. On an existing
/// building (`whole_height`) the parts' outlines take the whole wall away: HEMIE gives each part
/// its own ceiling.
pub(crate) fn take_out_shared_walls(csv: &mut Rows, whole_height: bool) -> Outcome {
    let mut outcome = Outcome::default();
    let shared = shared_lines(csv, whole_height);
    // Read as drawn, before a wall loses its length between the floors.
    let doubled = doubled_walls(csv, &shared);
    outcome.doubled_floors = doubled_floors(csv);
    if !shared.is_empty() {
        take_out_lines(csv, &shared, &mut outcome);
    }
    // An existing building's outline takes these areas in `hemie.rs`, from its ceiling heights, and
    // stops on a wall drawn over another (`open_outline_fix`).
    if !whole_height {
        outcome.blocked.extend(doubled);
        take_out_behind_roofs(csv, &shared, &mut outcome);
    }
    outcome
}

/// The bottom and top of a wall `t` (0 to 1) along its line: its drawn shape's, else its height's.
fn bottom_and_top(row: &Row, t: f64) -> Option<(f64, f64)> {
    let base = number(row, "base_height")?;
    match Face::of(row) {
        Some(face) => face.ok().map(|face| {
            (
                base + Face::height(&face.bottom, t),
                base + Face::height(&face.top, t),
            )
        }),
        None => Some((base, base + number(row, "height")?)),
    }
}

/// Ours: walls over each other by less than this (m²) only touch: a gable's low corner beside a dormer's
/// cheek, or a height drawn a few centimetres past the wall above.
const LEAST_DOUBLED_M2: f64 = 0.1;

/// Each outside wall drawn over another of its storey: on one line, over one length and one height.
/// Both go to HEM, so that area would count twice. A length between two floors is inside
/// (`shared`), and walls that only touch, along the line or in height, are not over each other. A
/// line in a wall is `hemie::walls_in_walls`'. One owner; an existing building's part outline stops
/// on such a wall itself.
fn doubled_walls(csv: &Rows, shared: &[Shared]) -> Vec<Blocked> {
    let walls: Vec<(&Row, P, P, i64)> = ["Exposed Elements", "Non-Exposed Elements"]
        .iter()
        .flat_map(|section| csv.get(*section).into_iter().flatten())
        .filter(|row| {
            line_wall(row)
                && !is_internal(row)
                && extra(row, "hemie_bundle").is_none()
                && extra(row, "dormer_bundle").is_none()
        })
        .filter_map(|row| plan(row).map(|(pts, level, _)| (row, pts[0], pts[1], level)))
        .collect();
    // The length of the wall `x` that `y` is over, where their heights are over each other too.
    let over = |x: &(&Row, P, P, i64), y: &(&Row, P, P, i64)| -> f64 {
        let (&(row, a, b, level), &(other, c, d, _)) = (x, y);
        let Some((from, to)) = along(a, b, c, d) else {
            return 0.0;
        };
        let (l, m) = (len(sub(b, a)), len(sub(d, c)));
        let step = (to - from) / f64::from(STRIPS);
        let heights = (0..STRIPS).filter_map(|i| {
            let at = from + (f64::from(i) + 0.5) * step;
            let p = point_on((a, b), at);
            let inside = shared.iter().any(|(storey, s, e, ..)| {
                *storey == level && along(a, b, *s, *e).is_some_and(|(s, e)| at > s && at < e)
            });
            let on_other = (dot(sub(p, c), sub(d, c)) / (m * m)).clamp(0.0, 1.0);
            let (x, y) = bottom_and_top(row, at / l).zip(bottom_and_top(other, on_other))?;
            let height = x.1.min(y.1) - x.0.max(y.0);
            (!inside && height > min_length_m()).then_some(height)
        });
        let (count, height) = heights.fold((0.0, 0.0), |(n, sum), h| (n + 1.0, sum + h));
        if height * step > LEAST_DOUBLED_M2 {
            count * step
        } else {
            0.0
        }
    };
    let mut out = Vec::new();
    for (i, wall) in walls.iter().enumerate() {
        let name = text(wall.0, "Name");
        let found = walls[..i].iter().find_map(|first| {
            let other = text(first.0, "Name");
            let hosted =
                text(wall.0, "parent_element") == other || text(first.0, "parent_element") == name;
            let length = if hosted || first.3 != wall.3 {
                0.0
            } else {
                over(first, wall)
            };
            (length > min_length_m()).then_some((other, length))
        });
        if let Some((other, length)) = found {
            out.push(Blocked {
                zone: text(wall.0, "Zone").to_string(),
                name: name.to_string(),
                message: format!(
                    "Walls '{other}' and '{name}' are on one line and overlap for {} m, so HEM counts that wall area twice. Delete one wall, or end each wall where the other starts.",
                    (length * 100.0).round() / 100.0
                ),
            });
        }
    }
    out
}

/// Each floor to the outside drawn over another of its storey at its height: both go to HEM, so that ground would count
/// twice. An internal floor loses no heat, and two can be a floor and its mezzanine or loft. Two floors each drawn to the
/// far face of the wall between them only touch (`floor_reach_m`, twice). A floor that states no height is at the foot of
/// its storey's walls; with no such wall it is at the other's. One owner, on every target.
fn doubled_floors(csv: &Rows) -> Vec<Blocked> {
    let bases = wall_bases(csv);
    let mut floors = floor_rows(csv);
    floors.retain(|(row, ..)| !is_internal(row));
    let around = |c: &[P]| edges(c).map(|(p, q)| len(sub(q, p))).sum::<f64>();
    let second = |(i, (row, level, pts)): (usize, &(&Row, i64, Vec<P>))| {
        let height = |row| number(row, "base_height").or(bases.get(level).copied());
        floors[..i].iter().find_map(|(first, storey, ring)| {
            let gap = height(first).zip(height(row)).map_or(0.0, |(x, y)| x - y);
            if storey != level || gap.abs() > GEOMETRY.outline_tol_m {
                return None;
            }
            let mut pieces = shared_ground(ring, pts);
            pieces.retain(|c| signed_area(c).abs() > floor_reach_m() * around(c));
            let area: f64 = pieces.iter().map(|c| signed_area(c).abs()).sum();
            let (other, name) = (text(first, "Name"), text(row, "Name"));
            (area > 0.0).then(|| Blocked {
                zone: text(row, "Zone").to_string(),
                name: name.to_string(),
                message: format!("Floors '{other}' and '{name}' overlap by {} m², so HEM counts that floor area twice. Delete one floor, or end each floor where the other starts. If one floor is higher, enter its base height.", (area * 100.0).round() / 100.0),
            })
        })
    };
    floors.iter().enumerate().filter_map(second).collect()
}

/// The stretches of wall between two floors, each with the height up to which it is inside.
fn shared_lines(csv: &Rows, whole_height: bool) -> Vec<Shared> {
    let floors = floors(csv);
    let stretches = between_floors(&lines(csv), &floors);
    let walls = plain_walls(csv, &stretches);
    let mut heights: BTreeMap<usize, Option<f64>> = BTreeMap::new();
    for i in stretches.iter().flat_map(|stretch| stretch.floors) {
        heights
            .entry(i)
            .or_insert_with(|| room_height(&walls, &floors[i]));
    }
    stretches
        .iter()
        .map(|stretch| {
            let cap = match stretch.floors.map(|i| heights[&i]) {
                [Some(x), Some(y)] if !whole_height => Some(x.min(y)),
                _ => None,
            };
            let names = stretch.floors.map(|i| floors[i].0.clone());
            let (c, d) = stretch.ends;
            (stretch.level, c, d, names, cap)
        })
        .collect()
}

/// method-note: fhs-wall-against-roof
/// Takes the area of each storey wall that the heated space under a lower part's roof is against
/// out of the wall's area. The wall keeps the line and height it is drawn with.
fn take_out_behind_roofs(csv: &mut Rows, shared: &[Shared], outcome: &mut Outcome) {
    let roofs = HeatedRoofs::read(csv);
    for section in ["Exposed Elements", "Non-Exposed Elements"] {
        for row in csv.get_mut(section).into_iter().flatten() {
            let Some((pts, level, _)) = plan(row).filter(|(pts, ..)| pts.len() == 2) else {
                continue;
            };
            let (a, b) = (pts[0], pts[1]);
            let inside: Vec<(f64, f64, f64)> = shared
                .iter()
                .filter(|(l, ..)| *l == level)
                .filter_map(|(_, c, d, _, cap)| {
                    let (s, e) = along(a, b, *c, *d)?;
                    Some((s, e, cap.unwrap_or(f64::INFINITY)))
                })
                .collect();
            let name = text(row, "Name").to_string();
            let (Some(against), Some(area)) = (
                roofs.against(row, a, b, &inside, None, |o| o.host == name),
                number(row, "area"),
            ) else {
                continue;
            };
            row.insert("area".into(), round(area - against.taken(area)));
            let zone = text(row, "Zone").to_string();
            for message in roof_notices(&name, &against) {
                outcome
                    .against_roofs
                    .push([zone.clone(), name.clone(), message]);
            }
        }
    }
}

fn take_out_lines(csv: &mut Rows, shared: &[Shared], outcome: &mut Outcome) {
    let held = openings(csv);
    for section in ["Exposed Elements", "Non-Exposed Elements"] {
        let Some(rows) = csv.get_mut(section) else {
            continue;
        };
        let mut keep = Vec::with_capacity(rows.len());
        for mut row in std::mem::take(rows) {
            let change = envelope_wall(section, &row)
                .then(|| shorten(&mut row, shared, &held))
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
    let mut outside = Vec::new();
    let mut at = 0.0;
    for &(s, e) in &inside {
        if s - at > min_length_m() {
            outside.push((at, s));
        }
        at = e;
    }
    if length - at > min_length_m() {
        outside.push((at, length));
    }
    let name = text(row, "Name").to_string();
    let zone = text(row, "Zone").to_string();
    // An opening point strictly inside a shared length (its ends may touch the wall's corner).
    let on_inside = |p: P| {
        let u = sub(b, a);
        let t = dot(sub(p, a), u) / length;
        let off = (u[0] * (p[1] - a[1]) - u[1] * (p[0] - a[0])).abs() / length;
        off <= on_line_m()
            && inside
                .iter()
                .any(|&(s, e)| t > s + on_line_m() && t < e - on_line_m())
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
                    "Wall '{name}' lies on the line where floors '{}' and '{}' meet, inside the dwelling, but has {}, so its length there cannot be taken out of its area. Give the wall {}.",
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

/// The mean height of a wall drawn with a shaped face, its top less its bottom: None for a wall
/// with no drawn shape, an error for a shape whose points cannot be read.
pub(crate) fn face_mean_height(row: &Row) -> Option<Result<f64, ()>> {
    Face::of(row).map(|face| face.map(|face| face.area(0.0, 1.0, None)))
}

/// How many strips each stretch of a wall between two breaks of the plan is measured in.
const STRIPS: u32 = 50;
/// The area that every wall keeps, in square metres: the least that the HEM input takes
/// (`BuildingElementOpaque` `area`). The overheating model needs each drawn wall in the HEM model.
const LEAST_WALL_M2: f64 = 0.01;

/// A roof plane over heated space: a heated slope (a room in the roof's or a vaulted ceiling's),
/// or the flat ceiling that continues one.
struct HeatedPlane {
    name: String,
    level: i64,
    ring: Vec<P>,
    /// The height of its low edge, a point of that edge, and its rise per metre of plan.
    base: f64,
    foot: P,
    rise: P,
}

impl HeatedPlane {
    fn height(&self, p: P) -> f64 {
        self.base + dot(sub(p, self.foot), self.rise)
    }

    /// Where the line from `from` along `out` (a unit vector) crosses the plane's outline: the
    /// nearest and farthest distance.
    fn crossed(&self, from: P, out: P) -> Option<(f64, f64)> {
        crossings(&self.ring, from, out).fold(None, |span, s| match span {
            None => Some((s, s)),
            Some((lo, hi)) => Some((s.min(lo), s.max(hi))),
        })
    }
}

/// How far from `from` along `u` (a unit vector) that line crosses each edge of the ring it meets.
fn crossings(ring: &[P], from: P, u: P) -> impl Iterator<Item = f64> + '_ {
    let side = move |p: P| u[0] * (p[1] - from[1]) - u[1] * (p[0] - from[0]);
    edges(ring)
        .filter(move |(a, b)| (side(*a) > 0.0) != (side(*b) > 0.0))
        .map(move |(a, b)| {
            let t = side(a) / (side(a) - side(b));
            dot(sub(a, from), u) + t * dot(sub(b, a), u)
        })
}

/// A window, door, vent or fan in a wall: its name, its wall, its points on the plan, and its sill
/// and height (a vent has neither).
pub(crate) struct Opening {
    pub name: String,
    pub host: String,
    pts: Vec<P>,
    size: Option<(Option<f64>, Option<f64>)>,
}

impl Opening {
    pub(crate) fn is_vent(&self) -> bool {
        self.size.is_none()
    }
}

/// What a storey wall has against it: the heated space under the roof of a lower part.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct AgainstRoof {
    /// The wall's area there (m²), less that of its openings there.
    area: f64,
    /// The roofs over that space.
    roofs: Vec<String>,
    /// The openings behind that space: they stay as drawn.
    openings: Vec<String>,
}

impl AgainstRoof {
    /// The area (m²) to take out of a wall with `area` left between its openings.
    pub(crate) fn taken(&self, area: f64) -> f64 {
        self.area.min(area - LEAST_WALL_M2).max(0.0)
    }
}

/// The heated roof planes of a model, and what its storey walls hold: which part of a storey wall
/// is inside the dwelling because the heated space under a lower part's roof is against it (a
/// lean-to room in the roof against the house's upper storey): the plan shows a treated floor on
/// both sides of it, and a heated slope over the outer side. The wall's own storey has no floor
/// there, so no shared line (above) covers it.
pub(crate) struct HeatedRoofs {
    planes: Vec<HeatedPlane>,
    floors: Vec<(String, i64, Vec<P>)>,
    /// The line of each storey wall, not those of a roof part, bay or conservatory.
    walls: Vec<(i64, P, P)>,
    openings: Vec<Opening>,
    /// The least base height of each storey's walls, for a wall that states none.
    bases: BTreeMap<i64, f64>,
}

impl HeatedRoofs {
    pub(crate) fn read(csv: &Rows) -> Self {
        let offset = csv
            .get("Metadata")
            .into_iter()
            .flatten()
            .find(|row| text(row, "Field") == "GlobalOrientationOffset")
            .and_then(|row| number(row, "Value"))
            .unwrap_or(0.0); // no row is no offset, as `derive_drawn_orientation` reads it
        let exposed = || csv.get("Exposed Elements").into_iter().flatten();
        let mut planes: Vec<HeatedPlane> = Vec::new();
        let mut flats: Vec<HeatedPlane> = Vec::new();
        for row in exposed() {
            if text(row, "Type") != "BuildingElementOpaque"
                || flag(row, "is_external_door")
                || extra(row, "dormer_bundle").is_some()
            {
                continue;
            }
            let (Some((ring, level, _)), Some(pitch), Some(base)) =
                (plan(row), number(row, "pitch"), number(row, "base_height"))
            else {
                continue;
            };
            if ring.len() < 3 || !(0.0..=60.0).contains(&pitch) {
                continue;
            }
            let Some((foot, up)) = slope_axis(&ring, row, offset) else {
                continue;
            };
            let heated_slope = pitch > 0.0 && !flag(row, "is_unheated_pitched_roof");
            let tan = if heated_slope {
                pitch.to_radians().tan()
            } else {
                0.0
            };
            let plane = HeatedPlane {
                name: text(row, "Name").to_string(),
                level,
                ring,
                base,
                foot,
                rise: [up[0] * tan, up[1] * tan],
            };
            if heated_slope {
                planes.push(plane);
            } else {
                flats.push(plane);
            }
        }
        // A flat ceiling continues a heated slope at the height where the two meet, under the name
        // of that slope. It is drawn as a flat plane or, by a roof part, as the base of the small
        // loft over it. No other flat roof or loft is over a lower part's sloped room.
        flats.retain_mut(|flat| {
            let slope = planes.iter().find(|slope| {
                edges(&slope.ring).any(|(a, b)| {
                    edges(&flat.ring).any(|(c, d)| {
                        along(a, b, c, d).is_some_and(|(s, e)| {
                            let l = len(sub(b, a));
                            let t = (s + e) / 2.0 / l;
                            let at = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
                            (slope.height(at) - flat.base).abs() <= 2.0 * on_line_m()
                        })
                    })
                })
            });
            if let Some(slope) = slope {
                flat.name.clone_from(&slope.name);
            }
            slope.is_some()
        });
        planes.append(&mut flats);
        let mut openings = Vec::new();
        for section in ["Exposed Elements", "Window Elements", "Ventilation Systems"] {
            for row in csv.get(section).into_iter().flatten() {
                let host = Some(text(row, "linked_wall"))
                    .filter(|h| !h.is_empty())
                    .unwrap_or_else(|| text(row, "parent_element"));
                let door = flag(row, "is_external_door");
                if host.is_empty() || (section == "Exposed Elements" && !door) {
                    continue;
                }
                openings.push(Opening {
                    name: text(row, "Name").to_string(),
                    host: host.to_string(),
                    pts: plan(row).map(|(pts, ..)| pts).unwrap_or_default(),
                    size: (section != "Ventilation Systems")
                        .then(|| (number(row, "base_height"), number(row, "height"))),
                });
            }
        }
        let party = |row: &Row| extra(row, "_vulcan_ui_party_element") == Some(&Value::Bool(true));
        let walls = ["Exposed Elements", "Non-Exposed Elements"]
            .iter()
            .flat_map(|section| csv.get(*section).into_iter().flatten())
            .filter(|row| line_wall(row) && extra(row, "hemie_bundle").is_none())
            .filter(|row| {
                text(row, "Type") != "BuildingElementAdjacentConditionedSpace" || party(row)
            })
            .filter_map(|row| plan(row).map(|(pts, level, _)| (level, pts[0], pts[1])))
            .collect();
        Self {
            planes,
            walls,
            floors: floors(csv),
            openings,
            bases: wall_bases(csv),
        }
    }

    /// Whether the walls of a storey go round a point: a line from it to the edge of the plan
    /// crosses an odd number of them. None where two such lines do not agree.
    fn enclosed(&self, level: i64, p: P) -> Option<bool> {
        let odd = |u: P| {
            let walls = self.walls.iter().filter(|(l, ..)| *l == level);
            walls.fold(false, |odd, (_, a, b)| {
                odd != (crossings(&[*a, *b], p, u).next().is_some_and(|t| t > 0.0))
            })
        };
        let there = odd([1.0, 0.0]);
        (odd([-1.0, 0.0]) == there && odd([0.0, 1.0]) == there).then_some(there)
    }

    /// What is against the wall `row` from `a` to `b`, outside on the right of that line unless the
    /// storey's walls show it drawn backwards. `gone` are
    /// stretches of the line another rule already takes out, each up to a height (`f64::INFINITY`
    /// for the whole wall). `ceiling` is the height that an existing building's outline gives the
    /// wall. `holds` picks the wall's openings. None with nothing against the wall.
    pub(crate) fn against(
        &self,
        row: &Row,
        a: P,
        b: P,
        gone: &[(f64, f64, f64)],
        ceiling: Option<f64>,
        holds: impl Fn(&Opening) -> bool,
    ) -> Option<AgainstRoof> {
        let section = match text(row, "Type") {
            "BuildingElementOpaque" => "Exposed Elements",
            _ => "Non-Exposed Elements",
        };
        let length = len(sub(b, a));
        let (pts, level, _) = plan(row)?;
        if length < min_length_m() || !envelope_wall(section, row) || pts.len() != 2 {
            return None;
        }
        let u = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
        let right = [u[1], -u[0]];
        // A wall drawn backwards has its storey's walls round its right side alone.
        let beside = |d: f64| {
            let p = |i: usize| (a[i] + b[i]) / 2.0 + right[i] * d;
            self.enclosed(level, [p(0), p(1)])
        };
        let backwards = ceiling.is_none()
            && (beside(side_probe_m()), beside(-side_probe_m())) == (Some(true), Some(false));
        let out = if backwards {
            [-right[0], -right[1]]
        } else {
            right
        };
        let at = |t: f64| [a[0] + u[0] * t, a[1] + u[1] * t];
        // A wall with no base height, or no height, is another rule's error.
        let base = number(row, "base_height").or_else(|| self.bases.get(&level).copied())?;
        let face = Face::of(row).and_then(Result::ok);
        let drawn = number(row, "height");
        let drawn_u = sub(pts[1], pts[0]);
        // The wall's top and foot at `t` along the line, above its base.
        let own = |t: f64| -> Option<(f64, f64)> {
            let (top, foot) = match &face {
                Some(face) => {
                    let f = dot(sub(at(t), pts[0]), drawn_u) / dot(drawn_u, drawn_u);
                    (Face::height(&face.top, f), Face::height(&face.bottom, f))
                }
                None => (drawn?, 0.0),
            };
            Some((ceiling.map_or(top, |c| top.min(c)), foot))
        };
        // The space under a slope starts at the slope's storey.
        let planes: Vec<&HeatedPlane> = self.planes.iter().filter(|p| p.level <= level).collect();
        // The plan just off each side of the wall, and the floors at or below it.
        let sides =
            [side_probe_m(), -side_probe_m()].map(|d| [a[0] + out[0] * d, a[1] + out[1] * d]);
        let floors: Vec<&Vec<P>> = self
            .floors
            .iter()
            .filter(|(_, l, _)| *l <= level)
            .map(|(.., ring)| ring)
            .collect();
        // The plane that covers most of the wall at `t`, and its height above the wall's base. One
        // that starts farther behind the wall than a step is the wall's own roof.
        let cover = |t: f64| -> Option<(&HeatedPlane, f64)> {
            let both = sides.iter().all(|p| {
                let p = [p[0] + u[0] * t, p[1] + u[1] * t];
                floors.iter().any(|ring| inside(p, ring))
            });
            let from = at(t);
            planes
                .iter()
                .filter(|_| both)
                .filter_map(|p| {
                    let (near, far) = p.crossed(from, out)?;
                    let d = near.max(0.0);
                    let z = p.height([from[0] + out[0] * d, from[1] + out[1] * d]) - base;
                    (near.abs() <= roof_step() + 1e-6 && far > roof_step()).then_some((*p, z))
                })
                .max_by(|x, y| x.1.total_cmp(&y.1))
        };
        let mut found = AgainstRoof::default();
        let mut breaks: Vec<f64> = planes
            .iter()
            .flat_map(|p| p.ring.iter().map(|q| dot(sub(*q, a), u)))
            .chain(
                floors
                    .iter()
                    .flat_map(|ring| sides.iter().flat_map(|p| crossings(ring, *p, u))),
            )
            .chain(gone.iter().flat_map(|(s, e, _)| [*s, *e]))
            .chain([0.0, length])
            .collect();
        let held: Vec<(&Opening, f64, f64)> = self
            .openings
            .iter()
            .filter(|o| holds(o))
            .map(|o| {
                let ts = || o.pts.iter().map(|p| dot(sub(*p, a), u));
                if o.pts.is_empty() {
                    (o, 0.0, length) // nowhere on the plan: anywhere along the wall
                } else {
                    (
                        o,
                        ts().fold(f64::MAX, f64::min),
                        ts().fold(f64::MIN, f64::max),
                    )
                }
            })
            .collect();
        breaks.extend(held.iter().flat_map(|(_, s, e)| [*s, *e]));
        breaks.retain(|t| (0.0..=length).contains(t));
        breaks.sort_by(f64::total_cmp);
        let mut behind = vec![0.0; held.len()];
        for span in breaks.windows(2) {
            let dt = (span[1] - span[0]) / f64::from(STRIPS);
            for i in 0..STRIPS {
                let t = span[0] + (f64::from(i) + 0.5) * dt;
                let (Some((plane, z)), Some((top, foot))) = (cover(t), own(t)) else {
                    continue;
                };
                let taken = gone.iter().filter(|(s, e, _)| *s <= t && t <= *e);
                let foot = taken.fold(foot.max(0.0), |foot, (.., h)| foot.max(*h));
                let top = top.min(z);
                if top <= foot {
                    continue;
                }
                found.area += (top - foot) * dt;
                if !found.roofs.contains(&plane.name) {
                    found.roofs.push(plane.name.clone());
                }
                for ((o, s, e), area) in held.iter().zip(&mut behind) {
                    if let Some((sill, height)) = o.size.filter(|_| *s < t && t < *e) {
                        let sill = sill.map_or(0.0, |s| s - base);
                        let head = height.map_or(f64::INFINITY, |h| sill + h);
                        *area += (top.min(head) - foot.max(sill)).max(0.0) * dt;
                    }
                }
            }
        }
        if found.area < LEAST_WALL_M2 {
            return None;
        }
        for ((o, at, _), area) in held.iter().zip(behind) {
            found.area -= area;
            // A vent is behind the space where the space covers the whole height of the wall.
            let full = |t: f64| {
                cover(t)
                    .zip(own(t))
                    .is_some_and(|((_, z), (top, _))| z >= top - on_line_m())
            };
            if area >= LEAST_WALL_M2 || (o.is_vent() && (0.0..=length).contains(at) && full(*at)) {
                found.openings.push(o.name.clone());
            }
        }
        Some(found)
    }
}

/// A slope's low point and the way it rises on the plan, as the editor draws it
/// (`slopedPolygonPlaneBasis` in slopePitchAxis.ts): up from its first edge, or against its
/// stated orientation where it is drawn by that.
pub(crate) fn slope_axis(ring: &[P], row: &Row, offset: f64) -> Option<(P, P)> {
    let by_orientation =
        extra(row, "_slope_pitch_axis").and_then(Value::as_str) == Some("orientation");
    if by_orientation {
        let bearing = (number(row, "orientation360")? + offset).to_radians();
        let down = [bearing.sin(), bearing.cos()];
        let low = ring
            .iter()
            .max_by(|p, q| dot(**p, down).total_cmp(&dot(**q, down)))?;
        return Some((*low, [-down[0], -down[1]]));
    }
    let edge = sub(ring[1], ring[0]);
    let l = len(edge);
    if l < 1e-9 {
        return None;
    }
    let n = [-edge[1] / l, edge[0] / l];
    let reach: f64 = ring.iter().map(|p| dot(sub(*p, ring[0]), n)).sum();
    let up = if reach < 0.0 { [-n[0], -n[1]] } else { n };
    Some((ring[0], up))
}

fn quoted(names: &[String]) -> String {
    names
        .iter()
        .map(|n| format!("'{n}'"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// The run notices for the openings behind the heated space against a wall. The area taken out has
/// none: nothing changes what the assessor does.
pub(crate) fn roof_notices(wall: &str, against: &AgainstRoof) -> Vec<String> {
    let roofs = quoted(&against.roofs);
    against
        .openings
        .iter()
        .map(|opening| format!("'{opening}' in wall '{wall}' is behind the heated space under {roofs}, but Vulcan enters it as an opening to outside. Move '{opening}' to an outside wall."))
        .collect()
}

/// The notice for a wall the pass took out whole: the assessor drew it, and it is not sent. A
/// wall that keeps its outside length has no notice: the length taken out loses no heat, and
/// nothing changes what the assessor does.
pub(crate) fn notice(wall: &SharedWall) -> Option<String> {
    let [a, b] = &wall.floors;
    (wall.change == Change::Removed).then(|| format!(
        "Wall '{}' lies on the line where floors '{a}' and '{b}' meet, inside the dwelling, so it is not sent: that line loses no heat.",
        wall.name
    ))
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
            || key == crate::fabric_preset::preset_id_key()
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
            notice.push(format!("{who} a typed exposed perimeter, so '{floor}' keeps its exposed perimeter of {} m. Make sure the exposed perimeter of '{floor}' includes the exposed edges of the bay floor.", p.expect("stated")));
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
        // Its outside length stays, with no notice: nothing changes what the assessor does.
        assert_eq!(notice(&outcome.walls[0]), None);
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

    /// `ring` with each side moved in by `by` (out when negative): a rectangle drawn anticlockwise.
    fn drawn_in(ring: &[P; 4], by: f64) -> [P; 4] {
        let [a, _, c, _] = *ring;
        [
            [a[0] + by, a[1] + by],
            [c[0] - by, a[1] + by],
            [c[0] - by, c[1] - by],
            [a[0] + by, c[1] - by],
        ]
    }

    /// The claim: the walls of the test above, the floors drawn to the walls' lines, to their
    /// inner faces and to their outer faces. By hand the outline is 34 m of wall, 90.1 m², each way.
    #[test]
    fn a_wall_between_two_floors_is_inside_wherever_the_floors_stop() {
        for (house, ext) in [
            (0.0, 0.0),
            (0.04, 0.04),
            (0.1, 0.1),
            (0.15, 0.15),
            (0.3, 0.3),
            (0.0, 0.3),
            (0.3, 0.0),
            (-0.15, -0.15),
            (-0.15, 0.15),
            (0.15, -0.15),
        ] {
            let mut walls = ring_walls("main", &MAIN);
            walls.extend((1..4).map(|i| wall(&format!("ext {i}"), EXT[i], EXT[(i + 1) % 4], 2.65)));
            let mut csv = rows(
                &walls,
                &[
                    ground("Main floor", &drawn_in(&MAIN, house)),
                    ground("Ext floor", &drawn_in(&EXT, ext)),
                ],
                &[],
            );
            take_out_shared_walls(&mut csv, false);
            let area = sent_wall_area(&csv);
            assert!((area - 90.1).abs() < 1e-6, "{house} {ext}: {area}");
        }
    }

    /// The bearings (degrees) that both tables of walls between floors are drawn at.
    const BEARINGS: [f64; 8] = [0.0, 12.0, 17.0, 37.0, 45.0, 90.0, 200.0, 203.0];

    /// A drawn wall (two points) or floor as the converter reads its row.
    fn drawn(name: &str, ty: &str, plan: &[P], storey: i64, height: f64) -> Row {
        let points = plan.iter().map(|p| format!("{},{},{storey}", p[0], p[1]));
        let width = len(sub(plan[1], plan[0]));
        let pitch = match (plan.len(), ty) {
            (2, _) => 90.0,
            (_, "BuildingElementOpaque") => 180.0,
            _ => 0.0,
        };
        serde_json::from_value(serde_json::json!({
            "Name": name, "Zone": "Z", "Type": ty, "pitch": pitch, "height": height,
            "coords": points.collect::<Vec<_>>().join("|"), "width": width, "area": width * height,
        }))
        .unwrap()
    }

    fn by_section(rows: impl IntoIterator<Item = Row>) -> Rows {
        let mut csv = Rows::new();
        for row in rows {
            let section = match text(&row, "Type") {
                "BuildingElementGround" => "Ground Elements",
                "BuildingElementOpaque" => "Exposed Elements",
                _ => "Non-Exposed Elements",
            };
            csv.entry(section.into()).or_default().push(row);
        }
        csv
    }

    /// `walls_between_floors.json`, which the editor's test reads too, at several bearings with the
    /// corners rounded to the centimetre: the length, and the area of a wall with a height, that is
    /// sent. The table's figures are worked by hand.
    #[test]
    fn walls_between_floors_cases() {
        let table: Value =
            serde_json::from_str(include_str!("../tests/fixtures/walls_between_floors.json"))
                .unwrap();
        let mut faults = Vec::new();
        for case in table["cases"].as_array().unwrap() {
            for bearing in BEARINGS {
                let (sin, cos) = bearing.to_radians().sin_cos();
                let row = |one: &Value, points: &Value, own_type: &str| -> Row {
                    let cm = |v: f64| (v * 100.0).round() / 100.0;
                    let points = points.as_array().unwrap().iter();
                    let plan: Vec<P> = points
                        .map(|p| (p[0].as_f64().unwrap(), p[1].as_f64().unwrap()))
                        .map(|(x, y)| [cm(x * cos - y * sin), cm(x * sin + y * cos)])
                        .collect();
                    let mut row = drawn(
                        one["name"].as_str().unwrap(),
                        one["type"].as_str().unwrap_or(own_type),
                        &plan,
                        one["storey"].as_i64().unwrap_or(0),
                        one["height"].as_f64().unwrap_or(2.65),
                    );
                    if let Some(top) = one["top"].as_array() {
                        let point = |p: &Value| serde_json::json!({"t": p[0], "h": p[1]});
                        let top: Vec<Value> = top.iter().map(point).collect();
                        let extra = serde_json::json!({"geometry_face": {"top_profile": top}});
                        row.insert("extra_json".into(), extra);
                    }
                    if let Some(pitch) = one.get("pitch") {
                        row.insert("pitch".into(), pitch.clone());
                    }
                    if one["dormer"] == true {
                        let extra = serde_json::json!({"dormer_bundle": {}});
                        row.insert("extra_json".into(), extra);
                    }
                    row
                };
                let floors = case["floors"].as_array().unwrap().iter();
                let walls = case["walls"].as_array().unwrap().iter();
                let mut csv = by_section(
                    floors
                        .map(|f| row(f, &f["ring"], "BuildingElementGround"))
                        .chain(walls.map(|w| row(w, &w["line"], "BuildingElementOpaque"))),
                );
                take_out_shared_walls(&mut csv, false);
                // A centimetre at each end of a wall up to 3 m high.
                for (what, key, slack) in [("sent", "width", 0.03), ("area", "area", 0.09)] {
                    for (name, by_hand) in case[what].as_object().into_iter().flatten() {
                        let left = csv.values().flatten().find(|r| text(r, "Name") == name);
                        let got = left.map_or(0.0, |r| number(r, key).unwrap());
                        if (got - by_hand.as_f64().unwrap()).abs() > slack {
                            faults.push(format!(
                                "{} at {bearing}: {name} {what} {got}",
                                case["name"]
                            ));
                        }
                    }
                }
            }
        }
        assert!(faults.is_empty(), "{faults:#?}");
    }

    /// Whole numbers from a seed, the same in the editor's test (`groundExposedPerimeter.test.ts`).
    struct Dice(u32);

    impl Dice {
        /// A number from 0 up to `n`, less one.
        fn roll(&mut self, n: i64) -> i64 {
            self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            i64::from(self.0 >> 16) % n
        }

        fn pick(&mut self, from: &[i64]) -> i64 {
            from[self.roll(from.len() as i64) as usize]
        }
    }

    /// The seeded plan `seed`: two or three rooms beside each other, with gaps, floors drawn past or
    /// short of the walls, corners a little off, steps, short walls, walls of several types and
    /// heights, some missing, drawn either way round. `ways` holds each bearing's cosine and sine.
    /// The editor's test makes the same plan with the same rolls: change both together.
    fn random_plan(seed: u32, ways: &[[f64; 2]]) -> Vec<Row> {
        let dice = &mut Dice(seed);
        let mut rooms = vec![[0, 0, 300 + 10 * dice.roll(60), 300 + 10 * dice.roll(60)]];
        let mut facing = vec![4];
        for k in 1..2 + dice.roll(2) {
            let from: [i64; 4] = rooms[dice.roll(k) as usize];
            let east = dice.roll(2);
            let side = if east == 1 {
                from[3] - from[1]
            } else {
                from[2] - from[0]
            };
            let any = 100 + dice.roll(500);
            let width = dice.pick(&[60, 90, side, any]);
            let (shallow, deep) = (20 + dice.roll(60), 100 + dice.roll(400));
            let depth = dice.pick(&[shallow, deep]);
            let (small, wide) = (dice.roll(10), dice.roll(50));
            let gap = dice.pick(&[0, 0, small, 30, wide]);
            let (right, left) = (dice.roll(40), -dice.roll(35));
            let start = dice.pick(&[0, right, left, side - width]);
            rooms.push(if east == 1 {
                let (x, y) = (from[2] + gap, from[1] + start);
                [x, y, x + depth, y + width]
            } else {
                let (x, y) = (from[0] + start, from[3] + gap);
                [x, y, x + width, y + depth]
            });
            facing.push(3 * east);
        }
        let way = ways[dice.roll(ways.len() as i64) as usize];
        let turned = |p: &[i64; 2]| -> P {
            let (x, y) = (p[0] as f64, p[1] as f64);
            let cm = |v: f64| (v + 0.5).floor() / 100.0;
            [cm(x * way[0] - y * way[1]), cm(x * way[1] + y * way[0])]
        };
        let (mut floors, mut walls) = (Vec::new(), Vec::new());
        for (k, [x0, y0, x1, y1]) in rooms.into_iter().enumerate() {
            let any = dice.roll(71) - 35;
            let out = dice.pick(&[0, 15, -15, 30, -30, 35, -35, any]);
            let loose = i64::from(dice.roll(3) == 0);
            let mut ring = vec![
                [x0 - out, y0 - out],
                [x1 + out, y0 - out],
                [x1 + out, y1 + out],
                [x0 - out, y1 + out],
            ];
            for p in &mut ring {
                *p = [
                    p[0] + loose * (dice.roll(11) - 5),
                    p[1] + loose * (dice.roll(11) - 5),
                ];
            }
            let (at, step) = (x0 + dice.roll(x1 - x0), dice.roll(60));
            if dice.roll(4) == 0 {
                let y = ring[0][1];
                ring[1][1] = y + step;
                ring.splice(1..1, [[at, y], [at, y + step]]);
            }
            if dice.roll(4) == 0 {
                ring.reverse();
            }
            let plan: Vec<P> = ring.iter().map(turned).collect();
            floors.push(drawn(
                &format!("F{k}"),
                "BuildingElementGround",
                &plan,
                0,
                0.0,
            ));
            let height = dice.pick(&[230, 240, 270, 300]);
            let corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
            for i in 0..4 {
                let mut line = [corners[i], corners[(i + 1) % 4]];
                for p in &mut line {
                    *p = [
                        p[0] + loose * (dice.roll(11) - 5),
                        p[1] + loose * (dice.roll(11) - 5),
                    ];
                }
                let missing = dice.roll(8) == 0;
                let shared = dice.roll(2) == 0 && facing[k] == i as i64;
                let kind = [
                    "BuildingElementOpaque",
                    "BuildingElementOpaque",
                    "BuildingElementOpaque",
                    "BuildingElementOpaque",
                    "BuildingElementOpaque",
                    "BuildingElementAdjacentUnconditionedSpace_Simple",
                    "BuildingElementPartyWall",
                    "BuildingElementAdjacentConditionedSpace",
                ][dice.roll(8) as usize];
                let height = if dice.roll(6) == 0 { 300 } else { height };
                if dice.roll(4) == 0 {
                    line.reverse();
                }
                if missing || shared {
                    continue;
                }
                let plan = line.each_ref().map(turned);
                walls.push(drawn(
                    &format!("W{k}{i}"),
                    kind,
                    &plan,
                    0,
                    height as f64 / 100.0,
                ));
            }
        }
        // The sections' order, so that both sides read the walls in one order.
        walls.sort_by_key(|w| text(w, "Type") != "BuildingElementOpaque");
        floors.extend(walls);
        floors
    }

    /// What this rule gives on random plans, for the editor's copy of it to be held to
    /// (`groundExposedPerimeter.test.ts`): `walls_between_floors_random.json` holds the bearings, and
    /// for each seed from 0 the stretches between two floors ([left floor, right floor, ends in mm,
    /// height in mm, or null]) and the walls sent otherwise than drawn ([name, new ends in mm, or
    /// nothing]).
    #[test]
    fn random_plans_for_the_editors_copy_are_up_to_date() {
        const PLANS: u32 = 1500;
        let ways: Vec<[f64; 2]> = BEARINGS
            .iter()
            .map(|b| {
                let (sin, cos) = b.to_radians().sin_cos();
                [cos, sin].map(|v| (v * 1e9).round() / 1e9)
            })
            .collect();
        let mm = |v: f64| (v * 1000.0).round() as i64;
        let mut lines = Vec::new();
        for seed in 0..PLANS {
            let rows = random_plan(seed, &ways);
            let mut csv = by_section(rows.iter().cloned());
            let inside: Vec<Value> = shared_lines(&csv, false)
                .into_iter()
                .map(|(_, a, b, [left, right], cap)| {
                    let ends = [a[0], a[1], b[0], b[1]].map(mm);
                    serde_json::json!([left, right, ends, cap.map(mm)])
                })
                .collect();
            take_out_shared_walls(&mut csv, false);
            let mut changed = Vec::new();
            for row in rows.iter().filter(|r| plan(r).unwrap().0.len() == 2) {
                let name = text(row, "Name");
                let sent = csv.values().flatten().find(|r| text(r, "Name") == name);
                match sent {
                    None => changed.push(serde_json::json!([name])),
                    Some(sent) if text(sent, "coords") != text(row, "coords") => {
                        let (ends, ..) = plan(sent).unwrap();
                        let ends = [ends[0][0], ends[0][1], ends[1][0], ends[1][1]].map(mm);
                        changed.push(serde_json::json!([name, ends]));
                    }
                    Some(_) => {}
                }
            }
            lines.push(serde_json::json!([inside, changed]).to_string());
        }
        // The plans reach the rule: most have a wall between two floors.
        let empty = lines.iter().filter(|l| *l == "[[],[]]").count();
        assert!(empty < lines.len() / 2, "{empty} plans with nothing inside");
        let written = format!(
            "{{\n\"about\": \"Written by shared_walls.rs random_plans_for_the_editors_copy_are_up_to_date, which says what each entry is.\",\n\"ways\": {},\n\"plans\": [\n{}\n]\n}}\n",
            serde_json::json!(ways),
            lines.join(",\n")
        );
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/walls_between_floors_random.json"
        );
        if std::env::var("WALLS_BETWEEN_FLOORS_WRITE").as_deref() == Ok("1") {
            std::fs::write(path, &written).unwrap();
        }
        assert!(
            std::fs::read_to_string(path).unwrap_or_default() == written,
            "WALLS_BETWEEN_FLOORS_WRITE=1 writes the table"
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

    /// A wall top Vulcan steps 1 µm of its length (`VERTICAL_STEP_T`) from 2.4 m to 2.65 m at its
    /// middle, where a room in the roof is over its northern half: every reader takes the step.
    /// By hand 3 x 2.4 + 3 x 2.65 = 15.15 m²; the shared southern half, 3 x 2.4 = 7.2 m², leaves,
    /// and the rest keeps its step at its start.
    #[test]
    fn a_stepped_wall_top_keeps_its_step() {
        let stepped = r#"{""geometry_face"":{""kind"":""profiled-line-face"",""top_profile"":[{""t"":0,""h"":2.4},{""t"":0.5,""h"":2.4},{""t"":0.500001,""h"":2.65},{""t"":1,""h"":2.65}],""bottom_profile"":[{""t"":0,""h"":0},{""t"":1,""h"":0}],""set_by"":""floor-zone""}}"#;
        let ext: [P; 4] = [[8.0, 0.0], [11.0, 0.0], [11.0, 3.0], [8.0, 3.0]];
        let mut walls: Vec<String> = [0, 2, 3]
            .iter()
            .map(|&i| wall(&format!("house {i}"), MAIN[i], MAIN[(i + 1) % 4], 2.4))
            .collect();
        walls.push(format!(
            "Gable,Z,BuildingElementOpaque,15.15,90,6,2.4,0,0,FALSE,FALSE,,\"8,0,0|8,6,0\",\"{stepped}\""
        ));
        walls.extend((0..3).map(|i| wall(&format!("ext {i}"), ext[i], ext[i + 1], 2.4)));
        let mut csv = rows(
            &walls,
            &[ground("House floor", &MAIN), ground("Ext floor", &ext)],
            &[],
        );
        take_out_shared_walls(&mut csv, true);
        let row = gable(&csv);
        assert!(
            (number(row, "area").unwrap() - 7.95).abs() < 1e-4,
            "{row:?}"
        );
        let top: Vec<(f64, f64)> = extra(row, "geometry_face").unwrap()["top_profile"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| (p["t"].as_f64().unwrap(), p["h"].as_f64().unwrap()))
            .collect();
        assert_eq!((top[0].1, top[top.len() - 1].1), (2.4, 2.65), "{top:?}");
        assert!(
            top[1].0 > 0.0 && top[1].0 < 1e-5 && top[1].1 == 2.65,
            "{top:?}"
        );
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

    const EXTENSION_ROOM: &str =
        include_str!("../tests/fixtures/rooms_per_part/extension_room.csv");
    const STEP_OF_500_MM: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_step_500_mm.csv");
    const FLAT_CEILING: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_flat_ceiling.csv");

    fn parse(text: &str) -> Rows {
        crate::parser::CSVParser::new().parse_csv(text).unwrap()
    }

    /// The model with `rows` added to a section, as the file writes them.
    fn with_rows(text: &str, section: &str, rows: &[&str]) -> String {
        let (before, after) = text.split_once(&format!("\n{section},")).unwrap();
        let mut lines = after.splitn(3, '\n');
        let (rest, header) = (lines.next().unwrap(), lines.next().unwrap());
        format!(
            "{before}\n{section},{rest}\n{header}\n{}\n{}",
            rows.join("\n"),
            lines.next().unwrap()
        )
    }

    fn area(csv: &Rows, name: &str) -> f64 {
        let row = csv["Exposed Elements"]
            .iter()
            .find(|r| text(r, "Name") == name);
        number(row.unwrap_or_else(|| panic!("no {name}")), "area").unwrap()
    }

    fn close(got: f64, by_hand: f64) {
        assert!((got - by_hand).abs() < 0.01, "{got}, by hand {by_hand}");
    }

    fn messages(outcome: &Outcome) -> Vec<&str> {
        outcome
            .against_roofs
            .iter()
            .map(|w| w[2].as_str())
            .collect()
    }

    /// The house's upper storey wall `Up N` (8 x 2.8 m = 22.4 m²) over a lean-to room in the roof
    /// 4 m long, whose slope meets the wall 2.4 m above the room's floor. By hand the room covers
    /// 4 x 2.4 = 9.6 m², so 12.8 m² faces outside. No other wall changes, at any angle on the plan.
    #[test]
    fn the_house_wall_over_a_lean_to_room_loses_the_area_the_room_covers() {
        for degrees in [0.0_f64, 33.0, 229.0] {
            let mut csv = parse(EXTENSION_ROOM);
            let (sin, cos) = degrees.to_radians().sin_cos();
            for row in csv
                .values_mut()
                .flatten()
                .filter(|r| r.contains_key("coords"))
            {
                let turned: Vec<String> = crate::builder::coords_of(row)
                    .iter()
                    .map(|p| {
                        format!(
                            "{},{},{}",
                            p.x * cos - p.y * sin,
                            p.x * sin + p.y * cos,
                            p.z
                        )
                    })
                    .collect();
                row.insert("coords".into(), Value::from(turned.join("|")));
            }
            let drawn = csv.clone();
            take_out_shared_walls(&mut csv, false);
            close(area(&csv, "Up N"), 12.8);
            for (was, is) in drawn["Exposed Elements"]
                .iter()
                .zip(&csv["Exposed Elements"])
            {
                assert!(text(was, "Name") == "Up N" || was == is, "{is:?}");
            }
            // An existing building's outline takes the area (`hemie.rs`), not the rows.
            let mut existing = drawn.clone();
            take_out_shared_walls(&mut existing, true);
            assert_eq!(existing, drawn);
        }
    }

    /// The same room against a house wall with a 0.5 m step at x 2. By hand: `Up N` (y 6) is
    /// covered for 2 m to 2.4 m: 4.8 of 16.8 m². `Up N 2` (y 5.5, its base at 3.05 m) for 2 m to
    /// 3.4 + 3.5 x 0.6 - 3.05 = 2.45 m: 4.9 of 5.6 m². The step `Up W 2`, 0.5 m long under the
    /// slope's side, to 2.55 m at its middle: 1.275 of 1.4 m².
    ///
    /// Beside a step in another house, the room's slope (28.8°, 0.6 m high at its eaves) meets
    /// `Up N6`, 1.4 m long, 3.35 m from its eaves: by hand 1.4 x (0.6 + 3.35 x 0.55) = 3.42 of its
    /// 3.93 m², so 0.51 m² is left.
    #[test]
    fn each_piece_of_a_stepped_house_wall_loses_its_own_area() {
        let mut csv = parse(STEP_OF_500_MM);
        take_out_shared_walls(&mut csv, false);
        for (name, left) in [
            ("Up N", 12.0),
            ("Up N 2", 0.7),
            ("Up W 2", 0.125),
            ("Up W", 15.4),
        ] {
            close(area(&csv, name), left);
        }
        let mut csv = parse(include_str!(
            "../tests/fixtures/rooms_per_part/lean_to_two_steps_at_229_degrees.csv"
        ));
        take_out_shared_walls(&mut csv, false);
        close(area(&csv, "Up N6"), 0.51);
    }

    /// A lean-to room with a flat ceiling at 2.4 m between its slope and the house: by hand the
    /// ceiling covers 4 x 2.4 = 9.6 m², and the small loft over it is not heated.
    #[test]
    fn a_rooms_flat_ceiling_covers_the_wall_to_its_own_height() {
        let mut csv = parse(FLAT_CEILING);
        take_out_shared_walls(&mut csv, false);
        close(area(&csv, "Up N"), 12.8);
    }

    /// Beside the lean-to room (9.6 m²), a room with a ridge square to the wall: slopes of 45° from
    /// 0.6 m at x 4 and x 8 to 2.6 m at x 6, 4 x (0.6 + 2.6) / 2 = 6.4 m². By hand 22.4 - 9.6 - 6.4
    /// = 6.4 m² is left.
    #[test]
    fn two_rooms_on_one_wall_each_take_their_own_profile() {
        let slope = |name: &str, ring: &str| {
            format!("{name},Z,BuildingElementOpaque,8.5,45,3,2.83,90,3.4,FALSE,FALSE,,\"{ring}\",")
        };
        let csv = with_rows(
            EXTENSION_ROOM,
            "Exposed Elements",
            &[
                &slope("East", "8,6,1|8,9,1|6,9,1|6,6,1"),
                &slope("West", "4,9,1|4,6,1|6,6,1|6,9,1"),
            ],
        );
        let floor = "Ext floor 2,Z,BuildingElementGround,12,,,,14,Slab_no_edge_insulation,,,,,\"4,6,0|8,6,0|8,9,0|4,9,0\",";
        let csv = with_rows(&csv, "Ground Elements", &[floor]);
        let mut csv = parse(&csv);
        take_out_shared_walls(&mut csv, false);
        close(area(&csv, "Up N"), 6.4);
    }

    /// `Up N` with one window, `height` m high with its sill at `sill` m, from x 1 to x 2: the
    /// wall's area as drawn is net of it.
    fn with_window(sill: f64, height: f64) -> Rows {
        let window = format!("High,Z,BuildingElementTransparent,{height},90,1,{height},0,{sill},Up N,0.25,1,{},0.5,\"2,6,1|1,6,1\",", sill + height / 2.0);
        let csv = with_rows(EXTENSION_ROOM, "Window Elements", &[&window]).replace(
            "Up N,Z,BuildingElementOpaque,22.4",
            &format!("Up N,Z,BuildingElementOpaque,{}", 22.4 - height),
        );
        parse(&csv)
    }

    /// The room covers the wall to 5.2 of its 5.6 m. A window above that, 0.3 m high from 5.25 m,
    /// stays: by hand 22.4 - 0.3 - 9.6 = 12.5 m² of wall. A 1 m² window wholly behind the room, and
    /// one behind it for 0.5 of its 0.8 m, stay as outside openings and are named: the wall keeps
    /// 12.8 m², and 12.8 - 0.3 = 12.5 m².
    #[test]
    fn an_opening_behind_the_room_is_named_and_one_above_it_is_not() {
        for (sill, height, left, named) in [
            (5.25, 0.3, 12.5, false),
            (3.8, 1.0, 12.8, true),
            (4.7, 0.8, 12.5, true),
        ] {
            let mut csv = with_window(sill, height);
            let outcome = take_out_shared_walls(&mut csv, false);
            close(area(&csv, "Up N"), left);
            let said = "'High' in wall 'Up N' is behind the heated space under 'Roof 2', but Vulcan enters it as an opening to outside. Move 'High' to an outside wall.";
            assert_eq!(messages(&outcome), vec![said; usize::from(named)]);
            assert_eq!(csv["Window Elements"].len(), 2);
        }
        // The fix the message names: the window moved along the wall, past the room, is not named.
        let mut csv = with_window(3.8, 1.0);
        for row in csv.get_mut("Window Elements").unwrap() {
            if text(row, "Name") == "High" {
                row.insert("coords".into(), Value::from("7,6,1|6,6,1"));
            }
        }
        assert!(messages(&take_out_shared_walls(&mut csv, false)).is_empty());
    }

    /// `Up N` drawn as two 4 m walls, with the room against all of `Up N2`: the wall keeps 0.01 m²,
    /// the least a wall can have, with or without a window. With the roof 0.6 m higher the room
    /// covers all of `Up N2` and its 0.25 m² window; with the roof as drawn a 4 x 0.4 m window fills
    /// what the room leaves.
    #[test]
    fn a_wall_wholly_behind_the_room_keeps_the_least_wall() {
        for (base, drawn, window, named) in [
            ("4", 11.2, None, 0),
            (
                "4",
                10.95,
                Some("0.25,90,0.5,0.5,0,4,Up N2,0.25,0.5,4.25,0.1,\"2,6,1|1.5,6,1\""),
                1,
            ),
            (
                "3.4",
                9.6,
                Some("1.6,90,4,0.4,0,5.2,Up N2,0.25,0.4,5.4,0.1,\"4,6,1|0,6,1\""),
                0,
            ),
        ] {
            let walls = |line: &str| -> String {
                if !line.starts_with("Up N,") {
                    return format!("{line}\n");
                }
                let east = line
                    .replace("Up N,", "Up N1,")
                    .replace("22.4,90,8", "11.2,90,4");
                let west = line
                    .replace("Up N,", "Up N2,")
                    .replace("22.4,90,8", &format!("{drawn},90,4"));
                format!(
                    "{}\n{}\n",
                    east.replace("|0.000,6.000", "|4.000,6.000"),
                    west.replace("\"8.000,6.000", "\"4.000,6.000")
                )
            };
            let csv: String = EXTENSION_ROOM
                .replace("4,3.5,0,3.4,FALSE", &format!("4,3.5,0,{base},FALSE"))
                .lines()
                .map(walls)
                .collect();
            let windows: Vec<String> = window
                .iter()
                .map(|w| format!("High,Z,BuildingElementTransparent,{w},"))
                .collect();
            let rows: Vec<&str> = windows.iter().map(String::as_str).collect();
            let mut csv = parse(&with_rows(&csv, "Window Elements", &rows));
            let outcome = take_out_shared_walls(&mut csv, false);
            assert!((area(&csv, "Up N2") - 0.01).abs() < 1e-6, "{csv:#?}");
            close(area(&csv, "Up N1"), 11.2);
            assert_eq!(messages(&outcome).len(), named, "{outcome:#?}");
        }
    }

    /// The wall counts only where the plan has a floor on both sides of it, under the slope on the
    /// outer side. By hand, from the 22.4 m² of `Up N`.
    #[test]
    fn a_wall_is_inside_only_between_two_floors_of_the_plan() {
        let own_slope = |ring: &str, base: &str| -> String {
            EXTENSION_ROOM
                .lines()
                .filter(|l| !l.starts_with("Roof 2"))
                .map(|l| {
                    let l = l.replace(
                        "8.000,6.000,2.000|0.000,6.000,2.000|0.000,3.000,2.000|8.000,3.000,2.000",
                        ring,
                    );
                    format!(
                        "{}\n",
                        l.replace("8,3.92,0,2.8,TRUE", &format!("8,3.92,0,{base},FALSE"))
                    )
                })
                .collect()
        };
        let hand_drawn = |text: &str| -> String {
            text.lines()
                .map(|l| {
                    let l = match l.strip_prefix("Roof 2") {
                        Some(_) => l.replace("hemie_bundle", "drawn"),
                        None => l.to_string(),
                    };
                    format!("{l}\n")
                })
                .collect()
        };
        let reversed = |text: &str, line: &str, turned: &str| -> String {
            assert!(text.contains(line), "{line}");
            text.replace(line, turned)
        };
        let north = (
            "8.000,6.000,1.000|0.000,6.000,1.000",
            "0.000,6.000,1.000|8.000,6.000,1.000",
        );
        let taller = EXTENSION_ROOM.replace("4,3.5,0,3.4,FALSE", "4,3.5,0,4,FALSE");
        for (what, text, wall, left) in [
            // The room's slope drawn 0.3 m past its walls: 4 x 2.4 m², not 4.6 m of it.
            (
                "eaves",
                EXTENSION_ROOM
                    .replace(
                        "4.000,9.000,1.000|0.000,9.000,1.000|0.000,6.000,1.000|4.000,6.000,1.000",
                        "4.3,9.3,1|-0.3,9.3,1|-0.3,6,1|4.3,6,1",
                    )
                    .replace("4,3.5,0,3.4,FALSE", "4.6,3.85,0,3.22,FALSE"),
                "Up N",
                12.8,
            ),
            // The house's own heated slope, drawn on its walls' storey, past `Up N` over the
            // extension: an eaves 0.7 m deep, 2 m of it and of a verandah, and all of it.
            (
                "deep eaves",
                own_slope("8,6.7,1|0,6.7,1|0,3,1|8,3,1", "5.6"),
                "Up N",
                22.4,
            ),
            (
                "verandah",
                own_slope("8,8,1|0,8,1|0,4.5,1|8,4.5,1", "4"),
                "Up N",
                22.4,
            ),
            (
                "catslide",
                own_slope("4,9,1|0,9,1|0,3,1|4,3,1", "3.4"),
                "Up N",
                22.4,
            ),
            // The same slope up to `Up N` only, on a storey with a wall missing.
            (
                "open ring",
                own_slope("8,6,1|0,6,1|0,3,1|8,3,1", "5.45")
                    .lines()
                    .filter(|l| !l.starts_with("Up W,"))
                    .map(|l| format!("{l}\n"))
                    .collect(),
                "Up N",
                22.4,
            ),
            // A porch roof with no floor under it.
            (
                "canopy",
                with_rows(
                    EXTENSION_ROOM,
                    "Exposed Elements",
                    &["Canopy,Z,BuildingElementOpaque,2.13,20,2,1.06,180,2.2,FALSE,FALSE,,\"3,-1,0|5,-1,0|5,0,0|3,0,0\","],
                ),
                "Main S",
                20.4,
            ),
            // Walls drawn the other way round: the house's, under a low and a high roof, and the
            // outside walls of a room drawn by hand.
            ("house", reversed(EXTENSION_ROOM, north.0, north.1), "Up N", 12.8),
            ("full height", reversed(&taller, north.0, north.1), "Up N", 11.2),
            (
                "knee wall",
                reversed(
                    &hand_drawn(EXTENSION_ROOM),
                    "\"4.000,9.000,1.000|0.000,9.000,1.000\"",
                    "\"0.000,9.000,1.000|4.000,9.000,1.000\"",
                ),
                "Roof 2 Ext N knee wall",
                2.4,
            ),
            (
                "gable",
                reversed(
                    &hand_drawn(EXTENSION_ROOM),
                    "\"4.000,6.000,1.000|4.000,9.000,1.000\"",
                    "\"4.000,9.000,1.000|4.000,6.000,1.000\"",
                ),
                "Roof 2 Ext E gable",
                4.5,
            ),
        ] {
            let mut csv = parse(&text);
            take_out_shared_walls(&mut csv, false);
            let got = area(&csv, wall);
            assert!((got - left).abs() < 0.01, "{what}: {got}, by hand {left}");
        }
    }

    /// A vaulted ceiling against the house, from the top of the extension's walls (2.8 m) with no
    /// knee wall: by hand it meets the wall 3 x 0.6 = 1.8 m up, 4 x 1.8 = 7.2 m², 15.2 m² left.
    #[test]
    fn a_vaulted_ceiling_covers_the_wall_as_a_room_does() {
        let text: String = EXTENSION_ROOM
            .lines()
            .filter(|l| !l.starts_with("Roof 2 Ext"))
            .map(|l| format!("{l}\n"))
            .collect();
        let mut csv = parse(&text.replace("4,3.5,0,3.4,FALSE", "4,3.5,0,2.8,FALSE"));
        take_out_shared_walls(&mut csv, false);
        close(area(&csv, "Up N"), 15.2);
    }

    /// With the roof 0.6 m higher, the room covers the whole height of the wall for 4 m: an air
    /// vent there is named, and one past the room is not.
    #[test]
    fn an_air_vent_behind_the_room_is_named() {
        let higher = EXTENSION_ROOM.replace("4,3.5,0,3.4,FALSE", "4,3.5,0,4,FALSE");
        for (x, named) in [(2.0, true), (6.0, false)] {
            let mut csv = parse(&higher);
            let mut vent = Row::new();
            for (key, cell) in [
                ("Name", "Vent 1".to_string()),
                ("Type", "Vents".to_string()),
                ("parent_element", "Up N".to_string()),
                ("coords", format!("{x},6,1")),
            ] {
                vent.insert(key.into(), Value::from(cell));
            }
            csv.insert("Ventilation Systems".into(), vec![vent]);
            let outcome = take_out_shared_walls(&mut csv, false);
            close(area(&csv, "Up N"), 11.2);
            let said = messages(&outcome);
            assert_eq!(
                said.iter()
                    .any(|m| m.starts_with("'Vent 1' in wall 'Up N' is behind")),
                named,
                "{said:#?}"
            );
        }
    }

    /// No heated space under a lower roof: a lean-to with a loft, the same house with no lean-to,
    /// and the house's own heated slopes, which overhang its walls by 0.25 m.
    #[test]
    fn a_wall_with_no_heated_space_against_it_is_as_drawn() {
        let with = |from: &str, to: &str| {
            assert!(EXTENSION_ROOM.contains(from), "{from}");
            EXTENSION_ROOM.replace(from, to)
        };
        let loft = with("4,3.5,0,3.4,FALSE", "4,3.5,0,3.4,TRUE");
        let none: String = EXTENSION_ROOM
            .lines()
            .filter(|l| !l.starts_with("Roof 2"))
            .map(|l| format!("{l}\n"))
            .collect();
        let own = none
            .replace("8,3.92,0,2.8,TRUE", "8,3.92,0,5.6,FALSE")
            .replace(
                "8.000,6.000,2.000|0.000,6.000,2.000|",
                "8.000,6.250,1.000|0.000,6.250,1.000|",
            );
        for text in [&loft, &none, &own] {
            let mut csv = parse(text);
            let drawn = csv.clone();
            assert!(take_out_shared_walls(&mut csv, false)
                .against_roofs
                .is_empty());
            assert_eq!(csv, drawn);
        }
    }
}

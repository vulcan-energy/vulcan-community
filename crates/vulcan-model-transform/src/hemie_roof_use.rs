// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! A heated slope's Use (`roof_use`), which Detach keeps from its roof part.
//!
//! A vaulted ceiling and a room in the roof with no knee walls have the same shape, so no reading of the drawing tells
//! them apart: Detach saves the choice on each heated slope it leaves, and nothing else. What is under the slope is read
//! from the plan, so an edit to a wall needs no upkeep. A slope with no Use (one drawn by hand, or detached by an older
//! editor) is read by `roof_rooms`' shape rules only.

use super::*;

/// The column, or `extra_json` key, that holds it.
pub(crate) const ROOF_USE: &str = "roof_use";
const ROOM: &str = "room";
const VAULTED: &str = "vaulted";
/// A plan is saved to the centimetre (m).
const ROUNDING: f64 = 0.01;
/// Points along a wall at which its top is compared with the slopes.
const SAMPLES: usize = 16;

/// The Use a heated slope states; none on a roof part's (its anchor holds the part's), a loft's or a flat one.
pub(super) fn roof_use<'e>(slope: &'e El) -> Option<&'e str> {
    (heated_slope(slope) && slope.get("hemie_bundle").is_none())
        .then(|| slope.text(ROOF_USE))
        .flatten()
        .filter(|u| [ROOM, VAULTED].contains(u))
}

/// Slopes of one Use over one outline of the storey below, as a roof part covers one, and the walls under them. Where
/// the outline goes up beside them, or is not closed, slopes that meet along a line, or that rest on one wall, are one roof.
struct Group<'e, 'a> {
    vaulted: bool,
    slopes: Vec<&'e El<'a>>,
    walls: Vec<&'e El<'a>>,
    /// The walls above a lower slope of the same roof: the roof's, as a roof part's (`bundles::is_roof_step_wall`).
    steps: Vec<&'e El<'a>>,
    /// The storey below and its outline, where the slopes are over one (`RoofUses::read`).
    outline: Option<(i64, usize)>,
}

/// The slopes of a model that state a Use, in groups.
pub(crate) struct RoofUses<'e, 'a>(Vec<Group<'e, 'a>>);

fn among(list: &[&El], e: &El) -> bool {
    list.iter().any(|x| std::ptr::eq(*x, e))
}

/// The nearer to 0 of two heights.
fn least(a: f64, b: f64) -> f64 {
    if a.abs() < b.abs() {
        a
    } else {
        b
    }
}

/// Whether `slope` is over plan point `q`, to the rounding both are saved with.
fn is_over(slope: &El, q: P) -> bool {
    inside(q, &slope.pts) || boundary_dist(q, &slope.pts) <= ROUNDING
}

/// Whether the foot of a wall follows a slope: it stands on a roof, not on a floor.
fn foot_rises(w: &El) -> bool {
    let foot = (w.get("geometry_face")).and_then(|f| f.get("bottom_profile")?.as_array());
    let heights = foot.into_iter().flatten();
    let highest = heights
        .filter_map(|q| q.get("h")?.as_f64())
        .fold(0.0, f64::max);
    highest > GEOMETRY.outline_tol_m
}

/// Whether two slopes meet along a line: two rooms beside a house can meet at its corner, at one point.
fn share_an_edge(s: &El, o: &El) -> bool {
    let on =
        |a: &El, b: &El| -> Vec<P> { (a.pts.iter().copied()).filter(|q| is_over(b, *q)).collect() };
    let met = [on(s, o), on(o, s)].concat();
    met.iter()
        .any(|p| dist(*p, met[0]) > GEOMETRY.outline_tol_m)
}

/// How far `slope` is over the top of wall `w` (m; under 0: below it) at each point along the wall that it is over; none
/// where it is over less than two of them.
fn gaps(w: &El, slope: &El, height: impl Fn(&El, P) -> Option<f64>) -> Vec<f64> {
    let Some(top) = head(w) else {
        return Vec::new();
    };
    let along = |q: P| dist(q, w.pts[0]);
    let length = dist(w.pts[0], w.pts[1]);
    let out: Vec<f64> = (0..SAMPLES)
        .filter_map(|k| {
            let at = length * (k as f64 + 0.5) / SAMPLES as f64;
            let ((p, z0), (q, z1)) = top
                .windows(2)
                .map(|x| (x[0], x[1]))
                .find(|(a, b)| along(a.0) <= at && at <= along(b.0) && along(a.0) < along(b.0))?;
            let t = (at - along(p)) / (along(q) - along(p));
            let here = add(p, scale(sub(q, p), t));
            is_over(slope, here)
                .then(|| height(slope, here))
                .flatten()
                .map(|z| z - (z0 + (z1 - z0) * t))
        })
        .collect();
    if out.len() < 2 {
        Vec::new()
    } else {
        out
    }
}

/// The height of `slope` over plan point `q` as the editor draws it (`slope_axis`): a slope cut to a point at its foot
/// has no eaves edge to read its rise from. `slope_height_at` reads the rise from the first edge and is right for every other
/// slope: the grouping (`RoofUses::read`) uses that one, because it runs where the drawing's turn from north is not known.
fn drawn_height_at(slope: &El, q: P, offset: f64) -> Option<f64> {
    let (foot, up) = crate::shared_walls::slope_axis(&slope.pts, slope.row, offset)?;
    let rise = dot(up, sub(q, foot)) * slope.num("pitch")?.to_radians().tan();
    Some(slope.num("base_height")? + rise)
}

/// Whether the planes of two slopes are at one height along the line where the slopes meet.
fn planes_meet(s: &El, o: &El, offset: f64) -> bool {
    let level = |a: &El, b: &El| -> Vec<P> {
        let same = |q: P| {
            let gap = drawn_height_at(a, q, offset).zip(drawn_height_at(b, q, offset));
            gap.is_some_and(|(x, y)| (x - y).abs() <= GEOMETRY.outline_tol_m)
        };
        (a.pts.iter().copied())
            .filter(|q| is_over(b, *q) && same(*q))
            .collect()
    };
    let met = [level(s, o), level(o, s)].concat();
    met.iter()
        .any(|p| dist(*p, met[0]) > GEOMETRY.outline_tol_m)
}

/// The wall that `slope` is to stand on, and the height of the slope over its top (m; under 0: below it). It is a wall
/// along the slope's foot with its top level with that foot, whichever storey or roof the wall belongs to: the roof's own
/// first, then the nearest. A side wall is not one: the slope rises across its top. With no such wall, it is the roof's
/// wall that the slope runs most level with (a gable).
fn wall_under<'e, 'a>(
    slope: &El,
    own: &[&'e El<'a>],
    walls: &[&'e El<'a>],
    offset: f64,
) -> Option<(&'e El<'a>, f64)> {
    let tol = GEOMETRY.outline_tol_m;
    let base = slope.num("base_height")?;
    let height = |s: &El, q: P| drawn_height_at(s, q, offset);
    let off = |w: &'e El<'a>| {
        let all = gaps(w, slope, height);
        let gap = all.iter().copied().reduce(least)?;
        let spread = all.iter().map(|g| (g - gap).abs()).fold(0.0, f64::max);
        Some((w, gap, spread, all.len()))
    };
    let at_foot = |s: &El, q: P| height(s, q).filter(|z| (z - base).abs() <= tol);
    let foot = (walls.iter().copied().filter_map(off))
        .filter(|(w, _, spread, n)| *spread <= tol && gaps(w, slope, at_foot).len() == *n)
        .min_by(|x, y| {
            let others = |w: &El| !among(own, w);
            (others(x.0).cmp(&others(y.0))).then(x.1.abs().total_cmp(&y.1.abs()))
        });
    let level = || (own.iter().copied().filter_map(off)).min_by(|x, y| x.2.total_cmp(&y.2));
    foot.or_else(level).map(|(w, gap, ..)| (w, gap))
}

/// The rule for slopes that an edit moved: a slope stands on the top of the wall along its foot, whichever storey or roof
/// the wall belongs to; roof slopes whose planes meet stand together; and a slope that does not stand is refused, by that
/// wall. Returns each such slope, its wall and its height over the wall's top (`wall_under`). `offset`: the drawing's turn
/// from north.
fn off_the_walls<'e, 'a>(
    slopes: &[&'e El<'a>],
    own: &[&'e El<'a>],
    walls: &[&'e El<'a>],
    offset: f64,
) -> Vec<(&'e El<'a>, &'e El<'a>, f64)> {
    type Off<'e, 'a> = (&'e El<'a>, Option<(&'e El<'a>, f64)>);
    let all = slopes
        .iter()
        .map(|s| (*s, wall_under(s, own, walls, offset)));
    let (mut stand, mut off): (Vec<Off>, Vec<Off>) = all
        .partition(|(_, under)| under.is_some_and(|(_, gap)| gap.abs() <= GEOMETRY.outline_tol_m));
    let mut k = 0;
    while k < stand.len() {
        let (next, rest): (Vec<Off>, Vec<Off>) = off
            .into_iter()
            .partition(|(o, _)| planes_meet(stand[k].0, o, offset));
        off = rest;
        stand.extend(next);
        k += 1;
    }
    off.into_iter()
        .filter_map(|(s, under)| under.map(|(w, gap)| (s, w, gap)))
        .collect()
}

impl<'e, 'a> RoofUses<'e, 'a> {
    /// `walls`: the drawn walls, a roof part's with them, which are left to their part.
    pub(crate) fn read(
        walls: impl Iterator<Item = &'e El<'a>>,
        planes: impl Iterator<Item = &'e El<'a>>,
    ) -> Self {
        let planes: Vec<&El> = planes.collect();
        let slopes: Vec<(&El, bool)> = (planes.iter().copied())
            .filter_map(|p| Some((p, roof_use(p)? == VAULTED)))
            .collect();
        if slopes.is_empty() {
            return Self(Vec::new());
        }
        let walls: Vec<&El> = walls
            .filter(|w| wall_kind(w).is_some() && w.get("hemie_bundle").is_none())
            .collect();
        let tol = GEOMETRY.outline_tol_m;
        let mut groups: Vec<Group> = Vec::new();
        let keys: BTreeSet<(i64, bool)> = slopes.iter().map(|(s, v)| (s.level, *v)).collect();
        for (level, vaulted) in keys {
            let on: Vec<&El> = (slopes.iter())
                .filter(|(s, v)| s.level == level && *v == vaulted)
                .map(|(s, _)| *s)
                .collect();
            let here: Vec<&El> = walls.iter().copied().filter(|w| w.level == level).collect();
            // The house beside an extension's room keeps its level walls, whatever their height.
            let holds = |ring: &[P], other: &[P]| inside(inner_point(other), ring);
            let mut storeys = wall_outlines(&here);
            storeys.retain(|ring| !on.iter().any(|s| holds(ring, &s.pts)));
            let storeys_wall = |w: &El| {
                !w.has_sloped_top()
                    && storeys
                        .iter()
                        .any(|ring| w.pts.iter().all(|p| boundary_dist(*p, ring) <= tol))
            };
            // Each wall with the slopes over its line, and those it is under: the ones that meet its top, else the ones
            // above it, else the ones that an edit left below it.
            let over: Vec<(&El, Vec<(&El, f64)>)> = here
                .iter()
                .filter(|w| !storeys_wall(w))
                .filter_map(|w| {
                    let all: Vec<(&El, f64)> = (on.iter())
                        .filter_map(|s| {
                            // Not `drawn_height_at`, which needs the drawing's turn from north: it is not known here. The
                            // height only tells which slopes a wall is under.
                            let gaps = gaps(w, s, slope_height_at);
                            Some((*s, gaps.into_iter().reduce(least)?))
                        })
                        .collect();
                    let those = |keep: &dyn Fn(f64) -> bool| -> Vec<(&El, f64)> {
                        all.iter().copied().filter(|x| keep(x.1)).collect()
                    };
                    [
                        those(&|gap| gap.abs() <= tol),
                        those(&|gap| gap > tol),
                        those(&|_| true),
                    ]
                    .into_iter()
                    .find(|slopes| !slopes.is_empty())
                    .map(|of| (*w, of))
                })
                .collect();
            let below: Vec<&El> = (walls.iter().copied())
                .filter(|w| w.level == level - 1)
                .collect();
            let outlines = wall_outlines(&below);
            let goes_up = |ring: &[P]| storeys.iter().any(|storey| holds(ring, storey));
            let outline_of =
                |s: &El| (outlines.iter()).position(|ring| holds(ring, &s.pts) && !goes_up(ring));
            let mut left = on.clone();
            while let Some(first) = left.pop() {
                let mut members = vec![first];
                let mut k = 0;
                while k < members.len() {
                    let s = members[k];
                    let of = outline_of(s);
                    let joined = |o: &El| {
                        let other = outline_of(o);
                        if of.is_some() && other.is_some() {
                            return of == other;
                        }
                        share_an_edge(s, o)
                            || over.iter().any(|(_, of)| {
                                let has = |e: &El| of.iter().any(|(x, _)| std::ptr::eq(*x, e));
                                has(s) && has(o)
                            })
                    };
                    let (next, rest) = left.into_iter().partition(|o| joined(o));
                    left = rest;
                    members.extend::<Vec<&El>>(next);
                    k += 1;
                }
                let under: Vec<_> = over
                    .iter()
                    .filter(|(_, of)| of.iter().any(|(s, _)| among(&members, s)))
                    .collect();
                let floor = (under.iter())
                    .filter(|(w, _)| !foot_rises(w))
                    .filter_map(|(w, _)| w.num("base_height"))
                    .fold(f64::INFINITY, f64::min);
                let (steps, own): (Vec<_>, Vec<_>) = under.into_iter().partition(|(w, _)| {
                    w.num("base_height").is_some_and(|b| b > floor + tol) || foot_rises(w)
                });
                groups.push(Group {
                    vaulted,
                    outline: outline_of(first).map(|k| (level, k)),
                    slopes: members,
                    walls: own.iter().map(|(w, _)| *w).collect(),
                    steps: steps.iter().map(|(w, _)| *w).collect(),
                });
            }
        }
        Self(groups)
    }

    /// Each roof for the editor's `rooms_in_roof`, its slopes by `index`. A room's space starts at the foot of its walls and
    /// its floor is the plan that its walls and slopes close; a vaulted ceiling's starts at the foot of its slopes.
    pub(super) fn roofs(&self, index: impl Fn(&El) -> Option<usize>) -> Vec<Value> {
        let roof = |g: &Group| {
            let lowest = |of: &[&El]| {
                of.iter()
                    .filter_map(|e| e.num("base_height"))
                    .reduce(f64::min)
            };
            let slopes: Vec<usize> = g.slopes.iter().filter_map(|s| index(s)).collect();
            let level = g.slopes[0].level;
            if g.vaulted {
                return Some(
                    json!({ "use": VAULTED, "level": level, "slopes": slopes, "floor": lowest(&g.slopes)?, "plan": [] }),
                );
            }
            // Where the walls leave a side open (at the house, or a room with no knee wall there), the slopes close it: the
            // plan is under them, and between them under the flat ceiling.
            let area = |rings: &[Vec<P>]| rings.iter().map(|r| signed_area(r).abs()).sum::<f64>();
            let under: Vec<Vec<P>> = g.slopes.iter().map(|s| s.pts.clone()).collect();
            let walls: Vec<&El> = g.walls.iter().chain(&g.steps).copied().collect();
            let mut plan = wall_outlines(&walls);
            if area(&plan) < area(&under) * (1.0 - ROUNDING) {
                let sides = under.iter().flat_map(|ring| edges(ring));
                let lines = walls.iter().map(|w| (w.pts[0], w.pts[1])).chain(sides);
                let mut between = outlines_of(lines);
                between.retain(|cell| {
                    let at = interior_point(cell);
                    !under.iter().any(|ring| inside(at, ring))
                });
                plan = [under, between].concat();
            }
            Some(
                json!({ "use": ROOM, "level": level, "slopes": slopes, "floor": lowest(&g.walls)?, "plan": plan }),
            )
        };
        self.0.iter().filter_map(roof).collect()
    }

    /// A wall under slopes that state a Use.
    pub(super) fn holds(&self, w: &El) -> bool {
        (self.0.iter()).any(|g| among(&g.walls, w) || among(&g.steps, w))
    }

    /// The room in the roof wall `w` is of, by its slopes: its place in the list.
    pub(super) fn room_of(&self, w: &El) -> Option<usize> {
        self.0.iter().position(|g| !g.vaulted && among(&g.walls, w))
    }

    /// The slopes of the rooms `walls` are of.
    pub(super) fn slopes_over(&self, walls: &[&El]) -> Vec<&'e El<'a>> {
        self.0
            .iter()
            .filter(|g| !g.vaulted && g.walls.iter().any(|w| among(walls, w)))
            .flat_map(|g| g.slopes.iter().copied())
            .collect()
    }

    /// A gable, or any other wall, under a vaulted ceiling: the roof's, as a roof part's is (`vault_gable`).
    pub(super) fn is_vault_wall(&self, w: &El) -> bool {
        (self.0.iter()).any(|g| g.vaulted && (among(&g.walls, w) || among(&g.steps, w)))
    }

    /// A wall above a lower slope of the same roof (`Group::steps`).
    pub(super) fn is_step(&self, w: &El) -> bool {
        self.0.iter().any(|g| !g.vaulted && among(&g.steps, w))
    }

    /// Refuses what an edit made untrue: a room's slopes with no wall under them, and a slope off the wall under it.
    pub(super) fn faults(&self, ctx: &mut Ctx, els: &[El], offset: f64) {
        let walls: Vec<&El> = els.iter().filter(|e| wall_kind(e).is_some()).collect();
        for g in self.0.iter() {
            let mut slopes: Vec<&str> = g.slopes.iter().map(|s| s.name).collect();
            slopes.sort_unstable();
            let other = (g.outline.as_ref()).and_then(|_| {
                (self.0.iter()).find(|o| !g.vaulted && o.vaulted && o.outline == g.outline)
            });
            if let Some(o) = other {
                let over: Vec<&str> = o.slopes.iter().map(|s| s.name).collect();
                let mut under: Vec<&str> = [g, o]
                    .iter()
                    .flat_map(|x| x.walls.iter().chain(&x.steps).map(|w| w.name))
                    .collect();
                under.sort_unstable();
                under.dedup();
                let walls = if under.is_empty() {
                    String::new()
                } else {
                    format!(", and the walls under them, {}", quoted(&under))
                };
                ctx.errors.push(error("ROOM_IN_ROOF", g.slopes[0].path(), format!("{0} have a room in the roof under them and {1} have a vaulted ceiling, over the same storey. Delete {0} and {1}{walls}, then fit one roof over the storey.", quoted(&slopes), quoted(&over))));
                continue;
            }
            for (slope, wall, gap) in off_the_walls(&g.slopes, &g.walls, &walls, offset) {
                let at = slope.num("base_height").unwrap_or_default() - gap;
                let side = if gap > 0.0 { "above" } else { "below" };
                ctx.errors.push(error("ROOM_IN_ROOF", format!("{}/base_height", slope.path()), format!("Roof slope '{}' is {:.2} m {side} the top of '{}'. Set the slope's base height to {at:.2} m.", slope.name, gap.abs(), wall.name)));
            }
            if g.walls.is_empty() && !g.vaulted {
                ctx.errors.push(error("ROOM_IN_ROOF", format!("{}/is_unheated_pitched_roof", g.slopes[0].path()), format!("{} {} a room in the roof, but no wall of a room is under {}. Set Unheated pitched roof to Yes on {0}.", quoted(&slopes), if slopes.len() == 1 { "is the roof of" } else { "are the roof of" }, if slopes.len() == 1 { "it" } else { "them" })));
            }
        }
    }
}

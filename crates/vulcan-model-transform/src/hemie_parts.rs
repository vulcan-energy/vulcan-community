// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Building parts that do not start on the dwelling's lowest floor, and the floors and ceilings
//! between a dwelling and what is under or over it: party floors and ceilings (flats), floors over
//! outside air or an unheated space, and basements. Sources are marked as in `hemie.rs`.

use super::*;

/// The party flag Vulcan sets on a horizontal conditioned-space element: a party floor (pitch
/// 180) or party ceiling (pitch 0).
const PARTY_FLAG: &str = "_vulcan_ui_party_element";

fn horizontal(e: &El, ty: &str) -> bool {
    e.ty == ty && e.pts.len() >= 3
}

/// A party floor or party ceiling: a conditioned-space plane with Vulcan's party flag.
fn party(e: &El, floor: bool) -> bool {
    horizontal(e, "BuildingElementAdjacentConditionedSpace")
        && e.flag(PARTY_FLAG)
        && (crate::builder::pitch_facing(e.num("pitch").unwrap_or(0.0))
            == crate::builder::PitchFacing::Down)
            == floor
}

pub(super) fn is_party_ceiling(e: &El) -> bool {
    party(e, false)
}

pub(super) fn is_party_floor(e: &El) -> bool {
    party(e, true)
}

/// A drawn floor that can be a building part's floor other than a ground floor: over outside
/// air, over an unheated space, or over another dwelling (derived from the model).
fn is_raised_floor(e: &El) -> bool {
    let down = e
        .num("pitch")
        .is_some_and(|p| crate::builder::pitch_facing(p) == crate::builder::PitchFacing::Down);
    (horizontal(e, "BuildingElementOpaque") && e.bundle().is_none() && !is_bay_member(e) && down)
        || (horizontal(e, "BuildingElementAdjacentUnconditionedSpace_Simple") && down)
        || party(e, true)
}

/// The floors a plan point is inside, as runs of consecutive floors (lowest, highest), lowest
/// first. Ours: a building part is one run of storeys; where floors are missing between two
/// others, the floors above them are a part of their own, stacked as HEMIE allows (at least
/// 0.25 m apart).
pub(super) fn column(p: P, rings: &[Vec<P>]) -> Vec<(usize, usize)> {
    let mut runs: Vec<(usize, usize)> = Vec::new();
    for k in (0..rings.len()).filter(|&k| inside(p, &rings[k])) {
        match runs.last_mut() {
            Some(run) if run.1 + 1 == k => run.1 = k,
            _ => runs.push((k, k)),
        }
    }
    runs
}

/// Ours: a storey's ceiling height to the micrometre, so that equal drawn heights give equal
/// base heights.
pub(super) fn round_ceiling(height: f64) -> f64 {
    (height * 1e6).round() / 1e6
}

/// A storey's (or bay's) ceiling height from its drawn wall height. In the FHS guidance, SAP and
/// RdSAP the floor zone lies only between storeys, so it
/// is under a ceiling only where a floor is drawn over the walls; a roof is not a floor, and a
/// roof sits on walls of the ceiling height (`epc-floor-zone`).
pub(super) fn ceiling_under(drawn: f64, floor_over: bool) -> f64 {
    round_ceiling(drawn - if floor_over { storey_gap() } else { 0.0 })
}

/// The base height a storey's walls state (derived from the model: the editor writes an outside
/// wall's base as its floor's level, which may be its own derived height; a party wall may state
/// none). `None` when no wall states one; `Err` with the lowest and highest when they differ by
/// more than `outline_tol_m`.
pub(super) fn drawn_base(bases: &[Option<f64>]) -> Option<Result<f64, (f64, f64)>> {
    let bases: Vec<f64> = bases.iter().flatten().copied().collect();
    let low = bases.iter().copied().reduce(f64::min)?;
    let high = bases.iter().copied().reduce(f64::max)?;
    Some(if high - low <= GEOMETRY.outline_tol_m {
        Ok(low)
    } else {
        Err((low, high))
    })
}

/// Why a raised part has no base height HEMIE takes (`base_heights`).
#[derive(Debug, PartialEq)]
pub(super) enum NoBase {
    /// No part has a storey on the floor under its lowest one, and its walls state no base height.
    Blank(usize),
    /// As `Blank`, but its walls state different base heights (lowest, highest).
    Differ(usize, f64, f64),
    /// It starts less than the floor gap over the top of a part under it.
    Low {
        part: usize,
        under: usize,
        /// Its base, and the top of the part under it, as HEMIE sums them.
        base: f64,
        top: f64,
        /// The part whose storeys it sits on, or none when its walls state its base.
        on: Option<usize>,
    },
}

/// Each part's base height above the ground. A part on the lowest floor has the dwelling's base.
/// A part starting higher sits on the storeys of the nearest part that has a storey on the floor
/// under its lowest one, one with a floor over that storey first (ours: the part it adjoins, or
/// for a floor drawn beside, the nearest). The sum runs as HEMIE sums storey heights, so the
/// raised part's base equals the base HEMIE gives that part's storey, and HEMIE counts them as
/// one storey. It is the drawn floor level. With no part on that floor (a floor with no walls),
/// the base is the one its walls state (`drawn_base`). Either way it must start at least the
/// floor gap over the top of each part under it, as HEMIE requires (`geometry.py` overlap check).
pub(super) fn base_heights(parts: &[Part], dwelling: f64) -> Result<Vec<f64>, NoBase> {
    let mut bases: Vec<Option<f64>> = vec![None; parts.len()];
    let mut order: Vec<usize> = (0..parts.len()).collect();
    order.sort_by_key(|&i| parts[i].bottom);
    for i in order {
        let part = &parts[i];
        if part.bottom == 0 {
            bases[i] = Some(dwelling);
            continue;
        }
        let at = centroid(&part.poly);
        // Ours: a part whose storey below has a floor over it first (its walls run to a floor
        // level, not to a roof), then the nearest.
        let open_below = |j: usize| {
            !parts[j]
                .floor_over
                .get(part.bottom - 1 - parts[j].bottom)
                .copied()
                .unwrap_or(false)
        };
        let on = (0..parts.len())
            .filter(|&j| parts[j].bottom < part.bottom && parts[j].top + 1 >= part.bottom)
            .min_by(|&a, &b| {
                open_below(a).cmp(&open_below(b)).then(
                    boundary_dist(at, &parts[a].poly).total_cmp(&boundary_dist(at, &parts[b].poly)),
                )
            });
        let base = match (on, part.drawn_base) {
            (Some(on), _) => {
                // The drawn heights of the storeys below: the drawn floor level.
                let lower = &parts[on];
                let storeys =
                    round_ceiling(lower.heights[..part.bottom - lower.bottom].iter().sum());
                bases[on].expect("lower parts first") + storeys
            }
            (None, Some(Ok(base))) => base,
            (None, Some(Err((low, high)))) => return Err(NoBase::Differ(i, low, high)),
            (None, None) => return Err(NoBase::Blank(i)),
        };
        // The top of each part under it, summed in HEMIE's own order (`lookup_base_height`: the
        // part's base plus each lower storey's ceiling and gap, then the top storey's ceiling),
        // and compared as HEMIE does (`base >= top + STOREY_GAP`, with no tolerance), so that a
        // part at the limit gets HEMIE's verdict to the bit, not one a different order of sums gives.
        for under in (0..parts.len())
            .filter(|&j| parts[j].top < part.bottom && overlap(&parts[j].poly, &part.poly) > 1e-6)
        {
            let lower = &parts[under];
            let (last, below) = lower.ceilings.split_last().expect("a storey");
            let top = bases[under].expect("lower parts first")
                + python_sum(below.iter().map(|c| c + storey_gap()))
                + last;
            if base < top + storey_gap() {
                return Err(NoBase::Low {
                    part: i,
                    under,
                    base,
                    top,
                    on,
                });
            }
        }
        bases[i] = Some(base);
    }
    Ok(bases.into_iter().map(|b| b.expect("every part")).collect())
}

/// Python's `sum` of floats as HEMIE runs it (CPython 3.12 and later, which compensates for
/// rounding: `builtin_sum_impl`), so that a sum of storey heights (`lookup_base_height`, HEMIE
/// `storey.py:78`) gives HEMIE's bits, not those of a plain running sum.
pub(super) fn python_sum(terms: impl IntoIterator<Item = f64>) -> f64 {
    let (mut sum, mut compensation) = (0.0_f64, 0.0_f64);
    for x in terms {
        let t = sum + x;
        compensation += if sum.abs() >= x.abs() {
            (sum - t) + x
        } else {
            (x - t) + sum
        };
        sum = t;
    }
    if compensation != 0.0 && compensation.is_finite() {
        sum + compensation
    } else {
        sum
    }
}

/// The least base height, to the centimetre, that HEMIE takes over a part whose top is `top`
/// (its check is `base >= top + STOREY_GAP`, exactly).
pub(super) fn least_base(top: f64) -> f64 {
    let least = top + storey_gap();
    let near = (least * 100.0).round() / 100.0;
    if near >= least {
        near
    } else {
        ((near + 0.01) * 100.0).round() / 100.0
    }
}

/// A basement drawn as a floor of its own, under the lowest storey above the ground.
pub(super) struct Basement {
    /// The drawn floor: -1 as the editor numbers floors (canvas floor -1 is basement 1), or 0 in
    /// models drawn with the basement on the ground floor and its walls starting below the ground.
    pub level: i64,
    /// Depth of the basement floor below the ground, from its walls' base height.
    pub depth: Option<f64>,
}

/// The basement drawn as a floor of its own: walls on floor -1, or walls on floor 0 that start
/// below the ground, over a basement floor on that floor. DESNZ-defined: a basement is one floor
/// element under the lowest storey above it, never a storey, and HEMIE has no basement wall: it
/// takes the basement walls' U-value and thickness from that storey's external walls. So the
/// basement's walls are not storey walls, and the storeys start on the floor above (derived from
/// the model). `Err` when the drawing contradicts itself or cannot be entered.
pub(super) fn basement_storey(
    ctx: &mut Ctx,
    els: &[El],
    walls: &[(&El, Kind)],
) -> Result<Option<Basement>, ()> {
    let on = |level: i64| -> Vec<&El> {
        walls
            .iter()
            .filter(|(w, _)| w.level == level)
            .map(|(w, _)| *w)
            .collect()
    };
    let starts_below = |w: &&El| w.starts_below_ground();
    let Some(level) = basement_level(walls) else {
        return Ok(None);
    };
    let floor = on(level);
    let names = |list: &[&El]| quoted(&list.iter().map(|w| w.name).collect::<Vec<_>>());
    let basement = basement_floor_on(els, level);
    // Walls on F0 that start at or above the ground over an ordinary ground floor are the lowest
    // storey: HEM:EPC takes F0 as above the ground, with no basement.
    if basement.is_none() && level == -1 && !floor.iter().any(starts_below) {
        return Ok(None);
    }
    let Some(basement) = basement else {
        ctx.errors.push(error("FLOOR", floor[0].path(), format!("Walls {} on {f} are below the ground, but {f} has no basement floor. Give the floor on {f} a basement floor type, or {move_up}.", names(&floor.iter().copied().filter(starts_below).collect::<Vec<_>>()), f = floor_label(level), move_up = if level < 0 { format!("give the walls a base at the ground, or draw them on {}", floor_label(level + 1)) } else { "give the walls a base at or above the ground".to_string() })));
        return Err(());
    };
    let at_ground: Vec<&El> = floor.iter().copied().filter(|w| !starts_below(w)).collect();
    if level == 0 && !at_ground.is_empty() {
        let below: Vec<&El> = floor.iter().copied().filter(starts_below).collect();
        // Walls at the ground on the basement floor's outline: the basement is the storey's, and those walls go down
        // to it. Else the basement is under part of the storey: it converts as its own part, drawn on the floor below
        // (`a_cellar_under_half_the_house_is_the_floor_of_that_half_only`).
        let whole = at_ground.iter().all(|w| {
            w.pts
                .iter()
                .all(|p| boundary_dist(*p, &basement.pts) <= GEOMETRY.outline_tol_m)
        });
        let fix = if whole {
            "Give every wall of the basement its base below the ground.".to_string()
        } else {
            format!("Draw the basement under part of {f} on {below_f}: the basement walls and the basement floor '{}', under the rooms above the basement. Give the walls on {f} their base at the ground.", basement.name, f = floor_label(level), below_f = floor_label(level - 1))
        };
        ctx.errors.push(error("FLOOR", at_ground[0].path(), format!("{} has walls {} that start below the ground and walls {} that start at or above it. {fix}", floor_label(level), names(&below), names(&at_ground))));
        return Err(());
    }
    if walls.iter().all(|(w, _)| w.level <= level) {
        ctx.errors.push(error("FLOOR", basement.path(), format!("{} is basement '{}' and the model has no storey above it. HEM:EPC enters a basement as the floor of the lowest storey above the ground. Draw the storey above the basement.", floor_label(level), basement.name)));
        return Err(());
    }
    let openings: Vec<&El> = els
        .iter()
        .filter(|e| {
            (e.ty == "BuildingElementTransparent" || e.flag("is_external_door"))
                && floor.iter().any(|w| e.host() == Some(w.name))
        })
        .collect();
    // method-note: epc-shapes-not-taken
    if !openings.is_empty() {
        for o in &openings {
            let kind = if o.flag("is_external_door") {
                "door"
            } else {
                "window"
            };
            ctx.errors.push(with_fix(IssueFix::Delete, error("FLOOR", o.path(), format!("The {kind} '{}' is in a wall of basement '{}'. HEM:EPC has no basement walls, so it takes no {kind} in them. Delete the {kind}, or change floor '{}' to a ground floor and give its walls a base at the ground: HEM:EPC then takes this level as a storey above the ground.", o.name, basement.name, basement.name))));
        }
        return Err(());
    }
    let depth = floor
        .iter()
        .filter_map(|w| w.num("base_height"))
        .filter(|b| *b < 0.0)
        .reduce(f64::min)
        .map(|b| -b);
    ctx.notices.push(notice(&basement.path(), format!("{} is basement '{}'. HEM:EPC enters it as the floor of {}, its lowest storey, and takes the basement walls' U-value and thickness from that storey's external walls, so the constructions of walls {} are not used.", floor_label(level), basement.name, floor_label(level + 1), names(&floor))));
    Ok(Some(Basement { level, depth }))
}

/// The zone's rest-of-dwelling area as HEM:EPC takes it. Its floor area and
/// volume count storeys only, never a basement (DESNZ-defined; HEMIE 0.18.1), so a heated
/// basement's area leaves the rest of the dwelling, reported, and the zone's areas sum to the
/// storeys'. Ours: the zone's areas include every heated floor, the basement too.
pub(super) fn rest_of_dwelling_area(
    ctx: &mut Ctx,
    els: &[El],
    basement: Option<&Basement>,
    storeys: f64,
    room_in_roof: bool,
    living: &Value,
    stated: &Value,
) -> Value {
    let Some(basement) = basement else {
        return stated.clone();
    };
    let heated: Vec<&El> = els
        .iter()
        .filter(|e| {
            is_ground(e)
                && e.level == basement.level
                && e.text("floor_type") == Some("Heated_basement")
        })
        .collect();
    let (Some(first), Some(rest), Some(living)) =
        (heated.first(), stated.as_f64(), living.as_f64())
    else {
        return stated.clone();
    };
    let area: f64 = heated.iter().map(|e| signed_area(&e.pts).abs()).sum();
    let names = quoted(&heated.iter().map(|e| e.name).collect::<Vec<_>>());
    let label = if heated.len() == 1 {
        format!("Heated basement {names}")
    } else {
        format!("Heated basements {names}")
    };
    // The storeys' area less the living room; a room in the roof's floor, which HEMIE also
    // counts, is not known here, so with one the basement's own area comes off instead. That
    // assumes the stated area includes the basement, as the editor's does; one typed without it
    // loses the basement twice, and the notice shows both figures.
    let left = if room_in_roof {
        rest - area
    } else {
        storeys - living
    };
    if left <= 0.0 {
        ctx.errors.push(error("FLOOR", "/Zone".into(), format!("{label} ({area} m²) leaves no rest-of-dwelling area: HEM:EPC counts the storeys' floor area only, {storeys} m², and the zone's living area is {living} m². Correct the zone's living and rest-of-dwelling areas.")));
        return stated.clone();
    }
    let left = (left * 1e6).round() / 1e6;
    if (left - rest).abs() > 1e-6 {
        ctx.notices.push(notice(&first.path(), format!("{label} ({area} m²) is not a storey of HEM:EPC, which leaves its floor area and volume out of the dwelling. The zone's rest-of-dwelling area goes from {rest} to {left} m², so the living and rest-of-dwelling areas sum to the storeys' floor area.")));
    }
    json!(left)
}

/// A construction from the model setting alone, for a floor no element describes.
fn setting_construction(ctx: &mut Ctx, construction_type: &str) -> String {
    let mut c = ctx.settings.row_of_no_element(construction_type);
    c.insert("construction_type".into(), json!(construction_type));
    ctx.require(construction_type, &[], &mut c);
    ctx.constructions.add(c)
}

/// DESNZ-defined: a party floor or ceiling takes only its construction weight; with none
/// stated, HEMIE takes light (timber), reported.
fn party_construction(ctx: &mut Ctx, construction_type: &str, elements: &[&El]) -> String {
    let mut c = ctx.row_for(construction_type, elements);
    c.insert("construction_type".into(), json!(construction_type));
    if let Some(weight) = ctx
        .agreed(elements, "construction_weight")
        .and_then(Value::as_str)
    {
        c.insert("construction_weight".into(), json!(weight));
    }
    if !c.contains_key("construction_weight") {
        let e = elements[0];
        ctx.notices.push(notice(&format!("{}/construction_weight", e.path()), format!("'{}' states no construction weight, so HEM:EPC takes a light (timber) party floor or ceiling.", e.name)));
    }
    ctx.constructions.add(c)
}

/// Roofs `x` and `y` are drawn over one area, with the fix.
fn roofs_overlap(x: &El, y: &El) -> String {
    format!("'{}' and '{}' overlap, so Vulcan cannot make them the roofs of two building parts. Move the two roofs apart, or delete one roof.", x.name, y.name)
}

/// Why roofs `a` and `b` over one building part's top storey (`ring`) stay one part's after
/// `split`, with the fix: one has no outside wall under it (every corner lies more than `EAVES`
/// inside the outline), so its area cannot be a part; or a pair of them overlap; else the fix
/// for either.
pub(super) fn unsplit_roofs(a: &[&El], b: &[&El], ring: &[P]) -> String {
    // A group with no outside wall under it first: planes that meet often overlap in plan.
    let inner = |g: &[&El]| {
        g.iter().all(|p| {
            p.pts
                .iter()
                .all(|q| inside(*q, ring) && boundary_dist(*q, ring) > EAVES)
        })
    };
    let names = |g: &[&El]| quoted(&g.iter().map(|e| e.name).collect::<Vec<_>>());
    let (inner, other) = match (inner(a), inner(b)) {
        (true, false) => (a, b),
        (false, true) => (b, a),
        _ => {
            let pairs = a.iter().flat_map(|x| b.iter().map(move |y| (x, y)));
            if let Some((x, y)) = pairs
                .into_iter()
                .find(|(x, y)| overlap(&x.pts, &y.pts) > FLOOR_OVERLAP)
            {
                return roofs_overlap(x, y);
            }
            return "Vulcan cannot make these the roofs of two building parts. Move the roofs so that each roof is over its own area with an outside wall under the roof, or delete one roof.".into();
        }
    };
    let (has, them) = if inner.len() == 1 {
        ("has", "it")
    } else {
        ("have", "them")
    };
    format!("{0} {has} no outside wall under {them}, so Vulcan cannot make {them} the roof of a building part of its own. Delete {0}. Vulcan then gives the whole part the roof {1}.", names(inner), names(other))
}

/// The roof of a part under a party ceiling (derived from the model). A part takes one roof:
/// over separate areas, a party ceiling and roof planes split the part (`split`); those still
/// over one part fail naming both (`unsplit_roofs`).
pub(super) fn party_ceiling_roof(
    ctx: &mut Ctx,
    part: &str,
    ceilings: &[&El],
    planes: &[&El],
    ring: &[P],
) -> Option<Value> {
    let first = ceilings.first()?;
    if let Some(plane) = planes.first() {
        ctx.errors.push(error("ROOF", first.path(), format!("Building part '{part}' has party ceiling '{}' and roof '{}'. HEM:EPC gives each building part one roof. {}", first.name, plane.name, unsplit_roofs(ceilings, planes, ring))));
        return None;
    }
    let key = party_construction(ctx, "party_ceiling", ceilings);
    Some(ctx.with_age_band(ceilings, json!({"roof_type": "Party", "construction": key})))
}

pub(super) struct PartFloor<'p> {
    /// The part's index, which its floor elements join (`Ctx::part_member`).
    pub index: usize,
    pub name: &'p str,
    pub bottom: usize,
    /// The drawn floor of the part's lowest storey.
    pub level: i64,
    pub ring: &'p [P],
    /// The length of an edge of `ring`, by its index, that has no wall in HEMIE though a wall is on the edge.
    pub no_wall: &'p dyn Fn(usize) -> f64,
    /// Whether the wall on an edge of `ring`, by its index, stands over a conservatory, above the floor's edge.
    pub over_conservatory: &'p dyn Fn(usize) -> bool,
    pub basement: Option<&'p Basement>,
    /// Over a lower storey of its plan cell with no floor between them (`Part::over_gap`).
    pub over_gap: bool,
    /// The path of a wall of its lowest storey, where an error about its missing floor points.
    pub wall: String,
    /// Whether its lowest storey has a wall HEMIE counts in a ground floor's exposed perimeter:
    /// one that is not a party wall (`building_part.py`, the floor's `_perimeter`).
    pub outside_wall: bool,
    /// The part's walls as they go to HEMIE.
    pub walls: &'p [Value],
    /// The dwelling's age band and region.
    pub dwelling: (Option<&'p str>, Option<&'p str>),
}

/// Ours: a drawn floor is under a part when it covers more of it than this (m²), or half of a
/// smaller part, so that a floor drawn a little past the wall line is not under the next part.
pub(super) const FLOOR_OVERLAP: f64 = 0.5;

/// The drawn floors that can be the floor of a part whose lowest storey is on `level`: ground
/// floors, the basement floor under the dwelling's lowest storey, and raised floors. A bay's floor
/// is its bay's.
fn floor_candidates<'e>(
    els: &'e [El<'e>],
    bottom: usize,
    level: i64,
    basement: Option<&Basement>,
) -> Vec<&'e El<'e>> {
    els.iter()
        .filter(|e| {
            let basement = bottom == 0 && basement.is_some_and(|b| b.level == e.level);
            (is_ground(e) && (e.level == level || basement))
                || (is_raised_floor(e) && e.level == level)
        })
        .collect()
}

fn is_ground(e: &El) -> bool {
    horizontal(e, "BuildingElementGround") && !is_bay_member(e)
}

/// A bay's floor is the bay's (HEMIE's `bay_window`), not a building part's: a ground floor, or
/// the exposed floor of an upper bay over outside air.
fn is_bay_member(e: &El) -> bool {
    e.get("hemie_bundle").and_then(|t| t.get("kind")) == Some(&json!("bay"))
}

/// Ours: the room in the roof's footprint, the convex hull of its walls and of its eaves voids (`room_voids`), so a
/// set-in room is over the floor under its eaves void. The loft beside a room shorter than the roof or under one wing is
/// not the room's. A floor that shares at most `FLOOR_OVERLAP` with it is beside the room (`split`); the editor's
/// `storeyUnderRoom` is the same rule.
pub(super) fn room_footprint(planes: &[&El], room: &RoofRoom) -> Vec<P> {
    let mut points = hull_of(&room.walls);
    points.extend(room_voids(planes, room).into_iter().flatten());
    convex_hull(&points)
}

/// The eaves voids of a room on its own plan (`RoofRoom::outline`), which its outline leaves out: the room's floor zone
/// is over them too, as a roof part's.
pub(super) fn voids_beside(planes: &[&El], room: &RoofRoom) -> Vec<Vec<P>> {
    if room.outline.is_none() {
        return Vec::new();
    }
    room_voids(planes, room)
}

/// The eaves voids of the room: the unheated roof planes at least half over its walls' plan, or behind a knee wall
/// (`is_void_of`). They are read by their place, never by a roof part's tags, so a roof part and the same roof detached
/// or drawn by hand give one answer. The editor's `roomRoof` is the same rule.
fn room_voids(planes: &[&El], room: &RoofRoom) -> Vec<Vec<P>> {
    let walls = hull_of(&room.walls);
    (planes.iter())
        .filter(|e| e.flag("is_unheated_pitched_roof") && e.level >= room.level)
        .filter(|e| half_over(e, &walls) || is_void_of(e, room))
        .map(|e| e.pts.clone())
        .collect()
}

/// At least half of `e` is over `plan`.
fn half_over(e: &El, plan: &[P]) -> bool {
    2.0 * overlap(plan, &e.pts) >= signed_area(&e.pts).abs().max(1e-9)
}

/// Ours: roof plane `e` is part of the room in the roof's own roof, which HEMIE sizes from the room (its full width by
/// its length), not of a roof beside the room: a plane at least half over the room's plan, `footprint` for a heated one and
/// its walls' for the loft over its ceiling, an eaves void of the room (`is_void_of`), and the roof over the outline a room
/// drawn by hand stands on (`RoofRoom::roof`). Read by its place, as `room_voids` is.
pub(super) fn in_room(e: &El, room: &RoofRoom, footprint: &[P]) -> bool {
    if room.roof.iter().any(|p| std::ptr::eq(*p, e)) {
        return true;
    }
    if !e.flag("is_unheated_pitched_roof") {
        // A hipped wing of a room with no knee walls has no wall of the room round it: its roof part says that it is the
        // room's, or, detached, its Use (`RoofRoom::roof`).
        let part = roof_bundle(e);
        return half_over(e, footprint)
            || (part.is_some() && room.walls.iter().any(|w| roof_bundle(w) == part));
    }
    half_over(e, &hull_of(&room.walls)) || is_void_of(e, room)
}

/// Ours: unheated slope `e` is the eaves void behind the knee walls of `room`: it starts no lower than they do, and its
/// top meets the head of level walls of the room (the wall to a loft beside the room has a sloped top), all along them: at
/// most `EAVES`, or at a hip its own depth, past them. The editor's `isVoidOf` is the same rule.
fn is_void_of(e: &El, room: &RoofRoom) -> bool {
    let (Some(foot), Some(pitch)) = (e.num("base_height"), e.num("pitch")) else {
        return false;
    };
    let tol = GEOMETRY.outline_tol_m;
    let range = |e: &El, way: P| extent_along(e.pts.iter().copied(), way);
    let level: Vec<&El> = (room.walls.iter().copied())
        .filter(|w| !w.has_profile())
        .collect();
    level.iter().any(|knee| {
        let ridge = unit(sub(knee.pts[1], knee.pts[0]));
        let (lo, hi) = range(e, ridge);
        [[-ridge[1], ridge[0]], [ridge[1], -ridge[0]]]
            .iter()
            .any(|up| {
                let (start, end) = range(e, *up);
                let top = foot + (end - start) * pitch.to_radians().tan();
                let knees: Vec<(f64, f64)> = (level.iter())
                    .filter(|w| {
                        let meets =
                            (w.num("base_height").zip(w.num("height"))).is_some_and(|(b, h)| {
                                // The roof of a lower part beside the room ends at its knee wall too, but starts below it.
                                foot >= b - tol && (top - b - h).abs() <= tol
                            });
                        let (near, far) = range(w, *up);
                        meets && (near - end).abs() <= tol && (far - end).abs() <= tol
                    })
                    .map(|w| range(w, ridge))
                    .collect();
                let past = EAVES.max(end - start + tol);
                let from = knees.iter().map(|k| k.0).fold(f64::INFINITY, f64::min);
                let to = knees.iter().map(|k| k.1).fold(f64::NEG_INFINITY, f64::max);
                knees.iter().any(|(a, b)| hi.min(*b) - lo.max(*a) > tol)
                    && lo >= from - past
                    && hi <= to + past
            })
    })
}

fn roof_bundle(e: &El) -> Option<Value> {
    let tag = e.get("hemie_bundle")?;
    (tag.get("kind") == Some(&json!("roof"))).then(|| tag.get("bundle_id").cloned())?
}

pub(super) fn is_loft(e: &El) -> bool {
    e.get("hemie_bundle")
        .and_then(|t| t.get("role"))
        .and_then(Value::as_str)
        .is_some_and(|r| r.starts_with("loft:"))
}

/// Ours: the room in the roof, whose plan is `over`, is over a storey wall on its storey's side (`ring`, the storey's
/// outline) for most of its length, by the editor's rule (`wallUnderFloorAbove`). A wall under the
/// loft beside the room has no floor zone over it; one the room is over in part only, Vulcan
/// steps (`floorZoneWallShape`), and its height is the one over most of it.
pub(super) fn under_room(w: &El, ring: &[P], over: &RoomAt) -> bool {
    let (Some(&p), Some(&q)) = (w.pts.first(), w.pts.get(1)) else {
        return false;
    };
    let length = dist(p, q);
    if length < 1e-6 || over.footprint.len() < 3 {
        return false;
    }
    // Points along the wall, each this far off it to either side (m): `geometry_tolerances.json`,
    // which the editor's rule reads too.
    let tolerances = &crate::shared_tables::GEOMETRY;
    let (samples, side_offset) = (
        tolerances.wall_under_floor_samples,
        tolerances.wall_under_floor_side_offset_m,
    );
    let n = [
        -(q[1] - p[1]) / length * side_offset,
        (q[0] - p[0]) / length * side_offset,
    ];
    let under = (0..samples)
        .filter(|i| {
            let t = (*i as f64 + 0.5) / samples as f64;
            let m = [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])];
            let sides = [[m[0] + n[0], m[1] + n[1]], [m[0] - n[0], m[1] - n[1]]];
            let inner: Vec<P> = sides.into_iter().filter(|s| inside(*s, ring)).collect();
            let sides = if inner.is_empty() {
                sides.to_vec()
            } else {
                inner
            };
            let mut plan = std::iter::once(&over.footprint).chain(&over.voids);
            plan.any(|ring| sides.iter().any(|s| inside(*s, ring)))
        })
        .count();
    under * 2 > samples
}

/// An outline (a floor's, a roof's or a room's) with its corners near the part's outline moved onto
/// it: each corner within outline_tol_m of it is exactly on its nearest corner there, else on its nearest edge.
/// A corner left millimetres off leaves a strip that thin between the two, which joins pieces that
/// touch nowhere else, and that `faces` can lose a piece on.
fn snapped(floor: &[P], ring: &[P]) -> Vec<P> {
    let moved = snap(floor, ring, GEOMETRY.outline_tol_m).into_iter();
    moved.map(|v| on_outline(v, ring)).collect()
}

/// Corner `v`, exactly on outline `ring` when it is within outline_tol_m of it: on its nearest corner there,
/// else on its nearest edge.
fn on_outline(v: P, ring: &[P]) -> P {
    if !(1e-9..=GEOMETRY.outline_tol_m).contains(&boundary_dist(v, ring)) {
        return v;
    }
    let nearest = |points: Vec<P>| {
        let near = points
            .into_iter()
            .filter(|q| dist(v, *q) <= GEOMETRY.outline_tol_m);
        near.min_by(|x, y| dist(v, *x).total_cmp(&dist(v, *y)))
    };
    nearest(ring.to_vec())
        .or_else(|| nearest(edges(ring).map(|(a, b)| project(v, a, b)).collect()))
        .unwrap_or(v)
}

/// The line from `a` to `b` through each of `points` within `tol` of it, so a line drawn past a
/// corner of the outline at a few millimetres leaves no strip there.
fn through(a: P, b: P, points: &[P], tol: f64) -> Vec<P> {
    let way = sub(b, a);
    let beside = |q: &&P| seg_dist(**q, a, b) <= tol && dist(**q, a).min(dist(**q, b)) > tol;
    let mut line: Vec<P> = points.iter().filter(beside).copied().collect();
    line.sort_by(|x, y| dot(*x, way).total_cmp(&dot(*y, way)));
    line.insert(0, a);
    line.push(b);
    line
}

/// The outline of the room in the roof's own planes, as lines for `faces`: corners within outline_tol_m of one
/// another are one, the outermost, so the room has one line at each end, and an edge two planes share is inside it.
/// Where an end stops up to an eaves (`EAVES`) short of the part's outline `ring`, it goes on to it:
/// the strip behind a roof drawn short of a wall is the room's.
fn room_lines(planes: &[(&Vec<P>, &El)], ring: &[P]) -> Vec<Vec<P>> {
    let mut drawn: Vec<P> = planes.iter().flat_map(|(p, _)| p.iter().copied()).collect();
    let centre = centroid(&drawn);
    drawn.sort_by(|a, b| dist(*b, centre).total_cmp(&dist(*a, centre)));
    let mut corners: Vec<P> = ring.to_vec();
    for v in drawn {
        if corners.iter().all(|c| dist(*c, v) > GEOMETRY.outline_tol_m) {
            corners.push(v);
        }
    }
    let mut sides: Vec<(P, P, bool)> = Vec::new();
    for (plane, e) in planes {
        let way = e.num("orientation360").unwrap_or_default().to_radians();
        let mut on: Vec<P> = Vec::new();
        for v in plane.iter() {
            let at = corners
                .iter()
                .filter(|c| dist(**c, *v) <= GEOMETRY.outline_tol_m);
            let at = at.min_by(|x, y| dist(**x, *v).total_cmp(&dist(**y, *v)));
            let at = *at.expect("a corner");
            if on.last() != Some(&at) && on.first() != Some(&at) {
                on.push(at);
            }
        }
        // A plane no wider than the tolerance is now a line, with no side of its own.
        for (a, b) in edges(&on).filter(|_| on.len() > 2) {
            let across = dot(unit(sub(b, a)), [way.sin(), way.cos()]).abs() > 0.95;
            sides.push((a, b, across));
        }
    }
    let shared = |a: P, b: P| sides.iter().any(|(c, d, _)| (*c, *d) == (b, a));
    let outer: Vec<&(P, P, bool)> = sides.iter().filter(|(a, b, _)| !shared(*a, *b)).collect();
    let ends = |v: P| {
        outer
            .iter()
            .filter(|(a, b, across)| *across && (*a == v || *b == v))
            .count()
    };
    let mut lines = Vec::new();
    for (a, b, across) in outer.iter().copied() {
        let mut line = through(*a, *b, &corners, GEOMETRY.outline_tol_m);
        for (from, to) in [(*b, *a), (*a, *b)] {
            if !across
                || ends(to) > 1
                || !inside(to, ring)
                || boundary_dist(to, ring) <= GEOMETRY.outline_tol_m
            {
                continue;
            }
            let way = unit(sub(to, from));
            let met = edges(ring).filter_map(|(c, d)| {
                let den = cross(way, sub(d, c));
                let t = cross(sub(c, to), sub(d, c)) / den;
                let u = cross(sub(c, to), way) / den;
                (den.abs() > 1e-9 && t > 0.0 && t <= EAVES && (0.0..=1.0).contains(&u))
                    .then(|| add(to, scale(way, t)))
            });
            if let Some(wall) = met.min_by(|x, y| dist(*x, to).total_cmp(&dist(*y, to))) {
                let wall = on_outline(wall, ring);
                if to == *a {
                    line.insert(0, wall);
                } else {
                    line.push(wall);
                }
            }
        }
        lines.push(line);
    }
    lines
}

/// Outline `ring` with each side moved out by `by` (m).
pub(super) fn grown(ring: &[P], by: f64) -> Vec<P> {
    let by = by * signed_area(ring).signum();
    let out = |a: P, b: P| {
        let way = unit(sub(b, a));
        [way[1], -way[0]]
    };
    let sides: Vec<(P, P)> = edges(ring).filter(|(a, b)| dist(*a, *b) > 1e-6).collect();
    (0..sides.len())
        .map(|i| {
            let (a, b) = sides[i];
            let (before, after) = (sides[(i + sides.len() - 1) % sides.len()], out(a, b));
            let before = out(before.0, before.1);
            let both = add(before, after);
            add(a, scale(both, by / (1.0 + dot(before, after)).max(0.1)))
        })
        .collect()
}

/// Ours: the furthest (m) a slope runs over the roof beside a room in the roof as a verge: twice
/// `EAVES`, more than a real overhang. A slope drawn further is a second roof for that area.
const VERGE: f64 = 1.2;

/// The plan area (m²) of the points `keep` takes, given which of `rings` each is inside: exact, by the
/// strips between their corners and crossings, where every width is linear.
pub(super) fn plan_area(rings: &[Vec<P>], keep: impl Fn(&[bool]) -> bool) -> f64 {
    let sides: Vec<(usize, P, P)> = (rings.iter().enumerate())
        .flat_map(|(i, ring)| edges(ring).map(move |(a, b)| (i, a, b)))
        .collect();
    let mut cuts: Vec<f64> = rings.iter().flatten().map(|p| p[0]).collect();
    for (k, (_, a, b)) in sides.iter().enumerate() {
        for (_, c, d) in &sides[k + 1..] {
            let (way, other) = (sub(*b, *a), sub(*d, *c));
            let t = cross(sub(*c, *a), other) / cross(way, other);
            if (0.0..=1.0).contains(&t) {
                cuts.push(a[0] + t * way[0]);
            }
        }
    }
    cuts.sort_by(f64::total_cmp);
    cuts.dedup();
    let strip = |from: f64, to: f64| {
        let x = (from + to) / 2.0;
        let mut at: Vec<(f64, usize)> = (sides.iter())
            .filter(|(_, a, b)| (a[0] > x) != (b[0] > x))
            .map(|(i, a, b)| (a[1] + (x - a[0]) / (b[0] - a[0]) * (b[1] - a[1]), *i))
            .collect();
        at.sort_by(|p, q| p.0.total_cmp(&q.0));
        let mut within = vec![false; rings.len()];
        let mut height = 0.0;
        for pair in at.windows(2) {
            within[pair[0].1] ^= true;
            if keep(&within) {
                height += pair[1].0 - pair[0].0;
            }
        }
        height * (to - from)
    };
    cuts.windows(2).map(|c| strip(c[0], c[1])).sum()
}

/// Ours: heated slope `slope` is the roof of an area past a room in the roof's `end` along `way` (a unit
/// vector): over the `storey` there and under none of the `others`. A verge past the wall, or over
/// another roof, is not, nor is a strip up to an eaves (`EAVES`) wide, which is the room's.
pub(super) fn runs_past(slope: &[P], way: P, end: f64, storey: &[P], others: &[Vec<P>]) -> bool {
    let from = |least: f64| {
        let rings = [beyond(slope, way, least), storey.to_vec()];
        plan_area(&[&rings[..], others].concat(), |on| {
            on[0] && on[1] && !on[2..].contains(&true)
        })
    };
    from(end) > FLOOR_OVERLAP && from(end + EAVES) > 1e-3
}

/// Ours: each heated slope cut at the ends of the room in the roof. What is past an end of one drawn by
/// hand (`runs_past`) is a row of its own, a roof beside the room with its own U-value. A verge (at
/// most `VERGE`) over a roof beside the room is left out: it is the roof of no area. A slope that runs
/// further over that roof is an error: the area has two roofs. None where no slope is cut.
pub(super) fn slopes_cut_at_rooms(csv: &Rows) -> Result<Option<Rows>, Box<ValidationError>> {
    let els = bundles::rejoin_bay_spans(elements(csv));
    let walls: Vec<(&El, Kind)> = (els.iter().filter(|e| !bundles::is_bay_wall(e)))
        .filter_map(|e| Some((e, wall_kind(e)?)))
        .collect();
    let planes: Vec<&El> = els.iter().filter(|e| is_plane(e)).collect();
    let Some(first) = walls.iter().map(|(w, _)| w.level).min() else {
        return Ok(None);
    };
    let mut cuts: Vec<(&Row, Vec<Row>)> = Vec::new();
    for room in roof_rooms(&walls, &planes, first) {
        let footprint = room_footprint(&planes, &room);
        let storey_walls: Vec<&El> = (walls.iter())
            .map(|(w, _)| *w)
            .filter(|w| w.level == room.level - 1)
            .collect();
        if storey_walls.is_empty() {
            continue;
        }
        // Walls that close no outline are an error later (`convert`).
        let Ok(storey) = ring_of_walls(&storey_walls) else {
            continue;
        };
        for slope in &planes {
            let Some(way) = slope.num("orientation360").map(f64::to_radians) else {
                continue;
            };
            if slope.num("pitch") == Some(0.0)
                || slope.flag("is_unheated_pitched_roof")
                || cuts.iter().any(|(row, _)| std::ptr::eq(*row, slope.row))
                || overlap(&slope.pts, &footprint) <= FLOOR_OVERLAP
            {
                continue;
            }
            let of_a_part = roof_bundle(slope).is_some();
            let ridge = [-way.cos(), way.sin()];
            let (from, to) = extent_along(footprint.iter().copied(), ridge);
            let back = scale(ridge, -1.0);
            let ends = [(ridge, to), (back, -from)];
            let beside: Vec<&El> = (els.iter())
                .filter(|e| is_plane(e) || is_party_ceiling(e))
                .filter(|e| !std::ptr::eq(e.row, slope.row))
                .collect();
            let doubled = |roof: &&&El| {
                ends.iter().any(|(way, end)| {
                    let along = |e: &El| extent_along(e.pts.iter().copied(), *way);
                    let (near, far) = along(roof);
                    let rings = [
                        beyond(&slope.pts, *way, *end),
                        storey.clone(),
                        roof.pts.clone(),
                    ];
                    far.min(along(slope).1) - near.max(*end) > VERGE + 1e-3
                        && plan_area(&rings, |on| !on.contains(&false)) > FLOOR_OVERLAP
                })
            };
            if let Some(roof) = beside.iter().find(doubled) {
                return Err(Box::new(error(
                    "ROOF",
                    slope.path(),
                    roofs_overlap(roof, slope),
                )));
            }
            let others: Vec<Vec<P>> = beside.iter().map(|e| e.pts.clone()).collect();
            // At an end: what is past it is a roof of its own (`Some(true)`), or a verge over a roof
            // beside the room, which is the roof of no area (`Some(false)`).
            let past = |way: P, end: f64| {
                let rest = beyond(&slope.pts, way, end);
                let own = runs_past(&slope.pts, way, end, &storey, &others);
                let verge = || {
                    let rings = [&[rest.clone(), storey.clone()][..], &others].concat();
                    plan_area(&rings, |on| on[0] && on[1] && on[2..].contains(&true))
                };
                let cut = if own {
                    !of_a_part
                } else {
                    verge() > FLOOR_OVERLAP
                };
                cut.then_some((way, end, own, rest))
            };
            let rest: Vec<_> = (ends.into_iter())
                .filter_map(|(way, end)| past(way, end))
                .collect();
            let over = (rest.iter()).fold(slope.pts.clone(), |over, (way, end, ..)| {
                beyond(&over, scale(*way, -1.0), -end)
            });
            if rest.is_empty() {
                continue;
            }
            let rows = std::iter::once(&over)
                .chain(
                    rest.iter()
                        .filter(|(.., own, _)| *own)
                        .map(|(.., rest)| rest),
                )
                .map(|p| with_plan(slope, p));
            cuts.push((slope.row, rows.collect()));
        }
    }
    if cuts.is_empty() {
        return Ok(None);
    }
    let cut = |row: &Row| {
        let cut = cuts.iter().find(|(from, _)| std::ptr::eq(*from, row));
        cut.map_or_else(|| vec![row.clone()], |(_, rows)| rows.clone())
    };
    let sections = csv.iter();
    Ok(Some(
        sections
            .map(|(name, rows)| (name.clone(), rows.iter().flat_map(cut).collect()))
            .collect(),
    ))
}

/// The part of outline `ring` at `least` or more along `way` (a unit vector).
fn beyond(ring: &[P], way: P, least: f64) -> Vec<P> {
    let past = |p: P| dot(p, way) - least;
    let mut kept: Vec<P> = Vec::new();
    for (a, b) in edges(ring) {
        let (from, to) = (past(a), past(b));
        if from >= 0.0 {
            kept.push(a);
        }
        if (from > 0.0 && to < 0.0) || (from < 0.0 && to > 0.0) {
            kept.push(add(a, scale(sub(b, a), from / (from - to))));
        }
    }
    kept
}

/// Marks the pieces of a slope `slopes_cut_at_rooms` cuts, which have one name.
pub(super) const CUT: &str = "cut_at_room";

/// The row of slope `e` with the outline `plan`, and the area in proportion.
fn with_plan(e: &El, plan: &[P]) -> Row {
    let mut row = e.row.clone();
    let z = crate::builder::coords_of(e.row)
        .first()
        .map_or(0.0, |p| p.z);
    let coords: Vec<String> = plan
        .iter()
        .map(|p| format!("{},{},{z}", p[0], p[1]))
        .collect();
    row.insert("coords".into(), json!(coords.join("|")));
    row.insert(CUT.into(), json!(true));
    if let Some(area) = e.num("area") {
        let share = signed_area(plan) / signed_area(&e.pts);
        row.insert("area".into(), json!(area * share));
    }
    row
}

/// Whether unheated slopes, or flat roofs, `a` and `b` state the same insulation: what HEMIE takes
/// their U-value from.
fn same_loft(a: &El, b: &El) -> bool {
    const STATED: [&str; 4] = [
        "age_band",
        "thatched",
        "thermal_resistance_construction",
        "u_value",
    ];
    let keys = element_override_keys("unheated_pitched_roof");
    let keys = keys.iter().filter(|k| !SURFACE.contains(k));
    keys.chain(&STATED).all(|k| a.get(k) == b.get(k))
}

/// `floor` with each corner off `ring` moved onto its nearest corner of `ring` within
/// `floor_snap_m`, else onto its nearest edge of `ring` within `edge`. A corner already on `ring`
/// stays, so a floor drawn exactly is never moved, whichever floor was drawn first.
fn snap(floor: &[P], ring: &[P], edge: f64) -> Vec<P> {
    let nearest = |candidates: Vec<(f64, P)>| {
        candidates
            .into_iter()
            .min_by(|x, y| x.0.total_cmp(&y.0))
            .map(|(_, p)| p)
    };
    floor
        .iter()
        .map(|v| {
            if boundary_dist(*v, ring) <= GEOMETRY.outline_tol_m {
                return *v;
            }
            nearest(
                ring.iter()
                    .map(|r| (dist(*r, *v), *r))
                    .filter(|(d, _)| *d <= GEOMETRY.floor_snap_m)
                    .collect(),
            )
            .or_else(|| {
                nearest(
                    edges(ring)
                        .map(|(a, b)| (seg_dist(*v, a, b), project(*v, a, b)))
                        .filter(|(d, _)| *d <= edge)
                        .collect(),
                )
            })
            .unwrap_or(*v)
        })
        .collect()
}

/// Ours: corners of building parts this close are one corner (m).
pub(super) const SAME_CORNER: f64 = 2e-3;

/// What makes two floors one floor to HEMIE: every stated value but the element's own name,
/// measurements and outline (ours).
fn floor_key(e: &El) -> String {
    const OWN: [&str; 9] = [
        "Name",
        "area",
        "total_area",
        "perimeter",
        "width",
        "height",
        "coords",
        "extra_json",
        "Zone",
    ];
    let mut key: BTreeMap<String, Value> = e
        .row
        .iter()
        .filter(|(k, v)| !OWN.contains(&k.as_str()) && !v.is_null() && v.as_str() != Some(""))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    if let Some(Value::Object(extra)) = e.row.get("extra_json") {
        for (k, v) in extra
            .iter()
            // The preset an element names is not HEM input: an existing building uses none.
            .filter(|(k, v)| {
                !k.starts_with('_')
                    && k.as_str() != crate::fabric_preset::preset_id_key()
                    && !v.is_null()
            })
        {
            key.insert(k.clone(), v.clone());
        }
    }
    key.insert("level".into(), json!(e.level));
    serde_json::to_string(&key).unwrap_or_default()
}

/// method-note: epc-ceiling-height
/// Each storey's length-weighted wall height along a plan cell's outline.
fn cell_heights(
    cell: &[P],
    walls: &[(&El, Kind)],
    levels: std::ops::RangeInclusive<i64>,
) -> Vec<f64> {
    levels
        .map(|level| {
            let on: Vec<&El> = walls
                .iter()
                .filter(|(w, _)| w.level == level)
                .map(|(w, _)| *w)
                .collect();
            let (mut length, mut sum) = (0.0, 0.0);
            for (a, b) in edges(cell) {
                if let Some(h) = wall_on_edge(a, b, &on).and_then(|w| w.num("height")) {
                    length += dist(a, b);
                    sum += h * dist(a, b);
                }
            }
            if length > 0.0 {
                sum / length
            } else {
                0.0
            }
        })
        .collect()
}

fn same_edge(x: (P, P), y: (P, P)) -> bool {
    (dist(x.0, y.1) < 1e-6 && dist(x.1, y.0) < 1e-6)
        || (dist(x.0, y.0) < 1e-6 && dist(x.1, y.1) < 1e-6)
}

fn shared_length(a: &[P], b: &[P]) -> f64 {
    edges(a)
        .filter(|x| edges(b).any(|y| same_edge(*x, y)))
        .map(|(p, q)| dist(p, q))
        .sum()
}

/// A kept piece of `join_thin_cells`: its outline, with the slivers joined to it, and its index.
pub(super) type KeptPiece = (Vec<P>, usize);

/// Ours: a plan cell of the storey outlines with 2·area/perimeter ≤ outline_tol_m (a strip's width) is
/// left by a corner snapped onto the outline below beside one that was not; it is not drawn. In
/// each pass a sliver joins a neighbour already resolved to a wide piece: the one it shares the
/// most edge with, the larger piece on a tie. So a direct wide neighbour wins over a longer edge
/// to another sliver, which joins in a later pass. A wider piece is drawn, and stays its own
/// building part. So a gap under 0.1 m inside the outline is filled, as a drawing tolerance,
/// unless filling it would close a hole or lose area: then the group stays as drawn and is
/// returned for the run to report. Returns each kept piece's outline, with the slivers joined to
/// it, and its index; and the slivers of each group that stays as drawn.
pub(super) fn join_thin_cells(cells: &[Vec<P>]) -> (Vec<KeptPiece>, Vec<Vec<usize>>) {
    let n = cells.len();
    let thin: Vec<bool> = cells
        .iter()
        .map(|c| {
            2.0 * signed_area(c)
                <= GEOMETRY.outline_tol_m * edges(c).map(|(a, b)| dist(a, b)).sum::<f64>()
        })
        .collect();
    let shared: Vec<Vec<f64>> = (0..n)
        .map(|i| {
            (0..n)
                .map(|j| shared_length(&cells[i], &cells[j]))
                .collect()
        })
        .collect();
    // Each pass joins the slivers next to a wide piece, or next to a sliver the last pass joined.
    let mut into: Vec<Option<usize>> = (0..n).map(|i| (!thin[i]).then_some(i)).collect();
    loop {
        let last = into.clone();
        for i in (0..n).filter(|&i| last[i].is_none()) {
            into[i] = (0..n)
                .filter(|&j| j != i && shared[i][j] > 1e-6)
                .filter_map(|j| last[j].map(|w| (j, w)))
                .max_by(|x, y| {
                    shared[i][x.0]
                        .total_cmp(&shared[i][y.0])
                        .then(signed_area(&cells[x.1]).total_cmp(&signed_area(&cells[y.1])))
                })
                .map(|(_, w)| w);
        }
        if into == last {
            break;
        }
    }
    let mut kept = Vec::new();
    let mut out = Vec::new();
    for w in 0..n {
        let group: Vec<usize> = (0..n).filter(|&i| into[i] == Some(w)).collect();
        if group.len() < 2 {
            // A wide piece alone, or a sliver with no wide piece to join, stays as it is.
            if group.len() == 1 || into[w].is_none() {
                out.push((cells[w].clone(), w));
            }
            continue;
        }
        // The group's outline: the edges only one of its cells has. It must close one piece with
        // the group's whole area.
        let outline: Vec<Vec<P>> = group
            .iter()
            .flat_map(|&i| edges(&cells[i]))
            .filter(|e| {
                group
                    .iter()
                    .filter(|&&i| edges(&cells[i]).any(|y| same_edge(*e, y)))
                    .count()
                    == 1
            })
            .map(|(a, b)| vec![a, b])
            .collect();
        let area: f64 = group.iter().map(|&i| signed_area(&cells[i])).sum();
        let pieces: Vec<Vec<P>> = faces(&outline)
            .unwrap_or_default()
            .into_iter()
            .filter(|f| {
                let p = interior_point(f);
                group.iter().any(|&i| inside(p, &cells[i]))
            })
            .collect();
        match pieces.as_slice() {
            [piece] if (signed_area(piece) - area).abs() < 1e-6 => out.push((piece.clone(), w)),
            _ => {
                out.extend(group.iter().map(|&i| (cells[i].clone(), i)));
                kept.push(group.into_iter().filter(|&i| i != w).collect());
            }
        }
    }
    (out, kept)
}

/// The outlines (storeys and conservatory floors, each with its label) that bound the slivers of
/// `group`: an edge of a sliver lies along an edge of the outline.
pub(super) fn strip_names<'n>(
    cells: &[Vec<P>],
    group: &[usize],
    outlines: &'n [(String, &Vec<P>)],
) -> Vec<&'n str> {
    outlines
        .iter()
        .filter(|(_, r)| {
            group.iter().any(|&i| {
                edges(&cells[i]).any(|(a, b)| {
                    edges(r).any(|(c, d)| seg_dist(a, c, d) < 1e-6 && seg_dist(b, c, d) < 1e-6)
                })
            })
        })
        .map(|(name, _)| name.as_str())
        .collect()
}

/// The message for a strip `join_thin_cells` cannot join, at `p`, naming the storeys (and
/// conservatory floors) whose outline edges bound it.
pub(super) fn narrow_strip(p: P, names: &[&str]) -> String {
    match names {
        [.., last] if names.len() > 1 => format!("Around ({:.2}, {:.2}), the walls of {} and {last} are less than {tol} m apart and leave a narrow strip. Draw the walls of each storey on the walls below, or move the walls {tol} m or more apart.", p[0], p[1], names[..names.len() - 1].join(", "), tol = GEOMETRY.outline_tol_m),
        _ => format!("Around ({:.2}, {:.2}), the walls of {} leave a strip narrower than {tol} m. Move the walls {tol} m or more apart, or join the walls.", p[0], p[1], names.join(""), tol = GEOMETRY.outline_tol_m),
    }
}

/// The plan area two outlines share.
pub(super) fn overlap(a: &[P], b: &[P]) -> f64 {
    shared_ground(a, b)
        .iter()
        .map(|c| signed_area(c).abs())
        .sum()
}

/// The pieces of ground two outlines share. Each first takes the corners of the other on its edges
/// (`with_corners_of`): edges that run along each other to rounding are then one edge.
pub(crate) fn shared_ground(a: &[P], b: &[P]) -> Vec<Vec<P>> {
    match faces(&[with_corners_of(a, b), with_corners_of(b, a)]) {
        Ok(mut cells) => {
            cells.retain(|c| {
                let p = interior_point(c);
                inside(p, a) && inside(p, b)
            });
            cells
        }
        // One lies inside the other without touching it.
        Err(_) if inside(interior_point(b), a) => vec![b.to_vec()],
        Err(_) if inside(interior_point(a), b) => vec![a.to_vec()],
        Err(_) => Vec::new(),
    }
}

/// `ring` with each corner of `other` that is within 1 mm of one of its edges, between its ends,
/// added to that edge. Without it, an edge that runs along the other outline's corners a few µm
/// off them leaves slivers, and `faces` can take the wrong turn at them and lose the area shared,
/// or join two areas through a sliver.
pub(super) fn with_corners_of(ring: &[P], other: &[P]) -> Vec<P> {
    let line = |(a, b): (P, P)| {
        let mut line = through(a, b, other, 1e-3);
        line.pop();
        line
    };
    edges(ring).flat_map(line).collect()
}

fn is_under(ring: &[P], floor: &[P]) -> bool {
    overlap(ring, &snapped(floor, ring)) > FLOOR_OVERLAP.min(0.5 * signed_area(ring).abs())
}

/// A roof HEMIE takes over one building part (`roof_groups`).
const PARTY_GROUP: usize = 0;
const FLAT_GROUP: usize = 1;
const PITCHED_GROUP: usize = 2;

/// Each plane's roof: HEMIE takes one roof per building part (`building_part.py:140-142`), a party
/// ceiling, a flat roof or a pitched roof that is mono or dual (`roof.py` `UnheatedPitchedRoof`).
/// Pitched slopes that face two ways that are not opposite (`slope_sides`) are a roof per way; a
/// hipped roof (three ways or more) is one roof. Unheated slopes over different `floors` that
/// state other insulation (`same_loft`) are a roof each, as floors that differ are a floor each
/// (`floor_key`): HEMIE takes one unheated roof construction per part, so one part would refuse
/// them (ours). Slopes over one floor (or over none drawn) are one loft: where they differ,
/// `agreed` refuses them, as no floor gives them a part boundary. Flat roofs that state other
/// insulation are a roof each, whatever their floors: their own edges are the boundary.
fn roof_groups(planes: &[&El], floors: &[Vec<P>]) -> Vec<usize> {
    let flat = |p: &El| p.num("pitch") == Some(0.0) && !is_party_ceiling(p);
    let cold = |p: &El| p.flag("is_unheated_pitched_roof") && !is_party_ceiling(p) && !flat(p);
    // Each unheated slope's floor: the one under most of it.
    let floor_of: Vec<Option<usize>> = planes
        .iter()
        .map(|p| {
            (0..floors.len())
                .map(|k| (k, overlap(&p.pts, &floors[k])))
                .filter(|(_, a)| *a > FLOOR_OVERLAP)
                .max_by(|x, y| x.1.total_cmp(&y.1))
                .map(|(k, _)| k)
        })
        .collect();
    // The slopes' lofts: slopes over one floor, or that state the same, are one loft. Flat roofs that
    // state the same are one roof.
    let mut loft_of: Vec<usize> = (0..planes.len()).collect();
    let root = |l: &[usize], mut i: usize| {
        while l[i] != i {
            i = l[i];
        }
        i
    };
    for i in 0..planes.len() {
        for j in 0..i {
            let slopes = cold(planes[i]) && cold(planes[j]);
            if !slopes && !(flat(planes[i]) && flat(planes[j])) {
                continue;
            }
            let one_floor = slopes
                && (floor_of[i].is_none() || floor_of[j].is_none() || floor_of[i] == floor_of[j]);
            if one_floor || same_loft(planes[i], planes[j]) {
                let (a, b) = (root(&loft_of, i), root(&loft_of, j));
                loft_of[a.max(b)] = a.min(b);
            }
        }
    }
    // Numbered in order of first roof, the first 0.
    let mut roots: Vec<usize> = Vec::new();
    let loft_of: Vec<usize> = (0..planes.len())
        .map(|i| {
            if !cold(planes[i]) && !flat(planes[i]) {
                return 0;
            }
            let r = root(&loft_of, i);
            roots.iter().position(|x| *x == r).unwrap_or_else(|| {
                roots.push(r);
                roots.len() - 1
            })
        })
        .collect();
    let ways: Option<Vec<f64>> = planes
        .iter()
        .filter(|p| !is_party_ceiling(p) && !flat(p))
        .map(|p| p.num("orientation360"))
        .collect();
    let sides = ways
        .map(|w| slope_sides(w.into_iter()))
        .filter(|s| matches!(s.as_slice(), [a, b] if bearing_gap(*a, *b) <= slope_away()));
    planes
        .iter()
        .zip(loft_of)
        .map(|(p, loft)| {
            if is_party_ceiling(p) {
                PARTY_GROUP
            } else if flat(p) {
                FLAT_GROUP + 3 * loft
            } else {
                let way = sides
                    .as_ref()
                    .zip(p.num("orientation360"))
                    .and_then(|(s, o)| s.iter().position(|x| nearer(bearing_gap(*x, o))));
                // Two ways at most (`sides`), and a flat roof: each loft takes the next three groups.
                PITCHED_GROUP + way.unwrap_or(0) + 3 * loft
            }
        })
        .collect()
}

/// Ours: each piece has an edge longer than the tolerance along a drawn wall on each of the
/// part's storeys (`levels`), as HEMIE requires a wall on each storey (`building_part.py:182-196`).
fn takes_walls(
    pieces: &[(Vec<P>, bool)],
    walls: &[(&El, Kind)],
    levels: std::ops::RangeInclusive<i64>,
) -> bool {
    pieces.iter().all(|(poly, _)| {
        levels.clone().all(|level| {
            edges(poly).any(|(a, b)| {
                dist(a, b) > GEOMETRY.outline_tol_m
                    && walls.iter().any(|(w, _)| {
                        w.level == level
                            && w.pts
                                .windows(2)
                                .any(|s| seg_dist(mid(a, b), s[0], s[1]) <= GEOMETRY.outline_tol_m)
                    })
            })
        })
    })
}

/// A room in the roof where its part is found: the plan it is over (its closed outline when drawn
/// by hand, `RoofRoom::outline`; its part is `part_under` it), and the storey it stands on.
pub(super) struct RoomAt {
    pub(super) footprint: Vec<P>,
    /// `voids_beside`.
    pub(super) voids: Vec<Vec<P>>,
    pub(super) top: usize,
}

/// Ours, following DESNZ's model of one floor and one roof per building part
/// (`building_part.py:107`, `:140-142`; parts share edges with no wall, `:152-161`): a part is
/// split where what is under it changes, then where what is over it changes, each piece keeping
/// the part's storeys. `roofs` are the planes over the parts, each with whether it is a room in
/// the roof's own (`in_room`).
///
/// Floors: a part over drawn floors that differ (a suspended front room and a solid kitchen, a
/// cellar under half the house), or over floors whose walls differ in height by more than 0.1 m,
/// is split along those floors' edges inside it. Floors that HEMIE would take as one floor (the
/// same type, construction and age band; the Room tool draws one per room) stay one part, and a
/// piece under 0.5 m² joins its neighbour. In the part holding a room in the roof (`rooms`: each
/// its footprint and its storey's index), a
/// floor beside the room (sharing at most 0.5 m² with its footprint), such as a lower
/// extension's own floor, splits off as a part beside the room; the floors under the room split
/// only where they differ, and every part under the room has the room's floor over it.
///
/// Beside the room: where a flat roof, a vaulted ceiling, a party ceiling or a loft with other
/// insulation than the room's own unheated roof is over the room's part, the area under it splits
/// off as a part beside the room. A loft with the same insulation stays the room's: HEMIE takes it
/// within the room's full width (`room_full_width`).
///
/// Roofs (`roof_groups`), outside the room's part: a piece with a flat roof beside a pitched one,
/// a party ceiling beside a roof, or slopes that face two ways that are not opposite, each over
/// its own area, is split along the roof planes' edges inside it.
///
/// A split this rule adds (by roofs, or by floors under the room) whose pieces do not each have
/// a drawn wall on each storey (`takes_walls`) is not made: the part stays as before, and the roof or floor
/// rule names the fault. Returns the parts, and for each room the outline of the parts under it
/// as one, when its floors split it.
pub(super) fn split(
    els: &[El],
    walls: &[(&El, Kind)],
    parts: Vec<Part>,
    first: i64,
    basement: Option<&Basement>,
    rooms: &[RoomAt],
    roofs: &[(&El, bool)],
) -> (Vec<Part>, Vec<Option<Vec<P>>>) {
    let mut out = Vec::new();
    let mut room_outline = vec![None; rooms.len()];
    // A crossing drawn a little off a corner is that corner (`join_corners`).
    let whole = |mut poly: Vec<P>| -> Vec<P> {
        let same = |a: P, b: P| dist(a, b) <= SAME_CORNER;
        // Neighbours only: an outline can come back to a corner where two areas touch.
        poly.dedup_by(|next, kept| same(*next, *kept));
        if poly.len() > 1 && same(poly[0], poly[poly.len() - 1]) {
            poly.pop();
        }
        poly
    };
    let parts: Vec<Part> = (parts.into_iter())
        .map(|part| Part {
            poly: whole(without_spikes(part.poly)),
            ..part
        })
        .collect();
    // Each room's part, by `part_under`: every later step reads this.
    let room_part: Vec<Option<usize>> = (rooms.iter())
        .map(|r| part_under(&parts, &r.footprint, r.top))
        .collect();
    for (i, part) in parts.into_iter().enumerate() {
        let room = room_part.iter().position(|p| *p == Some(i));
        let footprint: Option<&[P]> = room.map(|k| rooms[k].footprint.as_slice());
        let levels = part.bottom as i64 + first..=part.top as i64 + first;
        let cut = |piece: &Part, stage: Stage| {
            let footprint = footprint.filter(|_| !piece.beside_room);
            pieces(els, walls, piece, first, basement, footprint, stage)
        };
        let piece = |poly: Vec<P>, beside_room: bool| Part {
            poly,
            storeys: Vec::new(),
            heights: Vec::new(),
            ceilings: Vec::new(),
            floor_over: Vec::new(),
            under_room: Vec::new(),
            stepped: Vec::new(),
            beside_room,
            ..part
        };
        // By floors as before this rule; under the room, the floors that differ split it too.
        let before = cut(&part, Stage::Floors { room_floors: false });
        let by_floors = match footprint {
            Some(_) => match cut(&part, Stage::Floors { room_floors: true }) {
                Some(p) if !takes_walls(&p, walls, levels.clone()) => before.clone(),
                new => new,
            },
            None => before.clone(),
        };
        let under_room = |p: &Option<Vec<(Vec<P>, bool)>>| {
            p.as_ref()
                .map_or(1, |p| p.iter().filter(|(_, beside)| !beside).count())
        };
        if let Some(k) = room.filter(|_| under_room(&by_floors) > under_room(&before)) {
            room_outline[k] = Some(before.as_ref().map_or_else(
                || part.poly.clone(),
                |b| {
                    b.iter()
                        .find(|(_, beside)| !beside)
                        .map_or_else(|| part.poly.clone(), |(poly, _)| poly.clone())
                },
            ));
        }
        // Then by roofs: the area beside the room, then each piece outside the room's part whose
        // roofs differ. A split whose pieces do not each have a wall is not made.
        let by = |stage: Stage, (poly, beside_room): (Vec<P>, bool)| {
            let whole = piece(poly, beside_room);
            match cut(&whole, stage) {
                Some(p) if takes_walls(&p, walls, levels.clone()) => p
                    .into_iter()
                    .map(|(poly, beside)| (poly, beside_room || beside))
                    .collect(),
                _ => vec![(whole.poly, beside_room)],
            }
        };
        let under = |(_, beside_room): &(Vec<P>, bool)| footprint.is_some() && !beside_room;
        let mut result = Vec::new();
        for floor in by_floors.unwrap_or_else(|| vec![(part.poly.clone(), false)]) {
            let areas = if under(&floor) {
                by(Stage::Beside(roofs), floor)
            } else {
                vec![floor]
            };
            for area in areas {
                if under(&area) {
                    result.push(area);
                } else {
                    result.extend(by(Stage::Roofs(roofs), area));
                }
            }
        }
        if result.len() == 1 {
            out.push(part);
            continue;
        }
        let mut made: Vec<Part> = (result.into_iter())
            .map(|(poly, beside)| piece(whole(poly), beside))
            .collect();
        under_other_rooms(&mut made, rooms, &room_part, i, room);
        out.extend(made);
    }
    (out, room_outline)
}

/// Ours: a piece of part `i` beside its room (`room`) can be under another room of that part (its
/// part is `part_under` its plan, `room_part`): every piece that room covers by more than
/// `FLOOR_OVERLAP` is under it, and a room of no area is over the piece under its middle.
fn under_other_rooms(
    made: &mut [Part],
    rooms: &[RoomAt],
    room_part: &[Option<usize>],
    i: usize,
    room: Option<usize>,
) {
    for (k, r) in rooms.iter().enumerate() {
        if Some(k) == room || room_part[k] != Some(i) {
            continue;
        }
        if signed_area(&r.footprint).abs() <= FLOOR_OVERLAP {
            if let Some(j) = part_under(made, &r.footprint, r.top) {
                made[j].beside_room = false;
            }
            continue;
        }
        for piece in made.iter_mut() {
            if overlap(&r.footprint, &piece.poly) > FLOOR_OVERLAP {
                piece.beside_room = false;
            }
        }
    }
}

/// An outline without its spikes: where it runs out along an edge and back on it, to the drawing
/// tolerance. An extension drawn a few millimetres off the house's wall has one along that wall, and
/// it crosses itself when a corner of it moves.
fn without_spikes(mut ring: Vec<P>) -> Vec<P> {
    let spike = |r: &[P], i: usize| {
        let n = r.len();
        let (a, b, c) = (r[(i + n - 1) % n], r[i], r[(i + 1) % n]);
        dot(unit(sub(a, b)), unit(sub(c, b))) > 0.99
            && seg_dist(a, b, c).min(seg_dist(c, a, b)) <= GEOMETRY.outline_tol_m
    };
    while let Some(i) = (0..ring.len()).find(|i| ring.len() > 4 && spike(&ring, *i)) {
        ring.remove(i);
    }
    ring
}

/// Ours: the part on storey `top` under most of a room in the roof's `footprint`, by area: the
/// middle of an L room lies on its outline, not in it. None where no part is under more than
/// `FLOOR_OVERLAP` of it. A footprint with no area (a room of one wall) is over the part its
/// middle is in.
pub(super) fn part_under(parts: &[Part], footprint: &[P], top: usize) -> Option<usize> {
    let on = |i: usize| parts[i].top == top;
    if signed_area(footprint).abs() <= FLOOR_OVERLAP {
        return (0..parts.len()).find(|&i| on(i) && inside(centroid(footprint), &parts[i].poly));
    }
    let under = |i: usize| overlap(footprint, &parts[i].poly);
    (0..parts.len())
        .filter(|&i| on(i) && under(i) > FLOOR_OVERLAP)
        .max_by(|&a, &b| under(a).total_cmp(&under(b)))
}

/// What `pieces` splits a part by.
#[derive(Clone, Copy)]
enum Stage<'r, 'e> {
    /// The floors under it; with `room_floors`, under the room only floors that differ split it.
    Floors { room_floors: bool },
    /// The roofs over it, each with whether it is the room in the roof's: the room's, with the loft
    /// beside it of the same insulation, against all others.
    Beside(&'r [(&'r El<'e>, bool)]),
    /// The roof planes and party ceilings that are no room's (`roof_groups`), floors aside.
    Roofs(&'r [(&'r El<'e>, bool)]),
}

/// The pieces `split` makes of one part, each with whether it is beside the room in the roof, or
/// `None` when the part stays whole.
fn pieces(
    els: &[El],
    walls: &[(&El, Kind)],
    part: &Part,
    first: i64,
    basement: Option<&Basement>,
    footprint: Option<&[P]>,
    stage: Stage,
) -> Option<Vec<(Vec<P>, bool)>> {
    let level = part.bottom as i64 + first;
    let (under, over, room_floors): (Vec<&El>, Vec<&El>, bool) = match stage {
        Stage::Floors { room_floors } => (
            floor_candidates(els, part.bottom, level, basement)
                .into_iter()
                .filter(|e| is_under(&part.poly, &e.pts))
                .collect(),
            Vec::new(),
            room_floors,
        ),
        // The roofs drawn over its top storey, and the party ceilings drawn on it: the editor takes both.
        // A hand-drawn room's roof can be on the floor above the room's, with the roof beside it.
        Stage::Beside(roofs) | Stage::Roofs(roofs) => (
            Vec::new(),
            roofs
                .iter()
                .filter(|(p, room)| {
                    let top = part.top as i64 + first;
                    let over_top = p.level == top + 1 || (p.level == top && is_party_ceiling(p));
                    if !matches!(stage, Stage::Beside(_)) {
                        return over_top && !room;
                    }
                    over_top
                        || roofs.iter().any(|(r, own)| {
                            *own && r.level == p.level && is_under(&part.poly, &r.pts)
                        })
                })
                .map(|(p, _)| *p)
                .filter(|p| is_under(&part.poly, &p.pts))
                .collect(),
            false,
        ),
    };
    let by_roof = !matches!(stage, Stage::Floors { .. });
    let groups = match stage {
        Stage::Beside(roofs) => over
            .iter()
            .map(|p| {
                let own = |r: &&El| roofs.iter().any(|(x, room)| *room && std::ptr::eq(*x, *r));
                // A loft with the insulation of the room's own unheated slopes or ceiling, or with
                // none drawn that of the largest loft there, is part of the room's roof: HEMIE takes
                // what is beside the room within its full width as one loft.
                let loft = |r: &&&El| r.flag("is_unheated_pitched_roof") && !is_party_ceiling(r);
                let cold = |r: &&&El| own(r) && (loft(r) || r.num("pitch") == Some(0.0));
                let size = |r: &&El| signed_area(&r.pts).abs();
                let like = over.iter().find(cold).or_else(|| {
                    let lofts = over.iter().filter(loft);
                    lofts.max_by(|x, y| size(x).total_cmp(&size(y)))
                });
                usize::from(!own(p) && !(loft(&p) && like.is_some_and(|l| same_loft(p, l))))
            })
            .collect(),
        _ => {
            let floors: Vec<Vec<P>> = floor_candidates(els, part.bottom, level, basement)
                .into_iter()
                .filter(|e| is_under(&part.poly, &e.pts))
                .map(|e| e.pts.clone())
                .collect();
            roof_groups(&over, &floors)
        }
    };
    if by_roof && !groups.iter().any(|g| *g != groups[0]) || !by_roof && under.len() < 2 {
        return None;
    }
    // Each floor onto the part's outline, then onto the floors drawn before it. A corner on
    // the outline stays there, so the drawing order does not move it.
    let mut floors: Vec<Vec<P>> = under.iter().map(|e| snapped(&e.pts, &part.poly)).collect();
    for i in 0..floors.len() {
        let on_outline = floors[i].clone();
        for j in 0..i {
            let other = floors[j].clone();
            floors[i] = snap(&floors[i], &other, GEOMETRY.floor_snap_m);
        }
        for (v, was) in floors[i].iter_mut().zip(&on_outline) {
            if boundary_dist(*was, &part.poly) <= GEOMETRY.outline_tol_m {
                *v = *was;
            }
        }
    }
    let keys: Vec<String> = under.iter().map(|e| floor_key(e)).collect();
    // Under the room in the roof, a floor beside the room splits off, and with `room_floors` the
    // floors under it split where they differ.
    let beside: Vec<bool> = floors
        .iter()
        .map(|f| footprint.is_some_and(|hull| overlap(f, hull) <= FLOOR_OVERLAP))
        .collect();
    let alike_floors = keys.iter().all(|k| *k == keys[0]);
    if footprint.is_some() && !by_roof && !beside.contains(&true) && (!room_floors || alike_floors)
    {
        return None;
    }
    let mut arrangement = vec![part.poly.clone()];
    for floor in &floors {
        for (a, b) in edges(floor) {
            let m = mid(a, b);
            if inside(m, &part.poly) && boundary_dist(m, &part.poly) > GEOMETRY.outline_tol_m {
                arrangement.push(vec![a, b]);
            }
        }
    }
    // Each roof plane with its corners within the tolerance of the part's outline put on it, so a
    // ridge or valley drawn a little short of a wall reaches it. Its edges that run inside the
    // part, at any of eight points along them (a plane often runs past the walls to its eaves).
    let by_room = matches!(stage, Stage::Beside(_));
    let levels = level..=(part.top as i64 + first);
    // Beside the room the ends of the walls on the outline count as its corners, such as an
    // extension's.
    let ring = if by_room {
        let on: Vec<&El> = walls
            .iter()
            .map(|(w, _)| *w)
            .filter(|w| levels.contains(&w.level))
            .collect();
        with_wall_ends(&part.poly, &on)
    } else {
        part.poly.clone()
    };
    let planes: Vec<Vec<P>> = over
        .iter()
        .map(|p| p.pts.iter().map(|v| on_outline(*v, &ring)).collect())
        .collect();
    // Beside the room, only the room's roof has edges that matter: what is over the rest of the part
    // is the sum of the other planes.
    let lines: Vec<Vec<P>> = if by_room {
        let own: Vec<(&Vec<P>, &El)> = (planes.iter().zip(&over).zip(&groups))
            .filter(|(_, group)| **group == 0)
            .map(|((plane, e), _)| (plane, *e))
            .collect();
        room_lines(&own, &ring)
    } else {
        let sides = planes.iter().flat_map(|plane| edges(plane));
        sides
            .map(|(a, b)| through(a, b, &ring, GEOMETRY.outline_tol_m))
            .collect()
    };
    // The room's lines are exactly on the outline where they are beside it.
    let off = if by_room {
        1e-6
    } else {
        GEOMETRY.outline_tol_m
    };
    let inner = |line: &[P]| {
        (0..8).any(|k| {
            let m = add(
                line[0],
                scale(sub(line[1], line[0]), (k as f64 + 0.5) / 8.0),
            );
            inside(m, &part.poly) && boundary_dist(m, &part.poly) > off
        })
    };
    for line in &lines {
        arrangement.extend(line.windows(2).filter(|l| inner(l)).map(<[P]>::to_vec));
    }
    let cells: Vec<Vec<P>> = faces(&arrangement)
        .unwrap_or_default()
        .into_iter()
        .filter(|c| inside(interior_point(c), &part.poly))
        .collect();
    if cells.len() < 2 {
        return None;
    }
    // Each piece's floor: the one covering most of it. Split by roofs, the part's floor is one.
    let floor_of: Vec<Option<usize>> = cells
        .iter()
        .map(|c| {
            (0..floors.len())
                .map(|k| (k, overlap(c, &floors[k])))
                .filter(|(_, a)| *a > 1e-6)
                .max_by(|x, y| x.1.total_cmp(&y.1))
                .map(|(k, _)| k)
        })
        .collect();
    let mut label: Vec<Option<&str>> = floor_of
        .iter()
        .map(|k| match k {
            _ if by_roof => Some(""),
            k => k.map(|k| keys[k].as_str()),
        })
        .collect();
    // Each piece's roof: the one whose planes cover most of it.
    let mut roof_of: Vec<Option<usize>> = cells
        .iter()
        .map(|c| {
            let mut area: BTreeMap<usize, f64> = BTreeMap::new();
            for (plane, g) in planes.iter().zip(&groups) {
                *area.entry(*g).or_default() += overlap(c, plane);
            }
            area.into_iter()
                .filter(|(_, a)| *a > 1e-6)
                .max_by(|x, y| x.1.total_cmp(&y.1))
                .map(|(g, _)| g)
        })
        .collect();
    let heights: Vec<Vec<f64>> = cells
        .iter()
        .map(|c| cell_heights(c, walls, levels.clone()))
        .collect();
    // A strip beside the room no wider than an eaves (`EAVES`) is one too, as `room_in_roof` takes
    // it: `w` wide and `l` long, (w - EAVES)(l - EAVES) is not above 0. The room's roof counts it
    // (`room_full_width`).
    let sliver: Vec<bool> = cells
        .iter()
        .zip(&roof_of)
        .map(|(c, roof)| {
            let area = signed_area(c).abs();
            let around: f64 = edges(c).map(|(a, b)| dist(a, b)).sum();
            let small = area < FLOOR_OVERLAP;
            if by_room {
                *roof == Some(1) && (small || 2.0 * area <= EAVES * (around - 2.0 * EAVES) + 1e-6)
            } else {
                small
            }
        })
        .collect();
    let mut side: Vec<bool> = (0..cells.len())
        .map(|i| match floor_of[i] {
            Some(k) => beside[k],
            None => by_room && roof_of[i] == Some(1) && !sliver[i],
        })
        .collect();
    // A sliver, or a piece no floor (or, split by roofs, no roof) covers (rooms drawn to the
    // inside faces of their walls leave a strip under each wall), takes the floor and roof of the
    // neighbour it shares most edge with.
    let joins: Vec<bool> = (0..cells.len())
        .map(|i| sliver[i] || label[i].is_none() || (by_roof && roof_of[i].is_none()))
        .collect();
    let mut joined: Vec<Option<usize>> = vec![None; cells.len()];
    for i in (0..cells.len()).filter(|&i| joins[i]) {
        joined[i] = (0..cells.len())
            .filter(|&j| j != i && !joins[j])
            .map(|j| (j, shared_length(&cells[i], &cells[j])))
            .filter(|(_, l)| *l > 1e-6)
            // Under the room in the roof, a piece the room is over wins a tie (as the
            // editor's `storeyUnderRoom`).
            .max_by(|x, y| {
                if footprint.is_some() && (x.1 - y.1).abs() <= 1e-6 {
                    side[y.0].cmp(&side[x.0])
                } else {
                    x.1.total_cmp(&y.1)
                }
            })
            .map(|(j, _)| j);
        if let Some(j) = joined[i] {
            label[i] = label[j];
            side[i] = side[j];
            roof_of[i] = roof_of[j];
        }
    }
    // Pieces in one set become one part.
    let mut set: Vec<usize> = (0..cells.len()).collect();
    fn root(set: &mut [usize], i: usize) -> usize {
        let mut r = i;
        while set[r] != r {
            r = set[r];
        }
        set[i] = r;
        r
    }
    for i in 0..cells.len() {
        for j in (i + 1)..cells.len() {
            if shared_length(&cells[i], &cells[j]) < 1e-6 {
                continue;
            }
            // Under the room in the roof: pieces under the room are one part (with
            // `room_floors`, those over one floor), and a piece beside it joins only another
            // beside it (or takes in a sliver).
            let one_floor =
                !room_floors || label[i] == label[j] || label[i].is_none() || label[j].is_none();
            let forced = joined[i] == Some(j)
                || joined[j] == Some(i)
                || (footprint.is_some() && !side[i] && !side[j] && one_floor);
            // Split by roofs, pieces under one roof are one part, whatever their walls.
            let alike = side[i] == side[j]
                && label[i] == label[j]
                && roof_of[i] == roof_of[j]
                && (by_roof
                    || heights[i]
                        .iter()
                        .zip(&heights[j])
                        .all(|(a, b)| *a == 0.0 || *b == 0.0 || (a - b).abs() <= 0.1));
            if forced || alike {
                let (a, b) = (root(&mut set, i), root(&mut set, j));
                set[a] = b;
            }
        }
    }
    let mut kept = vec![part.poly.clone()];
    for i in 0..cells.len() {
        for j in (i + 1)..cells.len() {
            if root(&mut set, i) == root(&mut set, j) {
                continue;
            }
            for (a, b) in edges(&cells[i]) {
                if edges(&cells[j]).any(|y| same_edge((a, b), y)) {
                    kept.push(vec![a, b]);
                }
            }
        }
    }
    if kept.len() == 1 {
        return None;
    }
    let split: Vec<Vec<P>> = faces(&kept)
        .unwrap_or_default()
        .into_iter()
        .filter(|c| inside(interior_point(c), &part.poly))
        .collect();
    if split.len() < 2 {
        return None;
    }
    // Each split part's pieces are all under the room or all beside it.
    Some(
        split
            .into_iter()
            .map(|poly| {
                let beside_room = cells
                    .iter()
                    .position(|c| inside(interior_point(c), &poly))
                    .is_some_and(|i| side[i]);
                (poly, beside_room)
            })
            .collect(),
    )
}

/// Ours: a part split from its column by its floors keeps the roof drawn over the column, so it
/// takes each roof plane of the column that covers it. Beside a room in the roof, a part takes
/// only the loft planes over it (the room's heated slopes and walls are the room's part's alone):
/// one loft plane of the room's roof can run on over the room's part and the part beside it.
pub(super) fn share_column_roofs<'e>(
    parts: &[Part],
    roofs: &mut [Vec<&'e El<'e>>],
    room_parts: &[usize],
) {
    let given: Vec<Vec<&El>> = roofs.to_vec();
    for i in 0..parts.len() {
        let column: Vec<usize> = (0..parts.len())
            .filter(|&j| parts[j].column == parts[i].column)
            .collect();
        let room_column = column.iter().any(|j| room_parts.contains(j));
        if column.len() < 2 || (room_column && (!parts[i].beside_room || !roofs[i].is_empty())) {
            continue;
        }
        for &j in column.iter().filter(|&&j| j != i) {
            for plane in &given[j] {
                if !roofs[i].iter().any(|p| std::ptr::eq(*p, *plane))
                    && (!room_column || plane.flag("is_unheated_pitched_roof"))
                    && is_under(&parts[i].poly, &plane.pts)
                {
                    roofs[i].push(plane);
                }
            }
        }
    }
}

/// Whether a part takes the floors `many` as one: ground floors, or floors that state the same.
fn one_floor(many: &[&El]) -> bool {
    many.iter().all(|e| is_ground(e)) || many.iter().all(|e| floor_key(e) == floor_key(many[0]))
}

/// The drawn floors under a part whose lowest storey is on `level` and whose outline is `ring`,
/// and the floor it takes from them: its one floor, or the largest of ground floors or of floors of
/// one kind (`part_floor` says why); none for none, or for floors of more kinds. Its name names the
/// part.
pub(super) fn part_floors<'e>(
    els: &'e [El<'e>],
    bottom: usize,
    level: i64,
    ring: &[P],
    basement: Option<&Basement>,
) -> (Vec<&'e El<'e>>, Option<&'e El<'e>>) {
    let under: Vec<&El> = floor_candidates(els, bottom, level, basement)
        .into_iter()
        .filter(|e| is_under(ring, &e.pts))
        .collect();
    let taken = match under.as_slice() {
        [e] => Some(*e),
        many if !many.is_empty() && one_floor(many) => many.iter().copied().max_by(|a, b| {
            overlap(ring, &snapped(&a.pts, ring)).total_cmp(&overlap(ring, &snapped(&b.pts, ring)))
        }),
        _ => None,
    };
    (under, taken)
}

/// The floor under a building part's lowest storey, by what is drawn there (derived from the
/// model; DESNZ-defined: the floor type is what is under the floor). A part starting above the
/// lowest floor with no floor drawn under it is over outside air (ours).
/// method-note: epc-parts
pub(super) fn part_floor<'e>(
    ctx: &mut Ctx,
    (under, taken): &(Vec<&'e El<'e>>, Option<&'e El<'e>>),
    part: &PartFloor,
    ground_total: f64,
    used: &mut BTreeSet<&'e str>,
) -> Option<Value> {
    used.extend(under.iter().map(|e| e.name));
    for e in under {
        ctx.part_member(part.index, e.path());
    }
    let name = part.name;
    let e = match under.as_slice() {
        [e] => *e,
        [] if part.bottom == 0 => {
            ctx.errors.push(error("FLOOR", part.wall.clone(), format!("Building part '{name}' has no ground floor drawn under it. Draw its ground floor, or the exposed, unheated-space or party floor under the building part.")));
            return None;
        }
        // Ours: over a lower storey with floors missing between them, what is under the floor
        // is not known, so it must be drawn (nothing the assessor did not draw is added).
        [] if part.over_gap => {
            ctx.errors.push(error("FLOOR", part.wall.clone(), format!("Building part '{name}' starts on {} over a lower storey, with no walls on the floors between them and no floor drawn under it. Draw its floor (an exposed floor, or a floor over an unheated space), or draw the walls of the floors between.", floor_label(part.level))));
            return None;
        }
        [] => {
            ctx.notices.push(notice(&part.wall, format!("Building part '{name}' starts on {} with no floor drawn under it, so its floor is over outside air.", floor_label(part.level))));
            let key = setting_construction(ctx, "above_external_area_floor");
            return Some(
                json!({"floor_type": "not next to ground (external)", "construction": key}),
            );
        }
        many if one_floor(many) => {
            // Ours: floors `split` leaves under one part (floors HEMIE takes as one, floors drawn
            // over one another, or floors under the room in the roof with no outside wall between
            // them) give it the largest; one of another kind is reported.
            let largest = taken.expect("floors");
            let others: Vec<&str> = many
                .iter()
                .filter(|e| floor_key(e) != floor_key(largest))
                .map(|e| e.name)
                .collect();
            if !others.is_empty() {
                let kind = largest
                    .text("floor_type")
                    .map_or("its type".to_string(), crate::metadata_labels::value_words)
                    .to_lowercase();
                ctx.notices.push(notice(&largest.path(), format!("Building part '{name}' has floors {} that differ. HEM:EPC takes one floor per building part, so {} goes as '{}' does: {kind}.", quoted(&many.iter().map(|e| e.name).collect::<Vec<_>>()), quoted(&others), largest.name)));
            }
            largest
        }
        many => {
            ctx.errors.push(error("FLOOR", many[0].path(), format!("Building part '{name}' has floors {} under it. HEM:EPC gives each building part one floor. Draw one floor under the building part.", quoted(&many.iter().map(|e| e.name).collect::<Vec<_>>()))));
            return None;
        }
    };
    match e.ty {
        "BuildingElementGround" => ground_floor(ctx, e, part, ground_total),
        "BuildingElementOpaque" => {
            let key = ctx.construction("above_external_area_floor", &[e], &[]);
            Some(ctx.with_age_band(
                &[e],
                json!({"floor_type": "not next to ground (external)", "construction": key}),
            ))
        }
        "BuildingElementAdjacentUnconditionedSpace_Simple" => {
            let Some(space) = e.text("adjacent_space_type") else {
                ctx.errors.push(error("FLOOR", format!("{}/adjacent_space_type", e.path()), format!("Floor '{}' is over an unheated space but does not state which. Choose its unheated space type: corridor, garage, roof void or stairwell.", e.name)));
                return None;
            };
            let key = ctx.construction("above_internal_unconditioned_area_floor", &[e], &[]);
            Some(ctx.with_age_band(
                &[e],
                json!({"floor_type": "not next to ground (unconditioned)", "adjacent_space": space, "construction": key}),
            ))
        }
        _ => {
            let key = party_construction(ctx, "party_floor", &[e]);
            Some(ctx.with_age_band(&[e], json!({"floor_type": "party", "construction": key})))
        }
    }
}

/// method-note: epc-shapes-not-taken. Engine limit (DESNZ question E145): HEMIE works out the
/// U-value of a slab or suspended floor that states none from its own part's area, perimeter and
/// walls (`building_part.py`), and on a small part it is too high for HEM: under a suspended floor
/// whatever the insulation, and under a slab at nearly every thickness of it. Said on the floor type, rather than when the run stops. None when the floor runs, is a basement,
/// or has walls that do not say (a conservatory's glazing, or a fault named on the wall): the run
/// still names it.
///
/// method-note: epc-wall-over-conservatory. HEMIE counts a wall over a conservatory in the floor's exposed perimeter,
/// though the floor has no outside edge there. So a floor beside one goes with the U-value HEMIE works out for the
/// perimeter without that wall, in a construction of its own: `new_construction` says that no other element has the
/// one it came with. A floor that states a U-value keeps it, and so does a basement.
fn own_ground_floor_u(
    ctx: &mut Ctx,
    g: &El,
    part: &PartFloor,
    floor: &mut Value,
    new_construction: bool,
) -> Option<String> {
    let floor_type = floor["floor_type"].as_str()?;
    let suspended = floor_type == "suspended";
    if !suspended && !floor_type.starts_with("slab") {
        return None;
    }
    let construction = &ctx.constructions.by_name[floor["construction"].as_str()?];
    if construction.get("u_value").is_some() {
        // A stated U-value too high for the floor is `epc-floor-u-value-limit`.
        return None;
    }
    let (band, region) = (part.dwelling.0?, part.dwelling.1?);
    let (mut area, mut perimeter) = (signed_area(part.ring).abs(), 0.0);
    let mut over_conservatory = false;
    let (mut length, mut u_by_length, mut thickness_by_length) = (0.0, 0.0, 0.0);
    for w in part.walls {
        if w["storey_index"] != 0 || w["wall_type"] == "party" {
            continue;
        }
        if !matches!(w["wall_type"].as_str()?, "external" | "sheltered") {
            return None;
        }
        let wall_band = w["age_band"].as_str().unwrap_or(band);
        let mut add = |key: &Value, band: &str, along: f64| {
            let c = ctx.constructions.by_name.get(key.as_str()?)?;
            let mean = engine_facts::wall(c, band, region)?;
            length += along;
            u_by_length += mean.u_value * along;
            thickness_by_length += mean.thickness * along;
            Some(())
        };
        let edge = w["floorplan_index"].as_u64()? as usize;
        if (part.over_conservatory)(edge) {
            over_conservatory = true;
            continue;
        }
        let mut along = envelope::edge_length(part.ring, edge) - (part.no_wall)(edge);
        if let Some(bay) = w.get("bay_window").filter(|b| b.is_object()) {
            let plan = envelope::bay_plan(bay).ok()?;
            let round = plan.facet + 2.0 * plan.side;
            area += plan.footprint;
            perimeter += round;
            along -= plan.opening_width;
            let own = bay.get("wall_construction").filter(|c| !c.is_null());
            let bay_band = bay["age_band"].as_str().unwrap_or(wall_band);
            add(own.unwrap_or(&w["construction"]), bay_band, round)?;
        }
        perimeter += along;
        add(&w["construction"], wall_band, along)?;
    }
    let walls = engine_facts::WallMean {
        u_value: u_by_length / length,
        thickness: thickness_by_length / length,
    };
    let r = floor_resistance(construction, floor_type, floor_band(ctx, g).as_deref())?;
    let shelter = wind_sheltering_level(&ctx.model["InfiltrationVentilation"]);
    let own = engine_facts::ground_floor_u_value(suspended, area, perimeter, &walls, shelter, r);
    if own.u_value < own.limit {
        if over_conservatory {
            let mut with_u = construction.as_object()?.clone();
            with_u.insert("u_value".into(), json!((own.u_value * 1e6).round() / 1e6));
            if new_construction {
                let key = floor["construction"].as_str().unwrap_or_default();
                ctx.constructions.by_name.remove(key);
            }
            let key = ctx.constructions.add(with_u);
            let from = ctx.constructions.from_elements.entry(key.clone());
            from.or_default().insert(g.path());
            floor["construction"] = json!(key);
        }
        return None;
    }
    // Rounded down, so that the value it names is one HEM takes.
    let most = (own.limit * 100.0).floor() / 100.0;
    Some(format!("Ground floor '{}' is too small for HEM:EPC to calculate its U-value. HEM:EPC finds the U-value from the area and outside walls of the floor's building part ({area:.2} m² and {perimeter:.2} m), and cannot calculate this shape yet. If the floor has a documented U-value, enter the U-value: HEM:EPC takes {most:.2} W/m²K or less here.", g.name))
}

fn ground_floor(ctx: &mut Ctx, g: &El, part: &PartFloor, ground_total: f64) -> Option<Value> {
    // Ours: a dwelling whose base storey is above the ground has no floor on the ground.
    if let Some(storey) = super::base_storey(ctx.model).filter(|s| *s > 0) {
        ctx.errors.push(error("FLOOR", g.path(), format!("Ground floor '{}' is on the ground, but the storey of dwelling is {} (Global Settings > Property; 1 is the ground storey). Draw the party floor, exposed floor or floor over an unheated space under the dwelling instead, or correct the storey of dwelling.", g.name, storey + 1)));
        return None;
    }
    // Engine limit (DESNZ question E135): HEMIE divides by the exposed perimeter of the floor's
    // part alone, so a part with no outside wall on its lowest storey stops the run.
    // method-note: epc-shapes-not-taken
    if !part.outside_wall {
        ctx.errors.push(error("FLOOR_NO_OUTSIDE_WALL", g.path(), format!("Ground floor '{}' has no outside wall around it: the walls around it are party walls or walls to other building parts. HEM:EPC finds the heat loss of a ground floor from the outside walls of its building part, so HEM:EPC cannot calculate this shape yet.", g.name)));
        return None;
    }
    let constructions = ctx.constructions.by_name.len();
    let mut floor = floor(ctx, g, ground_total)?;
    let new_construction = ctx.constructions.by_name.len() > constructions;
    if let Some(u) = own_ground_floor_u(ctx, g, part, &mut floor, new_construction) {
        ctx.errors
            .push(error("FLOOR", format!("{}/floor_type", g.path()), u));
    }
    let basement = floor["floor_type"].as_str().unwrap_or_default().to_string();
    if !basement.ends_with("basement") {
        return Some(floor);
    }
    // Derived from the model: the basement measurements the element or the model setting
    // states. Unstated ones take HEMIE's DESNZ defaults for the depth descriptor, reported.
    let descriptor = g
        .text("basement_depth_descriptor")
        .map(str::to_string)
        .or_else(|| {
            ctx.settings
                .raw(&format!("{SETTING}basement_depth_descriptor"))
                .and_then(Value::as_str)
                .map(str::to_string)
        });
    if let Some(descriptor) = &descriptor {
        floor["basement_depth_descriptor"] = json!(descriptor);
    }
    let mut defaulted = Vec::new();
    let mut fields = vec!["depth_basement_floor"];
    if basement == "unheated basement" {
        fields.extend(["height_basement_walls", "basement_air_volume"]);
    }
    for key in fields {
        // A fully underground basement's walls are 0 m above the ground.
        let drawn = (key == "depth_basement_floor")
            .then(|| part.basement.and_then(|b| b.depth))
            .flatten();
        match g
            .num(key)
            .filter(|v| *v > 0.0 || (key == "height_basement_walls" && *v == 0.0))
            .or(drawn)
        {
            Some(v) => floor[key] = json!(v),
            None => defaulted.push(key),
        }
    }
    // DESNZ-defined: a heated basement's heat capacity comes from the floor above it unless its
    // construction states one; derived from the model, that floor is the lowest storey.
    let key = floor["construction"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let stated = ctx.constructions.by_name[&key]
        .get("areal_heat_capacity")
        .is_some();
    if basement == "heated basement" && !stated {
        let perimeter: f64 = edges(part.ring).map(|(a, b)| dist(a, b)).sum();
        floor["floor_above_basement_area"] = json!(signed_area(part.ring));
        floor["floor_above_basement_perimeter"] = json!(perimeter);
    }
    if !defaulted.is_empty() {
        ctx.notices.push(notice(
            &g.path(),
            format!(
                "Basement '{}' states no {}, so it uses the defaults for a {} basement.",
                g.name,
                defaulted.join(" or "),
                descriptor.as_deref().unwrap_or("partially underground")
            ),
        ));
    }
    Some(floor)
}

/// Drawn floors that are no building part's floor fail naming the floor, and so does a ceiling to an unheated space:
/// HEMIE's roof types have none (`roof.py`), so its heat loss is the roof's over it.
pub(super) fn unused_floors(ctx: &mut Ctx, els: &[El], used: &BTreeSet<&str>) {
    let up = |e: &El| {
        crate::builder::pitch_facing(e.num("pitch").unwrap_or(0.0))
            == crate::builder::PitchFacing::Up
    };
    for e in (els.iter())
        .filter(|e| horizontal(e, "BuildingElementAdjacentUnconditionedSpace_Simple") && up(e))
    {
        ctx.errors.push(error("ROOF", e.path(), format!("HEM:EPC does not take a ceiling to an unheated space. Delete ceiling '{}' and give the roof above the same insulation.", e.name)));
    }
    for e in els
        .iter()
        .filter(|e| (is_raised_floor(e) || is_ground(e)) && !used.contains(e.name))
    {
        ctx.errors.push(error("FLOOR", e.path(), format!("Floor '{}' on {} is under no building part's lowest storey. HEM:EPC gives each building part one floor, under its lowest storey. Move the floor under its storey, or delete the floor.", e.name, floor_label(e.level))));
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::*;
    use super::*;

    const NON_EXPOSED: &str =
        "Non-Exposed Elements\nName,Zone,Type,area,pitch,width,height,base_height,parent_element,coords,extra_json";

    fn coords(level: i64, pts: &[P]) -> String {
        pts.iter()
            .map(|p| format!("{},{},{level}", p[0], p[1]))
            .collect::<Vec<_>>()
            .join("|")
    }

    fn party_plane(name: &str, level: i64, pitch: f64, extra: &str) -> String {
        format!(
            "{name},Z,BuildingElementAdjacentConditionedSpace,48,{pitch},,,,,\"{}\",\"{{\"\"_vulcan_ui_party_element\"\":true{extra}}}\"",
            coords(level, &BOX)
        )
    }

    fn flat_model(storey: i64) -> Value {
        let mut model = full_input();
        model["InfiltrationVentilation"]
            .as_object_mut()
            .unwrap()
            .remove("ventilation_zone_base_height");
        model["General"] = json!({"build_type": "flat", "storey_of_dwelling": storey});
        model
    }

    fn shifted(by: P) -> Vec<P> {
        BOX.iter().map(|p| [p[0] + by[0], p[1] + by[1]]).collect()
    }

    /// A floor drawn 0.2 m off an outline with a 0.24 m wall (a step, a corner cut off, a narrow
    /// bay): one corner snaps onto the outline and the next does not, so a floor edge crosses an
    /// edge between corners. The floor is still the part's ground floor.
    #[test]
    fn a_floor_drawn_off_a_short_wall_is_still_under_its_part() {
        let outlines: [&[P]; 3] = [
            &[
                [0.0, 0.0],
                [8.0, 0.0],
                [8.0, 6.0],
                [4.0, 6.0],
                [4.0, 5.76],
                [0.0, 5.76],
            ],
            &[[0.0, 0.0], [8.0, 0.0], [8.0, 6.0], [0.17, 6.0], [0.0, 5.83]],
            &[
                [0.0, 0.0],
                [8.0, 0.0],
                [8.0, 6.0],
                [4.24, 6.0],
                [4.24, 7.0],
                [4.0, 7.0],
                [4.0, 6.0],
                [0.0, 6.0],
            ],
        ];
        for outline in outlines {
            let floor: Vec<P> = outline.iter().map(|p| [p[0] + 0.2, p[1] + 0.2]).collect();
            let mut exposed = box_walls(outline, &[0, 1]);
            exposed.extend(gable_roof());
            let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&floor)));
            assert!(errors.is_empty(), "{outline:?}: {errors:#?}");
        }
    }

    /// A storey drawn 0.15, 0.25 or 0.5 m off the one below, beside a short wall: where one corner
    /// snaps onto the lower outline and the next does not, a plan cell narrower than the drawing
    /// tolerance is left. It joins its neighbour and is no building part of its own. Wider pieces,
    /// the overhang and the strip not under it, stay. No area is lost.
    #[test]
    fn a_cell_narrower_than_the_tolerance_joins_its_neighbour() {
        let outlines: [&[P]; 2] = [
            &[
                [0.0, 0.0],
                [8.0, 0.0],
                [8.0, 6.0],
                [4.0, 6.0],
                [4.0, 5.76],
                [0.0, 5.76],
            ],
            &[
                [0.0, 0.0],
                [8.0, 0.0],
                [8.0, 6.0],
                [4.24, 6.0],
                [4.24, 7.0],
                [4.0, 7.0],
                [4.0, 6.0],
                [0.0, 6.0],
            ],
        ];
        let width = |c: &[P]| 2.0 * signed_area(c) / edges(c).map(|(a, b)| dist(a, b)).sum::<f64>();
        for lower in outlines {
            for d in [0.15, 0.25, 0.5] {
                let mut upper: Vec<P> = lower.iter().map(|p| [p[0] + d, p[1] + d]).collect();
                super::super::snap_onto(&mut upper, lower);
                let cells = faces(&[lower.to_vec(), upper]).unwrap();
                let (joined, kept) = join_thin_cells(&cells);
                assert!(kept.is_empty());
                // At 0.15 m the snap leaves a sliver; the wider offsets leave none.
                let slivers = cells
                    .iter()
                    .filter(|c| width(c) <= GEOMETRY.outline_tol_m)
                    .count();
                assert_eq!(slivers > 0, d == 0.15, "{lower:?} {d}");
                assert_eq!(joined.len(), cells.len() - slivers, "{lower:?} {d}");
                assert!(
                    joined
                        .iter()
                        .all(|(c, _)| width(c) > GEOMETRY.outline_tol_m),
                    "{joined:?}"
                );
                let total: f64 = joined.iter().map(|(c, _)| signed_area(c)).sum();
                let drawn: f64 = cells.iter().map(|c| signed_area(c)).sum();
                assert!((total - drawn).abs() < 1e-9, "{lower:?} {d}");
            }
        }
    }

    fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Vec<P> {
        vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
    }

    /// Two slivers side by side: the outer one joins the wide piece through the inner one.
    #[test]
    fn a_chain_of_slivers_joins_the_wide_piece() {
        let cells = [
            rect(0.0, 2.05, 4.0, 2.1),
            rect(0.0, 2.0, 4.0, 2.05),
            rect(0.0, 0.0, 4.0, 2.0),
        ];
        let (joined, kept) = join_thin_cells(&cells);
        assert!(kept.is_empty());
        assert_eq!(joined.len(), 1, "{joined:?}");
        assert_eq!(joined[0].1, 2);
        assert!((signed_area(&joined[0].0) - 8.4).abs() < 1e-9);
    }

    /// A sliver with an equal edge on two pieces joins the larger one, whatever their order.
    #[test]
    fn a_sliver_between_two_pieces_joins_the_larger() {
        let (small, sliver, large) = (
            rect(0.0, 0.0, 4.0, 1.0),
            rect(0.0, 1.0, 4.0, 1.05),
            rect(0.0, 1.05, 4.0, 3.0),
        );
        for cells in [
            [small.clone(), sliver.clone(), large.clone()],
            [large.clone(), sliver.clone(), small.clone()],
        ] {
            let (joined, _) = join_thin_cells(&cells);
            let grown = joined
                .iter()
                .find(|(c, _)| signed_area(c) > 7.9)
                .expect("joined");
            assert!((signed_area(&grown.0) - 8.0).abs() < 1e-9, "{joined:?}");
        }
    }

    /// A sliver that closes a gap would leave a hole in the joined piece: both stay as they are,
    /// and the sliver is reported.
    #[test]
    fn a_sliver_that_would_close_a_hole_stays_and_is_reported() {
        let u = vec![
            [0.0, 0.0],
            [3.0, 0.0],
            [3.0, 3.0],
            [2.0, 3.0],
            [2.0, 2.95],
            [2.0, 1.0],
            [1.0, 1.0],
            [1.0, 2.95],
            [1.0, 3.0],
            [0.0, 3.0],
        ];
        let cells = [u, rect(1.0, 2.95, 2.0, 3.0)];
        let (joined, kept) = join_thin_cells(&cells);
        assert_eq!(joined.len(), 2, "{joined:?}");
        assert_eq!(kept, vec![vec![1]]);
    }

    /// The strip of the hole case is named by the outlines whose edges bound it: F1 across its
    /// top and F2 down its sides. F3, 0.05 m away, only passes near it. Without F1, F2 alone
    /// bounds it, and the message has no storey below.
    #[test]
    fn a_strip_is_named_by_the_outlines_that_bound_it() {
        let u = vec![
            [0.0, 0.0],
            [3.0, 0.0],
            [3.0, 3.0],
            [2.0, 3.0],
            [2.0, 2.95],
            [2.0, 1.0],
            [1.0, 1.0],
            [1.0, 2.95],
            [1.0, 3.0],
            [0.0, 3.0],
        ];
        let cells = [u.clone(), rect(1.0, 2.95, 2.0, 3.0)];
        let (f1, f3) = (rect(0.0, 0.0, 3.0, 3.0), rect(-0.05, -0.05, 3.05, 3.05));
        let all = [
            ("F1".to_string(), &f1),
            ("F2".to_string(), &u),
            ("F3".to_string(), &f3),
        ];
        let names = strip_names(&cells, &[1], &all);
        assert_eq!(names, ["F1", "F2"]);
        assert!(narrow_strip([1.5, 2.97], &names).contains(
            "the walls of F1 and F2 are less than 0.1 m apart and leave a narrow strip. Draw the walls of each storey on the walls below, or move the walls 0.1 m or more apart."
        ));
        assert_eq!(strip_names(&cells, &[1], &all[1..]), ["F2"]);
    }

    #[test]
    fn a_strip_one_storey_bounds_is_named_without_the_storey_below() {
        assert_eq!(
            narrow_strip([1.0, 2.0], &["F1"]),
            "Around (1.00, 2.00), the walls of F1 leave a strip narrower than 0.1 m. Move the walls 0.1 m or more apart, or join the walls."
        );
    }

    /// A piece beside a room is under another room only where `part_under` puts that room: a room
    /// of another part leaves it beside, whatever its plan overlaps; a room of this part takes the
    /// piece under most of its plan, and a room of no area the piece under its middle.
    #[test]
    fn a_piece_beside_a_room_is_under_another_room_only_where_part_under_puts_it() {
        let part = |x0: f64, x1: f64, beside_room: bool| Part {
            poly: rect(x0, 0.0, x1, 6.0),
            bottom: 0,
            top: 0,
            storeys: Vec::new(),
            heights: Vec::new(),
            ceilings: Vec::new(),
            floor_over: Vec::new(),
            under_room: Vec::new(),
            stepped: Vec::new(),
            column: 0,
            beside_room,
            over_gap: false,
            drawn_base: None,
        };
        let room = |footprint: Vec<P>| RoomAt {
            footprint,
            voids: Vec::new(),
            top: 0,
        };
        let beside = |made: &[Part]| made.iter().map(|p| p.beside_room).collect::<Vec<_>>();
        // Part 0 holds room A over x 0-6 and a piece beside it over x 6-8. Room B straddles: 1.5 m
        // of it (9 m²) is over that piece, but most of it is over part 1, so its part is part 1.
        let rooms = [
            room(rect(0.0, 0.0, 6.0, 6.0)),
            room(rect(6.5, 0.0, 14.0, 6.0)),
        ];
        let mut made = [part(0.0, 6.0, false), part(6.0, 8.0, true)];
        under_other_rooms(&mut made, &rooms, &[Some(0), Some(1)], 0, Some(0));
        assert_eq!(beside(&made), [false, true]);
        // With B's part part 0, the piece under most of its plan is B's.
        let mut made = [part(0.0, 6.0, false), part(6.0, 8.0, true)];
        let rooms = [
            room(rect(0.0, 0.0, 6.0, 6.0)),
            room(rect(6.2, 1.0, 8.0, 5.0)),
        ];
        under_other_rooms(&mut made, &rooms, &[Some(0), Some(0)], 0, Some(0));
        assert_eq!(beside(&made), [false, false]);
        // A room of no more than 0.5 m² is over the piece under its middle.
        let mut made = [part(0.0, 6.0, false), part(6.0, 8.0, true)];
        let rooms = [
            room(rect(0.0, 0.0, 6.0, 6.0)),
            room(rect(7.0, 3.0, 7.5, 3.5)),
        ];
        under_other_rooms(&mut made, &rooms, &[Some(0), Some(0)], 0, Some(0));
        assert_eq!(beside(&made), [false, false]);
        let mut made = [part(0.0, 6.0, false), part(6.0, 8.0, true)];
        let rooms = [
            room(rect(0.0, 0.0, 6.0, 6.0)),
            room(rect(1.0, 3.0, 1.5, 3.5)),
        ];
        under_other_rooms(&mut made, &rooms, &[Some(0), Some(0)], 0, Some(0));
        assert_eq!(beside(&made), [false, true]);
    }

    /// Through `split`: a part 12 x 6 m over three floors, room A over the first (x 0 to 6), so the
    /// floors at x 6 to 9 and 9 to 12 are pieces beside it. Room B, of the same part (`part_under`:
    /// the part is the only one), covers both: both are under B, not beside a room.
    #[test]
    fn a_second_room_over_two_pieces_beside_the_first_is_over_both() {
        let row = |band: &str| -> &'static Row {
            let row: Row = [
                ("floor_type", json!("Slab_no_edge_insulation")),
                ("age_band", json!(band)),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect();
            Box::leak(Box::new(row))
        };
        let floor = |name: &'static str, band: &str, x0: f64, x1: f64| El {
            row: row(band),
            name,
            zone: "z",
            ty: "BuildingElementGround",
            pts: rect(x0, 0.0, x1, 6.0),
            level: 0,
        };
        let els = [
            floor("A", "B", 0.0, 6.0),
            floor("B", "D", 6.0, 9.0),
            floor("C", "K", 9.0, 12.0),
        ];
        let empty: &'static Row = Box::leak(Box::new(Row::new()));
        let outline = rect(0.0, 0.0, 12.0, 6.0);
        let sides: Vec<El> = (0..4)
            .map(|k| El {
                row: empty,
                name: "wall",
                zone: "z",
                ty: "BuildingElementOpaque",
                pts: vec![outline[k], outline[(k + 1) % 4]],
                level: 0,
            })
            .collect();
        let walls: Vec<(&El, Kind)> = sides.iter().map(|w| (w, Kind::External)).collect();
        let part = || Part {
            poly: outline.clone(),
            bottom: 0,
            top: 0,
            storeys: Vec::new(),
            heights: Vec::new(),
            ceilings: Vec::new(),
            floor_over: Vec::new(),
            under_room: Vec::new(),
            stepped: Vec::new(),
            column: 0,
            beside_room: false,
            over_gap: false,
            drawn_base: None,
        };
        let room = |footprint: Vec<P>| RoomAt {
            footprint,
            voids: Vec::new(),
            top: 0,
        };
        let beside = |rooms: &[RoomAt]| {
            let (parts, _) = split(&els, &walls, vec![part()], 0, None, rooms, &[]);
            let mut pieces: Vec<(f64, bool)> = (parts.iter())
                .map(|p| {
                    (
                        extent_along(p.poly.iter().copied(), [1.0, 0.0]).0,
                        p.beside_room,
                    )
                })
                .collect();
            pieces.sort_by(|a, b| a.0.total_cmp(&b.0));
            pieces.into_iter().map(|(_, b)| b).collect::<Vec<_>>()
        };
        assert_eq!(
            beside(&[room(rect(0.0, 0.0, 6.0, 6.0))]),
            [false, true, true]
        );
        let rooms = [
            room(rect(0.0, 0.0, 6.0, 6.0)),
            room(rect(5.0, 0.0, 11.0, 6.0)),
        ];
        assert_eq!(beside(&rooms), [false, false, false]);
    }

    /// A raised part sits at the drawn floor level: the drawn heights of the storeys below it,
    /// whatever their ceilings. Under a room in the roof, the top storey's ceiling leaves out the
    /// floor zone, but the floor beside it is still at its wall height.
    #[test]
    fn a_raised_part_sits_on_the_drawn_heights_below_it() {
        let part = |bottom, top, heights: Vec<f64>, ceilings: Vec<f64>, x: f64| Part {
            poly: vec![[x, 0.0], [x + 3.0, 0.0], [x + 3.0, 3.0], [x, 3.0]],
            bottom,
            top,
            storeys: Vec::new(),
            heights,
            ceilings,
            floor_over: Vec::new(),
            under_room: Vec::new(),
            stepped: Vec::new(),
            column: 0,
            beside_room: false,
            over_gap: false,
            drawn_base: None,
        };
        let under_room = part(0, 0, vec![2.8], vec![2.55], 0.0);
        let raised = part(1, 1, vec![2.4], vec![2.4], 3.0);
        assert_eq!(base_heights(&[under_room, raised], 0.5), Ok(vec![0.5, 3.3]));
        let two = part(0, 1, vec![2.65, 2.4], vec![2.4, 2.4], 0.0);
        let over = part(2, 2, vec![2.4], vec![2.4], 3.0);
        assert_eq!(base_heights(&[two, over], 0.0), Ok(vec![0.0, 5.05]));
        // Beside a nearer one-storey part under a roof (a taller vaulted extension) and a part
        // with a floor over its storey, it sits on the latter.
        let mut vaulted = part(0, 0, vec![3.2], vec![3.2], 3.0);
        vaulted.floor_over = vec![false];
        let mut house = part(0, 1, vec![2.65, 2.4], vec![2.4, 2.4], -6.0);
        house.floor_over = vec![true, false];
        let raised = part(1, 1, vec![2.4], vec![2.4], 6.0);
        assert_eq!(
            base_heights(&[vaulted, house, raised], 0.0),
            Ok(vec![0.0, 0.0, 2.65])
        );
        // With no part on the floor below, the base its walls state, clear of the part under it.
        let stack = |base: Option<Result<f64, (f64, f64)>>| {
            let mut high = part(2, 2, vec![2.4], vec![2.4], 0.0);
            high.drawn_base = base;
            base_heights(&[part(0, 0, vec![2.8], vec![2.8], 0.0), high], 0.0)
        };
        assert_eq!(stack(None), Err(NoBase::Blank(1)));
        assert_eq!(
            stack(Some(Err((5.6, 5.8)))),
            Err(NoBase::Differ(1, 5.6, 5.8))
        );
        assert_eq!(stack(Some(Ok(5.6))), Ok(vec![0.0, 5.6]));
        assert_eq!(stack(Some(Ok(3.05))), Ok(vec![0.0, 3.05]));
        let low = NoBase::Low {
            part: 1,
            under: 0,
            base: 3.0,
            top: 2.8,
            on: None,
        };
        assert_eq!(stack(Some(Ok(3.0))), Err(low));
        assert_eq!(least_base(2.8), 3.05);
        // At the limit, the verdict is HEMIE's to the bit (each case checked with HEMIE's sum in
        // CPython 3.12; a plain sum of the ceilings, or a running sum, gives the other verdict).
        // The part under it starts at the dwelling's base, 0.3 m; the part over it has no part on
        // the floor under it, so it starts at its walls' base.
        let at_limit = |ceilings: Vec<f64>, base: f64| {
            let n = ceilings.len();
            let mut under = part(
                0,
                n - 1,
                ceilings.iter().map(|c| c + 0.25).collect(),
                ceilings,
                0.0,
            );
            under.floor_over = vec![true; n];
            under.floor_over[n - 1] = false;
            let mut over = part(n + 1, n + 1, vec![2.4], vec![2.4], 0.0);
            over.drawn_base = Some(Ok(base));
            base_heights(&[under, over], 0.3)
        };
        assert_eq!(at_limit(vec![2.99, 2.46, 2.78], 9.28), Ok(vec![0.3, 9.28]));
        assert_eq!(
            at_limit(vec![2.78, 2.21, 2.95, 2.37], 11.61),
            Ok(vec![0.3, 11.61])
        );
        let refused = at_limit(vec![2.48, 2.41, 2.35], 8.29);
        assert!(
            matches!(refused, Err(NoBase::Low { top, .. }) if least_base(top) == 8.3),
            "{refused:?}"
        );
        // Python's compensated sum, not a running one.
        assert_eq!(python_sum([0.1; 10]), 1.0);
        assert_ne!([0.1_f64; 10].iter().sum::<f64>(), 1.0);
        assert_eq!(least_base(2.801), 3.06);
        // On the storeys of a part beside it, it must still clear a taller part under it.
        let mut over = part(2, 2, vec![2.4], vec![2.4], 0.0);
        over.drawn_base = Some(Ok(9.0));
        let parts = [
            part(0, 0, vec![5.4], vec![5.4], 0.0),
            part(0, 1, vec![2.7, 2.7], vec![2.45, 2.7], 3.0),
            over,
        ];
        let low = NoBase::Low {
            part: 2,
            under: 0,
            base: 5.4,
            top: 5.4,
            on: Some(1),
        };
        assert_eq!(base_heights(&parts, 0.0), Err(low));
    }

    #[test]
    fn a_floor_drawn_beside_the_floor_below_is_a_raised_part_over_outside_air() {
        let beside = shifted([20.0, 0.0]);
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend(box_walls(&beside, &[1]));
        exposed.push(plane("Roof 0", 1, &BOX, 0.0, 0.0, false));
        exposed.push(plane("Roof 1", 2, &beside, 0.0, 0.0, false));
        let (model, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = &model["Zone"]["building_parts"];
        assert_eq!(parts["Main"]["storeys"].as_array().unwrap().len(), 1);
        assert!(parts["Main"].get("base_height").is_none());
        let raised = &parts["Extension 1"];
        assert_eq!(raised["base_height"], 2.8);
        assert_eq!(
            raised["floor"]["floor_type"],
            "not next to ground (external)"
        );
        assert_eq!(raised["walls"][0]["storey_index"], 0);
        assert_eq!(raised["roof"]["roof_type"], "Unknown Flat");
        assert!(notices.iter().any(|n| n
            .message
            .contains("starts on F2 with no floor drawn under it")));
    }

    #[test]
    fn an_overhang_is_its_own_part_over_its_drawn_exposed_floor() {
        let upper: [P; 4] = [[0.0, 0.0], [8.0, 0.0], [8.0, 8.0], [0.0, 8.0]];
        let overhang: [P; 4] = [[0.0, 6.0], [8.0, 6.0], [8.0, 8.0], [0.0, 8.0]];
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend(box_walls(&upper, &[1]));
        exposed.push(plane("Roof main", 2, &BOX, 0.0, 0.0, false));
        exposed.push(plane("Roof over", 2, &overhang, 0.0, 0.0, false));
        exposed.push(plane("Soffit", 1, &overhang, 180.0, 0.0, false));
        let (model, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = &model["Zone"]["building_parts"];
        assert_eq!(parts["Main"]["storeys"].as_array().unwrap().len(), 2);
        let over = &parts["Soffit"];
        assert_eq!(over["base_height"], 2.8);
        assert_eq!(over["floor"]["floor_type"], "not next to ground (external)");
        // Three walls: the edge over the main part's storey has none.
        assert_eq!(over["walls"].as_array().unwrap().len(), 3);
        assert!(!notices.iter().any(|n| n.message.contains("no floor drawn")));
    }

    #[test]
    fn a_flat_takes_its_party_floor_and_party_ceiling() {
        let text = csv(
            SETTINGS,
            &box_walls(&BOX, &[0]),
            &format!(
                "{NON_EXPOSED}\n{}\n{}",
                party_plane("Party floor", 0, 180.0, ""),
                party_plane(
                    "Party ceiling",
                    1,
                    0.0,
                    ",\"\"construction_weight\"\":\"\"heavy (concrete)\"\""
                ),
            ),
        );
        // The base height goes on Geometry only, as HEMIE estimates it from the base storey
        // (two storeys of 2.45 m below the third), or as stated.
        for (storey, stated, base) in [(2, None, 2.45), (3, None, 4.9), (3, Some(7.0), 7.0)] {
            let mut flat = flat_model(storey);
            if let Some(height) = stated {
                flat["InfiltrationVentilation"]["ventilation_zone_base_height"] = json!(height);
            }
            let (model, errors, _) = run_on(&text, flat);
            assert!(errors.is_empty(), "{errors:#?}");
            assert_eq!(model["Zone"]["ventilation_zone_base_height"], base);
            assert!(model["Zone"].get("base_storey_of_dwelling").is_none());
            let ventilation = &model["InfiltrationVentilation"];
            assert!(ventilation.get("ventilation_zone_base_height").is_none());
            assert!(ventilation.get("base_storey_of_dwelling").is_none());
        }
        let (model, errors, notices) = run_on(&text, flat_model(3));
        assert!(errors.is_empty(), "{errors:#?}");
        let zone = &model["Zone"];
        let main = &zone["building_parts"]["Main"];
        assert_eq!(main["floor"]["floor_type"], "party");
        assert_eq!(main["roof"]["roof_type"], "Party");
        let constructions = &zone["constructions"];
        assert_eq!(
            constructions[main["roof"]["construction"].as_str().unwrap()],
            json!({"construction_type": "party_ceiling", "construction_weight": "heavy (concrete)"})
        );
        assert_eq!(
            constructions[main["floor"]["construction"].as_str().unwrap()],
            json!({"construction_type": "party_floor"})
        );
        assert!(notices.iter().any(|n| n
            .message
            .contains("'Party floor' states no construction weight")));
    }

    #[test]
    fn a_floor_over_an_unheated_space_takes_hemies_heat_capacity() {
        let floor = |space: &str| {
            format!(
                "Over,Z,BuildingElementAdjacentUnconditionedSpace_Simple,48,180,,,,,\"{}\",\"{{\"\"adjacent_space_type\"\":\"\"{space}\"\",\"\"areal_heat_capacity\"\":50000}}\"",
                coords(0, &BOX)
            )
        };
        for (space, capacity) in [("garage", None), ("corridor", None)] {
            let text = csv(
                SETTINGS,
                &box_walls(&BOX, &[0]),
                &format!(
                    "{NON_EXPOSED}\n{}\n{}",
                    floor(space),
                    party_plane("Party ceiling", 1, 0.0, "")
                ),
            );
            let (model, errors, _) = run_on(&text, flat_model(2));
            assert!(errors.is_empty(), "{errors:#?}");
            let zone = &model["Zone"];
            let main = &zone["building_parts"]["Main"];
            assert_eq!(main["floor"]["adjacent_space"], space);
            let construction =
                &zone["constructions"][main["floor"]["construction"].as_str().unwrap()];
            // The element's own value is set aside either way.
            assert_eq!(
                construction["areal_heat_capacity"].as_f64(),
                capacity,
                "{construction}"
            );
        }
    }

    #[test]
    fn party_ceilings_over_one_part_agree_on_their_construction_weight() {
        let text = csv(
            SETTINGS,
            &box_walls(&BOX, &[0]),
            &format!(
                "{NON_EXPOSED}\n{}\n{}\n{}",
                party_plane("Party floor", 0, 180.0, ""),
                party_plane(
                    "Ceiling A",
                    1,
                    0.0,
                    ",\"\"construction_weight\"\":\"\"heavy (concrete)\"\""
                ),
                party_plane("Ceiling B", 1, 0.0, ""),
            ),
        );
        let (_, errors, _) = run_on(&text, flat_model(3));
        assert!(
            errors.iter().any(|e| e
                .message
                .contains("HEM:EPC gives 'Ceiling A', 'Ceiling B' one construction weight")),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_ground_floor_under_a_flat_above_the_ground_fails_naming_it() {
        let text = csv(
            SETTINGS,
            &box_walls(&BOX, &[0]),
            &format!(
                "{}\n\n{NON_EXPOSED}\n{}",
                ground(&BOX),
                party_plane("Party ceiling", 1, 0.0, "")
            ),
        );
        let (_, errors, _) = run_on(&text, flat_model(3));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(errors[0].path.ends_with("/Floor"));
        assert!(errors[0].message.contains("storey of dwelling is 3"));
    }

    fn basement(floor_type: &str, extra: &str) -> String {
        ground(&BOX).replace(
            "floor_type,coords\nFloor,Z,BuildingElementGround,48,Slab_no_edge_insulation,",
            &format!("floor_type,depth_basement_floor,extra_json,coords\nFloor,Z,BuildingElementGround,48,{floor_type},2.0,\"{extra}\","),
        )
    }

    #[test]
    fn an_unheated_basement_takes_what_the_assessor_states() {
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.push(plane("Roof", 1, &BOX, 0.0, 0.0, false));
        let text = csv(
            SETTINGS,
            &exposed,
            &basement(
                "Unheated_basement",
                r#"{""basement_depth_descriptor"":""fully underground""}"#,
            ),
        );
        let (model, errors, notices) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        let floor = &model["Zone"]["building_parts"]["Main"]["floor"];
        assert_eq!(floor["floor_type"], "unheated basement");
        assert_eq!(floor["depth_basement_floor"], 2.0);
        assert_eq!(floor["basement_depth_descriptor"], "fully underground");
        assert!(floor.get("height_basement_walls").is_none());
        assert!(notices.iter().any(|n| n.message.contains(
            "states no height_basement_walls or basement_air_volume, so it uses the defaults for a fully underground basement"
        )));
    }

    #[test]
    fn a_heated_basement_takes_its_depth_and_the_floor_above_it() {
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.push(plane("Roof", 1, &BOX, 0.0, 0.0, false));
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &basement("Heated_basement", "{}")));
        assert!(errors.is_empty(), "{errors:#?}");
        let floor = &model["Zone"]["building_parts"]["Main"]["floor"];
        assert_eq!(floor["floor_type"], "heated basement");
        assert_eq!(floor["depth_basement_floor"], 2.0);
        assert_eq!(floor["floor_above_basement_area"], 48.0);
        assert_eq!(floor["floor_above_basement_perimeter"], 28.0);
    }

    /// The editor draws a basement as floor 0 with its walls starting at minus the depth.
    fn editor_basement(floor_type: &str) -> String {
        let mut exposed: Vec<String> = box_walls(&BOX, &[0])
            .into_iter()
            .map(|w| w.replace(",90,1,2.8,0,0,", ",90,1,2.8,0,-2,"))
            .collect();
        exposed.extend(box_walls(&BOX, &[1]));
        exposed.push(plane("Roof", 2, &BOX, 0.0, 0.0, false));
        // The front door is in floor 1, the lowest storey above the ground.
        csv(SETTINGS, &exposed, &basement(floor_type, "{}"))
            .replace(",W00,\"3.5,0,0|4.5,0,0\"", ",W10,\"3.5,0,1|4.5,0,1\"")
    }

    #[test]
    fn the_editors_basement_drawing_is_the_floor_of_floor_1() {
        let (model, errors, notices) = run(&editor_basement("Heated_basement"));
        assert!(errors.is_empty(), "{errors:#?}");
        let main = &model["Zone"]["building_parts"]["Main"];
        assert_eq!(main["storeys"].as_array().unwrap().len(), 1);
        assert_eq!(main["walls"].as_array().unwrap().len(), 4);
        assert_eq!(main["walls"][0]["storey_index"], 0);
        let floor = &main["floor"];
        assert_eq!(floor["floor_type"], "heated basement");
        assert_eq!(floor["depth_basement_floor"], 2.0);
        assert_eq!(floor["floor_above_basement_area"], 48.0);
        assert!(notices
            .iter()
            .any(|n| n.message.contains("floor of F2, its lowest storey")));
    }

    #[test]
    fn walls_below_the_ground_with_no_basement_floor_fail_naming_them() {
        let text = editor_basement("Heated_basement")
            .replace(",Heated_basement,", ",Slab_no_edge_insulation,");
        let (_, errors, _) = run(&text);
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0].message.contains("Walls 'W00', 'W01', 'W02', 'W03' on F1 are below the ground, but F1 has no basement floor"),
            "{}",
            errors[0].message
        );
    }

    /// A heated basement as the editor writes it (geometry editor `generateCSV`): floor F0
    /// "Basement 1" is canvas floor -1, and the walls take the base height the editor's reset
    /// gives walls on a basement floor (`basementExternalWallBaseHeightTargetM`, minus the depth).
    const EDITOR_BASEMENT_WALLS: &str = r#"B0,Z,BuildingElementOpaque,20,90,8,2.5,,-2.5,,FALSE,,"0.000,0.000,-1.000|8.000,0.000,-1.000","{""_name_auto_sync"":false}"
B1,Z,BuildingElementOpaque,15,90,6,2.5,,-2.5,,FALSE,,"8.000,0.000,-1.000|8.000,6.000,-1.000","{""_name_auto_sync"":false}"
B2,Z,BuildingElementOpaque,20,90,8,2.5,,-2.5,,FALSE,,"8.000,6.000,-1.000|0.000,6.000,-1.000","{""_name_auto_sync"":false}"
B3,Z,BuildingElementOpaque,15,90,6,2.5,,-2.5,,FALSE,,"0.000,6.000,-1.000|0.000,0.000,-1.000","{""_name_auto_sync"":false}""#;
    const EDITOR_BASEMENT_FLOOR: &str = r#"Ground Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,total_area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,base_height,parent_element,coords,extra_json
Basement floor,Z,BuildingElementGround,48,,,,,Heated_basement,2.5,,,,"0.000,0.000,-1.000|8.000,0.000,-1.000|8.000,6.000,-1.000|0.000,6.000,-1.000","{""_name_auto_sync"":false}""#;

    fn editor_basement_below(extra: &[String], floor: &str) -> String {
        let mut exposed = vec![EDITOR_BASEMENT_WALLS.to_string()];
        exposed.extend(box_walls(&BOX, &[0]));
        exposed.push(plane("Roof", 1, &BOX, 0.0, 0.0, false));
        exposed.extend_from_slice(extra);
        csv(SETTINGS, &exposed, floor)
    }

    #[test]
    fn the_editors_basement_on_floor_minus_1_is_the_floor_of_storey_0() {
        let (model, errors, notices) = run(&editor_basement_below(&[], EDITOR_BASEMENT_FLOOR));
        assert!(errors.is_empty(), "{errors:#?}");
        let main = &model["Zone"]["building_parts"]["Main"];
        assert_eq!(main["storeys"].as_array().unwrap().len(), 1);
        assert_eq!(main["walls"].as_array().unwrap().len(), 4);
        let floor = &main["floor"];
        assert_eq!(floor["floor_type"], "heated basement");
        assert_eq!(floor["depth_basement_floor"], 2.5);
        assert_eq!(floor["floor_above_basement_area"], 48.0);
        assert!(notices.iter().any(|n| n
            .message
            .contains("so the constructions of walls 'B0', 'B1', 'B2', 'B3' are not used")));
    }

    /// The pinned HEMIE counts storeys only, so a heated basement's 48 m² is not in its floor area
    /// or volume. The zone's living and rest-of-dwelling areas (20 + 76 m², drawn with the
    /// basement) must agree with HEMIE's storeys: rest of dwelling 76 - 48 = 28 m² (by hand).
    #[test]
    fn a_heated_basements_area_leaves_the_rest_of_dwelling_area_hemie_counts() {
        let (model, errors, notices) = run(&editor_basement_below(&[], EDITOR_BASEMENT_FLOOR));
        assert!(errors.is_empty(), "{errors:#?}");
        let zone = &model["Zone"];
        assert_eq!(zone["livingroom_area"], 20.0);
        assert_eq!(zone["restofdwelling_area"], 28.0);
        let storeys: f64 = zone["building_parts"]
            .as_object()
            .unwrap()
            .values()
            .flat_map(|p| p["storeys"].as_array().unwrap().clone())
            .map(|s| signed_area(&linear_ring(s["floorplan"].as_str().unwrap()).unwrap()).abs())
            .sum();
        assert_eq!(storeys, 20.0 + 28.0);
        assert!(
            notices.iter().any(|n| n
                .message
                .contains("Heated basement 'Basement floor' (48 m²)")
                && n.message.contains("76 to 28 m²")),
            "{notices:#?}"
        );
    }

    #[test]
    fn basement_depth_comes_from_the_walls_when_the_floor_states_none() {
        let floor = EDITOR_BASEMENT_FLOOR.replace(",Heated_basement,2.5,", ",Heated_basement,,");
        let (model, errors, _) = run(&editor_basement_below(&[], &floor));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            model["Zone"]["building_parts"]["Main"]["floor"]["depth_basement_floor"],
            2.5
        );
    }

    #[test]
    fn a_window_in_a_basement_wall_fails_naming_it() {
        let window =
            "Light well,Z,BuildingElementTransparent,1,90,1,1,,-1.5,,FALSE,B0,\"2,0,-1|3,0,-1\","
                .to_string();
        let (_, errors, _) = run(&editor_basement_below(&[window], EDITOR_BASEMENT_FLOOR));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0]
                .message
                .contains("The window 'Light well' is in a wall of basement 'Basement floor'"),
            "{}",
            errors[0].message
        );
        assert_eq!(errors[0].fix, Some(IssueFix::Delete));
        assert_eq!(errors[0].path, "/Zone/Z/BuildingElement/Light well");
    }

    const BASEMENT_WINDOW: &str = r#"{""window_sections"":[{""window_type"":""full opening""}],""frame_material"":""wood or PVC"",""glazing_type"":""single""}"#;

    /// The basement drawn on F0 (as `EDITOR_BASEMENT_*`), with a window and a door in its wall B0.
    /// `as_storey` applies the two edits the message names: the floor's type an ordinary ground
    /// floor, and the walls' base at the ground. The front door moves to the lowest storey.
    fn basement_on_f0(as_storey: bool) -> String {
        let (base, floor_type) = if as_storey {
            ("0", "Slab_no_edge_insulation,,")
        } else {
            ("-2.5", "Heated_basement,2.5,")
        };
        // The openings keep the bases they were drawn with: the message names no edit to them.
        let obase = "-1.5";
        let mut exposed: Vec<String> = EDITOR_BASEMENT_WALLS
            .replace(",-2.5,,FALSE", &format!(",{base},,FALSE"))
            .lines()
            .map(str::to_string)
            .collect();
        exposed.extend(box_walls(&BOX, &[0]));
        exposed.push(plane("Roof", 1, &BOX, 0.0, 0.0, false));
        exposed.push(format!("Light well,Z,BuildingElementTransparent,1,90,1,1,,{obase},,FALSE,B0,\"2,0,-1|3,0,-1\",\"{BASEMENT_WINDOW}\""));
        exposed.push(format!(
            "Back door,Z,BuildingElementOpaque,2,90,1,2,0,-2,FALSE,TRUE,B0,\"5,0,-1|6,0,-1\",{}",
            if as_storey {
                r#""{""is_front_door"":true}""#
            } else {
                ""
            }
        ));
        let floor = EDITOR_BASEMENT_FLOOR.replace("Heated_basement,2.5,", floor_type);
        let text = csv(SETTINGS, &exposed, &floor);
        if as_storey {
            text.replace(",W00,\"3.5,0,0|4.5,0,0\"", ",B0,\"3.5,0,-1|4.5,0,-1\"")
        } else {
            text
        }
    }

    #[test]
    fn a_window_and_a_door_in_a_basement_wall_each_fail_with_a_delete_fix() {
        let (_, errors, _) = run(&basement_on_f0(false));
        let basement: Vec<_> = errors
            .iter()
            .filter(|e| e.message.contains("is in a wall of basement"))
            .collect();
        assert_eq!(basement.len(), 2, "{errors:#?}");
        assert!(
            basement[0]
                .message
                .starts_with("The window 'Light well' is in a wall of basement 'Basement floor'"),
            "{}",
            basement[0].message
        );
        assert!(
            basement[1]
                .message
                .starts_with("The door 'Back door' is in a wall of basement 'Basement floor'"),
            "{}",
            basement[1].message
        );
        assert!(basement.iter().all(|e| e.fix == Some(IssueFix::Delete)));
    }

    /// The message's two edits on a basement drawn on F0 convert with no error.
    #[test]
    fn a_basement_on_f0_with_a_ground_floor_and_walls_at_the_ground_is_a_storey() {
        let (model, errors, _) = run(&basement_on_f0(true));
        assert!(errors.is_empty(), "{errors:#?}");
        let main = &model["Zone"]["building_parts"]["Main"];
        assert_eq!(main["storeys"].as_array().unwrap().len(), 2);
        assert_eq!(main["floor"]["floor_type"], "slab no edge insulation");
    }

    /// The message's two edits on a basement drawn on F1 with its walls below the ground.
    #[test]
    fn a_basement_on_f1_with_a_ground_floor_and_walls_at_the_ground_is_a_storey() {
        let window = format!("Light well,Z,BuildingElementTransparent,1,90,1,1,,-1.5,,FALSE,W00,\"1,0,0|2,0,0\",\"{BASEMENT_WINDOW}\"");
        let before = editor_basement("Heated_basement")
            .replace(",W10,\"3.5,0,1|4.5,0,1\"", ",W00,\"3.5,0,0|4.5,0,0\"")
            .replace("\nW00,", &format!("\n{window}\nW00,"));
        let (_, errors, _) = run(&before);
        assert!(
            errors
                .iter()
                .any(|e| e.message.contains("is in a wall of basement")),
            "{errors:#?}"
        );
        let after = before
            .replace(",90,1,2.8,0,-2,", ",90,1,2.8,0,0,")
            .replace(",Heated_basement,", ",Slab_no_edge_insulation,");
        let (model, errors, _) = run(&after);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            model["Zone"]["building_parts"]["Main"]["floor"]["floor_type"],
            "slab no edge insulation"
        );
    }

    /// `text` converted with ventilation zone base height `stated`: the height sent and the errors.
    fn base_sent(text: &str, stated: f64) -> (Option<f64>, Vec<ValidationError>) {
        let rows = crate::parser::CSVParser::new()
            .parse_csv(text)
            .expect("csv");
        let mut model = full_input();
        model["InfiltrationVentilation"]["ventilation_zone_base_height"] = json!(stated);
        let mut errors = Vec::new();
        map_existing_building(
            &mut model,
            &rows,
            &json!({}),
            &mut errors,
            &mut Vec::new(),
            &mut Vec::new(),
            &mut Vec::new(),
        );
        let sent = model["Zone"]["ventilation_zone_base_height"].as_f64();
        (sent, errors)
    }

    /// F1's walls raised to `base`, over a basement that goes down `depth` (m).
    fn over_basement(depth: &str, base: &str) -> String {
        editor_basement_below(&[], EDITOR_BASEMENT_FLOOR)
            .replace(",-2.5,,FALSE", &format!(",-{depth},,FALSE"))
            .replace(",90,1,2.8,0,0,", &format!(",90,1,2.8,0,{base},"))
    }

    #[test]
    fn a_base_height_below_the_ground_becomes_the_height_the_lowest_storeys_walls_stand() {
        let full = over_basement("2.5", "0");
        let cellar = full.replace(",Heated_basement,", ",Unheated_basement,");
        // A basement 1.2 m down and 2.5 m high carries F1 at 1.3 m.
        let half = over_basement("1.2", "1.3");
        let on_f1 = editor_basement("Heated_basement");
        let walk_out = basement_on_f0(true);
        // No walls below F1: a basement floor with no walls of its own, a basement flat, or a wrong height.
        let plain = house(gable_roof());
        for (name, text, stated, sent) in [
            ("full basement", &full, -2.5, 0.0),
            ("unheated cellar", &cellar, -2.5, 0.0),
            ("half-basement", &half, -1.2, 1.3),
            ("basement on F1", &on_f1, -2.0, 0.0),
            ("walk-out as a storey", &walk_out, -2.8, 0.0),
            ("no basement walls", &plain, -2.4, 0.0),
            // A height at or above the ground is the assessor's.
            ("typed 0", &half, 0.0, 0.0),
            ("typed 0.3", &plain, 0.3, 0.3),
        ] {
            let (got, errors) = base_sent(text, stated);
            assert!(errors.is_empty(), "{name}: {errors:#?}");
            assert_eq!(got, Some(sent), "{name}");
        }
        // A basement flat by its storey of dwelling, with no height.
        let (model, errors, _) = run_on(&plain, flat_model(0));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(model["Zone"]["ventilation_zone_base_height"], 0.0);
    }

    #[test]
    fn a_base_height_below_the_ground_is_refused_at_its_field_where_the_walls_state_none() {
        let text = house(gable_roof()).replace(",90,1,2.8,0,0,", ",90,1,2.8,0,,");
        let (_, errors) = base_sent(&text, -2.4);
        let at_field: Vec<_> = errors
            .iter()
            .filter(|e| e.path == "/InfiltrationVentilation/ventilation_zone_base_height")
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(at_field, ["The ventilation zone base height is -2.4 m, but HEM:EPC takes no storey below the ground. Enter the height of the floor of F1 above the ground in Global Settings > Site: 0 m if the floor is below the ground."], "{errors:#?}");
    }

    #[test]
    fn walls_on_f0_some_below_the_ground_and_some_at_it_with_no_basement_floor_fail() {
        let text = basement_on_f0(true).replace(
            "B0,Z,BuildingElementOpaque,20,90,8,2.5,,0,",
            "B0,Z,BuildingElementOpaque,20,90,8,2.5,,-2.5,",
        );
        let (_, errors, _) = run(&text);
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0]
                .message
                .contains("Walls 'B0' on F0 are below the ground, but F0 has no basement floor"),
            "{}",
            errors[0].message
        );
    }

    #[test]
    fn walls_on_floor_minus_1_with_no_basement_floor_fail_naming_them() {
        let floor = EDITOR_BASEMENT_FLOOR.replace(",Heated_basement,", ",Slab_no_edge_insulation,");
        let (_, errors, _) = run(&editor_basement_below(&[], &floor));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0].message.contains("Walls 'B0', 'B1', 'B2', 'B3' on F0 are below the ground, but F0 has no basement floor"),
            "{}",
            errors[0].message
        );
    }

    /// The walls of a box on `level`, stating `base` as their base height.
    fn box_walls_at(corners: &[P], level: i64, base: f64) -> Vec<String> {
        box_walls(corners, &[level])
            .into_iter()
            .map(|w| w.replacen(",0,0,FALSE,", &format!(",0,{base},FALSE,"), 1))
            .collect()
    }

    /// F1 and F3 have walls and F2 none: F3 is its own part, at its walls' base height, on the
    /// exposed floor drawn under it, with its own roof; F1 keeps the roof drawn over it.
    #[test]
    fn a_floor_over_a_floor_with_no_walls_is_a_part_at_its_walls_base_height() {
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend(box_walls_at(&BOX, 2, 5.6));
        exposed.push(plane("Roof low", 1, &BOX, 0.0, 0.0, false));
        exposed.push(plane("Soffit", 2, &BOX, 180.0, 0.0, false));
        exposed.push(plane("Roof top", 3, &BOX, 0.0, 0.0, false));
        let text = csv(SETTINGS, &exposed, &ground(&BOX));
        let (model, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = &model["Zone"]["building_parts"];
        assert_eq!(parts["Main"]["storeys"].as_array().unwrap().len(), 1);
        let upper = &parts["Soffit"];
        assert_eq!(upper["base_height"], 5.6);
        assert_eq!(
            upper["floor"]["floor_type"],
            "not next to ground (external)"
        );
        let members = run_parts(&text);
        let of = |part: &str, name: &str| {
            members
                .iter()
                .any(|(p, names)| p == part && names.iter().any(|n| n == name))
        };
        assert!(
            of("Main", "Roof low") && of("Soffit", "Roof top"),
            "{members:#?}"
        );
        assert!(of("Soffit", "Soffit"), "{members:#?}");
        // The same on a plan turned to a bearing and rounded to the centimetre.
        let (sin, cos) = 31f64.to_radians().sin_cos();
        let turn = |p: P| {
            let round = |v: f64| (v * 100.0).round() / 100.0;
            [
                round(p[0] * cos - p[1] * sin),
                round(p[0] * sin + p[1] * cos),
            ]
        };
        let turned: Vec<P> = BOX.iter().map(|p| turn(*p)).collect();
        let mut exposed = box_walls(&turned, &[0]);
        exposed.extend(box_walls_at(&turned, 2, 5.6));
        exposed.push(plane("Roof low", 1, &turned, 0.0, 0.0, false));
        exposed.push(plane("Soffit", 2, &turned, 180.0, 0.0, false));
        exposed.push(plane("Roof top", 3, &turned, 0.0, 0.0, false));
        exposed.push(door("Front", "W00", turn([3.5, 0.0]), turn([4.5, 0.0])));
        let text = format!(
            "Metadata,,\n{SETTINGS}\n\nZone,,\nName,Type\nZ,Zone\n\nExposed Elements\n{HEADER}\n{}\n\n{}\n",
            exposed.join("\n"),
            ground(&turned),
        );
        let (model, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        let upper = &model["Zone"]["building_parts"]["Soffit"];
        assert_eq!(upper["base_height"], 5.6);
        assert_eq!(
            upper["floor"]["floor_type"],
            "not next to ground (external)"
        );
    }

    /// HEMIE divides a ground floor's heat loss by its part's exposed perimeter: a part whose
    /// lowest storey has only party walls fails naming its floor, before the run.
    #[test]
    fn a_ground_floor_whose_part_has_no_outside_wall_on_its_lowest_storey_fails_naming_it() {
        let mut exposed: Vec<String> = box_walls(&BOX, &[0])
            .into_iter()
            .map(|w| w.replace("BuildingElementOpaque", "BuildingElementPartyWall"))
            .collect();
        exposed.extend(box_walls(&BOX, &[1]));
        exposed.extend(gable_roof());
        let text = format!(
            "Metadata,,\n{SETTINGS}\n\nZone,,\nName,Type\nZ,Zone\n\nExposed Elements\n{HEADER}\n{}\n\n{}\n",
            exposed.join("\n"),
            ground(&BOX),
        );
        let (_, errors, _) = run(&text);
        let floor: Vec<_> = errors
            .iter()
            .filter(|e| e.message.contains("has no outside wall around it"))
            .collect();
        assert_eq!(floor.len(), 1, "{errors:#?}");
        assert!(
            floor[0].path.ends_with("/Floor")
                && floor[0].message.starts_with("Ground floor 'Floor' ")
                && !floor[0].message.contains("Building part '"),
            "{:#?}",
            floor[0]
        );
    }

    /// Over a lower storey with no floor drawn, what is under the part is not known: the error
    /// names the floor to draw. Walls whose base leaves no floor gap over the storey under them
    /// fail naming the least base height.
    #[test]
    fn a_floor_over_a_floor_with_no_walls_needs_its_floor_and_a_base_over_the_storey_below() {
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend(box_walls_at(&BOX, 2, 5.6));
        exposed.push(plane("Roof low", 1, &BOX, 0.0, 0.0, false));
        exposed.push(plane("Roof top", 3, &BOX, 0.0, 0.0, false));
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].message, "Building part 'Extension 1' starts on F3 over a lower storey, with no walls on the floors between them and no floor drawn under it. Draw its floor (an exposed floor, or a floor over an unheated space), or draw the walls of the floors between.");
        assert!(
            errors[0].path.contains("/BuildingElement/W2"),
            "{}",
            errors[0].path
        );
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend(box_walls_at(&BOX, 2, 2.9));
        exposed.push(plane("Roof low", 1, &BOX, 0.0, 0.0, false));
        exposed.push(plane("Soffit", 2, &BOX, 180.0, 0.0, false));
        exposed.push(plane("Roof top", 3, &BOX, 0.0, 0.0, false));
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].message, "Building part 'Soffit' starts on F3 at 2.90 m, but building part 'Main' under it reaches 2.80 m. HEM:EPC needs 0.25 m between them. Draw the walls of the floors between the two parts, or raise the base height of its walls on F3 to 3.05 m or more.");
        assert!(
            errors[0].path.contains("/BuildingElement/W2"),
            "{}",
            errors[0].path
        );
        // Walls that state no base height, or different ones.
        let blank: Vec<String> = exposed
            .iter()
            .map(|e| e.replacen(",0,2.9,FALSE,", ",0,,FALSE,", 1))
            .collect();
        let (_, errors, _) = run(&csv(SETTINGS, &blank, &ground(&BOX)));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].message, "Building part 'Soffit' starts on F3, but F2 has no walls under it. Its walls on F3 have no base height. Draw the walls of F2, or give its walls on F3 a base height.");
        assert!(
            errors[0].path.contains("/BuildingElement/W2"),
            "{}",
            errors[0].path
        );
        let differ: Vec<String> = exposed
            .iter()
            .map(|e| {
                if e.starts_with("W21,") {
                    e.replacen(",0,2.9,FALSE,", ",0,6.1,FALSE,", 1)
                } else {
                    e.replacen(",0,2.9,FALSE,", ",0,5.6,FALSE,", 1)
                }
            })
            .collect();
        let (_, errors, _) = run(&csv(SETTINGS, &differ, &ground(&BOX)));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(errors[0].message, "Building part 'Soffit' starts on F3, but F2 has no walls under it. Its walls on F3 do not all have the same base height (5.60 m to 6.10 m). Draw the walls of F2, or give its walls on F3 one base height.");
        // Two floors with no walls are both named.
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend(
            box_walls_at(&BOX, 3, 8.4)
                .into_iter()
                .map(|w| w.replacen(",0,8.4,FALSE,", ",0,,FALSE,", 1)),
        );
        exposed.push(plane("Roof low", 1, &BOX, 0.0, 0.0, false));
        exposed.push(plane("Soffit", 3, &BOX, 180.0, 0.0, false));
        exposed.push(plane("Roof top", 4, &BOX, 0.0, 0.0, false));
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(
            errors.iter().any(|e| e.message.starts_with(
                "Building part 'Soffit' starts on F4, but F2 and F3 have no walls under it."
            )),
            "{errors:#?}"
        );
    }

    /// A floor drawn beside the floor below, with a floor with no walls between, starts at its
    /// walls' base height over outside air, as a floor drawn beside the floor below does.
    #[test]
    fn a_floor_beside_with_a_floor_of_no_walls_under_it_starts_at_its_walls_base_height() {
        let beside = shifted([20.0, 0.0]);
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend(box_walls_at(&beside, 2, 5.6));
        exposed.push(plane("Roof 0", 1, &BOX, 0.0, 0.0, false));
        exposed.push(plane("Roof 2", 3, &beside, 0.0, 0.0, false));
        let (model, errors, notices) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let raised = &model["Zone"]["building_parts"]["Extension 1"];
        assert_eq!(raised["base_height"], 5.6);
        assert_eq!(
            raised["floor"]["floor_type"],
            "not next to ground (external)"
        );
        assert!(notices.iter().any(|n| n
            .message
            .contains("starts on F3 with no floor drawn under it")));
    }

    /// Where other parts have the missing floors, the part over them sits on their storeys, as
    /// any raised part does.
    #[test]
    fn a_column_with_floors_missing_is_two_parts_on_the_storeys_beside() {
        let half: [P; 4] = [[0.0, 0.0], [4.0, 0.0], [4.0, 6.0], [0.0, 6.0]];
        let east: [P; 4] = [[4.0, 0.0], [8.0, 0.0], [8.0, 6.0], [4.0, 6.0]];
        let mut exposed = box_walls(&BOX, &[0, 3]);
        exposed.extend(box_walls(&half, &[1, 2]));
        exposed.push(plane("Roof east low", 1, &east, 0.0, 0.0, false));
        exposed.push(plane("Soffit", 3, &east, 180.0, 0.0, false));
        exposed.push(plane("Roof west", 4, &half, 0.0, 0.0, false));
        exposed.push(plane("Roof east", 4, &east, 0.0, 0.0, false));
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        let mut shape: Vec<(usize, f64)> = parts
            .values()
            .map(|p| {
                (
                    p["storeys"].as_array().unwrap().len(),
                    p["base_height"].as_f64().unwrap_or(0.0),
                )
            })
            .collect();
        shape.sort_by(|a, b| a.partial_cmp(b).unwrap());
        // The east ground storey, the storey over it on F4 (three 2.8 m storeys up), and the
        // west part's four storeys.
        assert_eq!(shape, vec![(1, 0.0), (1, 8.4), (4, 0.0)], "{parts:#?}");
        // A tall storey under it, taller than the three storeys beside it: refused before HEMIE
        // refuses the two parts as one space.
        let mut exposed: Vec<String> = [
            ("S1", [0.0, 0.0], [4.0, 0.0], 2.8),
            ("S2", [4.0, 0.0], [8.0, 0.0], 8.3),
            ("E", [8.0, 0.0], [8.0, 6.0], 8.3),
            ("N2", [8.0, 6.0], [4.0, 6.0], 8.3),
            ("N1", [4.0, 6.0], [0.0, 6.0], 2.8),
            ("W00", [0.0, 6.0], [0.0, 0.0], 2.8),
        ]
        .iter()
        .map(|(name, a, b, h)| wall(name, 0, *a, *b, *h))
        .collect();
        exposed.extend(box_walls(&BOX, &[3]));
        exposed.extend(box_walls(&half, &[1, 2]));
        exposed.push(plane("Roof east low", 1, &east, 0.0, 0.0, false));
        exposed.push(plane("Soffit", 3, &east, 180.0, 0.0, false));
        exposed.push(plane("Roof west", 4, &half, 0.0, 0.0, false));
        exposed.push(plane("Roof east", 4, &east, 0.0, 0.0, false));
        let text = csv(SETTINGS, &exposed, &ground(&BOX)).replace(
            "Front,Z,BuildingElementOpaque,2,90,1,2,0,0,FALSE,TRUE,W00,\"3.5,0,0|4.5,0,0\"",
            "Front,Z,BuildingElementOpaque,2,90,1,2,0,0,FALSE,TRUE,W00,\"0,2.5,0|0,3.5,0\"",
        );
        let (_, errors, _) = run(&text);
        assert!(
            errors.iter().any(|e| e.message.contains(
                "starts on F4 at 8.40 m, on the storeys of building part 'Main', but building part"
            ) && e
                .message
                .contains("under it reaches 8.30 m. HEM:EPC needs 0.25 m between them.")),
            "{errors:#?}"
        );
    }

    /// HEMIE counts each distinct storey base height as a storey, so a raised part's base must
    /// equal the base HEMIE gives the storey beside it, to the last bit.
    #[test]
    fn a_raised_part_sits_on_the_part_it_adjoins_not_a_mean_of_the_floor() {
        // Floor 0: the main box (walls 2.7 and 2.75 high) and an extension east (3.1 high).
        // Floor 1: over the main box and overhanging it to the north.
        let walls = [
            ("W00", [0.0, 0.0], [8.0, 0.0], 2.7),
            ("S2", [8.0, 0.0], [12.0, 0.0], 3.1),
            ("E", [12.0, 0.0], [12.0, 6.0], 3.1),
            ("N2", [12.0, 6.0], [8.0, 6.0], 3.1),
            ("N1", [8.0, 6.0], [0.0, 6.0], 2.7),
            ("W", [0.0, 6.0], [0.0, 0.0], 2.75),
        ];
        let mut exposed: Vec<String> = walls
            .iter()
            .map(|(name, a, b, h)| wall(name, 0, *a, *b, *h))
            .collect();
        let upper: [P; 4] = [[0.0, 0.0], [8.0, 0.0], [8.0, 9.0], [0.0, 9.0]];
        exposed.extend(box_walls(&upper, &[1]));
        let east: [P; 4] = [[8.0, 0.0], [12.0, 0.0], [12.0, 6.0], [8.0, 6.0]];
        let north: [P; 4] = [[0.0, 6.0], [8.0, 6.0], [8.0, 9.0], [0.0, 9.0]];
        exposed.push(plane("Roof main", 2, &BOX, 0.0, 0.0, false));
        exposed.push(plane("Roof east", 1, &east, 0.0, 0.0, false));
        exposed.push(plane("Roof north", 2, &north, 0.0, 0.0, false));
        let floor: [P; 4] = [[0.0, 0.0], [12.0, 0.0], [12.0, 6.0], [0.0, 6.0]];
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&floor)));
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        let main = &parts["Main"];
        let raised = parts
            .values()
            .find(|p| p.get("base_height").is_some())
            .unwrap();
        // As HEMIE sums it: the dwelling base plus the main part's storey 0 and the gap.
        let ceiling = main["storeys"][0]["ceiling_height"].as_f64().unwrap();
        assert_eq!(
            raised["base_height"].as_f64().unwrap(),
            0.0 + (ceiling + 0.25)
        );
        // Not the floor's mean over every wall, which the 3.1 m extension would raise.
        assert!((raised["base_height"].as_f64().unwrap() - 2.7136).abs() < 1e-3);
        // HEMIE's storey count: distinct storey base heights over every part.
        let mut bases: Vec<u64> = Vec::new();
        for part in parts.values() {
            let base = part["base_height"].as_f64().unwrap_or(0.0);
            let mut below = 0.0;
            for storey in part["storeys"].as_array().unwrap() {
                let at = base + below;
                if !bases.contains(&at.to_bits()) {
                    bases.push(at.to_bits());
                }
                below += storey["ceiling_height"].as_f64().unwrap() + 0.25;
            }
        }
        assert_eq!(bases.len(), 2, "{bases:?}");
    }

    /// A house's part with no roof asks for its roof (the editor starts the Roof tool). A flat's asks for its
    /// roof or party ceiling, which the Roof tool cannot draw: it keeps HEMIE_ROOF and goes to the part.
    #[test]
    fn a_part_with_no_roof_asks_a_house_for_its_roof_and_a_flat_for_a_roof_or_party_ceiling() {
        let text = csv(SETTINGS, &box_walls(&BOX, &[0]), &ground(&BOX));
        let no_roof = |errors: &[ValidationError]| -> Vec<(String, String)> {
            errors
                .iter()
                .filter(|e| e.message.contains("has no roof"))
                .map(|e| (e.code.clone(), e.message.clone()))
                .collect()
        };
        let (_, house, _) = run(&text);
        let [(code, message)] = no_roof(&house).try_into().unwrap();
        assert_eq!(code, "E_EPC_HEMIE_NO_ROOF");
        assert!(
            message.ends_with("has no roof drawn over it. Draw its roof."),
            "{message}"
        );
        for build_type in ["flat", "maisonette"] {
            let mut model = full_input();
            model["General"]["build_type"] = json!(build_type);
            let (_, flat, _) = run_on(&text, model);
            let [(code, message)] = no_roof(&flat).try_into().unwrap();
            assert_eq!(code, "E_EPC_HEMIE_ROOF");
            assert!(
                message.ends_with(
                    "Draw its roof, or the party ceiling of a flat with a dwelling above."
                ),
                "{message}"
            );
        }
    }

    /// A roof over some of a part is not the roof of all of it: the run stops and names the walls beside the area with
    /// none. HEMIE would take the whole part at the roof drawn (an L of 60 m² with a 12 m² flat roof, or a flat half
    /// under another dwelling with no roof on the rest).
    #[test]
    fn a_roof_over_some_of_a_part_stops_the_run_and_names_the_rest() {
        let l: [P; 6] = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 6.0],
            [4.0, 6.0],
            [4.0, 9.0],
            [0.0, 9.0],
        ];
        let wing = [[0.0, 6.0], [4.0, 6.0], [4.0, 9.0], [0.0, 9.0]];
        let flat = |pts: &[P]| plane("Roof", 1, pts, 0.0, 0.0, false);
        let slope = plane("Roof", 1, &FRONT_HALF, 40.0, 180.0, true);
        let vault = plane("Roof", 1, &WEST_HALF, 20.0, 270.0, false) + "\"{\"\"u_value\"\":0.25}\"";
        // By hand: 60 - 12, 60 - 48, and half of 48 m².
        for (walls, roof, area, beside) in [
            (
                &l[..],
                flat(&wing),
                "48.0",
                "walls 'W00', 'W01', 'W02', 'W05'",
            ),
            (&l[..], flat(&BOX), "12.0", "walls 'W03', 'W04'"),
            (&BOX[..], slope, "24.0", "wall 'W02'"),
            (&BOX[..], vault, "24.0", "wall 'W01'"),
        ] {
            let exposed = [box_walls(walls, &[0]), vec![roof]].concat();
            let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(walls)));
            let said: Vec<_> = errors
                .iter()
                .map(|e| (e.code.as_str(), e.message.clone()))
                .collect();
            assert_eq!(said, [("E_EPC_HEMIE_NO_ROOF", format!("Building part 'Main' has no roof drawn over {area} m² of it, beside {beside}. Draw its roof."))]);
        }
        let ceiling = format!("{NON_EXPOSED}\nCeiling,Z,BuildingElementAdjacentConditionedSpace,24,0,,,,,\"{}\",\"{{\"\"_vulcan_ui_party_element\"\":true}}\"", coords(1, &WEST_HALF));
        let text = csv(
            SETTINGS,
            &box_walls(&BOX, &[0]),
            &format!("{}\n\n{ceiling}", ground(&BOX)),
        );
        let (_, errors, _) = run_on(&text, flat_model(0));
        let said: Vec<_> = errors
            .iter()
            .map(|e| (e.code.as_str(), e.message.as_str()))
            .collect();
        assert_eq!(said, [("E_EPC_HEMIE_ROOF", "Building part 'Main' has no roof or party ceiling drawn over 24.0 m² of it, beside wall 'W01'. Draw its roof, or the party ceiling of a flat with a dwelling above.")]);
    }

    /// One rear slope that runs on down over a lower part (a saltbox) covers the house's back and the lower part.
    #[test]
    fn a_slope_over_two_parts_covers_both() {
        let (house, all) = (
            [[0.0, 0.0], [8.0, 0.0], [8.0, 5.0], [0.0, 5.0]],
            [[0.0, 0.0], [8.0, 0.0], [8.0, 8.0], [0.0, 8.0]],
        );
        let front = [[0.0, 0.0], [8.0, 0.0], [8.0, 2.5], [0.0, 2.5]];
        let rear = [[0.0, 2.5], [8.0, 2.5], [8.0, 8.0], [0.0, 8.0]];
        let roofs = vec![
            plane("Front slope", 2, &front, 40.0, 180.0, true),
            plane("Rear slope", 2, &rear, 40.0, 0.0, true),
        ];
        let exposed = [box_walls(&all, &[0]), box_walls(&house, &[1]), roofs].concat();
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&all)));
        assert!(errors.is_empty(), "{errors:#?}");
    }

    /// A roof drawn to the inside faces of its walls, or from the storey's own floor, covers its part: at each bearing.
    #[test]
    fn a_roof_a_wall_thickness_short_of_the_wall_line_covers_its_part() {
        for (short, stops) in [(0.0, false), (0.5, false), (0.7, true)] {
            for bearing in [0.0_f64, 37.0, 229.0] {
                let (sin, cos) = bearing.to_radians().sin_cos();
                let cm = |v: f64| (v * 100.0).round() / 100.0;
                let turned = |p: P| [cm(p[0] * cos - p[1] * sin), cm(p[0] * sin + p[1] * cos)];
                let walls = BOX.map(turned);
                let roof = [
                    [short, short],
                    [8.0 - short, short],
                    [8.0 - short, 6.0 - short],
                    [short, 6.0 - short],
                ]
                .map(turned);
                for level in [0, 1] {
                    let exposed = [
                        box_walls(&walls, &[0]),
                        vec![plane("Roof", level, &roof, 0.0, 0.0, false)],
                    ]
                    .concat();
                    let text = csv(SETTINGS, &exposed, &ground(&walls)).replace(
                        "3.5,0,0|4.5,0,0",
                        &coords(0, &[turned([3.5, 0.0]), turned([4.5, 0.0])]),
                    );
                    let (_, errors, _) = run(&text);
                    assert_eq!(
                        !errors.is_empty(),
                        stops,
                        "{short} {bearing} {level}: {errors:#?}"
                    );
                }
            }
        }
    }

    /// HEM:EPC has no ceiling to an unheated space, flat or sloped: the run stops, not without its heat loss.
    #[test]
    fn a_ceiling_to_an_unheated_space_stops_the_run() {
        for pitch in ["0", "35"] {
            let ceiling = format!("{NON_EXPOSED}\nStair ceiling,Z,BuildingElementAdjacentUnconditionedSpace_Simple,24,{pitch},,,,,\"{}\",\"{{\"\"u_value\"\":0.16}}\"", coords(2, &WEST_HALF));
            let text = csv(
                SETTINGS,
                &two_storeys_flat_roof(),
                &format!("{}\n\n{ceiling}", ground(&BOX)),
            );
            let (_, errors, _) = run(&text);
            let said: Vec<_> = errors
                .iter()
                .map(|e| (e.path.as_str(), e.message.as_str()))
                .collect();
            assert_eq!(said, [("/Zone/Z/BuildingElement/Stair ceiling", "HEM:EPC does not take a ceiling to an unheated space. Delete ceiling 'Stair ceiling' and give the roof above the same insulation.")]);
        }
    }

    /// Each part with no roof is its own row: two parts, two errors.
    #[test]
    fn two_parts_with_no_roof_are_two_errors() {
        let text = csv(
            SETTINGS,
            &box_walls(&BOX, &[0]),
            &grounds(&[
                ("Suspended front", "Suspended_floor", "", 0, &FRONT_HALF),
                ("Solid rear", "Slab_no_edge_insulation", "", 0, &REAR_HALF),
            ]),
        );
        let (_, errors, notices) = run(&text);
        let no_roof: Vec<_> = errors
            .iter()
            .filter(|e| e.code == "E_EPC_HEMIE_NO_ROOF")
            .collect();
        assert_eq!(no_roof.len(), 2, "{errors:#?}");
        assert_ne!(no_roof[0].message, no_roof[1].message);
        // One row per fault: the dwelling's "Add a roof" notice is not given beside the parts' errors.
        assert!(!notices
            .iter()
            .any(|n| n.code == crate::target_mappings::NO_ROOF_WARNING));
    }

    #[test]
    fn walls_with_no_height_a_missing_door_and_roof_are_named_together() {
        let walls: Vec<String> = (0..4)
            .map(|i| wall(&format!("W{i}"), 0, BOX[i], BOX[(i + 1) % 4], 0.0))
            .collect();
        let text = format!(
            "Metadata,,\n{SETTINGS}\n\nZone,,\nName,Type\nZ,Zone\n\nExposed Elements\n{HEADER}\n{}\n\n{}\n",
            walls.join("\n"),
            ground(&BOX)
        );
        let (_, errors, _) = run(&text);
        let messages: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
        for wall in ["'W0'", "'W1'", "'W2'", "'W3'"] {
            assert!(
                messages
                    .iter()
                    .any(|m| m.contains(wall) && m.contains("height 0")),
                "{messages:#?}"
            );
        }
        assert!(messages.iter().any(|m| m.contains("The model has no door")));
        assert!(messages
            .iter()
            .any(|m| m.contains("has no roof drawn over it")));
        // What is not drawn has a code of its own: the editor starts the Door or Roof tool for it.
        let code = |text: &str| {
            errors
                .iter()
                .find(|e| e.message.contains(text))
                .map(|e| e.code.as_str())
        };
        assert_eq!(
            code("The model has no door"),
            Some("E_EPC_HEMIE_NO_FRONT_DOOR")
        );
        assert_eq!(
            code("has no roof drawn over it"),
            Some("E_EPC_HEMIE_NO_ROOF")
        );
    }

    /// Ground floors from (name, floor type, extra columns' values, level, outline).
    fn grounds(floors: &[(&str, &str, &str, i64, &[P])]) -> String {
        let rows: Vec<String> = floors
            .iter()
            .map(|(name, floor_type, depth, level, pts)| {
                format!(
                    "{name},Z,BuildingElementGround,{},{floor_type},{depth},\"{}\"",
                    signed_area(pts).abs(),
                    coords(*level, pts)
                )
            })
            .collect();
        format!(
            "Ground Elements\nName,Zone,Type,area,floor_type,depth_basement_floor,coords\n{}",
            rows.join("\n")
        )
    }

    const FRONT_HALF: [P; 4] = [[0.0, 0.0], [8.0, 0.0], [8.0, 3.0], [0.0, 3.0]];
    const REAR_HALF: [P; 4] = [[0.0, 3.0], [8.0, 3.0], [8.0, 6.0], [0.0, 6.0]];
    const WEST_HALF: [P; 4] = [[0.0, 0.0], [4.0, 0.0], [4.0, 6.0], [0.0, 6.0]];
    const EAST_HALF: [P; 4] = [[4.0, 0.0], [8.0, 0.0], [8.0, 6.0], [4.0, 6.0]];

    fn two_storeys_flat_roof() -> Vec<String> {
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.push(plane("Roof", 2, &BOX, 0.0, 0.0, false));
        exposed
    }

    /// Each part's (floor type, footprint area), in part order.
    fn floors_of(model: &Value) -> Vec<(String, f64)> {
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        parts
            .values()
            .map(|p| {
                let ring = linear_ring(p["storeys"][0]["floorplan"].as_str().unwrap()).unwrap();
                (
                    p["floor"]["floor_type"]
                        .as_str()
                        .unwrap_or("none")
                        .to_string(),
                    signed_area(&ring).abs(),
                )
            })
            .collect()
    }

    /// The audit's mixed floor: an 8 x 6 m two-storey house, suspended front half and solid rear
    /// half. HEMIE gives a part one floor, so the house is two parts, one per floor: 24 m²
    /// suspended and 24 m² slab (by hand), not 48 m² of whichever floor holds one test point.
    #[test]
    fn a_part_over_two_ground_floors_is_one_part_per_floor() {
        let text = csv(
            SETTINGS,
            &two_storeys_flat_roof(),
            &grounds(&[
                ("Suspended front", "Suspended_floor", "", 0, &FRONT_HALF),
                ("Solid rear", "Slab_no_edge_insulation", "", 0, &REAR_HALF),
            ]),
        );
        let (model, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        let mut floors = floors_of(&model);
        floors.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            floors,
            vec![
                ("slab no edge insulation".to_string(), 24.0),
                ("suspended".to_string(), 24.0)
            ]
        );
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        for part in parts.values() {
            // Both storeys over each floor, and the one roof drawn over the house.
            assert_eq!(part["storeys"].as_array().unwrap().len(), 2);
            assert_eq!(part["roof"]["roof_type"], "Unknown Flat");
            // The dwelling's ground floor area, as HEMIE takes it.
            assert_eq!(part["floor"]["total_area"], 48.0);
        }
        // Every wall edge over 2 storeys: the shared edge at y = 3 carries none.
        let walls: usize = parts
            .values()
            .map(|p| p["walls"].as_array().unwrap().len())
            .sum();
        assert_eq!(walls, 2 * 6);
    }

    /// Two floors drawn to the outline with a 0.15 m or 0.25 m gap between them, or one drawn
    /// 0.25 m short of a wall: the parts are the same whichever floor was drawn first (a floor's
    /// corner on the outline does not snap onto the floor drawn before it).
    #[test]
    fn floors_drawn_with_a_gap_give_the_same_parts_in_either_order() {
        let west_short: [P; 4] = [[0.0, 0.0], [4.0, 0.0], [4.0, 5.75], [0.0, 5.75]];
        let mut cases: Vec<([P; 4], [P; 4])> = [0.15, 0.25]
            .iter()
            .map(|gap| {
                (
                    WEST_HALF,
                    [[4.0 + gap, 0.0], [8.0, 0.0], [8.0, 6.0], [4.0 + gap, 6.0]],
                )
            })
            .collect();
        cases.push((west_short, EAST_HALF));
        for (west, east) in cases {
            let a = ("Suspended west", "Suspended_floor", "", 0, &west[..]);
            let b = ("Solid east", "Slab_no_edge_insulation", "", 0, &east[..]);
            let parts: Vec<Vec<(String, f64)>> = [[a, b], [b, a]]
                .iter()
                .map(|floors| {
                    let (model, errors, _) =
                        run(&csv(SETTINGS, &two_storeys_flat_roof(), &grounds(floors)));
                    assert!(errors.is_empty(), "{errors:#?}");
                    let mut parts = floors_of(&model);
                    parts.sort_by(|x, y| x.0.cmp(&y.0));
                    parts
                })
                .collect();
            assert_eq!(parts[0], parts[1], "{west:?} {east:?}");
            assert_eq!(
                parts[0],
                vec![
                    ("slab no edge insulation".to_string(), 24.0),
                    ("suspended".to_string(), 24.0)
                ]
            );
        }
    }

    /// The audit's partial cellar: an unheated cellar under the east half (floor -1, 2.4 m deep)
    /// and a slab under the west half. Each half is its own part over its own floor, whichever
    /// half holds the old test point.
    #[test]
    fn a_cellar_under_half_the_house_is_the_floor_of_that_half_only() {
        for (cellar, slab) in [(EAST_HALF, WEST_HALF), (WEST_HALF, EAST_HALF)] {
            let mut exposed: Vec<String> = box_walls(&cellar, &[-1])
                .into_iter()
                .map(|w| w.replace(",90,1,2.8,0,0,", ",90,1,2.4,0,-2.4,"))
                .collect();
            exposed.extend(two_storeys_flat_roof());
            let text = csv(
                SETTINGS,
                &exposed,
                &grounds(&[
                    ("Cellar floor", "Unheated_basement", "2.4", -1, &cellar),
                    ("Slab", "Slab_no_edge_insulation", "", 0, &slab),
                ]),
            );
            let (model, errors, _) = run(&text);
            assert!(errors.is_empty(), "{errors:#?}");
            let mut floors = floors_of(&model);
            floors.sort_by(|a, b| a.0.cmp(&b.0));
            assert_eq!(
                floors,
                vec![
                    ("slab no edge insulation".to_string(), 24.0),
                    ("unheated basement".to_string(), 24.0)
                ]
            );
            let parts = model["Zone"]["building_parts"].as_object().unwrap();
            let over_cellar = parts
                .values()
                .find(|p| p["floor"]["floor_type"] == "unheated basement")
                .unwrap();
            assert_eq!(over_cellar["floor"]["depth_basement_floor"], 2.4);
        }
    }

    /// A basement under half the house drawn on F1, as a wall's Use on a part basement leaves it:
    /// HEM:EPC refuses it and names the drawing that converts. That drawing, the basement on F0
    /// under the east half, converts. Under the whole house, the fix is each wall's base.
    #[test]
    fn a_basement_drawn_on_f1_names_the_f0_drawing_that_converts() {
        let exposed: Vec<String> = two_storeys_flat_roof()
            .into_iter()
            .map(|w| {
                if w.starts_with("W00,") {
                    w.replacen(",0,0,FALSE,", ",0,-2.4,FALSE,", 1)
                } else {
                    w
                }
            })
            .collect();
        let floors = grounds(&[
            ("Cellar floor", "Heated_basement", "2.4", 0, &EAST_HALF),
            ("Slab", "Slab_no_edge_insulation", "", 0, &WEST_HALF),
        ]);
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &floors));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert_eq!(
            errors[0].message,
            "F1 has walls 'W00' that start below the ground and walls 'W01', 'W02', 'W03' that start at or above it. Draw the basement under part of F1 on F0: the basement walls and the basement floor 'Cellar floor', under the rooms above the basement. Give the walls on F1 their base at the ground."
        );
        // The basement under the whole house: each wall goes down to it.
        let whole = grounds(&[("Cellar floor", "Heated_basement", "2.4", 0, &BOX)]);
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &whole));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0]
                .message
                .ends_with("Give every wall of the basement its base below the ground."),
            "{errors:#?}"
        );
        // The fix: every F1 wall at the ground, the basement's walls and floor on F0.
        let mut fixed: Vec<String> = box_walls(&EAST_HALF, &[-1])
            .into_iter()
            .map(|w| w.replace(",90,1,2.8,0,0,", ",90,1,2.4,0,-2.4,"))
            .collect();
        fixed.extend(two_storeys_flat_roof());
        let floors = grounds(&[
            ("Cellar floor", "Heated_basement", "2.4", -1, &EAST_HALF),
            ("Slab", "Slab_no_edge_insulation", "", 0, &WEST_HALF),
        ]);
        let (model, errors, _) = run(&csv(SETTINGS, &fixed, &floors));
        assert!(errors.is_empty(), "{errors:#?}");
        let mut floors = floors_of(&model);
        floors.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            floors,
            vec![
                ("heated basement".to_string(), 24.0),
                ("slab no edge insulation".to_string(), 24.0)
            ]
        );
    }

    /// The audit's two-storey extension flush with the house: main walls 2.9 m, extension walls
    /// 2.5 m, on both storeys, under roofs of their own.
    fn flush_extension(floors: &str, split_west_wall: bool) -> String {
        let l: [P; 6] = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 6.0],
            [4.0, 6.0],
            [4.0, 9.0],
            [0.0, 9.0],
        ];
        let mut exposed = Vec::new();
        for level in [0, 1] {
            let name = |i: usize| {
                if level == 0 && i == 0 {
                    "W00".to_string()
                } else {
                    format!("L{level} {i}")
                }
            };
            for i in 0..5 {
                let h = if i < 3 { 2.9 } else { 2.5 };
                exposed.push(wall(&name(i), level, l[i], l[(i + 1) % 6], h));
            }
            if split_west_wall {
                exposed.push(wall(&name(5), level, l[5], [0.0, 6.0], 2.5));
                exposed.push(wall(&format!("L{level} 6"), level, [0.0, 6.0], l[0], 2.9));
            } else {
                exposed.push(wall(&name(5), level, l[5], l[0], 2.5));
            }
        }
        exposed.push(plane("Roof", 2, &BOX, 0.0, 0.0, false));
        exposed.push(plane("Ext roof", 2, &EXT, 0.0, 0.0, false));
        csv(SETTINGS, &exposed, floors)
    }

    const EXT: [P; 4] = [[0.0, 6.0], [4.0, 6.0], [4.0, 9.0], [0.0, 9.0]];

    fn volume(model: &Value) -> f64 {
        model["Zone"]["building_parts"]
            .as_object()
            .unwrap()
            .values()
            .flat_map(|p| p["storeys"].as_array().unwrap().clone())
            .map(|s| {
                let ring = linear_ring(s["floorplan"].as_str().unwrap()).unwrap();
                signed_area(&ring).abs() * s["ceiling_height"].as_f64().unwrap()
            })
            .sum()
    }

    /// Drawn as the Room tool draws them (a floor and walls per room), the house and the extension
    /// are two parts with their own ceilings: walls 2.9 m and 2.5 m, less the 0.25 m floor zone on
    /// the ground storey only. Volume 48 x (2.65 + 2.9) + 12 x (2.25 + 2.5) = 323.4 m³ by hand, not
    /// one part at the averaged ceiling.
    #[test]
    fn a_flush_extension_with_its_own_floor_keeps_its_own_ceiling_height() {
        let floors = grounds(&[
            ("Main floor", "Slab_no_edge_insulation", "", 0, &BOX),
            ("Ext floor", "Slab_no_edge_insulation", "", 0, &EXT),
        ]);
        let (model, errors, notices) = run(&flush_extension(&floors, true));
        assert!(errors.is_empty(), "{errors:#?}");
        let mut ceilings: Vec<Vec<f64>> = model["Zone"]["building_parts"]
            .as_object()
            .unwrap()
            .values()
            .map(|p| {
                p["storeys"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|s| s["ceiling_height"].as_f64().unwrap())
                    .collect()
            })
            .collect();
        ceilings.sort_by(|a, b| a[0].total_cmp(&b[0]));
        assert_eq!(ceilings, vec![vec![2.25, 2.5], vec![2.65, 2.9]]);
        assert!((volume(&model) - 323.4).abs() < 1e-9, "{}", volume(&model));
        assert!(!notices
            .iter()
            .any(|n| n.message.contains("length-weighted mean")));
    }

    /// Drawn as one L-shaped floor with one west wall along both, the extension is not a part of
    /// its own: the averaged ceiling is reported naming the walls of each height and how to give
    /// each part its own.
    #[test]
    fn an_averaged_ceiling_names_the_walls_of_each_height() {
        let l: [P; 6] = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 6.0],
            [4.0, 6.0],
            [4.0, 9.0],
            [0.0, 9.0],
        ];
        let floors = grounds(&[("Ground", "Slab_no_edge_insulation", "", 0, &l)]);
        let (_, errors, notices) = run(&flush_extension(&floors, false));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(
            notices.iter().any(|n| n.message.contains(
                "Building part 'Main', F1: walls 'L0 3', 'L0 4', 'L0 5' are 2.5 m high and walls 'L0 1', 'L0 2', 'W00' 2.9 m"
            ) && n.message.contains("draw each part's own floor")),
            "{notices:#?}"
        );
    }

    /// A ground floor that no part takes is never dropped silently.
    #[test]
    fn a_ground_floor_under_no_part_fails_naming_it() {
        let stray: [P; 4] = [[20.0, 0.0], [24.0, 0.0], [24.0, 4.0], [20.0, 4.0]];
        let text = csv(
            SETTINGS,
            &two_storeys_flat_roof(),
            &grounds(&[
                ("Floor", "Slab_no_edge_insulation", "", 0, &BOX),
                ("Stray", "Slab_no_edge_insulation", "", 0, &stray),
            ]),
        );
        let (_, errors, _) = run(&text);
        assert!(
            errors
                .iter()
                .any(|e| e.path.ends_with("/Stray") && e.message.contains("'Stray'")),
            "{errors:#?}"
        );
    }

    /// The converter's parts for the rear-extension fixtures, which the editor's "Select this
    /// part" test reads: the extension apart, and with one L-shaped floor and one west wall that
    /// both parts share.
    #[test]
    fn the_rear_extension_parts_are_the_editors_fixture() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/hemie_rear_extension_parts.json"
        ))
        .unwrap();
        for (key, text) in [
            (
                "separate",
                include_str!("../tests/fixtures/hemie_rear_extension.csv"),
            ),
            (
                "shared",
                include_str!("../tests/fixtures/hemie_rear_extension_shared.csv"),
            ),
        ] {
            let parts: Vec<Value> = run_parts(text)
                .into_iter()
                .map(|(name, elements)| json!({"name": name, "elements": elements}))
                .collect();
            assert_eq!(Value::Array(parts), fixture[key], "{key}");
        }
    }

    /// A terrace with a loft conversion over a suspended front and a solid rear: a building part
    /// per floor, each with the room's floor over it. The room in the roof is the same room as over
    /// one floor (it is over the whole storey), on the larger part, also when the smaller is under
    /// the room's middle; the other part has no roof of its own. The storeys keep their areas and
    /// ceiling heights.
    #[test]
    fn a_room_in_the_roof_over_two_floors_is_a_part_per_floor() {
        let front: [P; 4] = [[0.0, 0.0], [8.0, 0.0], [8.0, 3.5], [0.0, 3.5]];
        let rear: [P; 4] = [[0.0, 3.5], [8.0, 3.5], [8.0, 6.0], [0.0, 6.0]];
        let west: [P; 4] = [[0.0, 0.0], [4.5, 0.0], [4.5, 6.0], [0.0, 6.0]];
        let east: [P; 4] = [[4.5, 0.0], [8.0, 0.0], [8.0, 6.0], [4.5, 6.0]];
        let corner: [P; 4] = [[0.0, 0.0], [5.0, 0.0], [5.0, 3.5], [0.0, 3.5]];
        let rest: [P; 6] = [
            [5.0, 0.0],
            [8.0, 0.0],
            [8.0, 6.0],
            [0.0, 6.0],
            [0.0, 3.5],
            [5.0, 3.5],
        ];
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(super::super::tests::heated_roof());
        exposed.push(super::super::tests::gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(super::super::tests::gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let one_floor = grounds(&[("Floor", "Slab_no_edge_insulation", "", 0, &BOX)]);
        let (one, errors, _) = run(&csv(SETTINGS, &exposed, &one_floor));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &one["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(room["roof_type"], "Room In Roof");
        for (larger, smaller) in [
            (&front[..], &rear[..]),
            (&west[..], &east[..]),
            (&rest[..], &corner[..]),
        ] {
            let text = csv(
                SETTINGS,
                &exposed,
                &grounds(&[
                    ("Floor front", "Suspended_floor", "", 0, larger),
                    ("Floor rear", "Slab_no_edge_insulation", "", 0, smaller),
                ]),
            );
            let (model, errors, notices) = run(&text);
            assert!(errors.is_empty(), "{errors:#?}");
            let parts = model["Zone"]["building_parts"].as_object().unwrap();
            assert_eq!(parts.len(), 2, "{parts:#?}");
            let roofs: Vec<(&Value, &Value)> = parts
                .values()
                .filter_map(|p| Some((p.get("roof")?, &p["floor"]["floor_type"])))
                .collect();
            assert_eq!(roofs, vec![(room, &json!("suspended"))]);
            let mut floors = floors_of(&model);
            floors.sort_by(|a, b| a.0.cmp(&b.0));
            assert_eq!(
                floors,
                vec![
                    (
                        "slab no edge insulation".to_string(),
                        signed_area(smaller).abs()
                    ),
                    ("suspended".to_string(), signed_area(larger).abs())
                ]
            );
            for part in parts.values() {
                let heights: Vec<&Value> = part["storeys"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|s| &s["ceiling_height"])
                    .collect();
                assert_eq!(heights, [&json!(2.55), &json!(2.55)]);
            }
            assert!(
                !notices.iter().any(|n| n.message.contains("that differ")),
                "{notices:#?}"
            );
        }
    }

    /// A bungalow (8 x 6 m, walls 2.8 m) with a room in the roof on floor 1, and a flat-roofed
    /// extension (4 x 3 m, walls `ext_height`) north of its west half, with no wall between them.
    /// `floors` is the Ground Elements table.
    fn rir_bungalow_with_extension(ext_height: f64, floors: &str) -> String {
        let mut exposed = vec![
            wall("W00", 0, [0.0, 0.0], [8.0, 0.0], 2.8),
            wall("W01", 0, [8.0, 0.0], [8.0, 6.0], 2.8),
            wall("W02", 0, [8.0, 6.0], [4.0, 6.0], 2.8),
            wall("Ext E", 0, [4.0, 6.0], [4.0, 9.0], ext_height),
            wall("Ext N", 0, [4.0, 9.0], [0.0, 9.0], ext_height),
            wall("Ext W", 0, [0.0, 9.0], [0.0, 6.0], ext_height),
            wall("W03", 0, [0.0, 6.0], [0.0, 0.0], 2.8),
        ];
        exposed.push(plane(
            "Roof S",
            1,
            &[[0.0, 0.0], [8.0, 0.0], [8.0, 3.0], [0.0, 3.0]],
            40.0,
            180.0,
            false,
        ));
        exposed.push(plane(
            "Roof N",
            1,
            &[[0.0, 3.0], [8.0, 3.0], [8.0, 6.0], [0.0, 6.0]],
            40.0,
            0.0,
            false,
        ));
        exposed.push(plane("Ext roof", 1, &EXT, 0.0, 0.0, false));
        for (name, a, b) in [
            ("G W", [0.0, 0.0], [0.0, 6.0]),
            ("G E", [8.0, 0.0], [8.0, 6.0]),
        ] {
            exposed.push(
                wall(name, 1, a, b, 0.0)
                    + r#""{""geometry_face"":{""top_profile"":[{""h"":0},{""h"":2.5},{""h"":0}]}}""#,
            );
        }
        csv(SETTINGS, &exposed, floors)
    }

    /// Each part's (roof type, floor type, storey-0 ceiling height), by part name.
    fn parts_of(model: &Value) -> Vec<(String, String, String, f64)> {
        model["Zone"]["building_parts"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(name, p)| {
                (
                    name.clone(),
                    p["roof"]["roof_type"]
                        .as_str()
                        .unwrap_or("none")
                        .to_string(),
                    p["floor"]["floor_type"]
                        .as_str()
                        .unwrap_or("none")
                        .to_string(),
                    p["storeys"][0]["ceiling_height"].as_f64().unwrap(),
                )
            })
            .collect()
    }

    /// The roof area HEMIE takes in plan: a room's full width by its length, else the part's.
    fn roof_plan(model: &Value) -> f64 {
        let parts = model["Zone"]["building_parts"].as_object().expect("parts");
        let of = |p: &Value| {
            let roof = &p["roof"];
            if let (Some(w), Some(l)) = (roof["full_width"].as_f64(), roof["length"].as_f64()) {
                return w * l;
            }
            let top = p["storeys"].as_array().unwrap().last().unwrap();
            let ring = linear_ring(top["floorplan"].as_str().unwrap()).unwrap();
            signed_area(&ring).abs()
        };
        parts.values().map(of).sum()
    }

    /// A roof part's room shorter than the roof (4 m of 11.08 m) or over one wing of an L: the roof
    /// sent has the plan of the storey. With one ground floor under the house, the loft beside the
    /// room has the insulation of the room's own, so it is in the room's roof and the house is one
    /// part; where each area has its own floor drawn, it is the roof of a part of its own.
    #[test]
    fn the_loft_beside_a_room_is_sent_whatever_the_floors_drawn() {
        for (one_floor, floors, plan) in [
            (
                include_str!("../tests/fixtures/floor_over/bungalow_rir_length.csv"),
                include_str!("../tests/fixtures/floor_over/bungalow_rir_length_floors.csv"),
                11.08 * 7.12,
            ),
            (
                include_str!("../tests/fixtures/floor_over/bungalow_rir_wing.csv"),
                include_str!("../tests/fixtures/floor_over/bungalow_rir_wing_floors.csv"),
                11.08 * 7.12 + 16.0,
            ),
        ] {
            for (text, one) in [(one_floor, true), (floors, false)] {
                let (model, errors, _) = run(text);
                assert!(errors.is_empty(), "{errors:#?}");
                assert!((roof_plan(&model) - plan).abs() < 1e-3, "{model:#}");
                assert_eq!(parts_of(&model).len() == 1, one, "{model:#}");
            }
        }
    }

    /// A house of 8 m by 6 m with a room in the roof drawn by hand (knee walls 1 m high), and an
    /// extension under a roof of its own: 4 m by 6 m past a gable, or a 4 m wing against a knee
    /// wall. Each is one or two floors, upright and turned, its roof two slopes, a hip or two flat
    /// pieces: the roof sent has the plan of the house. A flat roof, or a floor of its own, makes the
    /// extension a part with its own roof and a 2.8 m ceiling; a loft with the insulation of the
    /// room's roof on the house's floor is in the room's roof.
    #[test]
    fn an_extension_beside_a_hand_drawn_room_keeps_its_own_roof() {
        let house: Vec<P> = vec![[0.0, 0.0], [8.0, 0.0], [8.0, 6.0], [0.0, 6.0]];
        let end: Vec<P> = vec![[8.0, 0.0], [12.0, 0.0], [12.0, 6.0], [8.0, 6.0]];
        let wing: Vec<P> = vec![[4.0, 6.0], [8.0, 6.0], [8.0, 10.0], [4.0, 10.0]];
        let gable: Vec<(Vec<P>, f64, f64)> = vec![
            (
                vec![[8.0, 0.0], [12.0, 0.0], [12.0, 3.0], [8.0, 3.0]],
                30.0,
                180.0,
            ),
            (
                vec![[12.0, 6.0], [8.0, 6.0], [8.0, 3.0], [12.0, 3.0]],
                30.0,
                0.0,
            ),
        ];
        let hip = vec![
            (vec![[8.0, 0.0], [12.0, 0.0], [10.0, 2.0]], 30.0, 180.0),
            (
                vec![[12.0, 0.0], [12.0, 6.0], [10.0, 4.0], [10.0, 2.0]],
                30.0,
                90.0,
            ),
            (vec![[12.0, 6.0], [8.0, 6.0], [10.0, 4.0]], 30.0, 0.0),
            (
                vec![[8.0, 6.0], [8.0, 0.0], [10.0, 2.0], [10.0, 4.0]],
                30.0,
                270.0,
            ),
        ];
        let flat = vec![
            (
                vec![[8.0, 0.0], [12.0, 0.0], [12.0, 3.0], [8.0, 3.0]],
                0.0,
                0.0,
            ),
            (
                vec![[8.0, 3.0], [12.0, 3.0], [12.0, 6.0], [8.0, 6.0]],
                0.0,
                0.0,
            ),
        ];
        let wing_gable = vec![
            (
                vec![[8.0, 6.0], [8.0, 10.0], [6.0, 10.0], [6.0, 6.0]],
                30.0,
                90.0,
            ),
            (
                vec![[4.0, 10.0], [4.0, 6.0], [6.0, 6.0], [6.0, 10.0]],
                30.0,
                270.0,
            ),
        ];
        let past_the_gable = [[0.0, 0.0], [12.0, 0.0], [12.0, 6.0], [0.0, 6.0]];
        let l = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 10.0],
            [4.0, 10.0],
            [4.0, 6.0],
            [0.0, 6.0],
        ];
        for (outline, extension, roof, plan) in [
            (&past_the_gable[..], &end, gable, 72.0),
            (&past_the_gable[..], &end, hip, 72.0),
            (&past_the_gable[..], &end, flat, 72.0),
            (&l[..], &wing, wing_gable, 64.0),
        ] {
            for (two_floors, degrees) in [(false, 0.0), (false, 23.4), (true, 0.0), (true, 23.4)] {
                let turn = |q: &P| {
                    let (s, c) = f64::to_radians(degrees).sin_cos();
                    let mm = |v: f64| (v * 1000.0).round() / 1000.0;
                    [mm(q[0] * c - q[1] * s), mm(q[0] * s + q[1] * c)]
                };
                let at = |ring: &[P]| ring.iter().map(turn).collect::<Vec<P>>();
                let high = |row: String, height: &str| row.replace(",5.6,", &format!(",{height},"));
                let mut exposed: Vec<String> = box_walls(&at(outline), &[0])
                    .iter()
                    .map(|w| w.replace(",2.5,0,0,", ",2.8,0,0,"))
                    .collect();
                let ring = at(&house);
                for (i, (name, profile)) in [
                    ("Knee S", ""),
                    ("Gable E", r#""{""geometry_face"":{""top_profile"":[{""h"":1},{""h"":3.5},{""h"":1}]}}""#),
                    ("Knee N", ""),
                    ("Gable W", r#""{""geometry_face"":{""top_profile"":[{""h"":1},{""h"":3.5},{""h"":1}]}}""#),
                ]
                .into_iter()
                .enumerate()
                {
                    let row = wall(name, 1, ring[i], ring[(i + 1) % 4], 1.0);
                    exposed.push(row.replace(",1,0,0,", ",1,0,2.8,") + profile);
                }
                for (name, pts, way) in [
                    (
                        "Roof S",
                        [[0.0, 0.0], [8.0, 0.0], [8.0, 3.0], [0.0, 3.0]],
                        180.0,
                    ),
                    (
                        "Roof N",
                        [[8.0, 6.0], [0.0, 6.0], [0.0, 3.0], [8.0, 3.0]],
                        0.0,
                    ),
                ] {
                    let way = f64::rem_euclid(way - degrees, 360.0);
                    exposed.push(high(plane(name, 2, &at(&pts), 39.8, way, false), "3.8"));
                }
                for (i, (pts, pitch, way)) in roof.iter().enumerate() {
                    let way = if *pitch == 0.0 {
                        0.0
                    } else {
                        f64::rem_euclid(way - degrees, 360.0)
                    };
                    let row = plane(&format!("Ext {i}"), 1, &at(pts), *pitch, way, *pitch > 0.0);
                    exposed.push(high(row, "2.8"));
                }
                let ground_under = if two_floors {
                    let ext = ground(&at(extension)).replace("Floor", "Ext floor");
                    ground(&at(&house)) + "\n" + ext.lines().last().unwrap()
                } else {
                    ground(&at(outline))
                };
                let text = csv(SETTINGS, &exposed, &ground_under);
                let front = door("Front", "W00", [3.5, 0.0], [4.5, 0.0]);
                let turned = door("Front", "W00", turn(&[3.5, 0.0]), turn(&[4.5, 0.0]));
                let (model, errors, _) = run(&text.replace(&front, &turned));
                let name = format!(
                    "{plan} m², {} planes, two floors {two_floors}, {degrees}°",
                    roof.len()
                );
                assert!(errors.is_empty(), "{name}: {errors:#?}");
                let mut parts: Vec<(String, f64)> = parts_of(&model)
                    .into_iter()
                    .map(|(_, roof, _, ceiling)| (roof, ceiling))
                    .collect();
                parts.sort_by(|a, b| a.1.total_cmp(&b.1));
                let own = match roof[0].1 {
                    0.0 => Some("Unknown Flat"),
                    _ if two_floors => Some("Unknown Pitched (Unheated)"),
                    _ => None,
                };
                let kinds: Vec<&str> = parts.iter().map(|(roof, _)| roof.as_str()).collect();
                let expected: Vec<&str> = ["Room In Roof"].into_iter().chain(own).collect();
                assert_eq!(kinds, expected, "{name}");
                if own.is_some() {
                    assert_eq!((parts[0].1, parts[1].1), (2.55, 2.8), "{name}");
                }
                assert!((roof_plan(&model) - plan).abs() < 0.02, "{name}: {model:#}");
            }
        }
    }

    /// A bungalow with a room in the roof over its west half, loft over the rest, and an
    /// extension on its own floor at the east end under the same roof: each loft slope runs on
    /// from the house over the extension, and is mostly over the house. The extension, a part
    /// beside the room, takes the loft over it as its roof.
    #[test]
    fn a_part_beside_the_room_takes_the_loft_that_runs_on_over_it() {
        let ext: [P; 4] = [[8.0, 0.0], [10.0, 0.0], [10.0, 6.0], [8.0, 6.0]];
        let room_wall = |name: &str, x: f64| {
            wall(name, 1, [x, 0.0], [x, 6.0], 0.0)
                + r#""{""geometry_face"":{""top_profile"":[{""h"":0},{""h"":2.5},{""h"":0}]}}""#
        };
        let exposed = vec![
            wall("W00", 0, [0.0, 0.0], [8.0, 0.0], 2.8),
            wall("Ext S", 0, [8.0, 0.0], [10.0, 0.0], 2.8),
            wall("Ext E", 0, [10.0, 0.0], [10.0, 6.0], 2.8),
            wall("Ext N", 0, [10.0, 6.0], [8.0, 6.0], 2.8),
            wall("W01", 0, [8.0, 6.0], [0.0, 6.0], 2.8),
            wall("W02", 0, [0.0, 6.0], [0.0, 0.0], 2.8),
            plane(
                "Roof S",
                1,
                &[[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]],
                40.0,
                180.0,
                false,
            ),
            plane(
                "Roof N",
                1,
                &[[0.0, 3.0], [4.0, 3.0], [4.0, 6.0], [0.0, 6.0]],
                40.0,
                0.0,
                false,
            ),
            plane(
                "Loft S",
                1,
                &[[4.0, 0.0], [10.0, 0.0], [10.0, 3.0], [4.0, 3.0]],
                40.0,
                180.0,
                true,
            ),
            plane(
                "Loft N",
                1,
                &[[4.0, 3.0], [10.0, 3.0], [10.0, 6.0], [4.0, 6.0]],
                40.0,
                0.0,
                true,
            ),
            room_wall("G W", 0.0),
            room_wall("G loft", 4.0),
        ];
        let floors = grounds(&[
            ("Main floor", "Slab_no_edge_insulation", "", 0, &BOX),
            ("Ext floor", "Suspended_floor", "", 0, &ext),
        ]);
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &floors));
        assert!(errors.is_empty(), "{errors:#?}");
        let mut parts = parts_of(&model);
        parts.sort_by(|a, b| a.0.cmp(&b.0));
        let roofs: Vec<(&str, &str)> = parts.iter().map(|p| (p.0.as_str(), p.1.as_str())).collect();
        assert_eq!(
            roofs,
            vec![
                ("Ext floor", "Unknown Pitched (Unheated)"),
                ("Main", "Room In Roof")
            ],
            "{parts:#?}"
        );
    }

    /// The bungalow of `a_part_beside_the_room_takes_the_loft_that_runs_on_over_it`, as the Roof
    /// tool draws it now: each loft slope cut where the floors meet (roofPart.ts `piecesAtFloors`),
    /// the main part's lofts stating `main` and the extension's `ext` (extra_json fields).
    fn room_and_extension_cut(main: &str, ext: &str) -> String {
        let ext_floor: [P; 4] = [[8.0, 0.0], [10.0, 0.0], [10.0, 6.0], [8.0, 6.0]];
        let room_wall = |name: &str, x: f64| {
            wall(name, 1, [x, 0.0], [x, 6.0], 0.0)
                + r#""{""geometry_face"":{""top_profile"":[{""h"":0},{""h"":2.5},{""h"":0}]}}""#
        };
        let stating = |row: String, extra: &str| format!("{row}\"{{{extra}}}\"");
        let exposed = vec![
            wall("W00", 0, [0.0, 0.0], [8.0, 0.0], 2.8),
            wall("Ext S", 0, [8.0, 0.0], [10.0, 0.0], 2.8),
            wall("Ext E", 0, [10.0, 0.0], [10.0, 6.0], 2.8),
            wall("Ext N", 0, [10.0, 6.0], [8.0, 6.0], 2.8),
            wall("W01", 0, [8.0, 6.0], [0.0, 6.0], 2.8),
            wall("W02", 0, [0.0, 6.0], [0.0, 0.0], 2.8),
            plane(
                "Roof S",
                1,
                &[[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]],
                40.0,
                180.0,
                false,
            ),
            plane(
                "Roof N",
                1,
                &[[0.0, 3.0], [4.0, 3.0], [4.0, 6.0], [0.0, 6.0]],
                40.0,
                0.0,
                false,
            ),
            stating(
                plane(
                    "Loft S",
                    1,
                    &[[4.0, 0.0], [8.0, 0.0], [8.0, 3.0], [4.0, 3.0]],
                    40.0,
                    180.0,
                    true,
                ),
                main,
            ),
            stating(
                plane(
                    "Loft N",
                    1,
                    &[[4.0, 3.0], [8.0, 3.0], [8.0, 6.0], [4.0, 6.0]],
                    40.0,
                    0.0,
                    true,
                ),
                main,
            ),
            stating(
                plane(
                    "Ext loft S",
                    1,
                    &[[8.0, 0.0], [10.0, 0.0], [10.0, 3.0], [8.0, 3.0]],
                    40.0,
                    180.0,
                    true,
                ),
                ext,
            ),
            stating(
                plane(
                    "Ext loft N",
                    1,
                    &[[8.0, 3.0], [10.0, 3.0], [10.0, 6.0], [8.0, 6.0]],
                    40.0,
                    0.0,
                    true,
                ),
                ext,
            ),
            room_wall("G W", 0.0),
            room_wall("G loft", 4.0),
        ];
        let floors = grounds(&[
            ("Main floor", "Slab_no_edge_insulation", "", 0, &BOX),
            ("Ext floor", "Suspended_floor", "", 0, &ext_floor),
        ]);
        csv(SETTINGS, &exposed, &floors)
    }

    /// A part's roof construction as HEM:EPC takes it: the construction's stated insulation and the roof's age band.
    fn roof_of(model: &Value, part: &str) -> (Value, Value, Value) {
        let roof = &model["Zone"]["building_parts"][part]["roof"];
        let key = roof["construction"]
            .as_str()
            .or(roof["unheated_pitched_roof_construction"].as_str())
            .unwrap_or_default();
        let c = &model["Zone"]["constructions"][key];
        (
            c["insulation_location"].clone(),
            c["insulation_thickness"].clone(),
            roof["age_band"].clone(),
        )
    }

    /// The Roof tool's hipped loft over a house and an extension in line, each floor's slopes
    /// stating its own loft insulation, after the floor between them moved and the roof was cut
    /// again (`loftAtFloors.test.ts` writes it): each floor's part takes its own.
    #[test]
    fn a_hipped_roof_cut_at_two_floors_takes_each_floors_loft() {
        let lofts = saved_lofts(include_str!(
            "../tests/fixtures/rooms_per_part/hipped_loft_two_floors.csv"
        ));
        assert_eq!(lofts, [json!(100), json!(300)]);
    }

    /// The hipped plan with the extension's floor deleted while its slopes state 300 mm and the
    /// main floor's 100 mm: the editor refuses to join them and offers Refit, so the slopes stay
    /// cut at a floor no longer drawn. They are one loft over one floor now, and the run says to
    /// refit the roof (Refit cuts it again, or names the values to give them), not to give them
    /// one value outright.
    #[test]
    fn a_loft_cut_at_a_floor_no_longer_drawn_names_refit() {
        let saved = include_str!("../tests/fixtures/rooms_per_part/hipped_loft_two_floors.csv");
        // The row's Refit button fits the roof again (`issueAction`).
        assert_eq!(
            stale_loft_cut_fix(saved),
            (
                "Roof 1 is cut where floors under it met before a floor changed. Refit Roof 1."
                    .to_string(),
                Some(IssueFix::Refit)
            )
        );
        // A roof with no name in its tag: the sentence still starts with a capital.
        let unnamed = saved.replace(r#",""bundle_name"":""Roof 1"""#, "");
        assert_ne!(unnamed, saved);
        assert_eq!(
            stale_loft_cut_fix(&unnamed).0,
            "This roof is cut where floors under it met before a floor changed. Refit this roof."
        );
        // A roof saved as drawn keeps its planes, cut and all: Refit is not its fix, so the error
        // asks for one value, with no button.
        let drawn = saved.replace(r#""parameters"":{"#, r#""parameters"":{""drawn"":true,"#);
        assert_ne!(drawn, saved);
        assert_eq!(
            stale_loft_cut_fix(&drawn),
            (
                "Give these elements the same insulation thickness.".to_string(),
                None
            )
        );
    }

    /// The fix the insulation thickness error names when the extension floor under the hipped
    /// loft of `saved` is deleted after the cut, and the fix the error carries.
    fn stale_loft_cut_fix(saved: &str) -> (String, Option<IssueFix>) {
        let gone: String = saved
            .lines()
            .filter(|l| !l.starts_with("Extension 1 Floor,"))
            .map(|l| format!("{l}\n"))
            .collect();
        assert_ne!(gone.len(), saved.len());
        let (head, rest) = gone.split_once('\n').unwrap();
        let text = format!("{head}\nIsExistingBuilding,TRUE\nHEMIE_age_band,I\nPostcode,MK40 1AA\nHEMIE_construction_external_wall,\"{{\"\"wall_construction_type\"\":\"\"cavity\"\"}}\"\nHEMIE_construction_sheltered_wall,\"{{\"\"wall_construction_type\"\":\"\"timber frame\"\"}}\"\n{rest}");
        let (_, errors, _) = run(&text);
        let thickness: Vec<&ValidationError> = errors
            .iter()
            .filter(|e| e.message.contains("insulation thickness"))
            .collect();
        assert_eq!(thickness.len(), 1, "{errors:#?}");
        let (_, fix) = thickness[0]
            .message
            .split_once("). ")
            .expect("the values, then the fix");
        (fix.to_string(), thickness[0].fix)
    }

    /// Each part's loft insulation thickness, sorted, of a model the editor saved
    /// (`loftAtFloors.test.ts`), with the settings an existing building needs.
    fn saved_lofts(saved: &str) -> Vec<Value> {
        let (head, rest) = saved.split_once('\n').expect("a metadata row");
        let text = format!("{head}\nIsExistingBuilding,TRUE\nHEMIE_age_band,I\nPostcode,MK40 1AA\nHEMIE_construction_external_wall,\"{{\"\"wall_construction_type\"\":\"\"cavity\"\"}}\"\nHEMIE_construction_sheltered_wall,\"{{\"\"wall_construction_type\"\":\"\"timber frame\"\"}}\"\n{rest}");
        let (model, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        let mut lofts: Vec<Value> = model["Zone"]["building_parts"]
            .as_object()
            .unwrap()
            .keys()
            .map(|k| roof_of(&model, k).1)
            .collect();
        lofts.sort_by_key(Value::to_string);
        lofts
    }

    /// The editor's `floorBesideRoom` and `pieces` take one rule: a floor sharing at most
    /// `FLOOR_OVERLAP` with the room's footprint is beside it. A room 0.3 m² over the extension's
    /// floor leaves it beside, and the editor gives its loft the extension's 300 mm, which its own
    /// part takes; 0.9 m² over it, the floor is under the room, the editor gives the loft the
    /// room's, and no part takes 300 mm (`loftAtFloors.test.ts` writes both).
    #[test]
    fn the_editor_and_the_converter_put_a_floor_beside_the_room_alike() {
        let beside = saved_lofts(include_str!(
            "../tests/fixtures/rooms_per_part/room_edge_beside.csv"
        ));
        assert!(beside.contains(&json!(300)), "{beside:?}");
        let under = saved_lofts(include_str!(
            "../tests/fixtures/rooms_per_part/room_edge_under.csv"
        ));
        assert!(!under.contains(&json!(300)), "{under:?}");
    }

    /// The extension under the house roof, beside the room, its loft cut where the floors meet: it
    /// takes its own loft insulation and age band, and the room's part takes the house's.
    #[test]
    fn a_part_beside_the_room_takes_its_own_loft_insulation() {
        let joists = |mm: u32, band: &str| {
            format!(
                r#"""insulation_location"":""at_joists"",""insulation_thickness"":{mm},""age_band"":""{band}"""#
            )
        };
        let (model, errors, _) = run(&room_and_extension_cut(&joists(0, "G"), &joists(200, "H")));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            roof_of(&model, "Ext floor"),
            (json!("at_joists"), json!(200), json!("H")),
            "{model:#}"
        );
        let main = roof_of(&model, "Main");
        assert_ne!(main.1, json!(200), "{model:#}");
    }

    /// The same values on the cut slopes give the HEM input the whole slopes give, to the bit.
    #[test]
    fn a_loft_cut_where_the_floors_meet_with_one_value_sends_what_the_whole_loft_sends() {
        let joists = r#"""insulation_location"":""at_joists"",""insulation_thickness"":150"#;
        let (cut, errors, _) = run(&room_and_extension_cut(joists, joists));
        assert!(errors.is_empty(), "{errors:#?}");
        let whole_text = room_and_extension_cut(joists, joists)
            .lines()
            .filter(|l| !l.starts_with("Ext loft"))
            .collect::<Vec<_>>()
            .join("\n")
            .replace("4,0,1|8,0,1|8,3,1|4,3,1", "4,0,1|10,0,1|10,3,1|4,3,1")
            .replace("4,3,1|8,3,1|8,6,1|4,6,1", "4,3,1|10,3,1|10,6,1|4,6,1");
        let (whole, errors, _) = run(&whole_text);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(cut["Zone"], whole["Zone"]);
    }

    /// A loft with no room over one floor, its slopes stating two insulations where the Roof tool
    /// cuts them (two floors HEMIE takes as one): two building parts, each with its own loft,
    /// where one part refused them.
    #[test]
    fn lofts_that_differ_over_one_part_are_two_parts() {
        let stating = |row: String, mm: u32| {
            format!(
                r#"{row}"{{""insulation_location"":""at_joists"",""insulation_thickness"":{mm}}}""#
            )
        };
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend([
            stating(
                plane(
                    "West S",
                    1,
                    &[[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]],
                    40.0,
                    180.0,
                    true,
                ),
                100,
            ),
            stating(
                plane(
                    "West N",
                    1,
                    &[[0.0, 3.0], [4.0, 3.0], [4.0, 6.0], [0.0, 6.0]],
                    40.0,
                    0.0,
                    true,
                ),
                100,
            ),
            stating(
                plane(
                    "East S",
                    1,
                    &[[4.0, 0.0], [8.0, 0.0], [8.0, 3.0], [4.0, 3.0]],
                    40.0,
                    180.0,
                    true,
                ),
                250,
            ),
            stating(
                plane(
                    "East N",
                    1,
                    &[[4.0, 3.0], [8.0, 3.0], [8.0, 6.0], [4.0, 6.0]],
                    40.0,
                    0.0,
                    true,
                ),
                250,
            ),
        ]);
        let floors = grounds(&[
            (
                "West floor",
                "Slab_no_edge_insulation",
                "",
                0,
                &[[0.0, 0.0], [4.0, 0.0], [4.0, 6.0], [0.0, 6.0]],
            ),
            (
                "East floor",
                "Slab_no_edge_insulation",
                "",
                0,
                &[[4.0, 0.0], [8.0, 0.0], [8.0, 6.0], [4.0, 6.0]],
            ),
        ]);
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &floors));
        assert!(errors.is_empty(), "{errors:#?}");
        let mut lofts: Vec<Value> = model["Zone"]["building_parts"]
            .as_object()
            .unwrap()
            .keys()
            .map(|k| roof_of(&model, k).1)
            .collect();
        lofts.sort_by_key(|v| v.to_string());
        assert_eq!(lofts, vec![json!(100), json!(250)], "{model:#}");
    }

    /// A turned bungalow with a room in the roof over its west half and over the rest a loft whose two
    /// slopes differ in insulation, so one is the roof of a part of its own, and an
    /// extension open to both across the line between them: that line's end is a corner of the
    /// extension too, so the three parts share their edges to the last decimal place (HEMIE
    /// refuses parts that overlap by more than 1e-9 m²). So do a storey and the lower roof beside it.
    #[test]
    fn parts_that_meet_along_an_open_edge_share_their_corners() {
        let turn = |q: &P| {
            let (s, c) = f64::to_radians(23.4).sin_cos();
            let mm = |v: f64| (v * 1000.0).round() / 1000.0;
            [mm(q[0] * c - q[1] * s), mm(q[0] * s + q[1] * c)]
        };
        let at = |ring: &[P]| ring.iter().map(turn).collect::<Vec<P>>();
        let outline = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 6.0],
            [6.0, 6.0],
            [6.0, 9.0],
            [2.0, 9.0],
            [2.0, 6.0],
            [0.0, 6.0],
        ];
        let ext = [[2.0, 6.0], [6.0, 6.0], [6.0, 9.0], [2.0, 9.0]];
        let mut exposed: Vec<String> = box_walls(&at(&outline), &[0])
            .iter()
            .map(|w| w.replace(",2.5,0,0,", ",2.8,0,0,"))
            .collect();
        for x in [0.0, 4.0] {
            exposed.push(
                wall(&format!("G{x}"), 1, turn(&[x, 0.0]), turn(&[x, 6.0]), 0.0)
                    + r#""{""geometry_face"":{""top_profile"":[{""h"":0},{""h"":2.5},{""h"":0}]}}""#,
            );
        }
        for (x, loft) in [(0.0, false), (4.0, true)] {
            for (y, way) in [(0.0, 156.6), (3.0, 336.6)] {
                let ring = [[x, y], [x + 4.0, y], [x + 4.0, y + 3.0], [x, y + 3.0]];
                let row = plane(&format!("R{x}{y}"), 1, &at(&ring), 40.0, way, loft);
                let insulation = [r#""{""u_value"":0.2}""#, r#""{""u_value"":0.4}""#];
                exposed.push(
                    row + if loft {
                        insulation[(y > 0.0) as usize]
                    } else {
                        ""
                    },
                );
            }
        }
        exposed.push(plane("Ext roof", 1, &at(&ext), 0.0, 0.0, false));
        let floors = grounds(&[
            ("Main floor", "Slab_no_edge_insulation", "", 0, &at(&BOX)),
            ("Ext floor", "Suspended_floor", "", 0, &at(&ext)),
        ]);
        let front = door("Front", "W00", [3.5, 0.0], [4.5, 0.0]);
        let turned = door("Front", "W00", turn(&[3.5, 0.0]), turn(&[4.5, 0.0]));
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &floors).replace(&front, &turned));
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        let rings: Vec<Vec<P>> = parts
            .values()
            .map(|p| linear_ring(p["storeys"][0]["floorplan"].as_str().unwrap()).unwrap())
            .collect();
        assert_eq!(rings.len(), 3, "{rings:?}");
        for (p, ring) in parts.values().zip(&rings) {
            let walls = p["walls"].as_array().unwrap();
            for (i, (a, b)) in edges(ring).enumerate() {
                if walls.iter().any(|w| w["floorplan_index"] == i) {
                    continue;
                }
                for q in rings.iter().flatten() {
                    assert!(
                        seg_dist(*q, a, b) > 1e-3 || dist(*q, a) <= 1e-3 || dist(*q, b) <= 1e-3,
                        "{q:?} is on the open edge {a:?} to {b:?}"
                    );
                }
            }
        }
        // Upper storeys over part of the storey below: each storey's walls, one per side, and each
        // flat roof with its level.
        let converts = |storeys: &[Vec<P>], roofs: &[(i64, Vec<P>)]| {
            let mut exposed: Vec<String> = Vec::new();
            for (level, ring) in storeys.iter().enumerate() {
                let base = format!(",0,{:.1},FALSE", 2.8 * level as f64);
                let walls = box_walls(ring, &[level as i64]);
                exposed.extend(walls.iter().map(|w| w.replace(",0,0,FALSE", &base)));
            }
            // The front door is on the longest wall, so that wall's part is the main one.
            let (host, (a, b)) = (edges(&storeys[0]).enumerate())
                .max_by(|(_, x), (_, y)| dist(x.0, x.1).total_cmp(&dist(y.0, y.1)))
                .unwrap();
            let on = |k: f64| add(a, scale(sub(b, a), k));
            let door = door("Door", &format!("W0{host}"), on(0.4), on(0.6));
            exposed.push(door + r#""{""is_front_door"":true}""#);
            for (k, (level, ring)) in roofs.iter().enumerate() {
                let area = format!("Opaque,{:.3},", signed_area(ring).abs());
                exposed.push(
                    plane(&format!("R{k}"), *level, ring, 0.0, 0.0, false)
                        .replace("Opaque,10,", &area)
                        .replace(",5.6,", &format!(",{:.1},", 2.8 * *level as f64)),
                );
            }
            let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&storeys[0])));
            assert!(errors.is_empty(), "{storeys:?}: {errors:#?}");
        };
        // The wall over the lower roof is in two pieces, which meet at a corner that the ground
        // storey does not have.
        for degrees in [10.0, 25.0, 40.0, 55.0, 70.0, 85.0] {
            let t = |q: P| turned_point(q, degrees);
            let [a, b, c, d] = BOX.map(t);
            let (west, middle, east) = (t([0.0, 2.0]), t([3.0, 2.0]), t([8.0, 2.0]));
            let upper = vec![west, middle, east, c, d];
            let lower = (1, vec![west, a, b, east]);
            converts(&[vec![a, b, c, d], upper.clone()], &[(2, upper), lower]);
        }
        let ring = |text: &str| -> Vec<P> {
            let point = |p: &str| {
                let (x, y) = p.split_once(',').unwrap();
                [x, y].map(|v| crate::builder::parse_finite(v).unwrap())
            };
            text.split('|').map(point).collect()
        };
        type Plan<'a> = (&'a [&'a str], &'a [(i64, &'a str)]);
        let plans: [Plan; 4] = [
            // An L under one arm's upper storey.
            (
                &["0,0|3.015,4.225|-5.132,10.04|-6.977,7.454|-4.694,5.826|-5.865,4.185", "-0.35,6.627|-5.132,10.04|-6.977,7.454|-5.546,6.433|-3.602,5.046|-2.194,4.042"],
                &[(1, "0,0|3.015,4.225|-0.35,6.627|-2.194,4.042|-4.694,5.826|-5.865,4.185"), (2, "-0.35,6.627|-5.132,10.04|-6.977,7.454|-2.194,4.042")],
            ),
            // A U: the upper storey's wall passes the lower corners between the two arms at under
            // a millimetre, and the strip there joined the arms as one part.
            (
                &["0,0|2.913,-2.124|5.3,1.15|8.269,-1.015|5.881,-4.289|8.502,-6.199|12.184,-1.149|3.682,5.05", "2.387,3.274|10.889,-2.925|12.184,-1.149|3.682,5.05"],
                &[(1, "5.881,-4.289|8.502,-6.199|10.889,-2.925|8.269,-1.015"), (1, "0,0|2.913,-2.124|5.3,1.15|2.387,3.274"), (2, "2.387,3.274|10.889,-2.925|12.184,-1.149|3.682,5.05")],
            ),
            // A corner put outside one part moves an edge past a corner put outside before it.
            (
                &["0,0|1.093,-1.64|5.498,-8.251|11.509,-4.246|10.066,-2.081|6.696,-4.326|4.613,-1.202|7.984,1.044|6.011,4.005", "0,0|5.498,-8.251|8.138,-6.492|7.259,-5.173|3.25,0.845|2.641,1.759|0.956,0.637"],
                &[(1, "6.696,-4.326|8.138,-6.492|11.509,-4.246|10.066,-2.081"), (1, "2.641,1.759|4.613,-1.202|7.984,1.044|6.011,4.005"), (2, "5.498,-8.251|8.138,-6.492|2.641,1.759|0,0")],
            ),
            // Three storeys, where one part's outline had a corner twice, under a millimetre apart.
            (
                &["0,0|-5.637,3.004|-6.609,1.18|-7.292,-0.104|-8.734,0.664|-10.561,1.638|-11.811,-0.707|-10.524,-1.394|-2.906,-5.453|-2.392,-4.489|-1.656,-3.107", "0,0|-2.329,1.241|-5.637,3.004|-8.543,-2.449|-5.215,-4.223|-2.906,-5.453|-1.656,-3.107|-0.921,-1.728", "-1.656,-3.107|-5.031,-1.309|-7.292,-0.104|-7.929,-1.298|-8.543,-2.449|-6.281,-3.655|-4.124,-4.804|-2.906,-5.453|-2.129,-3.996"],
                &[(1, "-7.292,-0.104|-10.561,1.638|-11.811,-0.707|-8.543,-2.449"), (2, "-5.637,3.004|-7.292,-0.104|-1.656,-3.107|0,0"), (3, "-7.292,-0.104|-8.543,-2.449|-2.906,-5.453|-1.656,-3.107")],
            ),
        ];
        for (storeys, roofs) in plans {
            let storeys: Vec<Vec<P>> = storeys.iter().map(|t| ring(t)).collect();
            let roofs: Vec<(i64, Vec<P>)> = roofs.iter().map(|(l, t)| (*l, ring(t))).collect();
            converts(&storeys, &roofs);
        }
    }

    /// A point of a plan turned by `degrees`, to the millimetre as the editor stores it.
    fn turned_point(q: P, degrees: f64) -> P {
        let (s, c) = degrees.to_radians().sin_cos();
        let mm = |v: f64| (v * 1000.0).round() / 1000.0;
        [mm(q[0] * c - q[1] * s), mm(q[0] * s + q[1] * c)]
    }

    /// A bungalow on one floor with the plan `outline`, turned by `degrees`: a room in the roof drawn
    /// by hand over `room` (its west and east ends) of the 6 m deep house, knee walls 1 m high, under
    /// two slopes from the first to the last x of `slopes` (U 0.25), and the roofs `others` (outline,
    /// pitch, way it faces, unheated, U-value).
    fn hand_drawn(
        outline: &[P],
        degrees: f64,
        room: [f64; 2],
        slopes: [f64; 2],
        others: &[(Vec<P>, f64, f64, bool, f64)],
    ) -> String {
        let at = |ring: &[P]| {
            ring.iter()
                .map(|q| turned_point(*q, degrees))
                .collect::<Vec<P>>()
        };
        let mut exposed: Vec<String> = box_walls(&at(outline), &[0])
            .iter()
            .map(|w| w.replace(",2.5,0,0,", ",2.8,0,0,"))
            .collect();
        let [west, east] = room;
        let ring = at(&[[west, 0.0], [east, 0.0], [east, 6.0], [west, 6.0]]);
        let gable = r#""{""geometry_face"":{""top_profile"":[{""h"":1},{""h"":3.5},{""h"":1}]}}""#;
        for (i, name) in ["Knee S", "Gable E", "Knee N", "Gable W"]
            .iter()
            .enumerate()
        {
            let row =
                wall(name, 1, ring[i], ring[(i + 1) % 4], 1.0).replace(",1,0,0,", ",1,0,2.8,");
            exposed.push(row + if i % 2 == 1 { gable } else { "" });
        }
        let [from, to] = slopes;
        let south = vec![[from, 0.0], [to, 0.0], [to, 3.0], [from, 3.0]];
        let north = vec![[to, 6.0], [from, 6.0], [from, 3.0], [to, 3.0]];
        let own = [
            (south, 39.8, 180.0, false, 0.25),
            (north, 39.8, 0.0, false, 0.25),
        ];
        for (i, (pts, pitch, way, unheated, u)) in own.iter().chain(others).enumerate() {
            let way = if *pitch == 0.0 {
                0.0
            } else {
                f64::rem_euclid(way - degrees, 360.0)
            };
            let row = plane(&format!("Roof {i}"), 1, &at(pts), *pitch, way, *unheated);
            let area = signed_area(pts).abs() / pitch.to_radians().cos();
            let row = row
                .replace("Opaque,10,", &format!("Opaque,{area},"))
                .replace(",5.6,", ",3.8,");
            exposed.push(format!(r#"{row}"{{""u_value"":{u}}}""#));
        }
        let text = csv(SETTINGS, &exposed, &ground(&at(outline)));
        let door = |a: P, b: P| door("Front", "W00", a, b);
        let front = door(
            turned_point([0.5, 0.0], degrees),
            turned_point([1.5, 0.0], degrees),
        );
        text.replace(&door([3.5, 0.0], [4.5, 0.0]), &front)
    }

    /// Two slopes of 30 degrees over the box from `a` to `b`, with the ridge north to south.
    fn wing_roof(a: P, b: P, unheated: bool, u: f64) -> Vec<(Vec<P>, f64, f64, bool, f64)> {
        let mid = (a[0] + b[0]) / 2.0;
        let half = |x: f64, y: f64| vec![[x, a[1]], [y, a[1]], [y, b[1]], [x, b[1]]];
        vec![
            (half(a[0], mid), 30.0, 270.0, unheated, u),
            (half(mid, b[0]), 30.0, 90.0, unheated, u),
        ]
    }

    /// The same house gives the same parts at every bearing: a room in the roof and, on one floor with
    /// the house, an L, a T, a U, and extensions on two and on three sides, whose roofs are lofts,
    /// flat or vaulted, with a loft past the room's end.
    #[test]
    fn a_house_gives_the_same_parts_at_every_bearing() {
        let flat = |a: P, b: P| (vec![a, [b[0], a[1]], b, [a[0], b[1]]], 0.0, 0.0, false, 0.3);
        let loft = |u: f64| {
            let side = |y: f64, way: f64| {
                let ring = vec![[8.0, y], [11.0, y], [11.0, y + 3.0], [8.0, y + 3.0]];
                (ring, 39.8, way, true, u)
            };
            [side(0.0, 180.0), side(3.0, 0.0)]
        };
        let l = [
            [0.0, 0.0],
            [11.0, 0.0],
            [11.0, 6.0],
            [4.0, 6.0],
            [4.0, 9.5],
            [0.0, 9.5],
            [0.0, 6.0],
        ];
        let t = [
            [0.0, 0.0],
            [11.0, 0.0],
            [11.0, 6.0],
            [7.0, 6.0],
            [7.0, 9.5],
            [3.0, 9.5],
            [3.0, 6.0],
            [0.0, 6.0],
        ];
        let u = [
            [0.0, 0.0],
            [11.0, 0.0],
            [11.0, 9.5],
            [8.5, 9.5],
            [8.5, 6.0],
            [2.5, 6.0],
            [2.5, 8.0],
            [0.0, 8.0],
        ];
        let two_sides = [
            [0.0, 0.0],
            [11.0, 0.0],
            [11.0, 6.0],
            [7.0, 6.0],
            [7.0, 9.5],
            [3.0, 9.5],
            [3.0, 6.0],
            [0.0, 6.0],
            [0.0, 5.0],
            [-2.0, 5.0],
            [-2.0, 1.0],
            [0.0, 1.0],
        ];
        let three_sides = [
            [0.0, 0.0],
            [6.0, 0.0],
            [6.0, -2.0],
            [10.0, -2.0],
            [10.0, 0.0],
            [11.0, 0.0],
            [11.0, 6.0],
            [7.0, 6.0],
            [7.0, 9.5],
            [3.0, 9.5],
            [3.0, 6.0],
            [0.0, 6.0],
            [0.0, 5.0],
            [-2.0, 5.0],
            [-2.0, 1.0],
            [0.0, 1.0],
        ];
        let west = flat([-2.0, 1.0], [0.0, 5.0]);
        let mid = |unheated: bool, u: f64| wing_roof([3.0, 6.0], [7.0, 9.5], unheated, u);
        let cases = [
            (&l[..], wing_roof([0.0, 6.0], [4.0, 9.5], true, 0.25), 1),
            (&l[..], wing_roof([0.0, 6.0], [4.0, 9.5], false, 0.25), 2),
            (&t[..], mid(true, 0.4), 2),
            (&t[..], vec![flat([3.0, 6.0], [7.0, 9.5])], 2),
            (
                &u[..],
                vec![flat([8.5, 6.0], [11.0, 9.5]), flat([0.0, 6.0], [2.5, 8.0])],
                3,
            ),
            (
                &two_sides[..],
                [mid(false, 0.25), vec![west.clone()]].concat(),
                3,
            ),
            (
                &three_sides[..],
                [mid(false, 0.25), vec![west, flat([6.0, -2.0], [10.0, 0.0])]].concat(),
                4,
            ),
        ];
        for (outline, others, count) in cases {
            let others = [loft(0.25).to_vec(), others].concat();
            let parts = |degrees: f64| {
                let text = hand_drawn(outline, degrees, [0.0, 8.0], [0.0, 8.0], &others);
                let (model, errors, _) = run(&text);
                assert!(errors.is_empty(), "{degrees}°, {count} parts: {errors:#?}");
                let plan = signed_area(outline).abs();
                assert!(
                    (roof_plan(&model) - plan).abs() < 0.05,
                    "{degrees}°: {model:#}"
                );
                let parts = model["Zone"]["building_parts"].as_object().unwrap();
                let mut parts: Vec<(String, f64)> = parts
                    .values()
                    .map(|p| {
                        let ring = linear_ring(p["storeys"][0]["floorplan"].as_str().unwrap());
                        let plan = signed_area(&ring.unwrap()).abs();
                        (
                            p["roof"]["roof_type"].to_string(),
                            (plan * 10.0).round() / 10.0,
                        )
                    })
                    .collect();
                parts.sort_by(|a, b| a.partial_cmp(b).unwrap());
                parts
            };
            let upright = parts(0.0);
            assert_eq!(upright.len(), count, "{upright:?}");
            for degrees in [7.3, 23.4, 118.9, 229.0, 301.7] {
                for (a, b) in upright.iter().zip(&parts(degrees)) {
                    assert!(
                        a.0 == b.0 && (a.1 - b.1).abs() < 0.11,
                        "{degrees}°: {a:?} {b:?}"
                    );
                }
                assert_eq!(parts(degrees).len(), count, "{degrees}°");
            }
        }
    }

    const LONG: [P; 4] = [[0.0, 0.0], [12.0, 0.0], [12.0, 6.0], [0.0, 6.0]];

    /// A heated slope drawn by hand on past the end of the room is cut there: the rest is the roof of
    /// a part beside the room, with the slope's own U-value, as where it is drawn as two slopes.
    #[test]
    fn a_slope_past_the_rooms_end_is_cut_there_and_keeps_its_u_value() {
        let past = |y: f64, way: f64| {
            let ring = vec![[8.0, y], [12.0, y], [12.0, y + 3.0], [8.0, y + 3.0]];
            (ring, 39.8, way, false, 0.25)
        };
        let two = [past(0.0, 180.0), past(3.0, 0.0)];
        for degrees in [0.0, 23.4] {
            let parts = |to: f64, others: &[_]| {
                let text = hand_drawn(&LONG, degrees, [0.0, 8.0], [0.0, to], others);
                let (model, errors, _) = run(&text);
                assert!(errors.is_empty(), "{errors:#?}");
                assert!((roof_plan(&model) - 72.0).abs() < 0.05, "{model:#}");
                let zone = &model["Zone"];
                let parts = zone["building_parts"].as_object().unwrap();
                assert_eq!(parts.len(), 2, "{model:#}");
                let vault = parts
                    .values()
                    .find(|p| p["roof"]["construction"].is_string());
                let key = vault.unwrap()["roof"]["construction"].as_str().unwrap();
                zone["constructions"][key]["u_value"].as_f64().unwrap()
            };
            let (one, drawn_as_two) = (parts(12.0, &[]), parts(8.0, &two));
            let expected = 0.25 / 39.8_f64.to_radians().cos();
            assert!((one - expected).abs() < 1e-3, "{one}");
            assert!((one - drawn_as_two).abs() < 1e-3, "{one} {drawn_as_two}");
        }
    }

    /// A strip of heated slope up to an eaves (0.6 m) past the room's end stays the room's, drawn as one
    /// slope with the room's or as its own; a wider one is a part of its own.
    #[test]
    fn a_strip_of_slope_past_the_rooms_end_stays_the_rooms() {
        let strip = |from: f64, y: f64, way: f64| {
            let ring = vec![[from, y], [12.0, y], [12.0, y + 3.0], [from, y + 3.0]];
            (ring, 39.8, way, false, 0.25)
        };
        for (east, count) in [(11.5, 1), (11.4, 1), (11.37, 2)] {
            let own = [strip(east, 0.0, 180.0), strip(east, 3.0, 0.0)];
            for (to, others) in [(12.0, &[][..]), (east, &own[..])] {
                let text = hand_drawn(&LONG, 0.0, [0.0, east], [0.0, to], others);
                let (model, errors, _) = run(&text);
                assert!(errors.is_empty(), "{east}: {errors:#?}");
                assert!((roof_plan(&model) - 72.0).abs() < 0.05, "{model:#}");
                let parts = model["Zone"]["building_parts"].as_object().unwrap();
                assert_eq!(parts.len(), count, "{east}: {model:#}");
            }
        }
    }

    /// The slopes of a roof part run on past the gable that was moved in: the area past it is no part
    /// of its own, so the error names both slopes and two fixes, and each converts.
    #[test]
    fn slopes_of_a_roof_part_past_the_rooms_end_fail_naming_the_fix() {
        let house = |east: f64, to: f64, others: &[_]| {
            let text = hand_drawn(&LONG, 0.0, [0.0, east], [0.0, to], others);
            run(&of_a_roof_part(&text))
        };
        let (_, errors, _) = house(8.0, 12.0, &[]);
        let message = "Roofs 'Roof 0', 'Roof 1' are heated slopes past the end of the room in the roof, and Vulcan cannot make the area under them a building part. Draw the gable of the room at the end of the slopes, or draw the slopes past the room as a loft.";
        assert!(errors.iter().any(|e| e.message == message), "{errors:#?}");
        for (model, errors, _) in [
            house(12.0, 12.0, &[]),
            house(8.0, 8.0, &loft_past(8.0, 0.25)),
        ] {
            assert!(errors.is_empty(), "{errors:#?}");
            assert!((roof_plan(&model) - 72.0).abs() < 0.05, "{model:#}");
        }
    }

    /// `text` with the slopes `Roof 0` and `Roof 1` of one roof part.
    fn of_a_roof_part(text: &str) -> String {
        let tag = r#"{""hemie_bundle"":{""bundle_id"":""roof-1"",""kind"":""roof"",""role"":""slope""},""u_value"""#;
        let tagged = |l: &str| l.replace(r#"{""u_value"""#, tag);
        with_lines(&with_lines(text, "Roof 0,", tagged), "Roof 1,", tagged)
    }

    /// A verge over the gables, by hand and as a roof part: past the wall, with a loft at the other end,
    /// and over a flat extension on the floor of the house. It is the roof of no area, so the parts and
    /// areas are as with no verge, and the slope over the extension makes no third part.
    #[test]
    fn a_verge_past_the_rooms_gable_is_the_roof_of_no_area() {
        let l = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 3.0],
            [12.0, 3.0],
            [12.0, 6.0],
            [0.0, 6.0],
        ];
        let flat = |ring: &[P]| vec![(ring.to_vec(), 0.0, 0.0, false, 0.3)];
        let beside = flat(&[[8.0, 0.0], [12.0, 0.0], [12.0, 6.0], [8.0, 6.0]]);
        let arm = flat(&[[8.0, 3.0], [12.0, 3.0], [12.0, 6.0], [8.0, 6.0]]);
        // Each with the verge at both ends, or only at the west end.
        let cases = [
            (&BOX[..], vec![], true, vec![48.0]),
            (&LONG[..], loft_past(8.0, 0.25).to_vec(), false, vec![72.0]),
            (&LONG[..], beside, true, vec![24.0, 48.0]),
            (&l[..], arm, true, vec![12.0, 48.0]),
        ];
        let gives = |text: &str, plans: &[f64]| {
            let (model, errors, _) = run(text);
            assert!(errors.is_empty(), "{plans:?}: {errors:#?}");
            let parts = model["Zone"]["building_parts"].as_object().unwrap();
            let area = |p: &Value| {
                let ring = linear_ring(p["storeys"][0]["floorplan"].as_str().unwrap());
                signed_area(&ring.unwrap()).abs()
            };
            let mut areas: Vec<f64> = parts.values().map(area).collect();
            areas.sort_by(f64::total_cmp);
            let near = |(a, b): (&f64, &f64)| (a - b).abs() < 0.01;
            assert!(
                areas.len() == plans.len() && areas.iter().zip(plans).all(near),
                "{plans:?}: {areas:?}"
            );
            let whole: f64 = plans.iter().sum();
            assert!((roof_plan(&model) - whole).abs() < 0.05, "{model:#}");
        };
        for (outline, others, both_ends, plans) in &cases {
            for verge in [0.0, 0.5, 0.7, 1.0, 1.2] {
                let to = if *both_ends { 8.0 + verge } else { 8.0 };
                let text = hand_drawn(outline, 0.0, [0.0, 8.0], [-verge, to], others);
                gives(&of_a_roof_part(&text), plans);
                gives(&text, plans);
            }
        }
        // Slopes past the gable of an L, to the end of its arm: one is the roof of the arm, the other is over
        // the bare corner of the L, outside its walls.
        gives(
            &hand_drawn(&l, 0.0, [0.0, 8.0], [0.0, 12.0], &[]),
            &[12.0, 48.0],
        );
    }

    /// Slopes drawn the whole way over an extension or a loft with a roof of its own give that area two
    /// roofs: the error names both. Slopes ended at the gable, so that the roofs are apart, convert, as
    /// does the house with the other roof deleted.
    #[test]
    fn slopes_over_the_whole_roof_beside_the_room_fail_naming_both() {
        let beside = [[8.0, 0.0], [12.0, 0.0], [12.0, 6.0], [8.0, 6.0]];
        let flat = vec![(beside.to_vec(), 0.0, 0.0, false, 0.3)];
        let message = "'Roof 2' and 'Roof 0' overlap, so Vulcan cannot make them the roofs of two building parts. Move the two roofs apart, or delete one roof.";
        let converts = |text: &str| {
            let (model, errors, _) = run(text);
            assert!(errors.is_empty(), "{errors:#?}");
            assert!((roof_plan(&model) - 72.0).abs() < 0.05, "{model:#}");
        };
        for degrees in [0.0, 30.0] {
            let house =
                |to: f64, others: &[_]| hand_drawn(&LONG, degrees, [0.0, 8.0], [0.0, to], others);
            for others in [flat.clone(), loft_past(8.0, 0.25).to_vec()] {
                for to in [9.3, 12.0] {
                    let text = house(to, &others);
                    for text in [of_a_roof_part(&text), text] {
                        let (_, errors, _) = run(&text);
                        assert!(
                            errors.iter().any(|e| e.message == message),
                            "{degrees} {to}: {errors:#?}"
                        );
                    }
                }
                converts(&of_a_roof_part(&house(8.0, &others)));
                converts(&house(8.0, &others));
            }
            converts(&house(12.0, &[]));
        }
    }

    /// The loft of `LONG` from `east` to its end.
    fn loft_past(east: f64, u: f64) -> [(Vec<P>, f64, f64, bool, f64); 2] {
        [(0.0, 180.0), (3.0, 0.0)].map(|(y, way)| {
            let ring = vec![[east, y], [12.0, y], [12.0, y + 3.0], [east, y + 3.0]];
            (ring, 39.8, way, true, u)
        })
    }

    /// No roof drawn over a third of the storey beside the room: HEMIE would take it as a loft with the
    /// model's setting, so the run stops. The loft drawn there, as the error says, converts. A roof and
    /// a room drawn to the inside faces of the walls leave only strips, and convert.
    #[test]
    fn a_storey_beside_the_room_with_no_roof_drawn_names_the_fix() {
        let house = |others: &[_]| run(&hand_drawn(&LONG, 0.0, [0.0, 8.0], [0.0, 8.0], others));
        let stop = |area: &str| {
            format!("No roof is drawn over {area} m² of the storey beside the room in the roof. Draw a loft over that area.")
        };
        let half = [vec![[8.0, 0.0], [12.0, 0.0], [12.0, 3.0], [8.0, 3.0]]]
            .map(|ring| (ring, 39.8, 180.0, true, 0.25));
        for (others, area) in [(&[][..], "24.0"), (&half[..], "12.0")] {
            let (_, errors, _) = house(others);
            assert!(
                errors.iter().any(|e| e.message == stop(area)),
                "{errors:#?}"
            );
        }
        let (model, errors, _) = house(&loft_past(8.0, 0.25));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!((roof_plan(&model) - 72.0).abs() < 0.05, "{model:#}");
        let inner = hand_drawn(&LONG, 0.0, [0.3, 11.7], [0.3, 11.7], &[]);
        let (model, errors, _) = run(&inner);
        assert!(errors.is_empty(), "{errors:#?}");
        assert!((roof_plan(&model) - 72.0).abs() < 0.05, "{model:#}");
    }

    /// Lofts with one insulation are one loft, whatever heat capacity or finish each states.
    #[test]
    fn lofts_with_one_insulation_stay_in_the_rooms_part() {
        let lofts = [loft_past(10.0, 0.25), loft_past(8.0, 0.25)];
        let [end, next] = lofts.map(|loft| loft.to_vec());
        let next = next.into_iter().map(|(mut ring, p, w, l, u)| {
            (ring[1][0], ring[2][0]) = (10.0, 10.0);
            (ring, p, w, l, u)
        });
        let others: Vec<_> = end.into_iter().chain(next).collect();
        let text = hand_drawn(&LONG, 0.0, [0.0, 8.0], [0.0, 8.0], &others);
        let stating = |roofs: &[&str], value: &str| {
            let stated = format!(r#"{{{value},""u_value"""#);
            let add = |text: String, roof: &&str| {
                with_lines(&text, roof, |l| l.replace(r#"{""u_value"""#, &stated))
            };
            run(&roofs.iter().fold(text.clone(), add))
        };
        let one_part = |model: &Value, errors: &[ValidationError]| {
            assert!(errors.is_empty(), "{errors:#?}");
            let parts = model["Zone"]["building_parts"].as_object().unwrap();
            assert_eq!(parts.len(), 1, "{model:#}");
        };
        let (model, errors, _) = stating(&["Roof 2,"], r#"""areal_heat_capacity"":9000"#);
        one_part(&model, &errors);
        // With two finishes they are one loft too, so HEM:EPC takes one: the error's fix converts.
        let finish = r#"""surface_material"":""Brick"",""finish"":""Light buff"""#;
        let (_, errors, _) = stating(&["Roof 2,"], finish);
        let fix = "Give these elements the same finish.";
        assert!(
            errors.iter().any(|e| e.message.ends_with(fix)),
            "{errors:#?}"
        );
        let all = ["Roof 2,", "Roof 3,", "Roof 4,", "Roof 5,"];
        let (model, errors, _) = stating(&all, finish);
        one_part(&model, &errors);
    }

    /// The end of a room against a heated area, with no gable drawn: the error's party wall converts.
    #[test]
    fn a_gable_against_a_vaulted_ceiling_is_drawn_as_a_party_wall() {
        let text = hand_drawn(&LONG, 0.0, [0.0, 8.0], [0.0, 12.0], &[]);
        let with = |change: &dyn Fn(&str) -> Option<String>| {
            run(&text
                .lines()
                .filter_map(change)
                .collect::<Vec<_>>()
                .join("\n"))
        };
        let gable = |l: &str| l.starts_with("Gable E,");
        let (_, errors, _) = with(&|l| (!gable(l)).then(|| l.to_string()));
        assert!(
            errors.iter().any(|e| e.message == "The room in the roof has no gable wall at the east end, and no storey wall under that end. Draw the gable there: an outside wall, a wall to an unheated space, or a party wall where the area past the gable is heated."),
            "{errors:#?}"
        );
        let party = |l: &str| {
            let party = l.replace("BuildingElementOpaque", "BuildingElementPartyWall");
            Some(if gable(l) { party } else { l.to_string() })
        };
        let (model, errors, _) = with(&party);
        assert!(errors.is_empty(), "{errors:#?}");
        assert!((roof_plan(&model) - 72.0).abs() < 0.05, "{model:#}");
    }

    /// A flat-roofed extension too shallow for a part by its roof alone: drawn its own floor, as the
    /// error says, it is one.
    #[test]
    fn a_shallow_flat_extension_takes_a_floor_of_its_own() {
        let shallow = |floors: &str| {
            let house = rir_bungalow_with_extension(2.8, floors);
            run(&house.replace(",9,", ",6.55,"))
        };
        let l = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 6.0],
            [4.0, 6.0],
            [4.0, 9.0],
            [0.0, 9.0],
        ];
        let slab = "Slab_no_edge_insulation";
        let (_, errors, _) = shallow(&grounds(&[("Ground", slab, "", 0, &l)]));
        let fix = "draw the extension's own floor so that the floor does not reach under the room in the roof";
        assert!(
            errors.iter().any(|e| e.message.contains(fix)),
            "{errors:#?}"
        );
        let own = [
            ("Main floor", slab, "", 0, &BOX[..]),
            ("Ext floor", slab, "", 0, &EXT[..]),
        ];
        let (model, errors, _) = shallow(&grounds(&own));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!((roof_plan(&model) - 50.2).abs() < 1e-6, "{model:#}");
    }

    /// The faults of the plan sent, with its roofs: two parts 5 mm over one another at one height, and
    /// less or more roof than is drawn. Walls on one line, the part's own roof, or the room inside its
    /// storey, as each says, have none.
    #[test]
    fn a_plan_sent_with_an_overlap_or_less_roof_than_drawn_names_the_fix() {
        let part = |ring: &[P], base: f64, roof: Value| {
            let closed = ring.iter().chain(&ring[..1]);
            let points: Vec<String> = closed.map(|p| format!("{} {}", p[0], p[1])).collect();
            let ring = format!("LINEARRING ({})", points.join(", "));
            let storeys = json!([{"floorplan": ring, "ceiling_height": 2.4}]);
            json!({"base_height": base, "storeys": storeys, "roof": roof})
        };
        let ext = |south: f64| [[0.0, south], [4.0, south], [4.0, 9.0], [0.0, 9.0]];
        let flat = || json!({"roof_type": "Unknown Flat"});
        let fault = |south: f64, base: f64, house_roof: Value| {
            let ext = ext(south);
            let parts = [part(&BOX, 0.0, house_roof), part(&ext, base, flat())];
            let sent = [
                (0, 0, &BOX[..], &parts[0]["roof"]),
                (0, 0, &ext[..], &parts[1]["roof"]),
            ];
            let named = json!({"Main": parts[0], "Ext": parts[1]});
            plan_fault(
                named.as_object().unwrap(),
                0.0,
                &[BOX.to_vec(), ext.to_vec()],
                &sent,
            )
        };
        let overlap = "Building parts 'Main' and 'Ext' overlap on the plan. Move the walls between the two parts onto one line.";
        assert_eq!(fault(5.995, 0.0, flat()).as_deref(), Some(overlap));
        assert_eq!(fault(6.0, 0.0, flat()), None);
        assert_eq!(fault(5.995, 2.65, flat()), None, "over the other part");
        let room = |length: f64| json!({"full_width": 6.0, "length": length});
        let short = "The roofs drawn cover 60.0 m² of the storeys on the plan, but HEM:EPC takes 36.0 m² of them. Draw a floor of its own under each area with its own roof.";
        assert_eq!(fault(6.0, 0.0, room(4.0)).as_deref(), Some(short));
        assert_eq!(fault(6.0, 0.0, room(8.0)), None);
        let over = "The room in the roof gives 66.0 m² of roof on the plan, but the storeys under it are 60.0 m². Move the walls of the room in to the walls of the storey under the room.";
        assert_eq!(fault(6.0, 0.0, room(9.0)).as_deref(), Some(over));
    }

    /// A room in the roof drawn to the outside faces of its long walls, under the drawing tolerance past
    /// the storey, converts.
    #[test]
    fn a_room_drawn_to_the_outside_of_its_storey_converts() {
        let drawn = hand_drawn(&BOX, 0.0, [0.0, 8.0], [0.0, 8.0], &[]);
        let wide = drawn
            .replace(",0,1|", ",-0.09,1|")
            .replace(",6,1|", ",6.09,1|")
            .replace(",0,1\"", ",-0.09,1\"")
            .replace(",6,1\"", ",6.09,1\"");
        let (model, errors, _) = run(&wide);
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert!(
            (room["width"].as_f64().unwrap() - 6.18).abs() < 1e-9,
            "{room:#}"
        );
    }

    /// An extension under the loft ends 2 cm past the room's end, and the room's slope is drawn with
    /// a sliver there: the sliver stays the room's and the loft's part is no vaulted ceiling.
    #[test]
    fn a_sliver_of_the_rooms_slope_at_its_end_stays_the_rooms() {
        let outline = [
            [0.0, 0.0],
            [3.98, 0.0],
            [3.98, -3.0],
            [8.0, -3.0],
            [8.0, 6.0],
            [0.0, 6.0],
        ];
        let ext = [[3.98, -3.0], [8.0, -3.0], [8.0, 0.0], [3.98, 0.0]];
        let mut exposed: Vec<String> = box_walls(&outline, &[0])
            .iter()
            .map(|w| w.replace(",2.5,0,0,", ",2.8,0,0,"))
            .collect();
        for x in [0.0, 4.0] {
            exposed.push(
                wall(&format!("G{x}"), 1, [x, 0.0], [x, 6.0], 0.0)
                    + r#""{""geometry_face"":{""top_profile"":[{""h"":0},{""h"":2.5},{""h"":0}]}}""#,
            );
        }
        let north = |x: f64| [[x, 3.0], [x + 4.0, 3.0], [x + 4.0, 6.0], [x, 6.0]];
        let room_s = [[0.0, 0.0], [3.98, 0.0], [4.0, 1.8], [4.0, 3.0], [0.0, 3.0]];
        let sliver = [[3.98, 0.0], [4.0, 0.0], [4.0, 1.8]];
        let loft_s = [[4.0, 0.0], [8.0, 0.0], [8.0, 3.0], [4.0, 3.0]];
        exposed.extend([
            plane("Room S", 1, &room_s, 40.0, 180.0, false),
            plane("Sliver", 1, &sliver, 40.0, 180.0, false),
            plane("Room N", 1, &north(0.0), 40.0, 0.0, false),
            plane("Loft S", 1, &loft_s, 40.0, 180.0, true),
            plane("Loft N", 1, &north(4.0), 40.0, 0.0, true),
            plane("Ext roof", 1, &ext, 0.0, 0.0, false),
        ]);
        let floors = grounds(&[
            ("Main floor", "Slab_no_edge_insulation", "", 0, &BOX),
            ("Ext floor", "Suspended_floor", "", 0, &ext),
        ]);
        let text = csv(SETTINGS, &exposed, &floors);
        let front = door("Front", "W00", [3.5, 0.0], [4.5, 0.0]);
        let (model, errors, _) =
            run(&text.replace(&front, &door("Front", "W00", [1.0, 0.0], [2.0, 0.0])));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!((roof_plan(&model) - 60.06).abs() < 0.05, "{model:#}");
    }

    /// A room-in-the-roof bungalow with a flat-roofed extension drawn on its own floor: the
    /// extension's floor is beside the room, not under it, so the extension is a part of its own
    /// with its own flat roof and its full 2.4 m ceiling (no floor over it); the house keeps the
    /// room and its 2.55 m ceiling (2.8 m less the 0.25 m floor zone under the room). This holds
    /// whether the floors differ or are alike with walls of one height, as the room's part is
    /// not the extension's.
    #[test]
    fn an_extension_on_its_own_floor_beside_a_room_in_the_roof_is_its_own_part() {
        for (ext_floor, ext_height) in [("Suspended_floor", 2.4), ("Slab_no_edge_insulation", 2.8)]
        {
            let floors = grounds(&[
                ("Main floor", "Slab_no_edge_insulation", "", 0, &BOX),
                ("Ext floor", ext_floor, "", 0, &EXT),
            ]);
            let (model, errors, _) = run(&rir_bungalow_with_extension(ext_height, &floors));
            assert!(errors.is_empty(), "{ext_floor}: {errors:#?}");
            let mut parts = parts_of(&model);
            parts.sort_by(|a, b| a.0.cmp(&b.0));
            let ext_type = if ext_floor == "Suspended_floor" {
                "suspended"
            } else {
                "slab no edge insulation"
            };
            assert_eq!(parts.len(), 2, "{ext_floor}: {parts:#?}");
            let main = parts.iter().find(|p| p.0 == "Main").expect("Main");
            let ext = parts.iter().find(|p| p.0 != "Main").expect("extension");
            assert_eq!(
                (main.1.as_str(), main.2.as_str(), main.3),
                ("Room In Roof", "slab no edge insulation", 2.55),
                "{ext_floor}"
            );
            assert_eq!(
                (ext.1.as_str(), ext.2.as_str(), ext.3),
                ("Unknown Flat", ext_type, ext_height),
                "{ext_floor}"
            );
            // The extension keeps its own 4 x 3 m plan, and the room's floor is the house's 8 x 6 m:
            // none of it is over the extension.
            let parts = &model["Zone"]["building_parts"];
            let plan = |part: &Value| {
                signed_area(
                    &linear_ring(part["storeys"][0]["floorplan"].as_str().unwrap()).unwrap(),
                )
                .abs()
            };
            let (main, ext) = (&parts["Main"], &parts[ext.0.as_str()]);
            assert!((plan(ext) - 12.0).abs() < 1e-6, "{ext_floor}: {ext:#}");
            assert!((plan(main) - 48.0).abs() < 1e-6, "{ext_floor}: {main:#}");
            let room =
                main["roof"]["width"].as_f64().unwrap() * main["roof"]["length"].as_f64().unwrap();
            assert!(
                (room - 48.0).abs() < 1e-6,
                "{ext_floor}: {room} {:#}",
                main["roof"]
            );
        }
    }

    /// The room in the roof of the one part of `text`, as (width, length), with the part's plan.
    fn one_room(text: &str) -> (f64, f64, f64) {
        let (model, errors, _) = run(text);
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        assert_eq!(parts.len(), 1, "{model:#}");
        let roof = &parts.values().next().unwrap()["roof"];
        let size = |key: &str| roof[key].as_f64().unwrap();
        (size("width"), size("length"), roof_plan(&model))
    }

    /// The Roof tool's room over both wings of an L (12 x 6 m and a 6 m wide wing) and of a T, hipped:
    /// the middle of the L's walls lies on its outline, so the room's part is the one under most of
    /// its area. The room is as wide as a wing, and its length is its plan over that width, at each
    /// bearing.
    #[test]
    fn a_room_over_the_wings_of_an_l_or_a_t_is_as_wide_as_a_wing() {
        let houses = [
            (
                include_str!("../tests/fixtures/rooms_per_part/l_room_hipped.csv"),
                120.0,
            ),
            (
                include_str!("../tests/fixtures/rooms_per_part/l_room_hipped_turned.csv"),
                120.0,
            ),
            (
                include_str!("../tests/fixtures/rooms_per_part/t_room_hipped.csv"),
                132.0,
            ),
            (
                include_str!("../tests/fixtures/rooms_per_part/t_room_hipped_turned.csv"),
                132.0,
            ),
        ];
        for (text, plan) in houses {
            let room = wing_room(text);
            assert!((room.width * room.length - plan).abs() < AT_MM, "{room:?}");
            assert!((room.roof - plan).abs() < 0.05, "{room:?}");
        }
    }

    /// The floor area (m²) the Roof tool's walls give within: their ends are written to the
    /// millimetre, so a turned 120 m² L closes 119.995 m².
    const AT_MM: f64 = 0.01;

    /// A room in the roof that the Roof tool draws over the wings of an L or T at 35 degrees.
    #[derive(Debug)]
    struct WingRoom {
        width: f64,
        length: f64,
        knee: f64,
        height: f64,
        roof: f64,
    }

    /// The room of `text`, as wide as a wing: the width the pitch gives from its knee walls up to its
    /// max ceiling height. The Roof tool writes that height to the centimetre (3.10 m for 3.1006 m
    /// over a 6 m wing), so the width is 5.998 m, not 6 m.
    fn wing_room(text: &str) -> WingRoom {
        let (model, errors, _) = run(text);
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &model["Zone"]["building_parts"]["Main"]["roof"];
        let size = |key: &str| roof[key].as_f64().unwrap();
        let room = WingRoom {
            width: size("width"),
            length: size("length"),
            knee: size("average_knee_wall_height"),
            height: size("maximum_ceiling_height"),
            roof: roof_plan(&model),
        };
        let wing = 2.0 * (room.height - room.knee) / 35f64.to_radians().tan();
        assert!((room.width - wing).abs() < 1e-6, "{room:?}");
        assert!((room.width - 6.0).abs() < 0.005, "{room:?}");
        room
    }

    /// The Roof tool's room over both wings of an L with a gable at the end of each wing, the wings
    /// 6 m and 5 m deep, knee walls 1.0 m, at 0 and 30 degrees: one room with a gable at each end
    /// of its bent ridge, as wide as a wing (6 m), its length its floor area over that width. By
    /// hand, HEMIE's walls are two knee walls of 20 m x 1.0 m and two gables of 6 x 1.0 + 6 x 2.1 /
    /// 2 m², 64.6 m² in all.
    #[test]
    fn a_room_over_an_l_with_a_gable_on_each_wing_has_a_gable_at_each_end() {
        for (text, length) in [
            (
                include_str!("../tests/fixtures/rooms_per_part/l_room_gables.csv"),
                20.0,
            ),
            (
                include_str!("../tests/fixtures/rooms_per_part/l_room_gables_turned.csv"),
                20.0,
            ),
            (
                include_str!("../tests/fixtures/rooms_per_part/l_room_unequal_gables.csv"),
                19.0,
            ),
            (
                include_str!("../tests/fixtures/rooms_per_part/l_room_unequal_gables_turned.csv"),
                19.0,
            ),
        ] {
            let room = wing_room(text);
            assert!(
                (room.width * room.length - 6.0 * length).abs() < AT_MM,
                "{room:?}"
            );
            assert!((room.knee - 1.0).abs() < 1e-9, "{room:?}");
            // HEMIE's walls, from the room's size: within 0.02 m² of the figure by hand.
            let gable = room.width * room.knee + (room.height - room.knee) * room.width / 2.0;
            let walls = 2.0 * room.length * room.knee + 2.0 * gable;
            assert!((walls - (2.0 * length + 24.6)).abs() < 0.02, "{walls}");
        }
        // A T with gables at the two ends of its main range and a hip at the end of its stem.
        let room = wing_room(include_str!(
            "../tests/fixtures/rooms_per_part/t_room_gables_hip_end.csv"
        ));
        assert!((room.width * room.length - 132.0).abs() < AT_MM, "{room:?}");
        assert!((room.roof - 132.0).abs() < 0.05, "{room:?}");
    }

    /// A T with a gable at the end of each of its three wings: HEM:EPC takes a room in the roof with
    /// gables at two ends only, so the run stops (question E117).
    #[test]
    fn a_room_with_gables_at_three_ends_stops() {
        let (_, errors, _) = run(include_str!(
            "../tests/fixtures/rooms_per_part/t_room_three_gables.csv"
        ));
        let message = "The room in the roof has gables at more than two ends: 'Roof 1 W01 gable', 'Roof 1 W04 gable' and 'Roof 1 W07 gable'. HEM:EPC takes a room in the roof with gables at two ends only, so HEM:EPC cannot calculate this room yet. The question of how to enter this room is with DESNZ.";
        // The stop is at the roof's Use choice: the editor shows it there (`resolveIssueTarget`).
        assert!(
            errors
                .iter()
                .any(|e| e.code == "E_EPC_HEMIE_ROOM_THIRD_GABLE"
                    && e.message == message
                    && e.path == "/Zone/Zone 1/BuildingElement/Roof 1 W00 slope/use"),
            "{errors:#?}"
        );
        // A party gable is a gable: a T with a party wall at the end of its stem and gables at the
        // ends of its main range has gables at three ends too.
        let (_, errors, _) = run(include_str!(
            "../tests/fixtures/rooms_per_part/t_room_party_stem_end.csv"
        ));
        assert!(
            errors
                .iter()
                .any(|e| e.code == "E_EPC_HEMIE_ROOM_THIRD_GABLE"
                    && e.message.contains("'Roof 1 W4 gable'")
                    && e.path.ends_with("/use")),
            "{errors:#?}"
        );
    }

    /// The stem's gable of `t_room_three_gables` drawn as two walls that meet under the ridge, each
    /// top rising one way: still a gable at a third end, so the run stops.
    #[test]
    fn a_wing_gable_drawn_as_two_walls_is_one_end() {
        let csv = include_str!("../tests/fixtures/rooms_per_part/t_room_three_gables.csv");
        let row = csv
            .lines()
            .find(|l| l.starts_with("Roof 1 W04 gable,"))
            .unwrap();
        let piece = |name: &str, from: &str, to: &str, top: &str| {
            row.replacen("Roof 1 W04 gable,", &format!("{name},"), 1)
                .replacen("12.3,90,6,", "6.15,90,3,", 1)
                .replace(
                    "\"10.000,14.000,1.000|4.000,14.000,1.000\"",
                    &format!("\"{from}|{to}\""),
                )
                .replace(
                    r#"[{""t"":0,""h"":1},{""t"":0.5,""h"":3.1},{""t"":1,""h"":1}]"#,
                    top,
                )
        };
        let east = piece(
            "Roof 1 W04 gable",
            "10.000,14.000,1.000",
            "7.000,14.000,1.000",
            r#"[{""t"":0,""h"":1},{""t"":1,""h"":3.1}]"#,
        );
        let west = piece(
            "Roof 1 W04b gable",
            "7.000,14.000,1.000",
            "4.000,14.000,1.000",
            r#"[{""t"":0,""h"":3.1},{""t"":1,""h"":1}]"#,
        );
        assert_ne!(east, row);
        let (_, errors, _) = run(&csv.replace(row, &format!("{east}\n{west}")));
        assert!(
            errors
                .iter()
                .any(|e| e.code == "E_EPC_HEMIE_ROOM_THIRD_GABLE"),
            "{errors:#?}"
        );
    }

    /// The editor's room under one slope from the north eaves, with no knee walls, on a storey whose
    /// south wall is skewed off the slope (the address estimate draws such rooms): its high wall's top
    /// rises along it to the room's height. That wall is the room's high wall, not a wing's gable,
    /// though the floor falls short of the box of its slope: one mono room, gables east and west.
    #[test]
    fn a_room_under_one_slope_on_a_skewed_storey_is_mono() {
        let (model, errors, _) = run(include_str!(
            "../tests/fixtures/rooms_per_part/lean_to_skewed_high_side.csv"
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        let shape = [
            "pitch_type",
            "width",
            "length",
            "maximum_ceiling_height",
            "average_knee_wall_height",
        ];
        assert_eq!(
            shape.map(|k| room[k].clone()),
            [
                json!("mono"),
                json!(3.3),
                json!(4.0),
                json!(2.0),
                json!(0.0)
            ]
        );
        // The gables at the room's two ends and the skewed wall as its high (back) wall; no knee
        // wall under the slope, which runs to the floor.
        let walls = ["left_gable_wall", "right_gable_wall", "back_wall"];
        assert!(
            walls
                .iter()
                .all(|w| room[w]["wall_type"] == json!("external")),
            "{room:#}"
        );
        assert!(room.get("front_knee_wall").is_none(), "{room:#}");
    }

    /// The editor's room under one slope from the north eaves (knee walls 0.6 m), drawn at a
    /// bearing (20°), whose eaves step 0.35 m over their east 1.2 m: its floor is only 0.42 m²
    /// short of its convex hull, less than a floor that is not convex needs (`wings_floor`), but
    /// the wall over the step runs 0.35 m in from the hull, so it is a step and the room is refused.
    #[test]
    fn a_short_step_in_the_eaves_under_one_slope_is_refused() {
        let (_, errors, _) = run(include_str!(
            "../tests/fixtures/rooms_per_part/lean_to_short_eaves_step.csv"
        ));
        let messages: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
        assert!(
            messages.contains(&"The room in the roof slopes one way, and its eaves step at 'Roof 1 Ext St gable'. HEM:EPC takes a room that slopes one way with its eaves in one line. Draw the walls under the eaves in one line, or set Use to Loft."),
            "{messages:#?}"
        );
    }

    /// The editor's room under one slope from the north eaves, with no knee walls, on a convex
    /// storey drawn at a bearing (20°) whose west end is two pieces (2.09 m and 1 m, 0.6 m apart
    /// along the eaves at their middles): the eaves are in one line, so the inner piece is a piece
    /// of the west gable, not a step in the eaves. One mono room, the pieces joined.
    #[test]
    fn a_two_piece_end_under_one_slope_is_no_eaves_step() {
        let (model, errors, notices) = run(include_str!(
            "../tests/fixtures/rooms_per_part/lean_to_two_piece_end.csv"
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(room["pitch_type"], "mono", "{room:#}");
        assert!(
            notices.iter().any(|n| n.message.starts_with(
                "Vulcan joined 'Roof 1 Ext W1 gable' and 'Roof 1 Ext W2 gable' into one gable wall"
            )),
            "{notices:#?}"
        );
    }

    /// A terrace's room whose south party wall is drawn round a jog (5.5 m wide, 10 m deep, the jog
    /// 0.8 m deep and 1 m long, knee walls 1.0 m): the pieces of the south gable are one end, so the
    /// room has a party gable at each end, and its knee walls are the side walls only.
    #[test]
    fn a_gable_drawn_round_a_jog_is_one_end() {
        let (model, errors, notices) = run(include_str!(
            "../tests/fixtures/rooms_per_part/room_jogged_party_end.csv"
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(roof["average_knee_wall_height"], 1.0, "{roof:#}");
        assert_eq!(roof["left_gable_wall"]["wall_type"], "party", "{roof:#}");
        assert_eq!(roof["right_gable_wall"]["wall_type"], "party", "{roof:#}");
        let size = |key: &str| roof[key].as_f64().unwrap();
        assert!(
            (size("width") * size("length") - 57.0).abs() < AT_MM,
            "{roof:#}"
        );
        assert!(
            notices.iter().any(|n| n.message.starts_with(
                "Vulcan joined 'Roof 1 W0 gable', 'Roof 1 W1 gable' and 'Roof 1 W2 gable' into one gable wall"
            )),
            "{notices:#?}"
        );
    }

    /// A terrace's top storey drawn at a bearing (20°) to the centimetre, as the address estimate
    /// draws it: a convex floor (51.49 m²) whose side walls are not parallel (5 m apart at the
    /// south, 5.6 m at the north) and whose south party end is two pieces, the west one 2.5 m long
    /// and skewed 37° off square. The room under its two slopes has no knee walls. The skewed piece
    /// rises toward the ridge: it is a piece of the south gable, not a knee wall. The floor is one
    /// wing, so the room is as wide as its floor at the middle of its length (5.297 m by hand: the
    /// sides' span square to the ridge there), not the width a wing of an L takes from its slopes'
    /// pitch and its gables' apex (5.594 m).
    #[test]
    fn a_skewed_party_end_piece_on_a_convex_floor_is_part_of_the_gable() {
        let (model, errors, notices) = run(include_str!(
            "../tests/fixtures/rooms_per_part/room_skewed_party_end.csv"
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(roof["pitch_type"], "dual", "{roof:#}");
        assert_eq!(roof["average_knee_wall_height"], 0.0, "{roof:#}");
        assert!(roof.get("front_knee_wall").is_none(), "{roof:#}");
        assert_eq!(roof["left_gable_wall"]["wall_type"], "party", "{roof:#}");
        assert_eq!(roof["right_gable_wall"]["wall_type"], "party", "{roof:#}");
        let size = |key: &str| roof[key].as_f64().unwrap();
        assert!((size("width") - 5.297).abs() < 0.001, "{roof:#}");
        assert!(
            (size("width") * size("length") - 51.49).abs() < 0.01,
            "{roof:#}"
        );
        assert!(
            notices.iter().any(|n| n.message.starts_with(
                "Vulcan joined 'Roof 1 P S1 gable' and 'Roof 1 P S2 gable' into one gable wall"
            )),
            "{notices:#?}"
        );
    }

    /// The Roof tool's room over both wings of an L (12 x 6 m and a 6 m wide wing, knee walls 1.0 m,
    /// ridge 3.1 m) with a half-hip at the end of each wing, 1.5 m above the knee walls. By hand: as
    /// wide as a wing (6 m), 20 m long, as with gables; its max ceiling height is its gables' top,
    /// 2.5 m, as on a half-hipped room over a rectangle.
    #[test]
    fn a_room_over_an_l_with_half_hips_is_as_wide_as_a_wing() {
        let (width, length, _) = one_room(include_str!(
            "../tests/fixtures/rooms_per_part/l_room_half_hips.csv"
        ));
        assert!(
            (width - 6.0).abs() < 0.005 && (width * length - 120.0).abs() < AT_MM,
            "{width} x {length}"
        );
    }

    /// A hipped T with the room over one wing: the room's slopes are measured square to their own
    /// eaves, so the room is the same at each bearing.
    #[test]
    fn a_hipped_room_over_one_wing_is_the_same_at_each_bearing() {
        let at = |text| {
            let (width, length, _) = one_room(text);
            (width, length)
        };
        let (w0, l0) = at(include_str!(
            "../tests/fixtures/rooms_per_part/t_room_one_wing_hipped.csv"
        ));
        let (w1, l1) = at(include_str!(
            "../tests/fixtures/rooms_per_part/t_room_one_wing_hipped_turned.csv"
        ));
        assert!(
            (w0 - w1).abs() < 0.01 && (l0 - l1).abs() < 0.01,
            "{w0} x {l0}, {w1} x {l1}"
        );
    }

    const EXTENSION_ROOM: &str =
        include_str!("../tests/fixtures/rooms_per_part/extension_room.csv");

    /// The editor's two-storey house with a lower extension whose roof part's Use is Room in roof:
    /// the room is the extension's (HEMIE takes one room per building part,
    /// `building_part.py:140`), over the extension's storey, whose ceiling is 2.8 m less the
    /// 0.25 m floor zone; the house keeps its loft and its 2.8 m storeys. The roof is a lean-to:
    /// its high side abuts the house's upper storey (`Up N`), so the room's back wall, which HEMIE
    /// needs on a room that slopes one way, is a solid party wall.
    #[test]
    fn a_room_on_an_extension_is_the_extensions() {
        let (model, errors, notices) = run(EXTENSION_ROOM);
        assert!(errors.is_empty(), "{errors:#?}");
        let mut parts = parts_of(&model);
        parts.sort_by(|a, b| a.0.cmp(&b.0));
        let roofs: Vec<(&str, &str, f64)> = parts
            .iter()
            .map(|p| (p.0.as_str(), p.1.as_str(), p.3))
            .collect();
        assert_eq!(
            roofs,
            vec![
                ("Ext floor", "Room In Roof", 2.55),
                ("Main", "Unknown Pitched (Unheated)", 2.55)
            ],
            "{parts:#?}"
        );
        let bp = &model["Zone"]["building_parts"];
        assert_eq!(bp["Main"]["storeys"][1]["ceiling_height"], 2.8, "{bp:#}");
        let room = &bp["Ext floor"]["roof"];
        assert_eq!(
            (
                &room["average_knee_wall_height"],
                &room["width"],
                &room["length"]
            ),
            (&json!(0.6), &json!(3.0), &json!(4.0)),
            "{room:#}"
        );
        assert_eq!(room["pitch_type"], "mono", "{room:#}");
        assert_eq!(room["back_wall"]["wall_type"], "party", "{room:#}");
        let key = room["back_wall"]["construction"].as_str().unwrap();
        assert_eq!(
            model["Zone"]["constructions"][key]["party_wall_type"], "solid",
            "{model:#}"
        );
        assert!(
            notices.iter().any(|n| n.message == "Room in the roof: the house's heated storey is behind the high side, so Vulcan enters a solid party wall there, which loses no heat."),
            "{notices:#?}"
        );
    }

    /// The model's lines that start with `start`, each changed by `edit`.
    fn with_lines(csv: &str, start: &str, edit: impl Fn(&str) -> String) -> String {
        csv.lines()
            .map(|line| {
                if line.starts_with(start) {
                    edit(line)
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// The model without its line that starts with `start`.
    fn without_line(csv: &str, start: &str) -> String {
        csv.lines()
            .filter(|line| !line.starts_with(start))
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// The one room in the roof's back wall: its wall type, and its construction's party wall type.
    fn back_wall(csv: &str) -> (Value, Value) {
        let (model, errors, _) = run(csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let zone = &model["Zone"];
        let back = zone["building_parts"]
            .as_object()
            .unwrap()
            .values()
            .find(|part| part["roof"]["roof_type"] == "Room In Roof")
            .map(|part| &part["roof"]["back_wall"])
            .expect("a room in the roof");
        let key = back["construction"].as_str().expect("a back wall");
        (
            back["wall_type"].clone(),
            zone["constructions"][key]["party_wall_type"].clone(),
        )
    }

    /// The room is refused with exactly this message (others may name faults of the same drawing),
    /// and no building part is sent.
    fn refused(csv: &str, message: &str) {
        let (model, errors, _) = run(csv);
        let messages: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
        assert!(messages.contains(&message), "{messages:#?}");
        assert!(model["Zone"]["building_parts"].is_null(), "{model:#}");
    }

    const PAST_THE_HOUSE: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_past_the_house.csv");
    const AROUND_THE_CORNER: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_around_the_corner.csv");
    const STEP_OF_200_MM: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_step_200_mm.csv");
    const STEP_OF_500_MM: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_step_500_mm.csv");
    const RECESS: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_recess_in_the_house.csv");
    const THREE_DEPTHS: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_three_depths.csv");
    const TWO_STEPS_TURNED: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_two_steps_at_229_degrees.csv");
    const FLAT_CEILING: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_flat_ceiling.csv");
    const SET_IN: &str = include_str!("../tests/fixtures/rooms_per_part/lean_to_set_in.csv");
    const SHORT_OF_THE_STEP: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_length_short_of_the_step.csv");
    const PAST_THE_STEP: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_length_past_the_step.csv");
    const LEAN_TO_ALONE: &str = include_str!("../tests/fixtures/rooms_per_part/lean_to_alone.csv");
    const HIP_ENDS: &str = include_str!("../tests/fixtures/rooms_per_part/lean_to_hip_ends.csv");
    const HIP_ENDS_MEETING: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_hip_ends_meeting.csv");
    const STEPPED_EAVES: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_stepped_eaves.csv");

    /// The room in the roof of the extension (`Ext floor`): its pitch type, width, length and back
    /// wall type.
    fn extension_room(csv: &str) -> (Value, Value, Value, Value) {
        let (model, errors, _) = run(csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Ext floor"]["roof"];
        (
            room["pitch_type"].clone(),
            room["width"].clone(),
            room["length"].clone(),
            room["back_wall"]["wall_type"].clone(),
        )
    }

    /// The editor's lean-to rooms with hip ends, 6 m by 2 m and 3 m by 1.5 m (its hips meet at the
    /// house) (`leanToRoomOneSlope.test.ts` draws them). Each slopes one way, from the house: a mono
    /// room whose width is its depth, with the house's storey behind its high side. A hip faces
    /// sideways, not away from the main slope, wherever its middle lies across the room.
    #[test]
    fn a_lean_to_room_with_hip_ends_is_mono_against_the_house() {
        let mono =
            |width: f64, length: f64| (json!("mono"), json!(width), json!(length), json!("party"));
        assert_eq!(extension_room(HIP_ENDS), mono(2.0, 6.0));
        assert_eq!(extension_room(HIP_ENDS_MEETING), mono(1.5, 3.0));
    }

    /// A lean-to 4 m long whose eaves step back 0.5 m over half its length, as the editor draws it:
    /// one slope from each eaves line up to the house, a gable over the step ('Roof 2 Ext 2 gable')
    /// and a cheek wall where the two slopes meet the house at different heights. HEMIE's mono room is one slope from one eaves line, so that gable and the
    /// slope's area over the step have no place: refused, with what the assessor does.
    #[test]
    fn a_lean_to_room_whose_eaves_step_is_refused() {
        let step = "The room in the roof slopes one way, and its eaves step at 'Roof 2 Ext 2 gable'. HEM:EPC takes a room that slopes one way with its eaves in one line. Draw the walls under the eaves in one line";
        refused(STEPPED_EAVES, &format!("{step}, or set Use to Loft."));
        // At the roof's Use choice, where the editor shows it (`leanToRoomOneSlope.test.ts` reads it there).
        let (_, errors, _) = run(STEPPED_EAVES);
        let at: Vec<&str> = (errors.iter())
            .filter(|e| e.message.starts_with(step))
            .map(|e| e.path.as_str())
            .collect();
        assert_eq!(at, ["/Zone/Z/BuildingElement/Roof 2 Ext 1 slope/use"]);
        // A room with no roof part (drawn by hand) has no Use: the one fix, at its slope.
        let by_hand = STEPPED_EAVES.replace(r#"""parameters"""#, r#"""drawn_by_hand"""#);
        refused(&by_hand, &format!("{step}."));
        // Use set to Loft in the editor (`leanToRoomOneSlope.test.ts`): the same roof converts.
        let (_, errors, _) = run(include_str!(
            "../tests/fixtures/rooms_per_part/lean_to_stepped_eaves_loft.csv"
        ));
        assert!(errors.is_empty(), "{errors:#?}");
    }

    /// A lean-to 8 × 6.6 m with a part turned 45° off the east end of its high wall, the plan at 23°
    /// and rounded to the centimetre, as the editor draws it (`roomSlopesOneOwner.test.ts`): the
    /// part's slope faces 135° from the room's, to the drawing's rounding.
    const TURNED_45: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_part_turned_45_at_23_degrees.csv");

    /// The editor draws that room one way and writes so on the roof's anchor (`room_slopes`), and
    /// the room goes as the anchor states, not as the converter reads the planes: an earlier
    /// converter read the part's slope as facing away at 135.01° and refused the room with gables
    /// at three ends.
    #[test]
    fn a_roof_parts_room_goes_the_way_the_editor_drew_it() {
        let room = |csv: &str| {
            let (model, errors, _) = run(csv);
            let parts = model["Zone"]["building_parts"]
                .as_object()
                .cloned()
                .unwrap_or_default();
            let ways: Vec<Value> = parts
                .values()
                .map(|p| p["roof"]["pitch_type"].clone())
                .collect();
            (
                ways,
                errors.iter().map(|e| e.message.clone()).collect::<Vec<_>>(),
            )
        };
        assert_eq!(room(TURNED_45), (vec![json!("mono")], vec![]));
        // The same planes stated as two ways go as two ways: here the part's end is a third gable.
        let dual = TURNED_45.replace(r#"""room_slopes"":""mono"""#, r#"""room_slopes"":""dual"""#);
        assert_ne!(dual, TURNED_45);
        let (_, errors) = room(&dual);
        assert!(
            errors
                .iter()
                .any(|m| m.starts_with("The room in the roof has gables at more than two ends")),
            "{errors:#?}"
        );
        // With no way stated (saved by an earlier Vulcan, not opened since), the room is refused
        // at the roof's Use with its fix.
        let none = TURNED_45.replace(r#",""room_slopes"":""mono"""#, "");
        assert_ne!(none, TURNED_45);
        let message = "Vulcan cannot find which way the room under 'Roof 1' slopes. Open the model in the Vulcan editor, fix the problem the editor shows for 'Roof 1', and save the model.";
        refused(&none, message);
        let (_, errors, _) = run(&none);
        let at: Vec<&str> = (errors.iter())
            .filter(|e| e.message == message)
            .map(|e| e.path.as_str())
            .collect();
        assert_eq!(at.len(), 1);
        assert!(at[0].ends_with("/use"), "{at:?}");
    }

    /// Drawn by hand (no roof part), the converter reads that room's planes by the same angle test,
    /// with its rounding (`angle_limits` `slope_away_deg`): the room slopes one way at every bearing, with gables
    /// at its two ends.
    #[test]
    fn a_room_drawn_by_hand_beside_a_part_turned_45_degrees_slopes_one_way() {
        let by_hand = TURNED_45.replace(r#"""parameters"""#, r#"""drawn_by_hand"""#);
        let (model, errors, _) = run(&by_hand);
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        let ways: Vec<&Value> = parts.values().map(|p| &p["roof"]["pitch_type"]).collect();
        assert_eq!(ways, [&json!("mono")]);
    }

    /// `plan` turned `degrees` and rounded to the millimetre (`turned_to`), with each exposed
    /// element's orientation360 (its eighth cell) turned with it.
    fn turned_plan(plan: &str, degrees: f64) -> String {
        let text = turned_to(plan, degrees, 3);
        let mut exposed = false;
        let lines = text.split('\n').map(|line| {
            exposed = line.starts_with("Exposed Elements") || exposed && !line.is_empty();
            let mut cells: Vec<String> = line.splitn(9, ',').map(String::from).collect();
            match cells.get(7).and_then(|c| crate::builder::parse_finite(c)) {
                Some(was) if exposed => {
                    cells[7] = format!("{}", (was - degrees).rem_euclid(360.0));
                    cells.join(",")
                }
                _ => line.to_string(),
            }
        });
        lines.collect::<Vec<_>>().join("\n")
    }

    /// Each building part's roof form, and the errors: what `plan` gives at `drawn_at`, which the
    /// same plan gives at every 5° of bearing and 1° either side of 0° and 90°.
    fn same_at_every_bearing(plan: &str, drawn_at: f64) -> (Vec<Value>, Vec<String>) {
        let result = |bearing: f64| {
            let (model, errors, _) = run(&turned_plan(plan, bearing - drawn_at));
            let parts = model["Zone"]["building_parts"].as_object().cloned();
            let ways: Vec<Value> = (parts.unwrap_or_default().values())
                .map(|p| p["roof"]["pitch_type"].clone())
                .collect();
            let errors: Vec<String> = errors.into_iter().map(|e| e.message).collect();
            (ways, errors)
        };
        let drawn = result(drawn_at);
        let bearings = (0..72)
            .map(|t| f64::from(t) * 5.0)
            .chain([1.0, 359.0, 89.0, 91.0]);
        for bearing in bearings {
            assert_eq!(result(bearing), drawn, "at {bearing}°");
        }
        drawn
    }

    /// That plan at every bearing gives the same result, stated mono or dual.
    #[test]
    fn a_room_beside_a_part_turned_45_degrees_is_the_same_at_every_bearing() {
        let dual = TURNED_45.replace(r#"""room_slopes"":""mono"""#, r#"""room_slopes"":""dual"""#);
        assert_eq!(
            same_at_every_bearing(TURNED_45, 23.0),
            (vec![json!("mono")], vec![])
        );
        let (_, errors) = same_at_every_bearing(&dual, 23.0);
        assert!(
            errors[0].starts_with("The room in the roof has gables at more than two ends"),
            "{errors:#?}"
        );
    }

    /// The jogged party end of `a_gable_drawn_round_a_jog_is_one_end` with its slanted piece at 45°
    /// ('Roof 1 W1 gable', 0.8 m across and 0.8 m along): on the limit between a piece of one end and
    /// the end of another wing (`angle_limits` `nearer_deg`). At 45° it is another wing's end, at
    /// every bearing, so the room has gables at more than two ends (at 38.7° it is one end).
    #[test]
    fn a_gable_piece_at_45_degrees_goes_one_way_at_every_bearing() {
        let jog = include_str!("../tests/fixtures/rooms_per_part/room_jogged_party_end.csv")
            .replace("3.500,-0.800", "3.300,-0.800");
        let (ways, errors) = same_at_every_bearing(&jog, 0.0);
        assert_eq!(ways, Vec::<Value>::new(), "{errors:#?}");
        let ends = "The room in the roof has gables at more than two ends: 'Roof 1 W0 gable', 'Roof 1 W1 gable', 'Roof 1 W2 gable' and 'Roof 1 W4 gable'.";
        assert!(
            errors.len() == 1 && errors[0].starts_with(ends),
            "{errors:#?}"
        );
    }

    /// A lean-to with a part turned 30° off the east end of its high side: the part's knee wall is
    /// 60° off the ridge and its end 30° off it, each on a limit (`angle_limits`). The same plan
    /// gives the same result at every bearing (drawn at 0°, and as the editor draws it at 23°): the
    /// room's high side runs 1.28 m back round the part, which HEMIE's one-way room has no place
    /// for. An earlier converter took the part's knee wall for a step in the eaves at 0°, and the
    /// part's end for a step in the high side at 23°.
    #[test]
    fn a_room_beside_a_part_turned_30_degrees_is_the_same_at_every_bearing() {
        let at_0 = same_at_every_bearing(
            include_str!("../tests/fixtures/rooms_per_part/lean_to_part_turned_30.csv"),
            0.0,
        );
        let at_23 = same_at_every_bearing(
            include_str!(
                "../tests/fixtures/rooms_per_part/lean_to_part_turned_30_at_23_degrees.csv"
            ),
            23.0,
        );
        assert_eq!(at_0, at_23);
        let high_side = "The room in the roof slopes one way, and its high side steps 1.28 m at 'Roof 1 Part A knee wall', more than 0.35 m.";
        assert!(
            at_0.1.len() == 1 && at_0.1[0].starts_with(high_side),
            "{at_0:#?}"
        );
    }

    /// A wall of a room in the roof with no length has no direction, so it is neither a gable nor a
    /// knee wall: refused, at the wall. Deleting it, as the message says, gives the room's result.
    #[test]
    fn a_room_wall_with_no_length_is_refused() {
        let plan = include_str!("../tests/fixtures/rooms_per_part/lean_to_part_turned_30.csv");
        let knee = (plan.lines())
            .find(|l| l.starts_with("Roof 1 Front knee wall"))
            .unwrap();
        let zero = knee
            .replace("Roof 1 Front knee wall", "Roof 1 Stub")
            .replace(
                "0.000,2.644,1.000|8.000,2.644,1.000",
                "3.000,2.644,1.000|3.000,2.644,1.000",
            );
        let (_, errors, _) = run(&plan.replace(knee, &format!("{knee}\n{zero}")));
        let at: Vec<(&str, &str)> = (errors.iter())
            .map(|e| (e.path.as_str(), e.message.as_str()))
            .collect();
        assert_eq!(
            at,
            [(
                "/Zone/Z/BuildingElement/Roof 1 Stub",
                "Wall 'Roof 1 Stub' of the room in the roof has no length. Delete the wall, or draw the wall again."
            )]
        );
        let (_, errors, _) = run(plan);
        assert!(
            errors[0].message.contains("high side steps 1.28 m"),
            "{errors:#?}"
        );
    }

    /// The house's upper storey drawn 1 m back from the room's high side (y 5, not y 6): nothing
    /// is behind it. Drawing the storey's walls along the side, as the message says, converts it.
    #[test]
    fn a_lean_to_room_with_no_storey_behind_its_high_side_is_refused() {
        let csv = with_lines(EXTENSION_ROOM, "Up ", |line| {
            line.replace("6.000,1.000", "5.000,1.000")
        });
        refused(&csv, "The room in the roof slopes one way and has no wall under its high side. Set that edge of the roof to gable on the plan, or draw its roof part again. If the house is against that side, correct the walls of F2 instead.");
        assert_eq!(back_wall(EXTENSION_ROOM), (json!("party"), json!("solid")));
    }

    /// The editor's lean-to 1 m past the end of the house: 1 m of its high side is outside air. With
    /// the plan corrected, so that the extension ends with the house, it converts.
    #[test]
    fn a_lean_to_room_past_the_end_of_the_house_is_refused() {
        refused(PAST_THE_HOUSE, "The high side of the room in the roof is 5.0 m long, and 1.0 m of it is past the walls of F2. HEM:EPC takes one wall type on that side, so Vulcan cannot enter this room. If the plan is wrong, correct the walls of F2 or of the extension.");
        assert_eq!(back_wall(EXTENSION_ROOM), (json!("party"), json!("solid")));
        // A house wall drawn 1 m short of the side, then drawn to its end.
        let short = with_lines(EXTENSION_ROOM, "Up ", |line| {
            line.replace("0.000,6.000,1.000", "1.000,6.000,1.000")
                .replace("0.000,0.000,1.000", "1.000,0.000,1.000")
        });
        refused(&short, "The high side of the room in the roof is 4.0 m long, and 1.0 m of it is past the walls of F2. HEM:EPC takes one wall type on that side, so Vulcan cannot enter this room. If the plan is wrong, correct the walls of F2 or of the extension.");
    }

    /// The extension wraps the corner of the house: the editor draws a 1 m gable on the part of the
    /// high side past the house, and the storey is behind the rest. One wall type is wrong for both.
    #[test]
    fn a_lean_to_room_with_its_high_wall_drawn_past_the_house_is_refused() {
        assert!(AROUND_THE_CORNER.contains("\nRoof 2 Ext S gable,"));
        refused(AROUND_THE_CORNER, "The high side of the room in the roof is 5.0 m long, and 1.0 m of it is past the walls of F2. HEM:EPC takes one wall type on that side, so Vulcan cannot enter this room. If the plan is wrong, correct the walls of F2 or of the extension.");
        // Without the gable, that length is open.
        let open = without_line(AROUND_THE_CORNER, "Roof 2 Ext S gable,");
        refused(&open, "The high side of the room in the roof is 5.0 m long, and 1.0 m of it is past the walls of F2. HEM:EPC takes one wall type on that side, so Vulcan cannot enter this room. If the plan is wrong, correct the walls of F2 or of the extension.");
    }

    /// The house's wall steps back over part of the high side, and the extension fills the step: the
    /// storey is behind the whole side. The editor draws the roof straight past the shorter step.
    #[test]
    fn a_stepped_house_wall_is_behind_a_lean_to_room() {
        for csv in [STEP_OF_200_MM, STEP_OF_500_MM] {
            assert_eq!(back_wall(csv), (json!("party"), json!("solid")));
        }
    }

    /// The extension fills a recess in the house's wall and the editor draws the roof straight past
    /// the recess, or short of a step: the storey is still behind the whole high side, as the
    /// outline shows. At three depths, and turned to 229 degrees with two steps.
    #[test]
    fn a_roof_drawn_past_a_recess_leaves_the_storey_behind_a_lean_to_room() {
        for csv in [RECESS, THREE_DEPTHS, TWO_STEPS_TURNED] {
            assert_eq!(back_wall(csv), (json!("party"), json!("solid")));
        }
    }

    /// A room with its Length set to 2 m beside one part of a 0.25 m step in the house's wall. The
    /// editor draws the roof straight across the step, so beside the room the roof stops 0.25 m
    /// short of the house, or runs 0.25 m past its wall.
    #[test]
    fn a_short_lean_to_room_beside_a_step_is_against_the_house() {
        for csv in [SHORT_OF_THE_STEP, PAST_THE_STEP] {
            assert_eq!(back_wall(csv), (json!("party"), json!("solid")));
        }
    }

    /// The message names the walls that stop what is behind the room: here one wall of F1 under a
    /// house floor 2 m over the room's. Its height corrected, as the message says, converts it.
    #[test]
    fn a_low_wall_under_the_house_storey_is_named() {
        let main =
            |start: &str, csv: &str| with_lines(csv, start, |line| line.replace(",2.8,", ",4.8,"));
        let up = with_lines(EXTENSION_ROOM, "Up ", |line| {
            line.replace(",2.8,FALSE,FALSE,", ",4.8,FALSE,FALSE,")
        });
        let one_low = ["Main S,", "Main E,", "Main W,"]
            .iter()
            .fold(up, |csv, start| main(start, &csv));
        refused(&one_low, "The room in the roof is 2.40 m high at its high side, and the storey behind it goes up only 0.00 m from the room's floor. HEM:EPC takes one wall type on that side, so Vulcan cannot enter this room. If the drawing is wrong, correct the base height or height of 'Main N' or of the walls of F2 there, or the room's Max ceiling height.");
        let (_, errors, _) = run(&main("Main N,", &one_low));
        assert!(
            !errors.iter().any(|e| e.message.contains("high side")),
            "{errors:#?}"
        );
    }

    /// No wall of the room states a base height: the error says so, with no panic.
    #[test]
    fn a_room_whose_walls_state_no_base_height_is_refused() {
        let csv = with_lines(EXTENSION_ROOM, "Roof 2 Ext", |line| {
            line.replace(",2.8,,FALSE,", ",,,FALSE,")
        });
        refused(&csv, "The knee walls and gables of the room in the roof state no base height, so Vulcan cannot tell which walls below reach the room's floor. Open the model in Vulcan and save the model again: Vulcan draws the room again.");
    }

    /// A room with a flat ceiling, or set in from the eaves: the roof is drawn in two planes, and the
    /// one that reaches the house is not the lowest.
    #[test]
    fn a_lean_to_roof_in_two_planes_is_against_the_house() {
        for csv in [FLAT_CEILING, SET_IN] {
            assert_eq!(back_wall(csv), (json!("party"), json!("solid")));
        }
    }

    /// A skewed plan: the room's end wall is at an angle to the ridge, so its high side is 3 m of
    /// its 4 m along the ridge. The wall drawn, or the storey, covers all of the high side.
    #[test]
    fn a_lean_to_room_with_an_end_at_an_angle_converts() {
        let skewed = |csv: &str| csv.replace("4.000,6.000,", "3.000,6.000,");
        assert_eq!(
            back_wall(&skewed(LEAN_TO_ALONE)),
            (json!("external"), Value::Null)
        );
        assert_eq!(
            back_wall(&skewed(EXTENSION_ROOM)),
            (json!("party"), json!("solid"))
        );
    }

    /// `LEAN_TO_ALONE` with a side of the storey, of the room and of its roof drawn along `line`: its
    /// high side (`from` y 6) or its eaves (y 9), from `line`'s first point at x 0 to its last at x 4. The
    /// walls along it are named in order: 'Ext S', 'Ext S 2', and in the room 'Roof 2 Ext S gable', then
    /// 'Roof 2 Ext S gable 2'.
    fn with_side(from: &str, line: &[P]) -> String {
        let at = |p: &P, l: &str| format!("{:.3},{:.3},{l}", p[0], p[1]);
        let (first, last) = (line[0], line[line.len() - 1]);
        let moved = LEAN_TO_ALONE
            .replace(
                &format!("0.000,{from},"),
                &format!("0.000,{:.3},", first[1]),
            )
            .replace(&format!("4.000,{from},"), &format!("4.000,{:.3},", last[1]));
        let high = from == "6.000";
        let walls = if high {
            ["Ext S,", "Roof 2 Ext S gable,"]
        } else {
            ["Ext N,", "Roof 2 Ext N knee wall,"]
        };
        let mut rows = Vec::new();
        for row in moved.lines() {
            let l = if row.contains(",1.000\"") {
                "1.000"
            } else {
                "0.000"
            };
            let mut points: Vec<String> = line.iter().map(|p| at(p, l)).collect();
            // The eaves' rows and the roof run from x 4 to x 0.
            if !high {
                points.reverse();
            }
            let ends = format!("{}|{}", points[0], points[points.len() - 1]);
            let Some(name) = walls.iter().find(|w| row.starts_with(**w)) else {
                rows.push(row.replace(&ends, &points.join("|")));
                continue;
            };
            assert!(row.contains(&ends), "{row}");
            for (i, pair) in points.windows(2).enumerate() {
                let piece = match i {
                    0 => name.to_string(),
                    _ => format!("{} {},", name.trim_end_matches(','), i + 1),
                };
                rows.push(
                    row.replacen(*name, &piece, 1)
                        .replace(&ends, &pair.join("|")),
                );
            }
        }
        rows.join("\n")
    }

    /// `LEAN_TO_ALONE` with its high side stepped `depth` m out (south) at `x`, by a wall that runs
    /// `splay` m along the side: the walls on each side of the step, and the step between them.
    fn stepped(x: f64, depth: f64, splay: f64) -> String {
        let y = 6.0 - depth;
        with_side("6.000", &[[0.0, 6.0], [x, 6.0], [x + splay, y], [4.0, y]])
    }

    /// `csv` with its roof drawn straight across the step, its top at y 6.
    fn straight_roof(csv: &str) -> String {
        let straight = with_lines(csv, "Roof 2,", |line| {
            let (start, rest) = line.split_once("|0.000,6.000,1.000|").expect("the slope");
            let (_, end) = rest.split_once('"').expect("its points");
            format!("{start}|0.000,6.000,1.000|4.000,6.000,1.000\"{end}")
        });
        assert_ne!(straight, csv);
        straight
    }

    /// `turned`, with each wall and slope facing the bearing it is turned to, as a drawn plan states it.
    fn turned_facing(csv: &str, bearing: f64) -> String {
        with_lines(&turned(csv, bearing), "", |line| {
            let mut cells: Vec<String> = line.splitn(9, ',').map(str::to_string).collect();
            if cells.len() == 9 && cells[2] == "BuildingElementOpaque" {
                let was = crate::builder::parse_finite(&cells[7]).expect("orientation");
                cells[7] = format!("{}", (was - bearing).rem_euclid(360.0));
            }
            cells.join(",")
        })
    }

    /// The model with no wall of the room drawn across its step.
    fn step_not_drawn(csv: &str) -> String {
        without_line(csv, "Roof 2 Ext S gable 2,")
    }

    /// The only part's room, and the notices.
    fn only_room(csv: &str) -> (Value, Vec<String>) {
        let (model, errors, notices) = run(csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        let [part] = &parts.values().collect::<Vec<_>>()[..] else {
            panic!("{parts:#?}");
        };
        let said = notices.iter().map(|n| n.message.clone()).collect();
        (part["roof"].clone(), said)
    }

    /// The high side of a lean-to room, 4 m along the ridge, steps up to 0.3 m as a plan drawn to a map
    /// does, at bearings rounded to the centimetre, at the middle of the room and away from it: one
    /// high wall, 4 m long (9.6 m² at the room's 2.4 m), and a room as wide as its floor over that. The
    /// roof is drawn with the step or straight across it, and the step square, splayed or not drawn.
    #[test]
    fn a_lean_to_room_over_a_stepped_wall_line_is_as_long_as_its_high_wall() {
        for (x, depth, splay) in [
            (2.0, 0.15, 0.0),
            (2.0, 0.3, 0.0),
            (1.0, 0.3, 0.0),
            (2.9, 0.25, 0.0),
            (1.2, 0.3, 0.3),
        ] {
            let drawn = stepped(x, depth, splay);
            let mut plans = vec![(drawn.clone(), true), (straight_roof(&drawn), true)];
            if splay == 0.0 {
                plans.push((step_not_drawn(&drawn), false));
            }
            // The floor: 4 x 3 m, and the part past the step.
            let floor = 12.0 + depth * (4.0 - x - splay / 2.0);
            for bearing in [0.0, 37.0, 163.0, 229.0] {
                for (plan, step_drawn) in &plans {
                    let at = format!("{x} {depth} {splay} {bearing} {step_drawn}");
                    let (room, said) = only_room(&turned_facing(plan, bearing));
                    let size = |key: &str| room[key].as_f64().unwrap();
                    assert_eq!(room["pitch_type"], "mono", "{at}");
                    assert_eq!(room["back_wall"]["wall_type"], "external", "{at}");
                    // Each corner is rounded by up to half a centimetre each way.
                    assert!((size("length") - 4.0).abs() < 0.015, "{at} {room:#}");
                    assert!((size("width") - floor / 4.0).abs() < 0.025, "{at} {room:#}");
                    let back = size("length") * size("maximum_ceiling_height");
                    assert!((back - 9.6).abs() < 0.04, "{at} {room:#}");
                    assert_eq!(room["full_width"], room["width"], "{at}");
                    assert!(
                        said.iter().any(|m| m.starts_with("Vulcan joined 'Roof 2 Ext S gable' and 'Roof 2 Ext S gable 3' into one high wall on the ")),
                        "{at} {said:#?}"
                    );
                    let place = if *step_drawn {
                        "at 'Roof 2 Ext S gable 2'. HEM:EPC"
                    } else {
                        "'. HEM:EPC"
                    };
                    assert!(
                        said.iter().any(|m| m
                            .starts_with("The high wall of the room in the roof steps 0.")
                            && m.contains(place)),
                        "{at} {said:#?}"
                    );
                }
            }
        }
        // The wall left out: the step, 0.3 m across the ridge by the room's 2.4 m, splayed or not.
        let csv = stepped(2.0, 0.3, 0.0);
        for (csv, place) in [
            (csv.clone(), "at 'Roof 2 Ext S gable 2'"),
            (stepped(1.2, 0.3, 0.3), "at 'Roof 2 Ext S gable 2'"),
            (
                step_not_drawn(&csv),
                "between 'Roof 2 Ext S gable 3' and 'Roof 2 Ext S gable'",
            ),
        ] {
            let notice = format!("The high wall of the room in the roof steps 0.30 m {place}. HEM:EPC has no wall across the step, so Vulcan leaves 0.7 m² of wall out of the room's walls.");
            let said = only_room(&csv).1;
            assert!(said.contains(&notice), "{said:#?}");
        }
    }

    /// A high wall that runs off the ridge by 0.15 m in each piece, and steps out 0.25 m and back: its
    /// steps put no two of its walls more than 0.25 m apart, though its corners are up to 0.55 m apart.
    #[test]
    fn two_small_steps_in_a_high_wall_that_drifts_are_not_one_deep_step() {
        let line = [
            [0.0, 6.0],
            [1.3, 5.85],
            [1.3, 5.6],
            [2.6, 5.45],
            [2.6, 5.7],
            [4.0, 5.55],
        ];
        let csv = with_side("6.000", &line);
        for bearing in [0.0, 37.0] {
            let (room, _) = only_room(&turned_facing(&csv, bearing));
            let length = room["length"].as_f64().unwrap();
            assert!((length - 4.0).abs() < 0.05, "{room:#}");
        }
        // Two steps the same way are as deep as both.
        let stair = with_side(
            "6.000",
            &[
                [0.0, 6.0],
                [1.3, 6.0],
                [1.3, 5.75],
                [2.6, 5.75],
                [2.6, 5.5],
                [4.0, 5.5],
            ],
        );
        refused(&stair, "The room in the roof slopes one way, and its high side steps 0.50 m at 'Roof 2 Ext S gable 4' and at 'Roof 2 Ext S gable 2', more than 0.35 m. HEM:EPC takes a room that slopes one way with its high wall in one line. Draw the walls under the high side in one line, or set Use to Loft.");
    }

    /// Four jogs of 0.09 m the same way, each within the drawing tolerance and with no wall across it:
    /// no steps, so no 0.36 m step.
    #[test]
    fn jogs_within_the_tolerance_are_not_steps_in_the_high_wall() {
        let line: Vec<P> = (0..5)
            .flat_map(|i| {
                let (x, y) = (0.8 * f64::from(i), 6.0 - 0.09 * f64::from(i));
                [[x, y], [x + 0.8, y]]
            })
            .collect();
        // The storey's wall under them is one wall, a little off the ridge.
        let csv = with_lines(&with_side("6.000", &line), "Ext S,", |row| {
            row.replace("|0.800,6.000,0.000", "|4.000,5.640,0.000")
        });
        let csv = (2..=9).fold(csv, |csv, i| without_line(&csv, &format!("Ext S {i},")));
        let csv = [2, 4, 6, 8].iter().fold(csv, |csv, i| {
            without_line(&csv, &format!("Roof 2 Ext S gable {i},"))
        });
        let (_, said) = only_room(&csv);
        assert!(
            !said
                .iter()
                .any(|m| m.contains("the room in the roof steps")),
            "{said:#?}"
        );
    }

    /// A window in the step is never dropped.
    #[test]
    fn a_window_in_a_step_of_the_high_wall_is_refused() {
        let csv = stepped(2.0, 0.3, 0.0);
        let window = "Step window,Z,BuildingElementTransparent,0.2,90,0.2,1,270,3.5,,,Roof 2 Ext S gable 2,\"2.000,5.950,1.000|2.000,5.750,1.000\",";
        let csv = csv.replacen("\nFront,", &format!("\n{window}\nFront,"), 1);
        assert!(csv.contains(window));
        let (_, errors, _) = run(&csv);
        assert!(
            errors.iter().any(|e| e.message == "Window 'Step window' is in 'Roof 2 Ext S gable 2', a step in the high wall, which HEM:EPC leaves out of the room in the roof. Move the window to the high wall or a gable."),
            "{errors:#?}"
        );
    }

    /// A roof part over two wings holds its parameters on one plane, which can be over the wing without
    /// the room: the refusal of the room's shape still names Use, at the part's own choice. It named no
    /// Loft, as only the planes over the room were read.
    #[test]
    fn a_room_whose_roof_part_is_anchored_off_the_room_still_names_use() {
        let (pitch, end) = (r#"""pitch_choice"":35"#, r#"},""_name_auto_sync"""#);
        for (csv, message) in [
            (stepped(2.0, 0.5, 0.0), "its high side steps 0.50 m"),
            (STEPPED_EAVES.to_string(), "its eaves step at"),
        ] {
            // The parameters go to a knee wall of the part. It stands in for a slope over another wing:
            // neither is a plane over the room.
            let find = |what: &str| csv.lines().find(|l| l.contains(what)).expect("a line");
            let (anchor, member) = (find(r#"""room_slopes"""#), find(r#"""role"":""knee"#));
            let from = anchor.find(pitch).expect("its pitch") + pitch.len();
            let to = anchor.rfind(end).expect("the tag's end");
            let bare = format!("{}{}", &anchor[..from], &anchor[to..]);
            let moved = member.replacen(pitch, &format!("{pitch}{}", &anchor[from..to]), 1);
            let csv = csv.replace(anchor, &bare).replace(member, &moved);
            let (_, errors, _) = run(&csv);
            let name = member.split(',').next().unwrap();
            assert!(
                errors.iter().any(|e| e.message.contains(message)
                    && e.message.ends_with(", or set Use to Loft.")
                    && e.path.contains(name)
                    && e.path.ends_with("/use")),
                "{errors:#?}"
            );
        }
    }

    /// A step over 0.35 m in the high side is refused, as a step in the high side, not the eaves, with
    /// the step drawn square, splayed or not at all. Each fix the message names converts.
    #[test]
    fn a_lean_to_room_whose_high_side_steps_too_far_is_refused() {
        let message = |depth: &str, place: &str| {
            format!("The room in the roof slopes one way, and its high side steps {depth} m {place}, more than 0.35 m. HEM:EPC takes a room that slopes one way with its high wall in one line. Draw the walls under the high side in one line")
        };
        let drawn = "at 'Roof 2 Ext S gable 2'";
        let gap = "between 'Roof 2 Ext S gable 3' and 'Roof 2 Ext S gable'";
        let deep = stepped(2.0, 0.5, 0.0);
        for (csv, message) in [
            (deep.clone(), message("0.50", drawn)),
            (straight_roof(&deep), message("0.50", drawn)),
            (stepped(1.2, 0.5, 0.4), message("0.50", drawn)),
            (
                step_not_drawn(&stepped(2.0, 1.0, 0.0)),
                message("1.00", gap),
            ),
            (stepped(2.0, 0.36, 0.0), message("0.36", drawn)),
        ] {
            refused(&csv, &format!("{message}, or set Use to Loft."));
            // A room with no roof part has no Use: the one fix.
            let no_part = csv.replace(r#"""parameters"""#, r#"""drawn_by_hand"""#);
            refused(&no_part, &format!("{message}."));
        }
        only_room(&stepped(2.0, 0.35, 0.0));
        // The walls in one line: the storey's and the room's, with none across the step.
        let line = deep
            .replace("000,5.500,", "000,6.000,")
            .replace("2.000,6.000,0.000|2.000,6.000,0.000", "2.000,6.000,0.000")
            .replace("2.000,6.000,1.000|2.000,6.000,1.000", "2.000,6.000,1.000");
        let line = without_line(&step_not_drawn(&line), "Ext S 2,");
        let (room, _) = only_room(&line);
        assert_eq!(
            (&room["width"], &room["length"]),
            (&json!(3.0), &json!(4.0))
        );
        // Use set to Loft: the editor draws the same slope unheated on the storey's walls, and no
        // room walls (as `lean_to_stepped_eaves_loft.csv`, which the editor wrote).
        let loft = with_lines(&deep, "Roof 2,", |line| {
            line.replace(",3.4,FALSE,", ",2.8,TRUE,")
                .replace(r#"""use"":""room"""#, r#"""use"":""loft"""#)
        });
        let loft = (loft.lines().filter(|l| !l.starts_with("Roof 2 Ext")))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(loft.contains(r#"""use"":""loft"""#) && loft.contains(",2.8,TRUE,"));
        let (model, errors, _) = run(&loft);
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(model["Zone"]["building_parts"].is_object(), "{model:#}");
    }

    /// Eaves in three lines, two of them nearer the high wall than the middle of the room's walls: the
    /// steps are in the eaves, with the high wall drawn or not.
    #[test]
    fn deep_steps_in_the_eaves_are_not_steps_in_the_high_side() {
        let csv = with_side(
            "9.000",
            &[
                [0.0, 6.6],
                [1.4, 6.6],
                [1.4, 7.0],
                [2.8, 7.0],
                [2.8, 9.0],
                [4.0, 9.0],
            ],
        );
        for csv in [without_line(&csv, "Roof 2 Ext S gable,"), csv] {
            let (_, errors, _) = run(&csv);
            let said: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
            assert!(
                said.iter().any(|m| m.contains("its eaves step at")),
                "{said:#?}"
            );
            assert!(
                !said.iter().any(|m| m.contains("its high side steps")),
                "{said:#?}"
            );
        }
    }

    /// A wall 0.1 m long is too short, and the message says what to do. Done, the model converts.
    #[test]
    fn a_wall_no_longer_than_the_tolerance_is_refused_with_its_fix() {
        let csv = stepped(2.0, 0.1, 0.0);
        refused(&csv, "F1: 'Ext S 2' is 0.10 m long. Vulcan needs walls longer than 0.1 m. Remove 'Ext S 2' and join the walls on each side.");
        let joined = without_line(&step_not_drawn(&csv), "Ext S 2,")
            .replace("|2.000,5.900,0.000|", "|")
            .replace("|2.000,5.900,1.000|", "|")
            .replace("2.000,5.900,", "2.000,6.000,");
        only_room(&joined);
    }

    /// A wall 0.12 m long across a corner, both its ends within 0.1 m of where the walls beside it meet.
    /// Removed, and those walls joined at the corner, the model converts.
    #[test]
    fn a_wall_across_a_corner_is_refused_with_its_fix() {
        let mut rows = Vec::new();
        for row in LEAN_TO_ALONE.lines() {
            if row.starts_with("Ext E,") {
                rows.push(row.replace("4.000,6.000,0.000", "4.000,6.040,0.000"));
            } else if row.starts_with("Ext S,") {
                rows.push(row.replace("4.000,6.000,0.000", "3.930,6.000,0.000"));
                rows.push(row.replacen("Ext S,", "Cut,", 1).replace(
                    "0.000,6.000,0.000|4.000,6.000,0.000",
                    "3.915,6.000,0.000|4.000,6.085,0.000",
                ));
            } else {
                rows.push(row.to_string());
            }
        }
        let csv = rows.join("\n");
        refused(&csv, "F1: Both ends of 'Cut' are within 0.1 m of the same corner. Remove 'Cut' and join the walls on each side.");
        let joined = without_line(&csv, "Cut,")
            .replace("4.000,6.040,0.000", "4.000,6.000,0.000")
            .replace("3.930,6.000,0.000", "4.000,6.000,0.000");
        only_room(&joined);
    }

    /// No wall of the house's storey states a base height: its height beside the room is unknown.
    /// The walls with their base height, as the message says, convert.
    #[test]
    fn a_house_storey_with_no_base_height_behind_a_lean_to_room_is_refused() {
        let csv = with_lines(EXTENSION_ROOM, "Up ", |line| {
            line.replace(",2.8,FALSE,FALSE,", ",,FALSE,FALSE,")
        });
        assert_ne!(csv, EXTENSION_ROOM.trim_end());
        refused(&csv, "Some walls of F2 state no base height, so Vulcan cannot tell whether the house is as high as the room in the roof beside it. Give the walls of F2 a base height.");
        let (_, errors, _) = run(&csv);
        assert!(
            errors.iter().any(|e| e.path.ends_with("/base_height")),
            "{errors:#?}"
        );
        let stated = with_lines(&csv, "Up ", |line| {
            line.replace(",,FALSE,FALSE,", ",2.8,FALSE,FALSE,")
        });
        assert_eq!(back_wall(&stated), (json!("party"), json!("solid")));
    }

    /// The same lean-to moved to meet the house's storey over its last 0.15 m only.
    #[test]
    fn a_sliver_of_storey_behind_a_lean_to_room_is_not_enough() {
        let moved = |line: &str| {
            line.replace("4.000,6.000,", "0.150,6.000,")
                .replace("4.000,9.000,", "0.150,9.000,")
                .replace("-1.000,", "-3.850,")
        };
        let csv = ["Ext ", "Roof 2", "Main N"]
            .iter()
            .fold(PAST_THE_HOUSE.to_string(), |csv, start| {
                with_lines(&csv, start, moved)
            });
        refused(&csv, "The high side of the room in the roof is 4.0 m long, and 3.9 m of it is past the walls of F2. HEM:EPC takes one wall type on that side, so Vulcan cannot enter this room. If the plan is wrong, correct the walls of F2 or of the extension.");
    }

    /// The house's upper walls 2 m high beside a room 2.4 m high: 0.4 m of the high side is over
    /// them. Either height corrected, as the message says, converts it. A top within
    /// the drawing tolerance is enough, and so is a storey that reaches the rest.
    #[test]
    fn a_house_wall_lower_than_the_lean_to_room_is_refused() {
        let high = |h: &'static str| {
            with_lines(EXTENSION_ROOM, "Up ", |line| {
                line.replace(",2.8,180,", &format!(",{h},180,"))
                    .replace(",2.8,90,", &format!(",{h},90,"))
                    .replace(",2.8,0,2.8,", &format!(",{h},0,2.8,"))
                    .replace(",2.8,270,", &format!(",{h},270,"))
            })
        };
        refused(&high("2"), "The room in the roof is 2.40 m high at its high side, and the storey behind it goes up only 2.00 m from the room's floor. HEM:EPC takes one wall type on that side, so Vulcan cannot enter this room. If the drawing is wrong, correct the base height or height of the walls of F2 there, or the room's Max ceiling height.");
        let party = (json!("party"), json!("solid"));
        assert_eq!(back_wall(&high("2.4")), party);
        assert_eq!(back_wall(&high("2.32")), party);
        // The right height on a wrong base: the storey's walls stated on the ground.
        let sunk = with_lines(EXTENSION_ROOM, "Up ", |line| {
            line.replace(",2.8,FALSE,FALSE,", ",0,FALSE,FALSE,")
        });
        refused(&sunk, "The room in the roof is 2.40 m high at its high side, and the storey behind it goes up only 0.00 m from the room's floor. HEM:EPC takes one wall type on that side, so Vulcan cannot enter this room. If the drawing is wrong, correct the base height or height of the walls of F2 there, or the room's Max ceiling height.");
        // A house floor 0.4 m over the room's: the storey under it is behind the strip between.
        let raised = with_lines(EXTENSION_ROOM, "Up ", |line| {
            line.replace(",2.8,FALSE,FALSE,", ",3.2,FALSE,FALSE,")
        });
        assert_eq!(back_wall(&raised), party);
        // A house floor 2 m over the room's: F1's walls stop at the room's floor, so nothing is
        // behind the 2 m between.
        let gap = with_lines(EXTENSION_ROOM, "Up ", |line| {
            line.replace(",2.8,FALSE,FALSE,", ",4.8,FALSE,FALSE,")
        });
        refused(&gap, "The room in the roof is 2.40 m high at its high side, and the storey behind it goes up only 0.00 m from the room's floor. HEM:EPC takes one wall type on that side, so Vulcan cannot enter this room. If the drawing is wrong, correct the base height or height of 'Main S', 'Main E', 'Main N', 'Main W' or of the walls of F2 there, or the room's Max ceiling height.");
        // The 2 m storey under another: F3 is behind the rest of the side.
        let three = with_lines(&high("2"), "Up ", |line| {
            let third = line
                .replacen("Up ", "Top ", 1)
                .replace(",2.8,FALSE,FALSE,", ",4.8,FALSE,FALSE,")
                .replace(",1.000|", ",2.000|")
                .replace(",1.000\"", ",2.000\"");
            format!("{line}\n{third}")
        });
        let three = with_lines(&three, "Roof 1", |line| {
            line.replace(",2.000|", ",3.000|")
                .replace(",2.000\"", ",3.000\"")
                .replace(r#"""level"":1"#, r#"""level"":2"#)
        });
        assert_eq!(back_wall(&three), party);
        // Max ceiling height set to 2 m: the editor draws the gables to it.
        let lower = with_lines(&high("2"), "Roof 2 Ext", |line| {
            line.replace(r#"""h"":2.4"#, r#"""h"":2"#)
        });
        assert_eq!(back_wall(&lower), party);
    }

    /// The house's wall drawn as two, end to end, that cover the high side together; one is a
    /// party wall, which states no base height.
    #[test]
    fn two_house_walls_in_line_are_behind_a_lean_to_room() {
        for kind in ["BuildingElementOpaque", "BuildingElementPartyWall"] {
            let csv = with_lines(EXTENSION_ROOM, "Up N,", |line| {
                let one = line.replace("0.000,6.000,1.000", "2.000,6.000,1.000");
                let two = line
                    .replace("Up N,", "Up N 2,")
                    .replace("8.000,6.000,1.000", "2.000,6.000,1.000")
                    .replace("BuildingElementOpaque", kind);
                let two = if kind == "BuildingElementPartyWall" {
                    two.replace(",2.8,0,2.8,", ",2.8,0,,")
                } else {
                    two
                };
                format!("{one}\n{two}")
            });
            assert_eq!(back_wall(&csv), (json!("party"), json!("solid")), "{kind}");
        }
    }

    /// A party or sheltered house wall has the room on its outer side and the heated storey
    /// behind it, as an external one has.
    #[test]
    fn the_kind_of_the_house_wall_behind_a_lean_to_room_does_not_count() {
        let sheltered = EXTENSION_ROOM.replace(
            "HEMIE_construction_window,",
            "HEMIE_construction_sheltered_wall,\"{\"\"wall_construction_type\"\":\"\"cavity\"\"}\"\nHEMIE_construction_window,",
        );
        for kind in [
            "BuildingElementPartyWall",
            "BuildingElementAdjacentUnconditionedSpace_Simple",
        ] {
            let csv = with_lines(&sheltered, "Up N,", |line| {
                line.replace("BuildingElementOpaque", kind).replace(
                    r#"""age_band"":""B"","#,
                    r#"""age_band"":""B"",""adjacent_space_type"":""garage"","#,
                )
            });
            assert_eq!(back_wall(&csv), (json!("party"), json!("solid")), "{kind}");
        }
    }

    /// The plan turned to a bearing and rounded to the centimetre, as a map draws it.
    #[test]
    fn a_storey_is_behind_a_lean_to_room_on_a_plan_at_a_bearing() {
        let turned = |csv: &str| -> String {
            let (sin, cos) = 33_f64.to_radians().sin_cos();
            let turn = |point: &str| -> Option<String> {
                let v: Vec<f64> = point
                    .split(',')
                    .map(crate::builder::parse_finite)
                    .collect::<Option<_>>()?;
                let &[x, y, z] = v.as_slice() else {
                    return None;
                };
                Some(format!(
                    "{:.2},{:.2},{z:.3}",
                    x * cos - y * sin,
                    x * sin + y * cos
                ))
            };
            csv.lines()
                .map(|line| {
                    line.split('"')
                        .map(|cell| {
                            cell.split('|')
                                .map(turn)
                                .collect::<Option<Vec<_>>>()
                                .map_or_else(|| cell.to_string(), |points| points.join("|"))
                        })
                        .collect::<Vec<_>>()
                        .join("\"")
                })
                .collect::<Vec<_>>()
                .join("\n")
        };
        assert_eq!(
            back_wall(&turned(EXTENSION_ROOM)),
            (json!("party"), json!("solid"))
        );
        refused(&turned(PAST_THE_HOUSE), "The high side of the room in the roof is 5.0 m long, and 1.0 m of it is past the walls of F2. HEM:EPC takes one wall type on that side, so Vulcan cannot enter this room. If the plan is wrong, correct the walls of F2 or of the extension.");
    }

    /// One wall with no storey behind it is never a wall that loses no heat. Beside a storey, a
    /// wall drawn on the room's high side leaves that floor's outline open, which stops the run.
    /// With no storey on the room's level, it is the room's own wall: its type and construction.
    #[test]
    fn one_wall_on_a_lean_to_rooms_high_side_is_not_a_storey() {
        let single = |kind: &str| {
            with_lines(EXTENSION_ROOM, "Up N,", |line| {
                format!(
                    "{}\n{}",
                    line.replace("6.000,1.000", "5.000,1.000"),
                    line.replace("Up N,", "High,")
                        .replace("8.000,6.000,1.000", "4.000,6.000,1.000")
                        .replace("BuildingElementOpaque", kind)
                )
            })
        };
        for (kind, sent) in [
            ("BuildingElementOpaque", "external"),
            ("BuildingElementPartyWall", "party"),
            (
                "BuildingElementAdjacentUnconditionedSpace_Simple",
                "sheltered",
            ),
        ] {
            let beside = with_lines(&single(kind), "Up ", |line| {
                line.replace("6.000,1.000", "5.000,1.000")
            });
            let (model, errors, notices) = run(&beside);
            assert!(
                errors.iter().any(|e| e
                    .message
                    .starts_with("F2: The walls 'High' do not join end to end")),
                "{kind}: {errors:#?}"
            );
            assert!(model["Zone"]["building_parts"].is_null(), "{model:#}");
            assert!(
                !notices
                    .iter()
                    .any(|n| n.message.contains("solid party wall")),
                "{notices:#?}"
            );
            for csv in [LEAN_TO_ALONE.to_string(), by_hand(LEAN_TO_ALONE)] {
                let csv = with_lines(&csv, "Roof 2 Ext S gable,", |line| {
                    line.replace("BuildingElementOpaque", kind).replace(
                        r#"""age_band"":""K"","#,
                        r#"""age_band"":""K"",""party_wall_type"":""unfilled cavity"","#,
                    )
                });
                let (wall_type, party) = back_wall(&csv);
                assert_eq!(wall_type, sent, "{kind}");
                assert_ne!(party, "solid", "{kind}");
            }
        }
    }

    /// A lean-to room with no storey on its level and no high wall: deleted, or the edge set to
    /// abuts. The edge set to gable, or the roof part drawn again, draws the wall (the editor's
    /// `roomsInRoof.test.ts` does it); in a room drawn by hand the assessor draws the wall. Both give
    /// `LEAN_TO_ALONE`, whose high wall is the external wall the roof part draws.
    #[test]
    fn a_lean_to_room_with_its_high_wall_deleted_is_refused() {
        let csv = without_line(LEAN_TO_ALONE, "Roof 2 Ext S gable,");
        let start = "The room in the roof slopes one way and has no wall under its high side.";
        refused(&csv, &format!("{start} Set that edge of the roof to gable on the plan, or draw its roof part again."));
        // The wall drawn along 3 m of the 4 m only.
        let part = with_lines(LEAN_TO_ALONE, "Roof 2 Ext S gable,", |line| {
            line.replace("4.000,6.000,1.000", "3.000,6.000,1.000")
        });
        refused(&part, "The high side of the room in the roof is 4.0 m long, and 1.0 m of it has no wall. Set that edge of the roof to gable on the plan, or draw its roof part again.");
        refused(&by_hand(&csv), &format!("{start} Draw that wall."));
        for drawn in [LEAN_TO_ALONE, &by_hand(LEAN_TO_ALONE)] {
            assert_eq!(back_wall(drawn), (json!("external"), Value::Null));
        }
    }

    /// The house's F2 stands back to y 3, and its F3 is over the whole house: behind the lean-to
    /// room's high side there is no storey, and the F3 over the gap is not it.
    #[test]
    fn a_storey_over_a_gap_is_not_the_storey_behind_a_lean_to_room() {
        let mut lines: Vec<String> = Vec::new();
        for line in EXTENSION_ROOM.lines() {
            if line.starts_with("Up ") {
                let upper = line.replacen("Up ", "Top ", 1);
                let upper = upper.replace(",2.8,FALSE,FALSE,", ",5.6,FALSE,FALSE,");
                lines.push(upper.replace(".000,1.000", ".000,2.000"));
                lines.push(line.replace(",6.000,1.000", ",3.000,1.000"));
            } else if line.starts_with("Roof 1") {
                lines.push(line.replace(".000,2.000", ".000,3.000"));
            } else {
                lines.push(line.to_string());
            }
        }
        let (_, errors, _) = run(&lines.join("\n"));
        let messages: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
        let no_wall = "The room in the roof slopes one way and has no wall under its high side. Set that edge of the roof to gable on the plan, or draw its roof part again. If the house is against that side, correct the walls of F2 instead.";
        assert!(messages.contains(&no_wall), "{messages:#?}");
    }

    /// The house's roof part and the extension's both have Use set to Room in roof: each part
    /// has its own room, with its own slopes and walls.
    #[test]
    fn rooms_on_the_house_and_an_extension_are_one_each() {
        let (model, errors, _) = run(include_str!(
            "../tests/fixtures/rooms_per_part/main_and_extension_rooms.csv"
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let bp = &model["Zone"]["building_parts"];
        for part in ["Main", "Ext floor"] {
            assert_eq!(
                bp[part]["roof"]["roof_type"], "Room In Roof",
                "{part}: {bp:#}"
            );
        }
        let size = |part: &str| {
            (
                bp[part]["roof"]["width"].clone(),
                bp[part]["roof"]["length"].clone(),
            )
        };
        assert_eq!(size("Main"), (json!(6.0), json!(8.0)), "{bp:#}");
        assert_eq!(size("Ext floor"), (json!(3.0), json!(4.0)), "{bp:#}");
    }

    /// Each room states its slopes' insulation on its own members (an address estimate's
    /// extension room: `memberFabric` on the editor's roof part). HEM:EPC takes one heated
    /// pitched roof construction per room, so the extension's room keeps its own thickness and
    /// the house's takes the model's setting.
    #[test]
    fn each_room_keeps_its_own_slope_insulation() {
        let csv: String = include_str!(
            "../tests/fixtures/rooms_per_part/main_and_extension_rooms.csv"
        )
        .lines()
        .map(|line| {
            if line.starts_with("HEMIE_age_band,") {
                format!(
                    "{line}\n{}",
                    r#"HEMIE_construction_heated_pitched_roof,"{""insulation_thickness"":50}""#
                )
            } else if line.starts_with("Roof 2,") {
                line.replace(r#"""u_value"":0.19,"#, r#"""insulation_thickness"":100,"#)
            } else {
                line.replace(r#"""u_value"":0.19,"#, "")
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
        let (model, errors, _) = run(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let zone = &model["Zone"];
        let thickness = |part: &str| {
            let key = zone["building_parts"][part]["roof"]["heated_pitched_roof_construction"]
                .as_str()
                .unwrap_or_else(|| panic!("{part}: {zone:#}"));
            zone["constructions"][key]["insulation_thickness"].clone()
        };
        assert_eq!(
            (thickness("Main"), thickness("Ext floor")),
            (json!(50), json!(100)),
            "{zone:#}"
        );
    }

    /// The extension room's walls as no roof part's: the room drawn by hand.
    fn by_hand(csv: &str) -> String {
        csv.lines()
            .map(|line| {
                if line.starts_with("Roof 2 Ext") && !line.contains("slope") {
                    line.replace(
                        r#"""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-2"","#,
                        r#"""was"":{"#,
                    )
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// The same extension room drawn by hand, beside the house's F2 storey walls: the
    /// extension's room in the roof, as the roof part's is (`clear_room`).
    #[test]
    fn a_room_drawn_by_hand_beside_a_storey_is_the_extensions() {
        let (model, errors, _) = run(&by_hand(EXTENSION_ROOM));
        assert!(errors.is_empty(), "{errors:#?}");
        let mut parts = parts_of(&model);
        parts.sort_by(|a, b| a.0.cmp(&b.0));
        let roofs: Vec<(&str, &str, f64)> = parts
            .iter()
            .map(|p| (p.0.as_str(), p.1.as_str(), p.3))
            .collect();
        assert_eq!(
            roofs,
            vec![
                ("Ext floor", "Room In Roof", 2.55),
                ("Main", "Unknown Pitched (Unheated)", 2.55)
            ],
            "{parts:#?}"
        );
    }

    /// The extension room drawn by hand as wide as the house, 8 m by 4 m: its slopes run along
    /// the whole of the house's F1 north wall, but meet it below its head (5.2 m against 5.6 m),
    /// so the house's F1 stays a storey and the extension has the room (`clear_room`).
    #[test]
    fn a_room_drawn_by_hand_on_an_extension_as_wide_as_the_house_is_the_extensions() {
        let csv: String = by_hand(EXTENSION_ROOM)
            .lines()
            .filter(|line| !line.starts_with("Main N,"))
            .map(|line| {
                if !(line.starts_with("Ext ") || line.starts_with("Roof 2")) {
                    return line.to_string();
                }
                // The slope rises the same 1.8 m to 5.2 m over 4 m in place of 3 m.
                line.replace(",30.96,4,", ",24.23,8,")
                    .replace("4.000,6.000", "8.000,6.000")
                    .replace("4.000,9.000", "8.000,10.000")
                    .replace("0.000,9.000", "0.000,10.000")
                    .replace("2.000,9.000", "2.000,10.000")
                    .replace("1.000,9.000", "1.000,10.000")
            })
            .collect::<Vec<_>>()
            .join("\n");
        let (model, errors, _) = run(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let bp = &model["Zone"]["building_parts"];
        let part = |name: &str| {
            (
                bp[name]["roof"]["roof_type"].clone(),
                bp[name]["storeys"].as_array().map(Vec::len),
            )
        };
        assert_eq!(
            (part("Ext floor"), part("Main")),
            (
                (json!("Room In Roof"), Some(1)),
                (json!("Unknown Pitched (Unheated)"), Some(2))
            ),
            "{bp:#}"
        );
    }

    /// Walls with sloped tops inside a storey that has a gap (a vaulted top storey, here 'Up N'
    /// gone and the room's walls moved inside the house) keep the fix to join the wall ends.
    #[test]
    fn sloped_walls_inside_a_storey_with_a_gap_keep_the_join_fix() {
        let csv: String = by_hand(EXTENSION_ROOM)
            .lines()
            .filter(|line| !line.starts_with("Up N,"))
            .map(|line| {
                if line.starts_with("Roof 2 Ext") && !line.contains("slope") {
                    line.replace("6.000,1.000", "2.000,1.000")
                        .replace("9.000,1.000", "5.000,1.000")
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let (_, errors, _) = run(&csv);
        let messages: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
        assert!(
            messages
                .iter()
                .any(|m| m.starts_with("F2: The walls") && m.contains("Join the wall ends")),
            "{messages:#?}"
        );
        assert!(
            !messages.iter().any(|m| m.contains("as a roof part")),
            "{messages:#?}"
        );
    }

    /// The extension room's walls moved over the house (y 3.5 to 6.5): no part whose top storey is
    /// F1 is under most of its plan (`part_under`), so the room is refused, not left out.
    #[test]
    fn a_room_over_no_part_of_its_storey_is_refused() {
        let csv: String = EXTENSION_ROOM
            .lines()
            .map(|line| {
                if line.starts_with("Roof 2 Ext") && !line.contains("slope") {
                    line.replace("6.000,1.000", "3.500,1.000")
                        .replace("9.000,1.000", "6.500,1.000")
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let (model, errors, _) = run(&csv);
        let messages: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
        assert!(
            messages
                .iter()
                .any(|m| m.starts_with("The room in the roof with walls")
                    && m.contains("is over no building part whose top storey is F1")),
            "{messages:#?}"
        );
        assert!(model["Zone"]["building_parts"].is_null(), "{model:#}");
    }

    /// The editor's room-in-the-roof bungalow with a flat-roofed extension on its own floor
    /// converts: the house with the room, and the extension apart under its own flat roof.
    #[test]
    fn the_editors_bungalow_with_a_room_in_the_roof_and_an_extension_converts() {
        let (model, errors, _) = run(include_str!(
            "../tests/fixtures/floor_over/bungalow_rir_extension.csv"
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let mut parts = parts_of(&model);
        parts.sort_by(|a, b| a.0.cmp(&b.0));
        let roofs: Vec<(&str, f64)> = parts.iter().map(|p| (p.1.as_str(), p.3)).collect();
        assert_eq!(
            roofs,
            vec![("Unknown Flat", 2.2), ("Room In Roof", 2.15)],
            "{parts:#?}"
        );
    }

    /// The editor's bungalow with the extension's floor drawn 0.15 m clear of the house's: the
    /// strip between them borders both parts equally, and the part under the room takes it (as
    /// the editor does), so the extension keeps its own 4 x 2.85 m floor plan.
    #[test]
    fn a_strip_between_the_house_and_extension_floors_goes_under_the_room() {
        let (model, errors, _) = run(include_str!(
            "../tests/fixtures/floor_over/bungalow_rir_extension_strip_tie.csv"
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let ext = &model["Zone"]["building_parts"]["Ext floor"];
        let ring = linear_ring(ext["storeys"][0]["floorplan"].as_str().unwrap()).unwrap();
        assert!((signed_area(&ring).abs() - 11.4).abs() < 1e-6, "{ring:?}");
    }

    /// Drawn on one L-shaped floor with the house, the extension is a part of its own by its flat
    /// roof: the same parts as with its own floor.
    #[test]
    fn an_extension_on_the_houses_floor_beside_a_room_in_the_roof_is_its_own_part() {
        let l: [P; 6] = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 6.0],
            [4.0, 6.0],
            [4.0, 9.0],
            [0.0, 9.0],
        ];
        let floors = grounds(&[("Ground", "Slab_no_edge_insulation", "", 0, &l)]);
        let house = rir_bungalow_with_extension(2.4, &floors);
        let (model, errors, _) = run(&house);
        assert!(errors.is_empty(), "{errors:#?}");
        let parts: Vec<(String, f64)> = parts_of(&model).into_iter().map(|p| (p.1, p.3)).collect();
        assert_eq!(
            parts,
            [
                ("Room In Roof".to_string(), 2.55),
                ("Unknown Flat".to_string(), 2.4)
            ]
        );
        assert!((roof_plan(&model) - 60.0).abs() < 1e-6, "{model:#}");

        // Walls of two heights under the room itself stay one part, and the notice says so.
        let low = wall("W02", 0, [8.0, 6.0], [4.0, 6.0], 2.4);
        let (_, _, notices) =
            run(&house.replace(&wall("W02", 0, [8.0, 6.0], [4.0, 6.0], 2.8), &low));
        assert!(
            notices.iter().any(|n| n.message.contains("draw each part's own floor")
                && n.message.ends_with(" The floor of a part beside the room in the roof must not reach under the room.")),
            "{notices:#?}"
        );
    }

    /// A flat roof over the edge of the room in the roof is no ceiling of it and no other part's
    /// roof: the error names the fix.
    #[test]
    fn a_flat_roof_over_the_edge_of_a_room_in_the_roof_fails_naming_the_fix() {
        let floors = grounds(&[
            ("Main floor", "Slab_no_edge_insulation", "", 0, &BOX),
            ("Ext floor", "Slab_no_edge_insulation", "", 0, &EXT),
        ]);
        let edge: [P; 4] = [[0.0, 5.0], [8.0, 5.0], [8.0, 6.0], [0.0, 6.0]];
        let house = |flat: bool| {
            let slope = |to: f64| {
                let ring = [[0.0, 3.0], [8.0, 3.0], [8.0, to], [0.0, to]];
                plane("Roof N", 1, &ring, 40.0, 0.0, false)
            };
            let mut rows = slope(6.0);
            if flat {
                rows = format!(
                    "{}\n{}",
                    slope(5.0),
                    plane("Edge", 1, &edge, 0.0, 0.0, false)
                );
            }
            run(&rir_bungalow_with_extension(2.4, &floors).replace(&slope(6.0), &rows)).1
        };
        let message = "Flat roof 'Edge' is over the building part with the room in the roof, but it is not a flat ceiling between the room's two slopes, or between its one slope and its high wall. If the flat roof is the roof of an extension, draw the extension's own floor so that the floor does not reach under the room in the roof. Draw any other flat roof there as slopes.";
        assert!(
            house(true).iter().any(|e| e.message == message),
            "{:#?}",
            house(true)
        );
        assert!(house(false).is_empty(), "{:#?}", house(false));
    }

    /// The editor's set-in room in the roof (knee walls 1 m in from the south and north walls),
    /// two storeys and, on `ext_floor`, a two-storey extension north of the west half under a
    /// lean-to roof of its own (not the room's roof bundle). `strip` is the floor type of a 1 m
    /// strip along the south wall, under the room's eaves void; a slab is under the rest.
    fn set_in_room_over(strip: &str, ext_floor: Option<&str>) -> String {
        let south: [P; 4] = [[0.0, 0.0], [8.0, 0.0], [8.0, 1.0], [0.0, 1.0]];
        let rest: [P; 4] = [[0.0, 1.0], [8.0, 1.0], [8.0, 6.0], [0.0, 6.0]];
        let mut exposed = Vec::new();
        for level in [0, 1] {
            let mut ring: Vec<P> = BOX.to_vec();
            if ext_floor.is_some() {
                ring = vec![
                    [0.0, 0.0],
                    [8.0, 0.0],
                    [8.0, 6.0],
                    [4.0, 6.0],
                    [4.0, 9.0],
                    [0.0, 9.0],
                ];
            }
            for k in 0..ring.len() {
                exposed.push(wall(
                    &format!("W{level}{k}"),
                    level,
                    ring[k],
                    ring[(k + 1) % ring.len()],
                    2.8,
                ));
            }
        }
        exposed.extend(super::super::tests::set_in_room_rows(45.0));
        let mut floors = vec![
            ("Strip", strip, "", 0, &south[..]),
            ("Rest", "Slab_no_edge_insulation", "", 0, &rest[..]),
        ];
        if let Some(ext_floor) = ext_floor {
            exposed.push(plane("Lean-to", 2, &EXT, 15.0, 0.0, true));
            floors.push(("Ext floor", ext_floor, "", 0, &EXT[..]));
        }
        let sheltered =
            r#"HEMIE_construction_sheltered_wall,"{""wall_construction_type"":""cavity""}""#;
        csv(
            &format!("{SETTINGS}\n{sheltered}"),
            &exposed,
            &grounds(&floors),
        )
    }

    /// A floor strip under a set-in room's eaves void is under the room's roof (HEMIE takes the
    /// void as the room's unheated roof): the same floor as the rest keeps the house one part; a
    /// floor that differs is a part of its own with the room's floor over it and no roof. A lean-to
    /// extension on its own floor is beside the room and splits off.
    #[test]
    fn a_floor_under_a_set_in_rooms_eaves_stays_under_the_room() {
        for (strip, expected) in [
            (
                "Suspended_floor",
                vec![
                    ("none", "suspended"),
                    ("Room In Roof", "slab no edge insulation"),
                ],
            ),
            (
                "Slab_no_edge_insulation",
                vec![("Room In Roof", "slab no edge insulation")],
            ),
        ] {
            let (model, errors, _) = run(&set_in_room_over(strip, None));
            assert!(errors.is_empty(), "{strip}: {errors:#?}");
            let parts = parts_of(&model);
            let parts: Vec<(&str, &str)> =
                parts.iter().map(|p| (p.1.as_str(), p.2.as_str())).collect();
            assert_eq!(parts, expected, "{strip}");
        }
        let (model, errors, _) = run(&set_in_room_over(
            "Slab_no_edge_insulation",
            Some("Suspended_floor"),
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let mut parts = parts_of(&model);
        parts.sort_by(|a, b| a.0.cmp(&b.0));
        let parts: Vec<(&str, &str)> = parts.iter().map(|p| (p.1.as_str(), p.2.as_str())).collect();
        assert_eq!(
            parts,
            vec![
                ("Unknown Pitched (Unheated)", "suspended"),
                ("Room In Roof", "slab no edge insulation")
            ]
        );
    }

    /// The house's floor drawn short of its north wall (to y = 5.75) beside the extension's: in
    /// either drawing order the extension is its own part at its full 2.4 m, and the house keeps
    /// the room and its 2.55 m ceiling. The split alone says which part the room is over.
    #[test]
    fn a_house_floor_drawn_short_of_its_wall_gives_one_answer_in_either_order() {
        let short: [P; 4] = [[0.0, 0.0], [8.0, 0.0], [8.0, 5.75], [0.0, 5.75]];
        let house = ("Main floor", "Slab_no_edge_insulation", "", 0, &short[..]);
        let ext = ("Ext floor", "Suspended_floor", "", 0, &EXT[..]);
        for floors in [[house, ext], [ext, house]] {
            let (model, errors, _) = run(&rir_bungalow_with_extension(2.4, &grounds(&floors)));
            assert!(errors.is_empty(), "{errors:#?}");
            let mut parts = parts_of(&model);
            parts.sort_by(|a, b| a.0.cmp(&b.0));
            let parts: Vec<(&str, f64)> = parts.iter().map(|p| (p.1.as_str(), p.3)).collect();
            assert_eq!(parts, vec![("Unknown Flat", 2.4), ("Room In Roof", 2.55)]);
        }
    }

    /// A band B solid brick bungalow with an extension of `size` (m wide, m deep) on its own
    /// `floor_type` floor, `extra` in that floor's extra_json.
    fn small_extension(size: P, floor_type: &str, extra: &str) -> String {
        let settings = SETTINGS
            .replace("HEMIE_age_band,I", "HEMIE_age_band,B")
            .replace("cavity", "solid brick");
        let (x, y) = (size[0], 6.0 + size[1]);
        let ext: [P; 4] = [[0.0, 6.0], [x, 6.0], [x, y], [0.0, y]];
        let exposed = vec![
            wall("W00", 0, [0.0, 0.0], [8.0, 0.0], 2.5),
            wall("W01", 0, [8.0, 0.0], [8.0, 6.0], 2.5),
            wall("W02", 0, [8.0, 6.0], [x, 6.0], 2.5),
            wall("Ext E", 0, [x, 6.0], [x, y], 2.5),
            wall("Ext N", 0, [x, y], [0.0, y], 2.5),
            wall("Ext W", 0, [0.0, y], [0.0, 6.0], 2.5),
            wall("W03", 0, [0.0, 6.0], [0.0, 0.0], 2.5),
            plane("Main roof", 1, &BOX, 0.0, 0.0, false),
            plane("Ext roof", 1, &ext, 0.0, 0.0, false),
        ];
        // Of another type: floors of one type make the extension and the bungalow one part.
        let main = match floor_type {
            "Suspended_floor" => "Slab_no_edge_insulation",
            _ => "Suspended_floor",
        };
        let floors = grounds(&[
            ("Main floor", main, "", 0, &BOX),
            ("Ext floor", floor_type, "", 0, &ext),
        ])
        .replace(
            "depth_basement_floor,coords",
            "depth_basement_floor,coords,extra_json",
        )
        .lines()
        .map(|line| match line.starts_with("Ext floor") {
            true => format!("{line},\"{}\"\n", extra.replace('"', "\"\"")),
            false => format!("{line}\n"),
        })
        .collect::<String>();
        csv(&settings, &exposed, &floors)
    }

    /// A building part other than Main and a conservatory takes the name of its floor, as the user
    /// named it: messages and results name it so. A floor name another part has too ("Main" here)
    /// names no part, which takes the next "Extension N" no part is named.
    #[test]
    fn an_extension_takes_its_floors_name() {
        let names = |text: &str| {
            let (model, errors, _) = run(text);
            assert!(errors.is_empty(), "{errors:#?}");
            let parts = model["Zone"]["building_parts"].as_object().unwrap();
            parts.keys().cloned().collect::<Vec<_>>()
        };
        let drawn = small_extension([4.0, 3.0], "Suspended_floor", "{}");
        assert_eq!(names(&drawn), ["Main", "Ext floor"]);
        assert_eq!(
            names(&drawn.replace("Ext floor", "Main")),
            ["Main", "Extension 1"]
        );
    }

    /// Question E145: a small part whose slab or suspended floor states no U-value stops the run in
    /// HEM. The floor type says so as the model is drawn; a larger part, or a U-value HEM takes, is
    /// clear. A slab runs on a smaller part than a suspended floor.
    #[test]
    fn a_part_too_small_for_its_ground_floor_is_named_on_the_floor_type() {
        let errors = |size: P, floor_type: &str, extra: &str| {
            run(&small_extension(size, floor_type, extra)).1
        };
        let small = errors([1.57, 0.7], "Suspended_floor", "{}");
        assert_eq!(small.len(), 1, "{small:#?}");
        assert_eq!(
            small[0].path,
            "/Zone/Z/BuildingElement/Ext floor/floor_type"
        );
        // The floor as the model names it, never the converter's own name for its part ("Extension 1").
        assert_eq!(small[0].message, "Ground floor 'Ext floor' is too small for HEM:EPC to calculate its U-value. HEM:EPC finds the U-value from the area and outside walls of the floor's building part (1.10 m² and 2.97 m), and cannot calculate this shape yet. If the floor has a documented U-value, enter the U-value: HEM:EPC takes 1.42 W/m²K or less here.");
        for (size, floor_type, extra) in [
            ([1.57, 0.7], "Slab_no_edge_insulation", "{}"),
            ([1.57, 2.5], "Suspended_floor", "{}"),
            ([1.57, 0.7], "Suspended_floor", r#"{"u_value":1.42}"#),
        ] {
            let found = errors(size, floor_type, extra);
            assert!(
                found.is_empty(),
                "{size:?} {floor_type} {extra}: {found:#?}"
            );
        }
        for slab in ["Slab_no_edge_insulation", "Slab_edge_insulation"] {
            let edge = r#"{"edge_insulation":[{"type":"vertical","depth":0.5,"edge_thermal_resistance":1.0}]}"#;
            let extra = if slab == "Slab_edge_insulation" {
                edge
            } else {
                "{}"
            };
            let small = errors([1.0, 0.6], slab, extra);
            assert_eq!(small.len(), 1, "{slab}: {small:#?}");
            assert_eq!(
                small[0].path,
                "/Zone/Z/BuildingElement/Ext floor/floor_type"
            );
            assert!(small[0].message.ends_with("(0.60 m² and 2.20 m), and cannot calculate this shape yet. If the floor has a documented U-value, enter the U-value: HEM:EPC takes 1.98 W/m²K or less here."), "{small:#?}");
        }
        // More insulation does not help a suspended floor: the size of the part decides.
        let insulated = errors(
            [1.57, 0.7],
            "Suspended_floor",
            r#"{"insulation_thickness":100}"#,
        );
        assert_eq!(insulated.len(), 1, "{insulated:#?}");
    }

    /// The preset a floor names (`preset_id`) is kept, unused, on an existing building: two
    /// floors that differ only in it are one floor, and the model is as without it.
    #[test]
    fn a_floor_that_names_a_preset_is_the_same_floor() {
        let front: [P; 4] = [[0.0, 0.0], [8.0, 0.0], [8.0, 3.5], [0.0, 3.5]];
        let rear: [P; 4] = [[0.0, 3.5], [8.0, 3.5], [8.0, 6.0], [0.0, 6.0]];
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend(super::super::tests::heated_roof());
        exposed.push(super::super::tests::gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(super::super::tests::gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let text = csv(
            SETTINGS,
            &exposed,
            &grounds(&[
                ("Floor front", "Suspended_floor", "", 0, &front),
                ("Floor rear", "Suspended_floor", "", 0, &rear),
            ]),
        );
        let named = text
            .replacen(
                "depth_basement_floor,coords\n",
                "depth_basement_floor,coords,extra_json\n",
                1,
            )
            .lines()
            .map(|line| {
                if line.starts_with("Floor front,") {
                    format!("{line},\"{{\"\"preset_id\"\":\"\"p1\"\"}}\"")
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        assert!(named.contains("preset_id"));
        let (model, errors, notices) = run(&named);
        let (plain, _, plain_notices) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(model, plain);
        assert_eq!(notices, plain_notices);
    }

    /// The rear floor drawn 0.1 m over the front one (the review's case), and drawn with a
    /// 0.8 x 0.5 m nib into it: two parts, one per floor, with no sliver part. The 0.1 m overlap
    /// is drawn under both floors, so its 0.8 m² goes to one of them: 24.8 + 23.2 or 24 + 24 m².
    #[test]
    fn floors_drawn_a_little_over_one_another_make_no_sliver_part() {
        let overlapping: [P; 4] = [[0.0, 2.9], [8.0, 2.9], [8.0, 6.0], [0.0, 6.0]];
        let nib: [P; 6] = [
            [0.0, 2.5],
            [0.8, 2.5],
            [0.8, 3.0],
            [8.0, 3.0],
            [8.0, 6.0],
            [0.0, 6.0],
        ];
        for rear in [&overlapping[..], &nib[..]] {
            let text = csv(
                SETTINGS,
                &two_storeys_flat_roof(),
                &grounds(&[
                    ("Suspended front", "Suspended_floor", "", 0, &FRONT_HALF),
                    ("Solid rear", "Slab_no_edge_insulation", "", 0, rear),
                ]),
            );
            let (model, errors, _) = run(&text);
            assert!(errors.is_empty(), "{errors:#?}");
            let mut floors = floors_of(&model);
            floors.sort_by(|a, b| a.0.cmp(&b.0));
            let kinds: Vec<&str> = floors.iter().map(|f| f.0.as_str()).collect();
            assert_eq!(
                kinds,
                ["slab no edge insulation", "suspended"],
                "{floors:?}"
            );
            assert!(
                (floors[0].1 + floors[1].1 - 48.0).abs() < 1e-9,
                "{floors:?}"
            );
            assert!(floors.iter().all(|f| f.1 >= 23.2 - 1e-9), "{floors:?}");
        }
    }

    /// Floors meeting along a 0.2 m step, or a 3 x 0.25 m bump, are taken as drawn whichever was
    /// drawn first: no corner already on the other floor moves. By hand: 24.8 m² suspended and
    /// 23.2 m² slab for the step, 23.25 and 24.75 m² for the bump.
    #[test]
    fn floors_meeting_exactly_keep_their_outlines_in_either_order() {
        let step_front: [P; 6] = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 3.2],
            [4.0, 3.2],
            [4.0, 3.0],
            [0.0, 3.0],
        ];
        let step_rear: [P; 6] = [
            [0.0, 3.0],
            [4.0, 3.0],
            [4.0, 3.2],
            [8.0, 3.2],
            [8.0, 6.0],
            [0.0, 6.0],
        ];
        let bump_front: [P; 8] = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 3.0],
            [5.0, 3.0],
            [5.0, 2.75],
            [2.0, 2.75],
            [2.0, 3.0],
            [0.0, 3.0],
        ];
        let bump_rear: [P; 8] = [
            [0.0, 3.0],
            [2.0, 3.0],
            [2.0, 2.75],
            [5.0, 2.75],
            [5.0, 3.0],
            [8.0, 3.0],
            [8.0, 6.0],
            [0.0, 6.0],
        ];
        for (front, rear, suspended, slab) in [
            (&step_front[..], &step_rear[..], 24.8, 23.2),
            (&bump_front[..], &bump_rear[..], 23.25, 24.75),
        ] {
            let front = ("Front", "Suspended_floor", "", 0, front);
            let rear = ("Rear", "Slab_no_edge_insulation", "", 0, rear);
            for order in [[front, rear], [rear, front]] {
                let (model, errors, _) =
                    run(&csv(SETTINGS, &two_storeys_flat_roof(), &grounds(&order)));
                assert!(errors.is_empty(), "{errors:#?}");
                let mut floors = floors_of(&model);
                floors.sort_by(|a, b| a.0.cmp(&b.0));
                assert_eq!(floors.len(), 2, "{floors:?}");
                assert!(
                    (floors[0].1 - slab).abs() < 1e-9 && (floors[1].1 - suspended).abs() < 1e-9,
                    "{floors:?}"
                );
            }
        }
    }

    /// Two slab rooms drawn to the inside faces of a 350 mm wall leave a 2.1 m² strip under it
    /// that no floor covers: it joins a room, and the house is the one part a single floor gives.
    #[test]
    fn rooms_drawn_to_the_inside_faces_of_a_wall_are_one_part() {
        let west: [P; 4] = [[0.0, 0.0], [4.5, 0.0], [4.5, 6.0], [0.0, 6.0]];
        let east: [P; 4] = [[4.85, 0.0], [8.0, 0.0], [8.0, 6.0], [4.85, 6.0]];
        let (model, errors, _) = run(&csv(
            SETTINGS,
            &two_storeys_flat_roof(),
            &grounds(&[
                ("West room", "Slab_no_edge_insulation", "", 0, &west),
                ("East room", "Slab_no_edge_insulation", "", 0, &east),
            ]),
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            floors_of(&model),
            vec![("slab no edge insulation".to_string(), 48.0)]
        );
    }

    /// Two rooms drawn with a slab floor each, as the Room tool draws them, are the one part a
    /// single floor gives: the same storeys, walls and floor (so the same B' from the whole
    /// part's area and exposed perimeter).
    #[test]
    fn two_rooms_with_the_same_floor_are_one_part() {
        let (single, errors, _) = run(&csv(
            SETTINGS,
            &two_storeys_flat_roof(),
            &grounds(&[("Floor", "Slab_no_edge_insulation", "", 0, &BOX)]),
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let (rooms, errors, _) = run(&csv(
            SETTINGS,
            &two_storeys_flat_roof(),
            &grounds(&[
                ("Floor", "Slab_no_edge_insulation", "", 0, &WEST_HALF),
                ("Floor 2", "Slab_no_edge_insulation", "", 0, &EAST_HALF),
            ]),
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            rooms["Zone"]["building_parts"], single["Zone"]["building_parts"],
            "{:#}",
            rooms["Zone"]["building_parts"]
        );
    }

    /// The editor's "Select this part" selects each part's elements as the converter gives them.
    #[test]
    fn each_part_lists_its_walls_floor_roof_and_openings() {
        let parts = run_parts(include_str!("../tests/fixtures/hemie_rear_extension.csv"));
        let names = |list: &[&str]| list.iter().map(|n| n.to_string()).collect::<Vec<_>>();
        assert_eq!(
            parts,
            vec![
                (
                    "Main".to_string(),
                    names(&[
                        "Front",
                        "Main E",
                        "Main N",
                        "Main S",
                        "Main W",
                        "Main floor",
                        "Roof N",
                        "Roof S",
                        "Up E",
                        "Up N",
                        "Up S",
                        "Up W"
                    ])
                ),
                (
                    "Ext floor".to_string(),
                    names(&[
                        "Ext E",
                        "Ext N",
                        "Ext W",
                        "Ext floor",
                        "Ext roof",
                        "Ext window"
                    ])
                ),
            ]
        );
    }

    /// An L-shaped house drawn as one outline: the house (`BOX`, 8 x 6 m) and an extension
    /// (`EXT`, 4 x 3 m) north of its west half, with no wall between them.
    const L_PLAN: [P; 6] = [
        [0.0, 0.0],
        [8.0, 0.0],
        [8.0, 6.0],
        [4.0, 6.0],
        [4.0, 9.0],
        [0.0, 9.0],
    ];

    /// Each building part as converted, but its floor and its name (the floor names a part).
    fn without_floors(model: &Value) -> Vec<Value> {
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        parts
            .values()
            .map(|part| {
                let mut part = part.clone();
                part.as_object_mut().unwrap().remove("floor");
                part
            })
            .collect()
    }

    /// The L-shaped house on `storeys` under `roofs`, over one L-shaped floor, converts with no
    /// error into the parts it gives when the extension has its own floor of another type (the
    /// split by floors, which ran before): the same storeys, walls and roofs, so each element
    /// keeps its area and construction. Returns the model.
    fn splits_as_by_floors(storeys: &[i64], roofs: &[String]) -> Value {
        let mut exposed = box_walls(&L_PLAN, storeys);
        exposed.extend(roofs.iter().cloned());
        let one = grounds(&[("Ground", "Slab_no_edge_insulation", "", 0, &L_PLAN)]);
        let (model, errors, _) = run(&csv(SETTINGS, &exposed, &one));
        assert!(errors.is_empty(), "{errors:#?}");
        let two = grounds(&[
            ("Ground", "Slab_no_edge_insulation", "", 0, &BOX),
            ("Ext floor", "Suspended_floor", "", 0, &EXT),
        ]);
        let (by_floors, errors, _) = run(&csv(SETTINGS, &exposed, &two));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(without_floors(&model), without_floors(&by_floors));
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        let areas: Vec<f64> = parts
            .values()
            .flat_map(|p| p["storeys"].as_array().unwrap().clone())
            .map(|s| signed_area(&linear_ring(s["floorplan"].as_str().unwrap()).unwrap()).abs())
            .collect();
        assert_eq!(
            areas,
            [vec![48.0; storeys.len()], vec![12.0; storeys.len()]].concat()
        );
        model
    }

    /// A gable roof over the house (`BOX`) on `level`, slopes facing south and north.
    fn house_gable(level: i64) -> Vec<String> {
        vec![
            plane("Roof S", level, &FRONT_HALF, 40.0, 180.0, true),
            plane("Roof N", level, &REAR_HALF, 40.0, 0.0, true),
        ]
    }

    /// A flat roof beside a pitched one over one outline: two building parts, one roof each.
    #[test]
    fn a_flat_roof_beside_a_pitched_roof_splits_the_part() {
        for storeys in [&[0][..], &[0, 1][..]] {
            let level = storeys.len() as i64;
            let mut roofs = house_gable(level);
            roofs.push(plane("Ext roof", level, &EXT, 0.0, 0.0, false));
            let model = splits_as_by_floors(storeys, &roofs);
            let parts = &model["Zone"]["building_parts"];
            assert_eq!(
                parts["Main"]["roof"]["roof_type"],
                "Unknown Pitched (Unheated)"
            );
            assert_eq!(parts["Main"]["roof"]["pitch_type"], "dual");
            assert_eq!(parts["Extension 1"]["roof"]["roof_type"], "Unknown Flat");
            assert_eq!(
                parts["Extension 1"]["floor"]["floor_type"],
                "slab no edge insulation"
            );
        }
    }

    /// `text` with every plan point turned `degrees` about the origin and rounded to the
    /// centimetre, as a map or the address estimate draws a plan.
    fn turned(text: &str, degrees: f64) -> String {
        turned_to(text, degrees, 2)
    }

    /// `turned`, with each corner to `places` decimals. A slope drawn by its orientation
    /// (`_slope_pitch_axis`) turns its stated orientation too: a direction at bearing b on the plan
    /// turns to b - `degrees`.
    fn turned_to(text: &str, degrees: f64, places: i32) -> String {
        let unit = 10f64.powi(places);
        let (sin, cos) = degrees.to_radians().sin_cos();
        let turn = |coords: &str| -> Option<String> {
            let points: Option<Vec<String>> = coords
                .split('|')
                .map(|point| {
                    let v: Vec<f64> = point
                        .split(',')
                        .map(crate::builder::parse_finite)
                        .collect::<Option<_>>()?;
                    let [x, y, level] = v[..] else { return None };
                    let r = |a: f64| (a * unit).round() / unit;
                    Some(format!(
                        "{},{},{level}",
                        r(x * cos - y * sin),
                        r(x * sin + y * cos)
                    ))
                })
                .collect();
            points.map(|p| p.join("|"))
        };
        let points = text
            .split('"')
            .enumerate()
            .map(|(i, piece)| match turn(piece) {
                Some(t) if i % 2 == 1 => t,
                _ => piece.to_string(),
            })
            .collect::<Vec<_>>()
            .join("\"");
        // orientation360 is the eighth cell of an exposed element's row.
        let bearing = |line: &str| -> Option<String> {
            if !line.contains(r#"""_slope_pitch_axis"":""orientation"""#) {
                return None;
            }
            let mut cells: Vec<&str> = line.splitn(9, ',').collect();
            let was = crate::builder::parse_finite(cells.get(7)?)?;
            let now = format!("{}", (was - degrees).rem_euclid(360.0));
            cells[7] = &now;
            Some(cells.join(","))
        };
        points
            .split('\n')
            .map(|line| bearing(line).unwrap_or_else(|| line.to_string()))
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// The L-shaped house with a flat-roofed extension, on a plan turned to a bearing and rounded
    /// to the centimetre: the same two parts.
    #[test]
    fn a_flat_roof_beside_a_pitched_roof_splits_a_plan_at_a_bearing() {
        let mut exposed = box_walls(&L_PLAN, &[0]);
        exposed.extend(house_gable(1));
        exposed.push(plane("Ext roof", 1, &EXT, 0.0, 0.0, false));
        let one = grounds(&[("Ground", "Slab_no_edge_insulation", "", 0, &L_PLAN)]);
        let text = turned(&csv(SETTINGS, &exposed, &one), 33.0);
        assert_ne!(text, csv(SETTINGS, &exposed, &one));
        let (model, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        let mut roofs: Vec<&str> = model["Zone"]["building_parts"]
            .as_object()
            .unwrap()
            .values()
            .map(|p| p["roof"]["roof_type"].as_str().unwrap())
            .collect();
        roofs.sort();
        assert_eq!(roofs, ["Unknown Flat", "Unknown Pitched (Unheated)"]);
    }

    /// Slopes that face two ways that are not opposite (a lean-to round the corner of an L), each
    /// over its own area: a mono-pitch part per way.
    #[test]
    fn slopes_that_face_two_ways_not_opposite_split_the_part() {
        let roofs = vec![
            plane("Lean-to S", 1, &BOX, 15.0, 180.0, true),
            plane("Lean-to W", 1, &EXT, 15.0, 270.0, true),
        ];
        let model = splits_as_by_floors(&[0], &roofs);
        let parts = &model["Zone"]["building_parts"];
        for name in ["Main", "Extension 1"] {
            assert_eq!(parts[name]["roof"]["pitch_type"], "mono", "{name}");
        }
        assert_ne!(
            parts["Main"]["roof"]["slope_orientation"],
            parts["Extension 1"]["roof"]["slope_orientation"]
        );
    }

    /// A flat's party floor drawn as two that state the same is one floor; as a part takes one
    /// floor.
    #[test]
    fn party_floors_that_state_the_same_are_one_floor() {
        let half = |name: &str, ty: &str, pts: &[P], extra: &str| {
            let at = coords(0, pts);
            format!("{name},Z,{ty},24,180,,,,,\"{at}\",\"{{{extra}}}\"")
        };
        let party = "\"\"_vulcan_ui_party_element\"\":true";
        let run_with = |second: String| {
            let floors = [
                half(
                    "West floor",
                    "BuildingElementAdjacentConditionedSpace",
                    &WEST_HALF,
                    party,
                ),
                second,
                party_plane("Party ceiling", 1, 0.0, ""),
            ];
            let text = csv(
                SETTINGS,
                &box_walls(&BOX, &[0]),
                &format!("{NON_EXPOSED}\n{}", floors.join("\n")),
            );
            run_on(&text, flat_model(2))
        };
        let same = half(
            "East floor",
            "BuildingElementAdjacentConditionedSpace",
            &EAST_HALF,
            party,
        );
        let (model, errors, _) = run_with(same);
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        assert_eq!(parts.len(), 1);
        assert!(parts.values().all(|p| p["floor"]["floor_type"] == "party"));
    }

    /// Two flat roofs side by side: a part each where they state other insulation, else one.
    #[test]
    fn flat_roofs_that_state_other_insulation_split_the_part() {
        let roof = |name: &str, pts: &[P], location: &str| {
            let states = format!("\"{{\"\"insulation_location\"\":\"\"{location}\"\"}}\"");
            plane(name, 1, pts, 0.0, 0.0, false) + states.as_str()
        };
        for (east, parts) in [("unknown", 2), ("at_joists", 1)] {
            let mut exposed = box_walls(&BOX, &[0]);
            exposed.push(roof("West roof", &WEST_HALF, "at_joists"));
            exposed.push(roof("East roof", &EAST_HALF, east));
            let one = grounds(&[("Ground", "Slab_no_edge_insulation", "", 0, &BOX)]);
            let (model, errors, _) = run(&csv(SETTINGS, &exposed, &one));
            assert!(errors.is_empty(), "{errors:#?}");
            let drawn = model["Zone"]["building_parts"].as_object().unwrap();
            assert_eq!(drawn.len(), parts, "{east}");
        }
    }

    /// A party ceiling over half of a storey and a flat roof over the other half: two parts,
    /// with the ceiling drawn on the storey or on the one over it.
    #[test]
    fn a_party_ceiling_beside_a_roof_splits_the_part() {
        for level in [0, 1] {
            let ceiling = format!(
            "Ceiling,Z,BuildingElementAdjacentConditionedSpace,24,0,,,,,\"{}\",\"{{\"\"_vulcan_ui_party_element\"\":true}}\"",
            coords(level, &WEST_HALF)
        );
            let mut exposed = box_walls(&BOX, &[0]);
            exposed.push(plane("Flat", 1, &EAST_HALF, 0.0, 0.0, false));
            let one = grounds(&[("Ground", "Slab_no_edge_insulation", "", 0, &BOX)]);
            let text = csv(
                SETTINGS,
                &exposed,
                &format!("{one}\n\n{NON_EXPOSED}\n{ceiling}"),
            );
            let (model, errors, _) = run(&text);
            assert!(errors.is_empty(), "{errors:#?}");
            let mut roofs: Vec<(String, f64)> = model["Zone"]["building_parts"]
                .as_object()
                .unwrap()
                .values()
                .map(|p| {
                    let ring = linear_ring(p["storeys"][0]["floorplan"].as_str().unwrap()).unwrap();
                    (
                        p["roof"]["roof_type"].as_str().unwrap().to_string(),
                        signed_area(&ring).abs(),
                    )
                })
                .collect();
            roofs.sort_by(|a, b| a.0.cmp(&b.0));
            assert_eq!(
                roofs,
                vec![
                    ("Party".to_string(), 24.0),
                    ("Unknown Flat".to_string(), 24.0)
                ]
            );
        }
    }

    /// A flat roof inside a hipped one (a crown roof) has no outside wall under it, so it cannot
    /// be a part of its own: the error says so and how to fix it, also when a slope is drawn
    /// `into` m over the crown (planes overlap in plan where they meet).
    #[test]
    fn a_flat_roof_with_no_outside_wall_under_it_fails_naming_the_fix() {
        for into in [0.0, 0.2] {
            crown_roof_fails_naming_the_fix(into);
        }
    }

    fn crown_roof_fails_naming_the_fix(into: f64) {
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend([
            plane(
                "S",
                1,
                &[[0.0, 0.0], [8.0, 0.0], [6.0, 2.0 + into], [2.0, 2.0 + into]],
                40.0,
                180.0,
                true,
            ),
            plane(
                "E",
                1,
                &[[8.0, 0.0], [8.0, 6.0], [6.0, 4.0], [6.0, 2.0]],
                40.0,
                90.0,
                true,
            ),
            plane(
                "N",
                1,
                &[[8.0, 6.0], [0.0, 6.0], [2.0, 4.0], [6.0, 4.0]],
                40.0,
                0.0,
                true,
            ),
            plane(
                "W",
                1,
                &[[0.0, 6.0], [0.0, 0.0], [2.0, 2.0], [2.0, 4.0]],
                40.0,
                270.0,
                true,
            ),
            plane(
                "Crown",
                1,
                &[[2.0, 2.0], [6.0, 2.0], [6.0, 4.0], [2.0, 4.0]],
                0.0,
                0.0,
                false,
            ),
        ]);
        let one = grounds(&[("Ground", "Slab_no_edge_insulation", "", 0, &BOX)]);
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &one));
        assert!(
            errors.iter().any(|e| e.message == "Building part 'Main' has flat roof 'Crown' and pitched roof 'S'. HEM:EPC gives each building part one roof. 'Crown' has no outside wall under it, so Vulcan cannot make it the roof of a building part of its own. Delete 'Crown'. Vulcan then gives the whole part the roof 'S', 'E', 'N', 'W'."),
            "{errors:#?}"
        );
    }

    /// A two-storey house with a one-storey rear extension the full width, and a flat strip in
    /// the house roof over the wall between them: the strip has a wall under it on the upper
    /// storey only, so it cannot be a part of its own, and the roof rule names the fix.
    #[test]
    fn a_roof_with_no_wall_under_it_on_a_storey_fails_naming_the_fix() {
        const REAR: [P; 4] = [[0.0, 6.0], [8.0, 6.0], [8.0, 9.0], [0.0, 9.0]];
        let mut exposed = vec![
            wall("W00", 0, [0.0, 0.0], [8.0, 0.0], 2.8),
            wall("W01", 0, [8.0, 0.0], [8.0, 9.0], 2.8),
            wall("W02", 0, [8.0, 9.0], [0.0, 9.0], 2.8),
            wall("W03", 0, [0.0, 9.0], [0.0, 0.0], 2.8),
        ];
        exposed.extend(box_walls(&BOX, &[1]));
        exposed.extend([
            plane("Rear roof", 1, &REAR, 0.0, 0.0, false),
            plane("Roof S", 2, &FRONT_HALF, 40.0, 180.0, true),
            plane(
                "Roof N",
                2,
                &[
                    [0.0, 3.0],
                    [8.0, 3.0],
                    [8.0, 6.0],
                    [6.0, 6.0],
                    [6.0, 5.0],
                    [2.0, 5.0],
                    [2.0, 6.0],
                    [0.0, 6.0],
                ],
                40.0,
                0.0,
                true,
            ),
            plane(
                "Strip",
                2,
                &[[2.0, 5.0], [6.0, 5.0], [6.0, 6.0], [2.0, 6.0]],
                0.0,
                0.0,
                false,
            ),
        ]);
        let one = grounds(&[(
            "Ground",
            "Slab_no_edge_insulation",
            "",
            0,
            &[[0.0, 0.0], [8.0, 0.0], [8.0, 9.0], [0.0, 9.0]],
        )]);
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &one));
        assert!(
            !errors.iter().any(|e| e.code.contains("STOREYS")),
            "{errors:#?}"
        );
        assert!(
            errors
                .iter()
                .any(|e| e.message.contains("flat roof 'Strip'")
                    && e.message.contains("outside wall under the roof")),
            "{errors:#?}"
        );
    }

    /// A flat roof drawn over a pitched one covers the same area: the error names the two that
    /// overlap.
    #[test]
    fn a_flat_roof_over_a_pitched_roof_fails_naming_both() {
        let mut exposed = box_walls(&BOX, &[0]);
        exposed.extend(house_gable(1));
        exposed.push(plane("Flat", 1, &BOX, 0.0, 0.0, false));
        let one = grounds(&[("Ground", "Slab_no_edge_insulation", "", 0, &BOX)]);
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &one));
        assert!(
            errors.iter().any(|e| e.message == "Building part 'Main' has flat roof 'Flat' and pitched roof 'Roof S'. HEM:EPC gives each building part one roof. 'Flat' and 'Roof S' overlap, so Vulcan cannot make them the roofs of two building parts. Move the two roofs apart, or delete one roof."),
            "{errors:#?}"
        );
    }

    /// The full-input fixture the epc lane runs through the Orchestrator: a two-storey semi with
    /// a pitched slope over the front half and a flat roof over the rear half, on one outline.
    #[test]
    fn the_full_input_house_with_a_flat_rear_roof_is_two_parts() {
        let (model, errors, _) = run(include_str!(
            "../tests/fixtures/epc_full_input/existing/front_slope_rear_flat_roof.csv"
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let mut roofs: Vec<(String, String)> = model["Zone"]["building_parts"]
            .as_object()
            .unwrap()
            .values()
            .map(|p| {
                let roof = &p["roof"];
                (
                    roof["roof_type"].as_str().unwrap().to_string(),
                    roof["pitch_type"].as_str().unwrap_or("").to_string(),
                )
            })
            .collect();
        roofs.sort();
        assert_eq!(
            roofs,
            vec![
                ("Unknown Flat".to_string(), String::new()),
                ("Unknown Pitched (Unheated)".to_string(), "mono".to_string())
            ]
        );
    }

    /// A later stop leaves the parts found, so the editor still offers them.
    #[test]
    fn the_parts_survive_a_later_error() {
        let text = include_str!("../tests/fixtures/hemie_rear_extension.csv").replacen(
            "Metadata,,\n",
            "Metadata,,\nGlobalOrientationOffset,north\n",
            1,
        );
        let (_, errors, _) = run(&text);
        assert!(
            errors
                .iter()
                .any(|e| e.path == "/Metadata/GlobalOrientationOffset"),
            "{errors:#?}"
        );
        let parts = run_parts(&text);
        assert_eq!(parts.len(), 2);
        assert!(parts[1].1.contains(&"Ext window".to_string()), "{parts:#?}");
    }

    /// A 4 m wide house with a vaulted ceiling, its gable end over a lean-to room in the roof as wide
    /// as the house and against the full height of the wall below, with a window in the gable.
    const GABLE_END: &str =
        include_str!("../tests/fixtures/rooms_per_part/lean_to_against_a_gable.csv");

    /// The outside walls' area (m²) that HEMIE sizes on each storey of the house: each wall's edge
    /// by the storey's ceiling height.
    fn house_walls(model: &Value) -> Vec<f64> {
        let main = &model["Zone"]["building_parts"]["Main"];
        let storeys = main["storeys"].as_array().unwrap();
        let mut areas = vec![0.0; storeys.len()];
        for wall in main["walls"].as_array().unwrap() {
            let storey = wall["storey_index"].as_u64().unwrap() as usize;
            let ring = linear_ring(storeys[storey]["floorplan"].as_str().unwrap()).unwrap();
            let edge = wall["floorplan_index"].as_u64().unwrap() as usize;
            areas[storey] += envelope::edge_length(&ring, edge)
                * storeys[storey]["ceiling_height"].as_f64().unwrap();
        }
        areas
    }

    /// The room covers 4 x 2.4 = 9.6 m² of the house's upper storey wall, which loses no heat. By
    /// hand the house's 28 m of upper storey at 2.8 m is 78.4 m², less 9.6 m²: 68.8 m². HEMIE takes
    /// no part of a wall's height, so the wall's edge is 9.6 / 2.8 = 3.43 m shorter, and that length
    /// has no wall. Nothing else of the house changes.
    #[test]
    fn the_house_wall_behind_a_lean_to_room_loses_the_covered_area() {
        let (model, errors, _) = run(EXTENSION_ROOM);
        assert!(errors.is_empty(), "{errors:#?}");
        let areas = house_walls(&model);
        assert!((areas[1] - 68.8).abs() < 0.01, "{areas:?}");
        let main = &model["Zone"]["building_parts"]["Main"];
        assert_eq!(main["walls"].as_array().unwrap().len(), 8, "{main:#}");
        let without = without_line(
            &with_lines(EXTENSION_ROOM, "Roof 2,", |line| {
                line.replace("3.4,FALSE", "3.4,TRUE")
            }),
            "Roof 2 Ext",
        );
        let (loft, errors, _) = run(&without);
        assert!(errors.is_empty(), "{errors:#?}");
        let as_drawn = house_walls(&loft);
        assert!((as_drawn[1] - 78.4).abs() < 1e-6, "{as_drawn:?}");
        assert!((areas[0] - as_drawn[0]).abs() < 1e-6, "{areas:?}");
    }

    /// HEMIE rounds each point to 1 µm and refuses parts that then overlap, so the point added to the
    /// house's outline is inside the outline drawn after that rounding, on a plan at any angle.
    #[test]
    fn the_shorter_edge_stays_inside_the_houses_outline() {
        let round = |[x, y]: P| [(x * 1e6).round() / 1e6, (y * 1e6).round() / 1e6];
        // `turned` leaves a slope's stated orientation, so the plan turns less than 45°.
        for degrees in -40..=40 {
            let csv = turned(EXTENSION_ROOM, f64::from(degrees));
            let (model, errors, _) = run(&csv);
            assert!(errors.is_empty(), "{degrees}: {errors:#?}");
            let storeys = &model["Zone"]["building_parts"]["Main"]["storeys"];
            let ring = |s: usize| linear_ring(storeys[s]["floorplan"].as_str().unwrap()).unwrap();
            let (drawn, sent) = (ring(0), ring(1));
            assert_eq!(sent.len(), 5, "{degrees}: {sent:?}");
            // The other corners are the outline's own. HEMIE compares only different parts.
            let added: Vec<P> = sent.into_iter().filter(|p| !drawn.contains(p)).collect();
            assert_eq!(added.len(), 1, "{degrees}: {added:?}");
            for p in &added {
                let p = round(*p);
                let out = edges(&drawn)
                    .map(|(a, b)| cross(unit(sub(b, a)), sub(p, a)))
                    .fold(f64::MAX, f64::min);
                assert!(out > -1e-9, "{degrees}: {p:?} is {out} m outside");
            }
        }
    }

    /// A lower extension drawn along the stepped wall of the house, on a plan at any angle and with its
    /// corners to 2, 3 or 12 decimals: no outline crosses itself or another part's, and the walls are
    /// the same. An extension's outline ran out along the house's wall and back.
    #[test]
    fn a_stepped_extension_keeps_its_parts_and_walls_at_every_bearing() {
        let fixtures = [
            include_str!("../tests/fixtures/rooms_per_part/lean_to_recess_in_the_house.csv"),
            include_str!("../tests/fixtures/rooms_per_part/lean_to_three_depths.csv"),
            include_str!("../tests/fixtures/rooms_per_part/lean_to_length_past_the_step.csv"),
            include_str!("../tests/fixtures/rooms_per_part/lean_to_length_short_of_the_step.csv"),
            include_str!("../tests/fixtures/rooms_per_part/lean_to_two_steps_at_229_degrees.csv"),
        ];
        let walls = |csv: &str, what: &str| {
            let (model, errors, _) = run(csv);
            assert!(errors.is_empty(), "{what}: {errors:#?}");
            let parts = model["Zone"]["building_parts"].as_object().unwrap();
            let mut area = 0.0;
            for part in parts.values() {
                let storeys = part["storeys"].as_array().unwrap();
                let rings: Vec<Vec<P>> = (storeys.iter())
                    .map(|s| linear_ring(s["floorplan"].as_str().unwrap()).unwrap())
                    .collect();
                for ring in &rings {
                    let size = signed_area(ring).abs();
                    let filled = plan_area(std::slice::from_ref(ring), |on| on[0]);
                    assert!((size - filled).abs() < 1e-9, "{what}: {ring:?}");
                    // HEMIE reads a coordinate under 0.1 mm to more places than a micrometre.
                    assert!(ring.iter().all(|p| fine(*p) == *p), "{what}: {ring:?}");
                }
                for wall in part["walls"].as_array().unwrap() {
                    let at = wall["storey_index"].as_u64().unwrap() as usize;
                    let edge = wall["floorplan_index"].as_u64().unwrap() as usize;
                    area += envelope::edge_length(&rings[at], edge)
                        * storeys[at]["ceiling_height"].as_f64().unwrap();
                }
            }
            area
        };
        for (i, csv) in fixtures.iter().enumerate() {
            let drawn = walls(csv, "as drawn");
            for degrees in (-40..=40).step_by(5) {
                for places in [2, 3, 12] {
                    let what = format!("{i} at {degrees}° to {places} places");
                    let area = walls(&turned_to(csv, f64::from(degrees), places), &what);
                    assert!((area - drawn).abs() < 2.0, "{what}: {area} {drawn}");
                }
            }
        }
    }

    /// A pitched roof and a flat roof on one floor, with the corners of the plan to a centimetre: an
    /// edge of a roof a few millimetres off a corner of the plan goes through the corner, and the roofs
    /// split the part the same way at every bearing.
    #[test]
    fn roofs_outside_a_room_split_a_part_the_same_way_at_every_bearing() {
        let plan = [
            [0.0, 0.0],
            [9.0, 0.0],
            [9.0, 5.0],
            [6.3, 5.0],
            [6.3, 8.1],
            [2.2, 8.1],
            [2.2, 5.0],
            [0.0, 5.0],
        ];
        let roof = |name: &str, a: P, b: P, pitch: f64, way: f64| {
            let ring = [a, [b[0], a[1]], b, [a[0], b[1]]];
            plane(name, 1, &ring, pitch, way, pitch > 0.0)
        };
        let mut exposed = box_walls(&plan, &[0]);
        exposed.extend([
            roof("Roof S", [0.0, 0.0], [9.0, 2.5], 30.0, 180.0),
            roof("Roof N", [0.0, 2.5], [9.0, 5.0], 30.0, 0.0),
            roof("Flat", [2.2, 5.0], [6.3, 8.1], 0.0, 0.0),
        ]);
        let text = csv(SETTINGS, &exposed, &ground(&plan));
        for degrees in -40..=40 {
            let (model, errors, _) = run(&turned(&text, f64::from(degrees)));
            assert!(errors.is_empty(), "{degrees}: {errors:#?}");
            let parts = model["Zone"]["building_parts"].as_object().unwrap();
            assert_eq!(parts.len(), 2, "{degrees}: {model:#}");
            let corners: usize = (parts.values())
                .map(|p| {
                    linear_ring(p["storeys"][0]["floorplan"].as_str().unwrap())
                        .unwrap()
                        .len()
                })
                .sum();
            assert_eq!(corners, 10, "{degrees}: {model:#}");
        }
    }

    /// The same numbers as FHS (`shared_walls`): at a 0.5 m step in the house's wall the room
    /// covers 4.8 + 4.9 + 1.275 = 10.975 of the upper storey's 28 x 2.8 = 78.4 m².
    #[test]
    fn a_stepped_house_wall_loses_the_covered_area_of_each_piece() {
        let (model, errors, _) = run(STEP_OF_500_MM);
        assert!(errors.is_empty(), "{errors:#?}");
        let areas = house_walls(&model);
        assert!((areas[1] - 67.425).abs() < 0.02, "{areas:?}");
    }

    /// A window in the covered wall stays in it, and is named where it is behind the room: the wall
    /// keeps the window's area, and 0.01 m² where the room and the window leave nothing. By hand,
    /// of the house's 78.4 m² (the house with a gable end: 4 m wide, 20 x 2.8 = 56 m²):
    /// - above the room, and behind it: 78.4 - 9.6 = 68.8 m², and 1 m² more;
    /// - `Up N` drawn as two pieces at a bay, the window in the second: the same 69.8 m²;
    /// - the house drawn as two parts, the room 0.6 m higher and against all of the west part's
    ///   wall, the window in the east part's: the west part's 14 x 2.8 = 39.2 m², less
    ///   all but 0.01 m² of 11.2 m²;
    /// - a 2 m² window of the vaulted gable above, which HEMIE takes in the storey wall below: 56 m²
    ///   less the 11.2 m² wall, plus the window and 0.01 m², with the room against all of that wall
    ///   and against 9.6 m² of it.
    #[test]
    fn a_window_in_the_wall_behind_a_lean_to_room_is_never_dropped() {
        let window = |host: &str, sill: f64, height: f64, x: f64| {
            with_lines(EXTENSION_ROOM, "Ext window,", |line| {
                format!("{line}\nHigh,Z,BuildingElementTransparent,{height},90,1,{height},0,{sill},{host},0.25,1,{},0.5,\"{x},6,1|{},6,1\",\"{{\"\"window_sections\"\":[{{\"\"window_type\"\":\"\"full opening\"\"}}],\"\"u_value\"\":1.2,\"\"g_value\"\":0.75,\"\"security_risk\"\":false}}\"", sill + height / 2.0, x - 1.0)
            })
        };
        let split = with_lines(&window("Up N (2)", 3.8, 1.0, 2.0), "Up N,", |line| {
            let piece = |name: &str, area: &str, tag: &str| {
                line.replace("Up N,", name)
                    .replace("22.4,90,8", area)
                    .replace("\"{", &format!("\"{{\"\"hemie_host_split\"\":{{\"\"bundle_id\"\":\"\"bay-1\"\",\"\"piece\"\":{tag}}},"))
            };
            format!(
                "{}\n{}",
                piece("Up N,", "9.8,90,3.5", "\"\"left\"\",\"\"host\"\":true")
                    .replace("|0.000,6.000", "|4.500,6.000"),
                piece("Up N (2),", "11.6,90,4.5", "\"\"right\"\"")
                    .replace("\"8.000,6.000", "\"4.500,6.000"),
            )
        });
        let higher = |csv: &str| csv.replace("4,3.5,0,3.4,FALSE", "4,3.5,0,4,FALSE");
        let two = with_lines(
            &higher(&window("Up N", 3.8, 1.0, 6.0)),
            "Main floor,",
            |line| {
                let half = |name: &str| {
                    line.replace("Main floor", name)
                        .replace("Ground,48", "Ground,24")
                };
                let east = half("East floor")
                    .replace("Slab_no_edge_insulation", "Suspended_floor")
                    .replace("0.000,0.000,0.000|8", "4.000,0.000,0.000|8")
                    .replace("0.000,6.000,0.000", "4.000,6.000,0.000");
                format!("{}\n{east}", half("Main floor").replace("8.000,", "4.000,"))
            },
        );
        let lower = GABLE_END.replace("4,3.5,0,4,FALSE", "4,3.5,0,3.4,FALSE");
        for (what, csv, area, named) in [
            ("above", window("Up N", 5.25, 0.3, 2.0), 68.8, false),
            ("behind", window("Up N", 3.8, 1.0, 2.0), 69.8, true),
            ("split wall", split, 69.8, true),
            ("two parts", two, 28.01, false),
            ("gable window", GABLE_END.to_string(), 46.81, false),
            ("gable window, lower room", lower, 46.81, false),
        ] {
            let (model, errors, notices) = run(&csv);
            assert!(errors.is_empty(), "{what}: {errors:#?}");
            let areas = house_walls(&model);
            assert!((areas[1] - area).abs() < 0.006, "{what}: {areas:?}");
            let windows: usize = model["Zone"]["building_parts"]
                .as_object()
                .unwrap()
                .values()
                .flat_map(|part| part["walls"].as_array().unwrap())
                .filter(|w| w["storey_index"] == 1)
                .filter_map(|w| Some(w.get("windows")?.as_array()?.len()))
                .sum();
            assert_eq!(windows, 1, "{what}: {model:#}");
            let behind = notices.iter().any(|n| {
                n.message.starts_with("'High' in wall") && n.message.contains("is behind")
            });
            assert_eq!(behind, named, "{what}: {notices:#?}");
        }
    }

    /// The editor's house (11 m by 6 m) with a lean-to 6 m by 2 m on its south side, under one
    /// fitted roof: the house's slope stands above the lean-to's, so the editor draws
    /// 'Roof 1 Ext 5 wall' between them. HEM:EPC has no wall there, under a vaulted ceiling (a
    /// loft roof over the storey) or in a room in the roof (walls at its ends and sides only): the
    /// wall is left out with its area, at the roof's Use choice. A window in it is refused, and
    /// each fix the message names clears it: a storey wall, or in a room also a roof slope (a
    /// vaulted ceiling's loft roof takes no roof window).
    #[test]
    fn a_wall_above_a_lower_slope_is_left_out_with_its_area() {
        const VAULTED: &str =
            include_str!("../tests/fixtures/rooms_per_part/lower_slope_beside_vaulted.csv");
        const ROOM: &str =
            include_str!("../tests/fixtures/rooms_per_part/lower_slope_beside_room.csv");
        // A window 1 m wide in `host`, on the line a|b at `z` 1 (the roof's floor), `base` up.
        let with_window = |csv: &str, host: &str, pitch: f64, line: &str, base: f64| {
            let row = format!("\nWin,Z,BuildingElementTransparent,1,{pitch},1,1,180,{base},FALSE,FALSE,{host},\"{line}\",\"{{\"\"window_sections\"\":[{{\"\"window_type\"\":\"\"full opening\"\"}}],\"\"u_value\"\":1.2,\"\"g_value\"\":0.75,\"\"security_risk\"\":false}}\"\n\nGround Elements");
            csv.replacen("\n\nGround Elements", &row, 1)
        };
        let in_step = "3.000,0.000,1.000|4.000,0.000,1.000";
        let in_storey_wall = "8.000,0.000,0.000|9.000,0.000,0.000";
        let cases = [
            (
                VAULTED,
                "'Roof 1 Ext 5 wall' is the outside wall above a lower slope of the roof (13.9 m²). HEM:EPC takes the vaulted ceiling as a loft roof over the storey, so its heat loss is not counted.",
                "Move the window to a storey wall.",
            ),
            (
                ROOM,
                "'Roof 1 Ext 5 wall' is the outside wall above a lower slope of the roof (5.7 m²). HEM:EPC takes a room in the roof with walls at its ends and sides only, so its heat loss is not counted.",
                "Move the window to a storey wall or a roof slope.",
            ),
        ];
        for (csv, message, fix) in cases {
            let (_, errors, notices) = run(csv);
            assert!(errors.is_empty(), "{errors:#?}");
            let at: Vec<&str> = (notices.iter())
                .filter(|n| n.message == message)
                .map(|n| n.path.as_str())
                .collect();
            assert_eq!(
                at,
                ["/Zone/Z/BuildingElement/Roof 1 Ext 7 slope/use"],
                "{notices:#?}"
            );
            let (_, errors, _) = run(&with_window(csv, "Roof 1 Ext 5 wall", 90.0, in_step, 4.6));
            let messages: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
            assert_eq!(messages, [format!("Window 'Win' is in 'Roof 1 Ext 5 wall', the outside wall above a lower slope of the roof, which HEM:EPC leaves out. {fix}")]);
            // The fix: the window moved to the storey wall Ext 5, in line with the wall above.
            let (_, errors, _) = run(&with_window(csv, "Ext 5", 90.0, in_storey_wall, 1.0));
            assert!(errors.is_empty(), "{errors:#?}");
        }
        // In the room, also the other fix: the window moved to the lean-to's roof slope.
        let (_, errors, _) = run(&with_window(
            ROOM,
            "Roof 1 Ext 3 slope",
            25.41,
            "3.000,-1.000,1.000|4.000,-1.000,1.000",
            3.6,
        ));
        assert!(errors.is_empty(), "{errors:#?}");
    }

    /// The editor's T-shaped conservatory under its lean-to at 20°: the stem's slope stands above
    /// the head's rear slopes, so the editor draws a wall on each side of the stem. HEM:EPC takes a
    /// conservatory's walls on its outline only: each wall is left out with its area. A window in
    /// one is refused, and deleting it (the fixture as drawn) clears it.
    #[test]
    fn a_conservatory_wall_above_a_lower_slope_is_left_out_with_its_area() {
        // The base model leaves its window fabric to each window; the glazing takes the default.
        let t = include_str!("../tests/fixtures/conservatory_roofs/t_shape_lean_to_step_walls.csv").replacen(
            "IsExistingBuilding,TRUE",
            "HEMIE_construction_window,\"{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"double\"\",\"\"glazing_gap\"\":16}\"\nIsExistingBuilding,TRUE",
            1,
        );
        let (_, errors, notices) = run(&t);
        assert!(errors.is_empty(), "{errors:#?}");
        let said: Vec<&str> = (notices.iter())
            .filter(|n| n.message.contains("above a lower slope"))
            .map(|n| n.message.as_str())
            .collect();
        assert_eq!(
            said,
            ["left", "right"].map(|side| format!("'Conservatory 1 roof Conservatory 1 {side} side wall' is the outside wall above a lower slope of the roof (0.2 m²). HEM:EPC takes the walls of a conservatory on its outline only, so its heat loss is not counted.")),
            "{notices:#?}"
        );
        // At each wall: a conservatory's roof shows no Use.
        let at: Vec<&str> = (notices.iter())
            .filter(|n| n.message.contains("above a lower slope"))
            .map(|n| n.path.as_str())
            .collect();
        assert_eq!(
            at,
            ["left", "right"].map(|side| format!(
                "/Zone/Zone 1/BuildingElement/Conservatory 1 roof Conservatory 1 {side} side wall"
            )),
        );
        let window = "Win,Zone 1,BuildingElementTransparent,0.06,90,0.3,0.2,270,2.35,Conservatory 1 roof Conservatory 1 left side wall,0.1,0.2,2.45,0.06,\"2.400,-6.300,1.000|2.400,-6.600,1.000\",\"{\"\"window_sections\"\":[{\"\"window_type\"\":\"\"full opening\"\"}],\"\"u_value\"\":1.2,\"\"g_value\"\":0.75,\"\"security_risk\"\":false}\"\n\nLighting";
        let (_, errors, _) = run(&t.replacen("\n\nLighting", &format!("\n{window}"), 1));
        let messages: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
        assert_eq!(messages, ["Window 'Win' is in 'Conservatory 1 roof Conservatory 1 left side wall', the outside wall above a lower slope of the roof, which HEM:EPC leaves out. Delete the window."]);
    }
}

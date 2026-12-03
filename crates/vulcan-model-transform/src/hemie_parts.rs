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

/// The floors a plan point is inside, as (lowest, highest), or every floor missing between
/// them. Ours: a building part is one column of storeys, so a floor missing between two others
/// fails. HEMIE itself also allows parts stacked on one another, 0.25 m apart.
pub(super) fn column(p: P, rings: &[Vec<P>]) -> Option<Result<(usize, usize), Vec<usize>>> {
    let levels: Vec<usize> = (0..rings.len()).filter(|&k| inside(p, &rings[k])).collect();
    let (&bottom, &top) = (levels.first()?, levels.last()?);
    let gaps: Vec<usize> = (bottom..=top).filter(|k| !levels.contains(k)).collect();
    Some(if gaps.is_empty() {
        Ok((bottom, top))
    } else {
        Err(gaps)
    })
}

/// Ours: a storey's ceiling height to the micrometre, so that equal drawn heights give equal
/// base heights.
pub(super) fn round_ceiling(height: f64) -> f64 {
    (height * 1e6).round() / 1e6
}

/// A storey's (or bay's) ceiling height from its drawn wall height. FHS Building Fabric 3.1.1.5,
/// SAP 10.3 section 1 and RdSAP 10 section 3.6: the floor zone lies only between storeys, so it
/// is under a ceiling only where a floor is drawn over the walls; a roof is not a floor, and a
/// roof sits on walls of the ceiling height (`epc-floor-zone`).
pub(super) fn ceiling_under(drawn: f64, floor_over: bool) -> f64 {
    round_ceiling(drawn - if floor_over { STOREY_GAP } else { 0.0 })
}

/// Each part's base height above the ground. A part on the lowest floor has the dwelling's base.
/// A part starting higher sits on the storeys of the nearest part that has storeys under its
/// lowest floor, one with a floor over that storey first (ours: the part it adjoins, or for a
/// floor drawn beside, the nearest). The sum
/// runs as HEMIE sums storey heights, so the raised part's base equals the base HEMIE gives that
/// part's storey, and HEMIE counts them as one storey. It is the drawn floor level. `Err` names the part with none below.
pub(super) fn base_heights(parts: &[Part], dwelling: f64) -> Result<Vec<f64>, usize> {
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
        let below = (0..parts.len())
            .filter(|&j| parts[j].bottom < part.bottom && parts[j].top + 1 >= part.bottom)
            .min_by(|&a, &b| {
                open_below(a).cmp(&open_below(b)).then(
                    boundary_dist(at, &parts[a].poly).total_cmp(&boundary_dist(at, &parts[b].poly)),
                )
            })
            .ok_or(i)?;
        let lower = &parts[below];
        // The drawn heights of the storeys below: the drawn floor level.
        let storeys = round_ceiling(lower.heights[..part.bottom - lower.bottom].iter().sum());
        bases[i] = Some(bases[below].expect("lower parts first") + storeys);
    }
    Ok(bases.into_iter().map(|b| b.expect("every part")).collect())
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
    let starts_below = |w: &&El| w.num("base_height").is_some_and(|b| b < 0.0);
    let level = if !on(-1).is_empty() {
        -1
    } else if on(0).iter().any(starts_below) {
        0
    } else {
        return Ok(None);
    };
    let floor = on(level);
    let names = |list: &[&El]| quoted(&list.iter().map(|w| w.name).collect::<Vec<_>>());
    let basement = els.iter().find(|e| {
        horizontal(e, "BuildingElementGround")
            && e.level == level
            && matches!(
                e.text("floor_type"),
                Some("Heated_basement" | "Unheated_basement")
            )
    });
    let Some(basement) = basement else {
        ctx.errors.push(error("FLOOR", floor[0].path(), format!("Walls {} on {f} are below the ground, but {f} has no basement floor. Give the floor on {f} a basement floor type, or {move_up}.", names(&floor), f = floor_label(level), move_up = if level < 0 { format!("draw the walls on {}", floor_label(level + 1)) } else { "give the walls a base at or above the ground".to_string() })));
        return Err(());
    };
    let at_ground: Vec<&El> = floor.iter().copied().filter(|w| !starts_below(w)).collect();
    if level == 0 && !at_ground.is_empty() {
        let below: Vec<&El> = floor.iter().copied().filter(starts_below).collect();
        ctx.errors.push(error("FLOOR", at_ground[0].path(), format!("{} is basement '{}' (walls {} start below the ground), but walls {} start at or above it. Give every wall of the basement its base below the ground.", floor_label(level), basement.name, names(&below), names(&at_ground))));
        return Err(());
    }
    if walls.iter().all(|(w, _)| w.level <= level) {
        ctx.errors.push(error("FLOOR", basement.path(), format!("{} is basement '{}' and the model has no storey above it. The existing-building EPC enters a basement as the floor of the lowest storey above the ground; draw that storey.", floor_label(level), basement.name)));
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
        ctx.errors.push(error("FLOOR", openings[0].path(), format!("Windows or doors {} are in walls of basement '{}'. The existing-building EPC has no basement walls, so it cannot take openings in them; remove them, or draw the basement as a storey.", names(&openings), basement.name)));
        return Err(());
    }
    let depth = floor
        .iter()
        .filter_map(|w| w.num("base_height"))
        .filter(|b| *b < 0.0)
        .reduce(f64::min)
        .map(|b| -b);
    ctx.notices.push(notice(&basement.path(), format!("{} is basement '{}'. The existing-building EPC enters it as the floor of {}, its lowest storey, and takes the basement walls' U-value and thickness from that storey's external walls, so the constructions of walls {} are not used.", floor_label(level), basement.name, floor_label(level + 1), names(&floor))));
    Ok(Some(Basement { level, depth }))
}

/// The zone's rest-of-dwelling area as the existing-building EPC takes it. Its floor area and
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
        ctx.errors.push(error("FLOOR", "/Zone".into(), format!("{label} ({area} m²) leaves no rest-of-dwelling area: the existing-building EPC counts the storeys' floor area only, {storeys} m², and the zone's living area is {living} m². Correct the zone's living and rest-of-dwelling areas.")));
        return stated.clone();
    }
    let left = (left * 1e6).round() / 1e6;
    if (left - rest).abs() > 1e-6 {
        ctx.notices.push(notice(&first.path(), format!("{label} ({area} m²) is not a storey of the existing-building EPC, which leaves its floor area and volume out of the dwelling. The zone's rest-of-dwelling area goes from {rest} to {left} m², so the living and rest-of-dwelling areas sum to the storeys' floor area.")));
    }
    json!(left)
}

/// A construction from the model setting alone, for a floor no element describes.
fn setting_construction(ctx: &mut Ctx, construction_type: &str) -> String {
    let mut c = ctx.settings.construction(construction_type);
    c.insert("construction_type".into(), json!(construction_type));
    ctx.require(construction_type, &mut c);
    ctx.constructions.add(c)
}

/// DESNZ-defined: a party floor or ceiling takes only its construction weight; with none
/// stated, HEMIE takes light (timber), reported.
fn party_construction(ctx: &mut Ctx, construction_type: &str, elements: &[&El]) -> String {
    let mut c = ctx.settings.construction(construction_type);
    c.insert("construction_type".into(), json!(construction_type));
    if let Some(weight) = ctx
        .agreed(elements, "construction_weight")
        .and_then(Value::as_str)
    {
        c.insert("construction_weight".into(), json!(weight));
    }
    if !c.contains_key("construction_weight") {
        let e = elements[0];
        ctx.notices.push(notice(&e.path(), format!("'{}' states no construction weight, so the existing-building EPC takes a light (timber) party floor or ceiling.", e.name)));
    }
    ctx.constructions.add(c)
}

/// The roof of a part under a party ceiling (derived from the model). A part takes one roof, so
/// a party ceiling with roof planes fails naming both.
pub(super) fn party_ceiling_roof(ctx: &mut Ctx, ceilings: &[&El], planes: &[&El]) -> Option<Value> {
    let first = ceilings.first()?;
    if let Some(plane) = planes.first() {
        ctx.errors.push(error("ROOF", first.path(), format!("Party ceiling '{}' and roof '{}' cover one building part. The existing-building EPC gives each building part one roof; draw them over separate parts or remove one.", first.name, plane.name)));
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
    pub basement: Option<&'p Basement>,
}

/// Ours: a drawn floor is under a part when it covers more of it than this (m²), or half of a
/// smaller part, so that a floor drawn a little past the wall line is not under the next part.
pub(super) const FLOOR_OVERLAP: f64 = 0.5;
/// Ours: a floor's corner this close to a corner of the part's outline is on it (m): floors are
/// often drawn to the inside face of the walls.
const FLOOR_SNAP: f64 = 0.3;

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

/// Ours: the room in the roof's footprint, the convex hull of its walls and of the planes of its
/// roof (the elements that share a wall's `hemie_bundle` id: void, slope and ceiling), so a
/// set-in room is over the floor under its eaves void. A floor that shares at most
/// `FLOOR_OVERLAP` with it is beside the room (`split_by_floors`); the editor's
/// `storeyUnderRoom` is the same rule.
pub(super) fn room_footprint(els: &[El], room_walls: &[&El]) -> Vec<P> {
    let id = |e: &El| -> Option<Value> {
        let tag = e.get("hemie_bundle")?;
        (tag.get("kind") == Some(&json!("roof"))).then(|| tag.get("bundle_id").cloned())?
    };
    let ids: Vec<Value> = room_walls.iter().filter_map(|w| id(w)).collect();
    let points: Vec<P> = room_walls
        .iter()
        .copied()
        .chain(
            els.iter()
                .filter(|e| id(e).is_some_and(|i| ids.contains(&i))),
        )
        .flat_map(|e| e.pts.clone())
        .collect();
    convex_hull(&points)
}

/// A floor's outline with its corners near the part's outline moved onto it.
fn snapped(floor: &[P], ring: &[P]) -> Vec<P> {
    snap(floor, ring, TOL)
}

/// `floor` with each corner off `ring` moved onto its nearest corner of `ring` within
/// `FLOOR_SNAP`, else onto its nearest edge of `ring` within `edge`. A corner already on `ring`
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
            if boundary_dist(*v, ring) <= TOL {
                return *v;
            }
            nearest(
                ring.iter()
                    .map(|r| (dist(*r, *v), *r))
                    .filter(|(d, _)| *d <= FLOOR_SNAP)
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
                    && k.as_str() != crate::fabric_preset::PRESET_ID_KEY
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

/// The plan area two outlines share.
pub(super) fn overlap(a: &[P], b: &[P]) -> f64 {
    match faces(&[a.to_vec(), b.to_vec()]) {
        Ok(cells) => cells
            .iter()
            .filter(|c| {
                let p = interior_point(c);
                inside(p, a) && inside(p, b)
            })
            .map(|c| signed_area(c))
            .sum(),
        // One lies inside the other without touching it.
        Err(_) if inside(interior_point(b), a) => signed_area(b).abs(),
        Err(_) if inside(interior_point(a), b) => signed_area(a).abs(),
        Err(_) => 0.0,
    }
}

fn is_under(ring: &[P], floor: &[P]) -> bool {
    overlap(ring, &snapped(floor, ring)) > FLOOR_OVERLAP.min(0.5 * signed_area(ring).abs())
}

/// Ours, following DESNZ's model of one floor per building part: a part over drawn floors that
/// differ (a suspended front room and a solid kitchen, a cellar under half the house), or over
/// floors whose walls differ in height by more than 0.1 m, is split along those floors' edges
/// inside it, one part per floor, each keeping the part's storeys. Floors that HEMIE would take
/// as one floor (the same type, construction and age band; the Room tool draws one per room)
/// stay one part, and a piece under 0.5 m² joins its neighbour. In the part holding the room in
/// the roof (`room`: a point in the room, its footprint, the convex hull of its walls, and the
/// top floor's index), the floors under the room stay one part, whose largest floor is its
/// floor (`part_floor`); a floor beside the room (sharing at most 0.5 m² with its footprint),
/// such as a lower extension's own floor, splits off as a part of its own.
pub(super) fn split_by_floors(
    els: &[El],
    walls: &[(&El, Kind)],
    parts: Vec<Part>,
    first: i64,
    basement: Option<&Basement>,
    room: Option<(P, Vec<P>, usize)>,
) -> Vec<Part> {
    let mut out = Vec::new();
    for part in parts {
        let footprint: Option<&[P]> = room
            .as_ref()
            .filter(|(at, _, top)| part.top == *top && inside(*at, &part.poly))
            .map(|(_, hull, _)| hull.as_slice());
        let level = part.bottom as i64 + first;
        let under: Vec<&El> = floor_candidates(els, part.bottom, level, basement)
            .into_iter()
            .filter(|e| is_under(&part.poly, &e.pts))
            .collect();
        if under.len() < 2 {
            out.push(part);
            continue;
        }
        // Each floor onto the part's outline, then onto the floors drawn before it. A corner on
        // the outline stays there, so the drawing order does not move it.
        let mut floors: Vec<Vec<P>> = under.iter().map(|e| snapped(&e.pts, &part.poly)).collect();
        for i in 0..floors.len() {
            let on_outline = floors[i].clone();
            for j in 0..i {
                let other = floors[j].clone();
                floors[i] = snap(&floors[i], &other, FLOOR_SNAP);
            }
            for (v, was) in floors[i].iter_mut().zip(&on_outline) {
                if boundary_dist(*was, &part.poly) <= TOL {
                    *v = *was;
                }
            }
        }
        let keys: Vec<String> = under.iter().map(|e| floor_key(e)).collect();
        // Under the room in the roof, only a floor beside the room splits off.
        let beside: Vec<bool> = floors
            .iter()
            .map(|f| footprint.is_some_and(|hull| overlap(f, hull) <= FLOOR_OVERLAP))
            .collect();
        if footprint.is_some() && !beside.contains(&true) {
            out.push(part);
            continue;
        }
        let mut arrangement = vec![part.poly.clone()];
        for floor in &floors {
            for (a, b) in edges(floor) {
                let m = mid(a, b);
                if inside(m, &part.poly) && boundary_dist(m, &part.poly) > TOL {
                    arrangement.push(vec![a, b]);
                }
            }
        }
        let cells: Vec<Vec<P>> = faces(&arrangement)
            .unwrap_or_default()
            .into_iter()
            .filter(|c| inside(interior_point(c), &part.poly))
            .collect();
        if cells.len() < 2 {
            out.push(part);
            continue;
        }
        // Each piece's floor: the one covering most of it.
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
            .map(|k| k.map(|k| keys[k].as_str()))
            .collect();
        let mut side: Vec<bool> = floor_of
            .iter()
            .map(|k| k.is_some_and(|k| beside[k]))
            .collect();
        let levels = level..=(part.top as i64 + first);
        let heights: Vec<Vec<f64>> = cells
            .iter()
            .map(|c| cell_heights(c, walls, levels.clone()))
            .collect();
        let sliver: Vec<bool> = cells
            .iter()
            .map(|c| signed_area(c).abs() < FLOOR_OVERLAP)
            .collect();
        // A sliver, or a piece no floor covers (rooms drawn to the inside faces of their walls
        // leave a strip under each wall), takes the floor of the neighbour it shares most edge
        // with.
        let joins: Vec<bool> = (0..cells.len())
            .map(|i| sliver[i] || label[i].is_none())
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
                // Under the room in the roof: pieces under the room are one part, and a piece
                // beside it joins only another beside it (or takes in a sliver).
                let forced = joined[i] == Some(j)
                    || joined[j] == Some(i)
                    || (footprint.is_some() && !side[i] && !side[j]);
                let alike = side[i] == side[j]
                    && label[i] == label[j]
                    && heights[i]
                        .iter()
                        .zip(&heights[j])
                        .all(|(a, b)| *a == 0.0 || *b == 0.0 || (a - b).abs() <= 0.1);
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
            out.push(part);
            continue;
        }
        let split: Vec<Vec<P>> = faces(&kept)
            .unwrap_or_default()
            .into_iter()
            .filter(|c| inside(interior_point(c), &part.poly))
            .collect();
        if split.len() < 2 {
            out.push(part);
            continue;
        }
        for poly in split {
            // Each split part's pieces are all under the room or all beside it.
            let beside_room = cells
                .iter()
                .position(|c| inside(interior_point(c), &poly))
                .is_some_and(|i| side[i]);
            out.push(Part {
                poly,
                storeys: Vec::new(),
                heights: Vec::new(),
                ceilings: Vec::new(),
                floor_over: Vec::new(),
                beside_room,
                ..part
            });
        }
    }
    out
}

/// Ours: a part split from its column by its floors keeps the roof drawn over the column, so it
/// takes each roof plane of the column that covers it.
pub(super) fn share_column_roofs<'e>(
    parts: &[Part],
    roofs: &mut [Vec<&'e El<'e>>],
    room_part: Option<usize>,
) {
    let given: Vec<Vec<&El>> = roofs.to_vec();
    for i in 0..parts.len() {
        let column: Vec<usize> = (0..parts.len())
            .filter(|&j| parts[j].column == parts[i].column)
            .collect();
        // A room in the roof is its part's alone.
        if column.len() < 2 || column.iter().any(|j| Some(*j) == room_part) {
            continue;
        }
        for &j in column.iter().filter(|&&j| j != i) {
            for plane in &given[j] {
                if !roofs[i].iter().any(|p| std::ptr::eq(*p, *plane))
                    && is_under(&parts[i].poly, &plane.pts)
                {
                    roofs[i].push(plane);
                }
            }
        }
    }
}

/// The floor under a building part's lowest storey, by what is drawn there (derived from the
/// model; DESNZ-defined: the floor type is what is under the floor). A part starting above the
/// lowest floor with no floor drawn under it is over outside air (ours).
/// method-note: epc-parts
pub(super) fn part_floor<'e>(
    ctx: &mut Ctx,
    els: &'e [El<'e>],
    part: &PartFloor,
    ground_total: f64,
    used: &mut BTreeSet<&'e str>,
) -> Option<Value> {
    let under: Vec<&El> = floor_candidates(els, part.bottom, part.level, part.basement)
        .into_iter()
        .filter(|e| is_under(part.ring, &e.pts))
        .collect();
    used.extend(under.iter().map(|e| e.name));
    for e in &under {
        ctx.part_member(part.index, e.path());
    }
    let name = part.name;
    let e = match under.as_slice() {
        [e] => *e,
        [] if part.bottom == 0 => {
            ctx.errors.push(error("FLOOR", "/Zone".into(), format!("Building part '{name}' has no ground floor drawn under it. Draw its ground floor, or the exposed, unheated-space or party floor under it.")));
            return None;
        }
        [] => {
            ctx.notices.push(notice("/Zone", format!("Building part '{name}' starts on {} with no floor drawn under it, so its floor is over outside air.", floor_label(part.level))));
            let key = setting_construction(ctx, "above_external_area_floor");
            return Some(
                json!({"floor_type": "not next to ground (external)", "construction": key}),
            );
        }
        many if many.iter().all(|e| is_ground(e)) => {
            // Ours: floors left under one part (a room in the roof over two, or floors HEMIE
            // takes as one) give it the largest; one of another kind is reported.
            let largest = *many
                .iter()
                .max_by(|a, b| {
                    overlap(part.ring, &snapped(&a.pts, part.ring))
                        .total_cmp(&overlap(part.ring, &snapped(&b.pts, part.ring)))
                })
                .expect("floors");
            let others: Vec<&str> = many
                .iter()
                .filter(|e| floor_key(e) != floor_key(largest))
                .map(|e| e.name)
                .collect();
            if !others.is_empty() {
                let kind = largest
                    .text("floor_type")
                    .unwrap_or("its type")
                    .replace('_', " ")
                    .to_lowercase();
                ctx.notices.push(notice(&largest.path(), format!("Building part '{name}' has floors {} that differ. The existing-building EPC takes one floor per building part, so {} goes as '{}' does: {kind}.", quoted(&many.iter().map(|e| e.name).collect::<Vec<_>>()), quoted(&others), largest.name)));
            }
            largest
        }
        many => {
            ctx.errors.push(error("FLOOR", many[0].path(), format!("Building part '{name}' has floors {} under it. The existing-building EPC gives each building part one floor; draw one floor under it.", quoted(&many.iter().map(|e| e.name).collect::<Vec<_>>()))));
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
                ctx.errors.push(error("FLOOR", e.path(), format!("Floor '{}' is over an unheated space but does not state which. Choose its unheated space type: corridor, garage, roof void or stairwell.", e.name)));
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

fn ground_floor(ctx: &mut Ctx, g: &El, part: &PartFloor, ground_total: f64) -> Option<Value> {
    // Ours: a dwelling whose base storey is above the ground has no floor on the ground.
    if let Some(storey) = super::base_storey(ctx.model).filter(|s| *s > 0) {
        ctx.errors.push(error("FLOOR", g.path(), format!("Ground floor '{}' is on the ground, but the storey of dwelling is {} (Global Settings > Property; 1 is the ground storey). Draw the party floor, exposed floor or floor over an unheated space under the dwelling instead, or correct the storey of dwelling.", g.name, storey + 1)));
        return None;
    }
    let mut floor = floor(ctx, g, ground_total)?;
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

/// Drawn floors that are no building part's floor fail naming the floor.
pub(super) fn unused_floors(ctx: &mut Ctx, els: &[El], used: &BTreeSet<&str>) {
    for e in els
        .iter()
        .filter(|e| (is_raised_floor(e) || is_ground(e)) && !used.contains(e.name))
    {
        ctx.errors.push(error("FLOOR", e.path(), format!("Floor '{}' on {} is under no building part's lowest storey. The existing-building EPC gives each building part one floor, under its lowest storey; move it under the storey it carries or delete it.", e.name, floor_label(e.level))));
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
            column: 0,
            beside_room: false,
        };
        let under_room = part(0, 0, vec![2.8], vec![2.55], 0.0);
        let raised = part(1, 1, vec![2.4], vec![2.4], 3.0);
        assert_eq!(base_heights(&[under_room, raised], 0.5), Ok(vec![0.5, 3.3]));
        let two = part(0, 1, vec![2.65, 2.4], vec![2.4, 2.4], 0.0);
        let over = part(2, 2, vec![2.4], vec![2.4], 0.0);
        assert_eq!(base_heights(&[two, over], 0.0), Ok(vec![0.0, 5.05]));
        // Beside a nearer one-storey part under a roof (a taller vaulted extension) and a part
        // with a floor over its storey, it sits on the latter.
        let mut vaulted = part(0, 0, vec![3.2], vec![3.2], 3.0);
        vaulted.floor_over = vec![false];
        let mut house = part(0, 1, vec![2.65, 2.4], vec![2.4, 2.4], -6.0);
        house.floor_over = vec![true, false];
        let raised = part(1, 1, vec![2.4], vec![2.4], 3.5);
        assert_eq!(
            base_heights(&[vaulted, house, raised], 0.0),
            Ok(vec![0.0, 0.0, 2.65])
        );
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
        let over = &parts["Extension 1"];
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
            errors.iter().any(|e| e.message.contains(
                "The existing-building EPC gives 'Ceiling A', 'Ceiling B' one construction weight"
            )),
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
            errors[0].message.contains(
                "Windows or doors 'Light well' are in walls of basement 'Basement floor'"
            ),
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

    #[test]
    fn a_column_with_floors_missing_names_every_one() {
        let half: [P; 4] = [[0.0, 0.0], [4.0, 0.0], [4.0, 6.0], [0.0, 6.0]];
        let mut exposed = box_walls(&BOX, &[0, 3]);
        exposed.extend(box_walls(&half, &[1, 2]));
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert!(
            errors.iter().any(|e| e.path.ends_with("/W30")
                && e.message
                    .contains("F4 is over a lower floor with no F2 or F3")),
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
            .any(|m| m.contains("has no roof or party ceiling drawn over it")));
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
                "Main, F1: walls 'L0 3', 'L0 4', 'L0 5' are 2.5 m high and walls 'L0 1', 'L0 2', 'W00' 2.9 m"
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

    /// A terrace with a loft conversion over a suspended front and a solid rear: the room in the
    /// roof keeps the house one part, over its larger floor (28 m² of 48), reported.
    #[test]
    fn a_room_in_the_roof_over_two_floors_stays_one_part_over_the_larger() {
        let front: [P; 4] = [[0.0, 0.0], [8.0, 0.0], [8.0, 3.5], [0.0, 3.5]];
        let rear: [P; 4] = [[0.0, 3.5], [8.0, 3.5], [8.0, 6.0], [0.0, 6.0]];
        let west: [P; 4] = [[0.0, 0.0], [4.5, 0.0], [4.5, 6.0], [0.0, 6.0]];
        let east: [P; 4] = [[4.5, 0.0], [8.0, 0.0], [8.0, 6.0], [4.5, 6.0]];
        for (larger, smaller) in [(front, rear), (west, east)] {
            let mut exposed = box_walls(&BOX, &[0, 1]);
            exposed.extend(super::super::tests::heated_roof());
            exposed.push(super::super::tests::gable("G W", [0.0, 0.0], [0.0, 6.0]));
            exposed.push(super::super::tests::gable("G E", [8.0, 0.0], [8.0, 6.0]));
            let text = csv(
                SETTINGS,
                &exposed,
                &grounds(&[
                    ("Floor front", "Suspended_floor", "", 0, &larger),
                    ("Floor rear", "Slab_no_edge_insulation", "", 0, &smaller),
                ]),
            );
            let (model, errors, notices) = run(&text);
            assert!(errors.is_empty(), "{errors:#?}");
            let parts = model["Zone"]["building_parts"].as_object().unwrap();
            assert_eq!(parts.len(), 1, "{parts:#?}");
            assert_eq!(parts["Main"]["roof"]["roof_type"], "Room In Roof");
            assert_eq!(parts["Main"]["floor"]["floor_type"], "suspended");
            assert!(
                notices.iter().any(|n| n.message
                    == "Building part 'Main' has floors 'Floor front', 'Floor rear' that differ. The existing-building EPC takes one floor per building part, so 'Floor rear' goes as 'Floor front' does: suspended floor."),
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
        }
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
        let ext = &model["Zone"]["building_parts"]["Extension 1"];
        let ring = linear_ring(ext["storeys"][0]["floorplan"].as_str().unwrap()).unwrap();
        assert!((signed_area(&ring).abs() - 11.4).abs() < 1e-6, "{ring:?}");
    }

    /// Drawn on one L-shaped floor with the house, the extension has no floor of its own, so it
    /// stays in the room's part and its flat roof cannot be entered: the error says how to fix it.
    #[test]
    fn an_extension_on_the_houses_floor_under_a_room_in_the_roof_fails_naming_the_fix() {
        let l: [P; 6] = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 6.0],
            [4.0, 6.0],
            [4.0, 9.0],
            [0.0, 9.0],
        ];
        let floors = grounds(&[("Ground", "Slab_no_edge_insulation", "", 0, &l)]);
        let (_, errors, notices) = run(&rir_bungalow_with_extension(2.4, &floors));
        assert!(
            notices.iter().any(|n| n.message.contains("draw each part's own floor")
                && n.message.ends_with(" The floor of a part beside the room in the roof must not reach under the room.")),
            "{notices:#?}"
        );
        assert!(
            errors.iter().any(|e| e.message
                == "Flat roof 'Ext roof' is over the building part with the room in the roof, but it is not a flat ceiling between the room's two slopes, or between its one slope and its high wall. If it is the roof of an extension, draw the extension's own floor so that it does not reach under the room in the roof. Otherwise, draw it as slopes."),
            "{errors:#?}"
        );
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

    /// A floor strip under a set-in room's eaves void is under the room's roof, so the house stays
    /// one part over its larger floor, as before (HEMIE takes the void as the room's unheated
    /// roof). A lean-to extension on its own floor is beside the room and splits off.
    #[test]
    fn a_floor_under_a_set_in_rooms_eaves_stays_with_the_room() {
        for strip in ["Suspended_floor", "Slab_no_edge_insulation"] {
            let (model, errors, _) = run(&set_in_room_over(strip, None));
            assert!(errors.is_empty(), "{strip}: {errors:#?}");
            let parts = parts_of(&model);
            assert_eq!(parts.len(), 1, "{strip}: {parts:#?}");
            assert_eq!(
                (parts[0].1.as_str(), parts[0].2.as_str()),
                ("Room In Roof", "slab no edge insulation"),
                "{strip}"
            );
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
                    "Extension 1".to_string(),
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
}

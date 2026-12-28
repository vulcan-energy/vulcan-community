// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The envelope area HEMIE 0.18.3 derives for the Geometry Vulcan writes, for an existing
//! building whose air test states none, and with an air test the party elements too. The pinned HEMIE (0.18.1) has no such rule: it puts a
//! fixed area in its place. HEMIE 0.18.3's rule (`hemie/models/geometry.py`
//! `calculate_thermal_envelope_surface_area`) sums the area of every building element HEMIE
//! expands the Geometry into, except party walls and the elements between heated spaces (internal
//! walls and floors, party floors and ceilings, and a party wall's openings). This module sizes
//! those elements as HEMIE 0.18.3 does (`building_part.py`, `wall.py`, `floor.py`, `roof.py`,
//! `dormer_window.py`, `bay_window.py`), but reads HEMIE's defaults (a door's size, a basement's
//! depth, a conservatory's pitch) from the pinned 0.18.1 (`engine_facts`): they are the same in
//! both today. Delete it when the pinned HEMIE derives the area itself.

use crate::engine_facts::defaults;
use serde_json::{Map, Value};

use super::{
    bearing_gap, edge_orientation, linear_ring, min_rectangle, signed_area, storey_gap, sub, P,
};

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// A window's or door's area (`Window.area`, `Door.area`). A door has HEMIE's size by default
/// (`engine_facts` `door`); a window has none.
fn opening(v: &Value, door: bool) -> Result<f64, String> {
    if door {
        return Ok(num(v, "width").unwrap_or(defaults().door.width)
            * num(v, "height").unwrap_or(defaults().door.height));
    }
    match (num(v, "width"), num(v, "height")) {
        (Some(w), Some(h)) => Ok(w * h),
        _ => Err("a window has no width or height".into()),
    }
}

/// Python's `round(x, 2)`, which HEMIE applies to each wall's net area: both round the double's
/// exact decimal value, so a formatted value rounds as Python does where `x * 100` would not.
fn round2(x: f64) -> f64 {
    crate::builder::parse_finite(&format!("{x:.2}")).expect("a formatted number")
}

/// A wall's opaque element (its net area, rounded as HEMIE rounds it) and its windows and doors.
fn wall(
    height: f64,
    width: f64,
    windows: &[&Value],
    doors: &[&Value],
    less: f64,
) -> Result<f64, String> {
    let mut openings = 0.0;
    for w in windows {
        openings += opening(w, false)?;
    }
    for d in doors {
        openings += opening(d, true)?;
    }
    Ok(round2(height * width - openings - less) + openings)
}

pub(super) fn edge_length(ring: &[P], index: usize) -> f64 {
    let (a, b) = (ring[index % ring.len()], ring[(index + 1) % ring.len()]);
    super::dist(a, b)
}

/// A bay's plan (m, m²), as HEMIE sizes it (`bay_window.py`).
pub(super) struct Bay {
    pub opening_width: f64,
    pub facet: f64,
    /// Each side wall's length.
    pub side: f64,
    pub footprint: f64,
}

pub(super) fn bay_plan(bay: &Value) -> Result<Bay, String> {
    let (opening_width, facet, depth) = (
        num(bay, "full_opening_width").ok_or("a bay has no opening width")?,
        num(bay, "front_facet_width").ok_or("a bay has no front width")?,
        num(bay, "bay_depth").ok_or("a bay has no depth")?,
    );
    Ok(Bay {
        opening_width,
        facet,
        side: depth.hypot((opening_width - facet) / 2.0),
        footprint: depth * (facet + opening_width) / 2.0,
    })
}

/// The envelope area of `geometry` (the `Zone` Vulcan writes), m². A fault reads after
/// "Vulcan cannot work out the envelope area". A test's result is a flow per m² of every floor, wall
/// and ceiling around the tested space, those next to another dwelling too (Approved Document L 2026
/// Volume 1, "Envelope area"), and HEM takes its party wall correction as a share of that area
/// (`ventilation.py` `Leaks`): with `tested`, they are in the area. HEMIE's own estimate keeps
/// HEMIE's area, without them.
pub(super) fn envelope_area(geometry: &Map<String, Value>, tested: bool) -> Result<f64, String> {
    let parts = geometry
        .get("building_parts")
        .and_then(Value::as_object)
        .ok_or("of the home: it has no building parts")?;
    // HEMIE orients every edge from the reference part's first base storey edge.
    let reference = geometry
        .get("reference_building_part")
        .and_then(Value::as_str)
        .and_then(|name| parts.get(name))
        .and_then(|part| part["storeys"][0]["floorplan"].as_str())
        .and_then(linear_ring)
        .ok_or("of the home: it has no main part")?;
    let reference_edge = sub(reference[1], reference[0]);
    let reference_orientation = geometry
        .get("reference_orientation")
        .and_then(Value::as_f64)
        .ok_or("of the home: it has no orientation")?;
    let orient = |edge: P| edge_orientation(reference_orientation, reference_edge, edge);
    let mut total = 0.0;
    for (name, part) in parts {
        total += part_area(part, &orient, tested).map_err(|e| format!("of part '{name}': {e}"))?;
    }
    Ok(total)
}

fn part_area(part: &Value, orient: &dyn Fn(P) -> f64, tested: bool) -> Result<f64, String> {
    let storeys: Vec<(Vec<P>, f64)> = list(part, "storeys")
        .iter()
        .map(|s| {
            let ring = s["floorplan"].as_str().and_then(linear_ring)?;
            Some((ring, num(s, "ceiling_height")?))
        })
        .collect::<Option<_>>()
        .ok_or("a storey has no floorplan or ceiling height")?;
    let (base, top) = match (storeys.first(), storeys.last()) {
        (Some(base), Some(top)) => (&base.0, &top.0),
        _ => return Err("no storeys".into()),
    };
    let mut area = 0.0;
    // The base storey's exposed perimeter, for a heated basement's walls.
    let mut perimeter = 0.0;
    // Bays on the base storey: the ground floor runs under them.
    let mut bay_footprint = 0.0;
    for w in list(part, "walls") {
        let kind = w["wall_type"].as_str().unwrap_or_default();
        let (Some(storey), Some(index)) = (
            w["storey_index"].as_u64().map(|i| i as usize),
            w["floorplan_index"].as_u64().map(|i| i as usize),
        ) else {
            return Err("a wall has no storey or no edge of its floor plan".into());
        };
        let (ring, height) = storeys.get(storey).ok_or("a wall's storey is missing")?;
        let width = edge_length(ring, index);
        let exposure = w["wall_exposure_type"].as_str().unwrap_or(kind);
        if storey == 0 && (tested || exposure != "party") {
            perimeter += width;
        }
        let windows: Vec<&Value> = list(w, "windows").iter().collect();
        let doors: Vec<&Value> = list(w, "doors").iter().collect();
        match kind {
            "party" if !tested => {}
            "party" => area += height * width,
            "external" | "sheltered" | "park home" => {
                let mut less = 0.0;
                if let Some(bay) = w.get("bay_window").filter(|b| b.is_object()) {
                    let Bay {
                        opening_width,
                        facet,
                        side,
                        footprint,
                    } = bay_plan(bay)?;
                    let bay_height = num(bay, "bay_height").unwrap_or(*height);
                    less = opening_width * bay_height;
                    let side_windows: Vec<&Value> = bay.get("side_window").into_iter().collect();
                    area += wall(
                        bay_height,
                        facet,
                        &bay.get("front_window").into_iter().collect::<Vec<_>>(),
                        &[],
                        0.0,
                    )? + 2.0 * wall(bay_height, side, &side_windows, &[], 0.0)?;
                    if bay.get("roof_construction").is_some_and(|c| !c.is_null()) {
                        area += footprint;
                    }
                    if storey == 0 {
                        bay_footprint += footprint;
                        perimeter += facet + 2.0 * side - opening_width;
                    }
                }
                area += wall(*height, width, &windows, &doors, less)?;
            }
            "conservatory" => {
                let glazed = num(w, "glazing_fraction")
                    .ok_or("a conservatory wall has no glazing fraction")?;
                if tested || exposure != "party" {
                    area += height * glazed * width;
                    if glazed < 1.0 {
                        area += round2(height * (1.0 - glazed) * width);
                    }
                }
            }
            other => return Err(format!("Vulcan does not size a wall of type '{other}'")),
        }
    }
    if let Some(floor) = part.get("floor").filter(|f| f.is_object()) {
        let plan = signed_area(base).abs();
        area += match floor["floor_type"].as_str().unwrap_or_default() {
            "party" if !tested => 0.0,
            "party"
            | "suspended"
            | "slab with edge insulation"
            | "slab no edge insulation"
            | "unheated basement" => plan + bay_footprint,
            "heated basement" => {
                let depth = match (
                    num(floor, "depth_basement_floor"),
                    floor["basement_depth_descriptor"].as_str(),
                ) {
                    (Some(depth), _) => depth,
                    (None, Some("fully underground")) => defaults().basement_depth,
                    // HEMIE takes a basement as partly underground when it states neither.
                    (None, Some("partially underground") | None) => 0.5 * defaults().basement_depth,
                    (None, Some(other)) => {
                        return Err(format!(
                            "the heated basement's depth type '{other}' is not fully or partially underground"
                        ))
                    }
                };
                plan + bay_footprint + depth * perimeter
            }
            "not next to ground (external)"
            | "not next to ground (unconditioned)"
            | "park home" => plan,
            other => return Err(format!("Vulcan does not size a floor of type '{other}'")),
        };
    }
    if let Some(roof) = part.get("roof").filter(|r| r.is_object()) {
        area += roof_area(roof, top, orient, tested)?;
    }
    Ok(area)
}

fn roof_area(
    roof: &Value,
    top: &[P],
    orient: &dyn Fn(P) -> f64,
    tested: bool,
) -> Result<f64, String> {
    let footprint = signed_area(top).abs();
    let rect = min_rectangle(top);
    let sides = [super::dist(rect[0], rect[1]), super::dist(rect[1], rect[2])];
    let slopes = |r: &Value| if r["pitch_type"] == "dual" { 2.0 } else { 1.0 };
    Ok(match roof["roof_type"].as_str().unwrap_or_default() {
        "Party" if !tested => 0.0,
        "Party" => footprint,
        // The roof's windows are taken out of it and counted as windows; a loft roof's slopes
        // are each the plan area under them.
        "Cold Flat"
        | "Warm Flat"
        | "Unknown Flat"
        | "Park Home Flat"
        | "Cold Pitched (Unheated)"
        | "Warm Pitched (Unheated)"
        | "Unknown Pitched (Unheated)"
        | "Park Home Pitched"
        | "Thatched Pitched (Unheated)" => footprint,
        "Conservatory Flat" => {
            if num(roof, "glazing_fraction") == Some(1.0) {
                // All glass: the glazing over the top storey's minimum rectangle.
                sides[0] * sides[1]
            } else {
                footprint
            }
        }
        "Conservatory Pitched" => {
            // The width is the rectangle side facing the slope orientation; the length runs up
            // the slope(s).
            let facing = num(roof, "slope_orientation")
                .ok_or("the conservatory roof has no slope orientation")?;
            let i = (0..4)
                .min_by(|a, b| {
                    let gap =
                        |i: usize| bearing_gap(orient(sub(rect[(i + 1) % 4], rect[i])), facing);
                    gap(*a).total_cmp(&gap(*b))
                })
                .expect("four edges");
            let (width, length) = (sides[i % 2], sides[(i + 1) % 2]);
            let pitch = num(roof, "pitch")
                .unwrap_or(defaults().conservatory_pitch)
                .to_radians();
            let slope_width = length / slopes(roof);
            let slope_length = slope_width / pitch.cos();
            let gable = (slope_length.powi(2) - slope_width.powi(2)).sqrt() * width / 2.0;
            let gables = [
                "is_external_left_gable_wall",
                "is_external_right_gable_wall",
            ]
            .iter()
            .filter(|k| roof[**k] == true)
            .count() as f64;
            slopes(roof) * slope_length * width + gables * gable
        }
        "Room In Roof" => room_in_roof(roof, tested)?,
        other => return Err(format!("Vulcan does not size a roof of type '{other}'")),
    })
}

/// A room in the roof (`roof.py` `RoomInRoof`): its heated slopes with their windows and dormers,
/// its knee, back and gable walls, and the unheated roof beside and above it.
fn room_in_roof(roof: &Value, tested: bool) -> Result<f64, String> {
    let need = |key: &str, words: &str| {
        num(roof, key).ok_or(format!("the room in the roof has no {words}"))
    };
    let (width, length) = (need("width", "width")?, need("length", "length")?);
    // HEMIE's defaults: no knee wall and no flat ceiling.
    let knee = num(roof, "average_knee_wall_height").unwrap_or(0.0);
    let top = need("maximum_ceiling_height", "ceiling height")?;
    let ceiling = num(roof, "ceiling_width").unwrap_or(0.0);
    let full = need("full_width", "full width")?;
    let dual = roof["pitch_type"] == "dual";
    // The heated slope: its pitch from its rise (with the ceiling's thickness) over its run.
    let run = width - ceiling;
    let rise = (top - knee + storey_gap()) * if dual { 2.0 } else { 1.0 };
    let pitch = (rise / run).atan();
    let mut area = run * length / pitch.cos();
    for dormer in list(roof, "dormers_in_slope_orientation")
        .iter()
        .chain(list(roof, "dormers_opposite_slope_orientation"))
    {
        let (w, h) = (
            num(dormer, "dormer_width").ok_or("a dormer has no width")?,
            num(dormer, "dormer_height").ok_or("a dormer has no height")?,
        );
        let depth = h / pitch.tan();
        let side: Vec<&Value> = dormer.get("side_window").into_iter().collect();
        area += -(h * w) / pitch.sin()
            + wall(
                h,
                w,
                &dormer.get("front_window").into_iter().collect::<Vec<_>>(),
                &[],
                0.0,
            )?
            + 2.0 * wall(h, depth / 2.0, &side, &[], 0.0)?
            + w * depth;
    }
    // The gables: the room's cross section.
    let section = knee * width + (top - knee) * (width + ceiling) / 2.0;
    let back = if dual { knee } else { top };
    for (key, height, wall_width) in [
        ("front_knee_wall", knee, length),
        ("back_wall", back, length),
        ("left_gable_wall", section / width, width),
        ("right_gable_wall", section / width, width),
    ] {
        let Some(w) = roof.get(key).filter(|w| w.is_object()) else {
            continue;
        };
        if w["wall_type"] == "party" && (!tested || w[super::NO_DWELLING_BEHIND] == true) {
            continue;
        }
        let windows: Vec<&Value> = list(w, "windows").iter().collect();
        let doors: Vec<&Value> = list(w, "doors").iter().collect();
        area += wall(height, wall_width, &windows, &doors, 0.0)?;
    }
    // The unheated roof beside the room's walls and above its flat ceiling: their plan areas.
    area += (full - width).max(0.0) * length + ceiling * length;
    Ok(area)
}

#[cfg(test)]
mod tests {
    use super::envelope_area;
    use serde_json::{json, Value};

    /// A two-storey end terrace with a ground-floor bay (flat roof over it), a room in the roof
    /// with a party gable, a roof window, a dormer and a window in its gable, over a heated
    /// basement. Every expected area in these tests is HEMIE 0.18.3's
    /// `thermal_envelope_surface_area` for the full Geometry (constructions included), run on
    /// HEMIE's own source at epc-wrapper `da588f3`.
    fn dwelling() -> Value {
        json!({"reference_building_part": "Main", "reference_orientation": 180.0, "building_parts": {"Main": {
            "storeys": [
                {"ceiling_height": 2.55, "floorplan": "LINEARRING (-29.7 -6.47, -25.7 -6.47, -25.7 2.43, -29.7 2.43, -29.7 -6.47)"},
                {"ceiling_height": 2.55, "floorplan": "LINEARRING (-29.7 -6.47, -25.7 -6.47, -25.7 2.43, -29.7 2.43, -29.7 -6.47)"}],
            "walls": [
                {"wall_type": "external", "storey_index": 0, "floorplan_index": 0, "windows": [{"width": 1.24, "height": 1.3}], "doors": [{"width": 1.05, "height": 2.8}]},
                {"wall_type": "party", "storey_index": 0, "floorplan_index": 1},
                {"wall_type": "external", "storey_index": 0, "floorplan_index": 2, "windows": [{"width": 0.9, "height": 1.0}], "doors": [{"width": 1.05, "height": 2.8}]},
                {"wall_type": "external", "storey_index": 0, "floorplan_index": 3, "bay_window": {
                    "front_window": {"width": 0.9, "height": 1.2}, "side_window": {"width": 0.3, "height": 1.2},
                    "bay_depth": 0.5, "front_facet_width": 1.2, "full_opening_width": 2.0, "roof_construction": "bay roof"}},
                {"wall_type": "external", "storey_index": 1, "floorplan_index": 0, "windows": [{"width": 0.68, "height": 1.1}, {"width": 1.24, "height": 1.1}]},
                {"wall_type": "party", "storey_index": 1, "floorplan_index": 1},
                {"wall_type": "external", "storey_index": 1, "floorplan_index": 2, "windows": [{"width": 1.81, "height": 1.1}]},
                {"wall_type": "external", "storey_index": 1, "floorplan_index": 3, "windows": [{"width": 0.45, "height": 1.1}]}],
            "floor": {"floor_type": "heated basement", "depth_basement_floor": 1.5},
            "roof": {"roof_type": "Room In Roof", "pitch_type": "dual", "slope_orientation": 0.0, "width": 8.9, "length": 4.0,
                "full_width": 9.4, "maximum_ceiling_height": 2.6, "ceiling_width": 3.4000000000000004, "average_knee_wall_height": 0.9,
                "left_gable_wall": {"wall_type": "external", "windows": [{"width": 0.5, "height": 0.6}]},
                "right_gable_wall": {"wall_type": "party"},
                "back_wall": {"wall_type": "external"}, "front_knee_wall": {"wall_type": "external"},
                "windows_in_slope_orientation": [{"width": 0.6, "height": 0.9}],
                "dormers_opposite_slope_orientation": [{"dormer_width": 1.2, "dormer_height": 1.1,
                    "front_window": {"width": 0.8, "height": 0.7}, "side_window": {"width": 0.3, "height": 0.5}}]}}}})
    }

    fn area(geometry: &Value) -> f64 {
        envelope_area(geometry.as_object().unwrap(), false).unwrap()
    }

    /// HEMIE rounds a wall's opaque area to 0.01 m² (`round2`).
    const ROUNDED: f64 = 0.01;

    /// What a test's area adds to HEMIE's.
    fn added(geometry: &Value) -> f64 {
        envelope_area(geometry.as_object().unwrap(), true).unwrap() - area(geometry)
    }

    /// A tested area has the party elements too: the party wall of each storey, the party gable of
    /// the room in the roof and the basement's wall below the party wall.
    #[test]
    fn a_tested_area_adds_the_party_walls_gable_and_basement_wall() {
        let mut geometry = dwelling();
        let walls = 2.0 * 8.9 * 2.55;
        let gable = 0.9 * 8.9 + (2.6 - 0.9) * (8.9 + 3.4) / 2.0;
        assert!((added(&geometry) - (walls + gable + 8.9 * 1.5)).abs() < ROUNDED);
        geometry["building_parts"]["Main"]["floor"] =
            json!({"floor_type": "slab no edge insulation"});
        assert!((added(&geometry) - (walls + gable)).abs() < ROUNDED);
        // The home's own space, or nothing, is behind this wall: it is no edge of the tested space.
        geometry["building_parts"]["Main"]["roof"]["right_gable_wall"]
            [super::super::NO_DWELLING_BEHIND] = json!(true);
        assert!((added(&geometry) - walls).abs() < ROUNDED);
        // A home with no party element has one area.
        for wall in geometry["building_parts"]["Main"]["walls"]
            .as_array_mut()
            .unwrap()
        {
            wall["wall_type"] = json!("sheltered");
        }
        assert_eq!(added(&geometry), 0.0);
    }

    /// A flat's party floor (with the floor of its bay) and party ceiling, and a conservatory's
    /// party wall.
    #[test]
    fn a_tested_area_adds_a_party_floor_and_ceiling_and_a_conservatorys_party_wall() {
        let mut geometry = dwelling();
        let main = &mut geometry["building_parts"]["Main"];
        main["floor"] = json!({"floor_type": "party"});
        main["roof"] = json!({"roof_type": "Party"});
        let (plan, bay) = (4.0 * 8.9, 0.5 * (1.2 + 2.0) / 2.0);
        assert!((added(&geometry) - (2.0 * 8.9 * 2.55 + 2.0 * plan + bay)).abs() < ROUNDED);
        geometry["building_parts"]["Main"]["walls"][1] = json!({"wall_type": "conservatory",
            "wall_exposure_type": "party", "glazing_fraction": 0.7, "storey_index": 0, "floorplan_index": 1});
        assert!((added(&geometry) - (2.0 * 8.9 * 2.55 + 2.0 * plan + bay)).abs() < ROUNDED);
    }

    #[test]
    fn the_envelope_area_is_hemies_for_every_element_kind() {
        let mut geometry = dwelling();
        // The heated basement adds its walls below ground: depth by exposed perimeter.
        assert!(
            (area(&geometry) - 221.520_044).abs() < 1e-4,
            "{}",
            area(&geometry)
        );
        geometry["building_parts"]["Main"]["floor"] =
            json!({"floor_type": "slab no edge insulation"});
        assert!(
            (area(&geometry) - 195.449_107).abs() < 1e-4,
            "{}",
            area(&geometry)
        );
    }

    /// A heated basement with no stated depth takes HEMIE's from its depth descriptor
    /// (`floor.py`: 2.2 m fully underground, half that partly, and partly when none is stated).
    #[test]
    fn a_heated_basement_with_no_depth_takes_hemies_default() {
        for (descriptor, expected) in [
            (Some("partially underground"), 214.567_794),
            (None, 214.567_794),
            (Some("fully underground"), 233.686_482),
        ] {
            let mut geometry = dwelling();
            let mut floor = json!({"floor_type": "heated basement"});
            if let Some(d) = descriptor {
                floor["basement_depth_descriptor"] = json!(d);
            }
            geometry["building_parts"]["Main"]["floor"] = floor;
            assert!(
                (area(&geometry) - expected).abs() < 1e-4,
                "{descriptor:?}: {}",
                area(&geometry)
            );
        }
    }

    /// A lean-to conservatory (glazed walls, a pitched glazed roof with two outside gables) on a
    /// bungalow with one sheltered wall, from the conservatory roof fixtures.
    #[test]
    fn a_conservatory_and_a_sheltered_wall_are_hemies() {
        let wall = |kind: &str, index: u64| json!({"wall_type": kind, "storey_index": 0, "floorplan_index": index});
        let window = json!({"width": 3.02, "height": 1.2});
        let geometry = json!({"reference_building_part": "Main", "reference_orientation": 90.0, "building_parts": {
            "Main": {
                "storeys": [{"ceiling_height": 2.4, "floorplan": "LINEARRING (4.74 -4.66, 4.74 2.46, -6.34 2.46, -6.34 -4.66, 1.5 -4.66, 4.5 -4.66, 4.74 -4.66)"}],
                "walls": [
                    {"wall_type": "external", "storey_index": 0, "floorplan_index": 0, "doors": [{"width": 1.0, "height": 2.0}]},
                    {"wall_type": "external", "storey_index": 0, "floorplan_index": 1, "windows": [window]},
                    {"wall_type": "external", "storey_index": 0, "floorplan_index": 2, "windows": [window]},
                    {"wall_type": "external", "storey_index": 0, "floorplan_index": 3, "windows": [window]},
                    wall("sheltered", 5)],
                "floor": {"floor_type": "slab no edge insulation"},
                "roof": {"roof_type": "Unknown Flat"}},
            "Conservatory 1": {
                "storeys": [{"ceiling_height": 2.3, "floorplan": "LINEARRING (1.5 -4.66, 1.5 -7.66, 4.5 -7.66, 4.5 -4.66, 1.5 -4.66)"}],
                "walls": (0..3).map(|i| json!({"wall_type": "conservatory", "storey_index": 0, "floorplan_index": i, "wall_exposure_type": "external", "glazing_fraction": 0.7})).collect::<Vec<_>>(),
                "floor": {"floor_type": "slab no edge insulation"},
                "roof": {"roof_type": "Conservatory Pitched", "glazing_fraction": 0.8, "pitch_type": "mono", "slope_orientation": 180.0,
                    "is_external_left_gable_wall": true, "is_external_right_gable_wall": true}}}});
        assert!(
            (area(&geometry) - 280.494_532).abs() < 1e-4,
            "{}",
            area(&geometry)
        );
    }

    /// HEMIE needs every window's size: one with none is not sized as 0.
    #[test]
    fn a_window_with_no_size_fails_loudly() {
        let mut geometry = dwelling();
        geometry["building_parts"]["Main"]["walls"][0]["windows"][0]
            .as_object_mut()
            .unwrap()
            .remove("width");
        let fault = envelope_area(geometry.as_object().unwrap(), false).unwrap_err();
        assert!(fault.contains("window"), "{fault}");
    }

    #[test]
    fn a_roof_type_hemie_has_and_vulcan_never_writes_fails_loudly() {
        let mut geometry = dwelling();
        geometry["building_parts"]["Main"]["roof"] = json!({"roof_type": "Pitched (Heated)"});
        let fault = envelope_area(geometry.as_object().unwrap(), false).unwrap_err();
        assert!(
            fault.contains("a roof of type 'Pitched (Heated)'"),
            "{fault}"
        );
    }
}

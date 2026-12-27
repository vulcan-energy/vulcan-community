// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! HEMIE bundles for existing buildings: bay windows, conservatories and the box-in-roof
//! check. A bay or a conservatory is an editor bundle: ordinary elements, each tagged
//! `hemie_bundle` with its kind, bundle id, role and host wall. The converter measures the
//! drawn members; what the drawing cannot show (a conservatory's type) is on the tag.
//!
//! Each rule states its source as `hemie.rs` does.

use super::*;

/// DESNZ-defined: conservatory wall glazing opens closed, half opening (top) or third opening
/// (top) only.
const CONSERVATORY_WALL_WINDOW_TYPES: [&str; 3] =
    ["closed", "half opening top", "top third opening"];

/// An element's editor bundle tag.
pub(super) struct Tag<'a> {
    kind: &'a str,
    id: &'a str,
    role: &'a str,
    host: &'a str,
    conservatory_type: Option<&'a str>,
    adjacent_space_type: Option<&'a str>,
    /// A conservatory wall glazing the user sized: the dwarf wall does not apply to it.
    sized: bool,
}

pub(super) fn tag<'a>(e: &El<'a>) -> Option<Tag<'a>> {
    let t = e.get("hemie_bundle")?;
    let text = |k: &str| t.get(k).and_then(Value::as_str);
    Some(Tag {
        kind: text("kind")?,
        id: text("bundle_id")?,
        role: text("role")?,
        host: text("host_wall")?,
        conservatory_type: text("conservatory_type"),
        adjacent_space_type: text("adjacent_space_type"),
        sized: t.get("sized").and_then(Value::as_bool) == Some(true),
    })
}

/// The parameters the editor keeps on a bundle's anchor, when it states them.
fn editor_parameters<'e>(anchor: &El<'e>) -> Option<&'e Map<String, Value>> {
    anchor.get("hemie_bundle")?.get("parameters")?.as_object()
}

fn is_member_wall(e: &El, kind: &str) -> bool {
    tag(e).is_some_and(|t| t.kind == kind && t.role.ends_with("-wall"))
}

/// The member of bundle `id` with `role`.
fn member<'s, 'e>(els: &'s [El<'e>], id: &str, role: &str) -> Option<&'s El<'e>> {
    els.iter()
        .find(|e| tag(e).is_some_and(|t| t.id == id && t.role == role))
}

/// Where an error about part `id` as a whole points: its front wall (the part's anchor), else a
/// member it still has, so the editor shows it in the part's editor. A part id is read from its
/// members' tags, so it always has one.
fn part_path(els: &[El], id: &str) -> String {
    member(els, id, "front-wall")
        .or_else(|| els.iter().find(|e| tag(e).is_some_and(|t| t.id == id)))
        .expect("a part id is read from a member's tag")
        .path()
}

/// The name the editor shows for bundle `id`, so a message names a part as the editor does: the
/// `bundle_name` on its front wall (the part's anchor), else that wall's own name without the
/// " front" the editor names it with ("Bay 1 front" is bay "Bay 1").
pub(super) fn part_name(els: &[El], id: &str) -> String {
    member(els, id, "front-wall")
        .map_or(id, |anchor| {
            anchor
                .get("hemie_bundle")
                .and_then(|t| t.get("bundle_name"))
                .and_then(Value::as_str)
                .unwrap_or_else(|| anchor.name.strip_suffix(" front").unwrap_or(anchor.name))
        })
        .to_string()
}

/// The ends of a side wall: the one on the host wall line, then the other.
fn side_ends(side: &El, host: &El) -> Option<(P, P)> {
    let on = |p: P| seg_dist(p, host.pts[0], host.pts[1]) <= GEOMETRY.outline_tol_m;
    match (on(side.pts[0]), on(side.pts[1])) {
        (true, false) => Some((side.pts[0], side.pts[1])),
        (false, true) => Some((side.pts[1], side.pts[0])),
        _ => None,
    }
}

// ---------------------------------------------------------------------------------------------
// Conservatories: which are left out, and the host wall each adjoins

/// Whether the model enters a part's element: every element but a conservatory's that is not
/// non-separated (separated, unheated, or with no type), which is not part of the dwelling. `bundle`
/// is the element's `hemie_bundle`. The editor's `partFloorEntered` (`groundFloorArea.ts`) is the
/// same rule; `tests/fixtures/ground_total_area_parity.json` holds both.
pub(crate) fn part_entered(bundle: Option<&Value>) -> bool {
    bundle.is_none_or(|b| {
        b.get("kind").and_then(Value::as_str) != Some("conservatory")
            || b.get("conservatory_type").and_then(Value::as_str) == Some("non-separated")
    })
}

/// DESNZ-defined: a separated or an unheated conservatory is not entered (`part_entered`). Every member of one,
/// and every opening in a member, is left out of the conversion, with a notice. The host wall
/// of a separated one stays as drawn; that of an unheated one is sheltered where it adjoins
/// (`conservatory_hosts`). A bay roof's piece over the loft is left out too (`loft_run_on_notice`).
pub(super) fn left_out<'a>(ctx: &mut Ctx, els: &[El<'a>]) -> BTreeSet<&'a str> {
    let mut out: BTreeSet<&'a str> = BTreeSet::new();
    let mut said: BTreeSet<&str> = BTreeSet::new();
    for e in els {
        let Some(t) = tag(e).filter(|t| t.kind == "conservatory") else {
            continue;
        };
        let status = match t.conservatory_type {
            Some("non-separated") => continue,
            Some(s @ ("separated" | "unheated")) => s,
            other => {
                if said.insert(t.id) {
                    ctx.errors.push(error("CONSERVATORY", e.path(), {
                        // The part editor sets the type with one control, its Set as heated
                        // and open button (`HemieBundleEditor.tsx`).
                        let name = part_name(els, t.id);
                        let stated = other.map_or("states no type".into(), |o| format!("states the type '{o}', which HEM:EPC does not take"));
                        format!("Conservatory '{name}' {stated}. Set conservatory '{name}' as heated and open.")
                    }));
                }
                continue;
            }
        };
        out.insert(e.name);
        if said.insert(t.id) {
            let host = if status == "unheated" {
                format!(
                    "'{}' is a sheltered wall where the conservatory adjoins it.",
                    t.host
                )
            } else {
                format!("'{}' stays an external wall.", t.host)
            };
            ctx.notices.push(notice(&e.path(), format!("The {status} conservatory on '{}' is left out: only a heated conservatory open to the dwelling is entered. {host}", t.host)));
        }
    }
    // A bay roof's piece behind the wall over a cold loft is in the loft (the one owner of the rule).
    for e in els {
        if let Some(message) = crate::builder::loft_run_on_notice(e.name, e.row.get("extra_json")) {
            ctx.notices.push(SchemaOmission {
                row_path: None,
                condition: None,
                label: None,
                code: crate::target_mappings::TARGET_ELEMENT_OMITTED.into(),
                path: e.path(),
                message,
            });
            out.insert(e.name);
        }
    }
    // Its roof: the roof part over it (the editor tags each slope and its glazing with the part).
    let left: BTreeSet<&str> = els
        .iter()
        .filter(|e| out.contains(e.name))
        .filter_map(|e| tag(e).map(|t| t.id))
        .collect();
    out.extend(
        els.iter()
            .filter(|e| roof_part_of(e).is_some_and(|p| left.contains(p)))
            .map(|e| e.name),
    );
    let hosted: Vec<&'a str> = els
        .iter()
        .filter(|e| e.host().is_some_and(|h| out.contains(h)))
        .map(|e| e.name)
        .collect();
    out.extend(hosted);
    out
}

/// The kind of the part (`bay`, `conservatory`) whose roof `e` is a member of: none on a house roof.
pub(super) fn roof_part_kind<'a>(els: &[El<'a>], e: &El) -> Option<&'a str> {
    let part = roof_part_of(e)?;
    els.iter()
        .find_map(|o| tag(o).filter(|t| t.id == part).map(|t| t.kind))
}

/// The part a roof part's member roofs (its `hemie_bundle.part`): a conservatory's roof is a roof
/// part over it.
fn roof_part_of<'e>(e: &El<'e>) -> Option<&'e str> {
    let t = e.get("hemie_bundle")?;
    (t.get("kind")?.as_str()? == "roof").then_some(())?;
    t.get("part")?.as_str()
}

/// A wall that closes a roof above a taller wall head (role `cheek`): a bay roof's, or the roof of a
/// lower part of a storey that runs on into the house roof. A wall to a cold loft or an end wall at
/// the wall line, or a wall beside the roof where it runs on over the house roof. Not a storey
/// wall. A roof part's gables and knee walls are not it.
pub(super) fn is_part_roof_wall(e: &El) -> bool {
    e.get("hemie_bundle")
        .is_some_and(|t| t.get("kind").and_then(Value::as_str) == Some("roof"))
        && e.pts.len() == 2
        && e.get("hemie_bundle")
            .and_then(|t| t.get("role"))
            .and_then(Value::as_str)
            .is_some_and(|r| r.starts_with("cheek:"))
}

/// A heated roof's wall where a slope stands above a lower slope of the same roof (role
/// `cheek:<wall>:step`, the editor's `isRoofStepRole`): not a storey wall, and no bay's.
pub(super) fn is_roof_step_wall(e: &El) -> bool {
    is_part_roof_wall(e)
        && e.get("hemie_bundle")
            .and_then(|t| t.get("role"))
            .and_then(Value::as_str)
            .and_then(|r| r.strip_prefix("cheek:"))
            .is_some_and(|rest| {
                let rest = rest.trim_end_matches(|c: char| c.is_ascii_digit());
                rest.ends_with(":step") || rest.ends_with(":step:")
            })
}

/// The editor's tag on a piece of a host wall it split where a bundle adjoins it.
pub(super) fn host_split<'a>(e: &El<'a>) -> Option<(&'a str, &'a str)> {
    let t = e.get("hemie_host_split")?;
    Some((t.get("bundle_id")?.as_str()?, t.get("piece")?.as_str()?))
}

/// The piece of a split host wall that is the host (the bay's or conservatory's parent).
pub(super) fn is_split_host(e: &El) -> bool {
    e.get("hemie_host_split")
        .and_then(|t| t.get("host"))
        .and_then(Value::as_bool)
        == Some(true)
}

fn is_split_for(els: &[El], id: &str) -> bool {
    els.iter()
        .any(|e| host_split(e).is_some_and(|(b, _)| b == id))
}

/// A bay's walls end to end from its left side's free end `a` to its right side's free end `b`
/// (the ends of its opening), or `None` when they are not one chain from the left side to the right.
fn bay_chain<'s, 'e>(els: &'s [El<'e>], id: &str) -> Option<(Vec<&'s El<'e>>, P, P)> {
    let all: Vec<&El> = els
        .iter()
        .filter(|e| tag(e).is_some_and(|t| t.id == id && t.role.ends_with("-wall")))
        .collect();
    let (left, right) = (
        member(els, id, "left-wall")?,
        member(els, id, "right-wall")?,
    );
    if all.iter().any(|w| w.pts.len() != 2) {
        return None;
    }
    let on = |p: P, w: &El| w.pts.iter().any(|q| dist(p, *q) <= GEOMETRY.outline_tol_m);
    let other = |w: &El, p: P| w.pts[usize::from(dist(w.pts[0], p) <= GEOMETRY.outline_tol_m)];
    let a = left
        .pts
        .iter()
        .copied()
        .find(|p| !all.iter().any(|w| !std::ptr::eq(*w, left) && on(*p, w)))?;
    let (mut chain, mut at) = (vec![left], other(left, a));
    while let Some(next) = all
        .iter()
        .copied()
        .find(|w| !chain.iter().any(|c| std::ptr::eq(*c, *w)) && on(at, w))
    {
        at = other(next, at);
        chain.push(next);
    }
    (chain.len() == all.len() && std::ptr::eq(chain[chain.len() - 1], right))
        .then_some((chain, a, at))
}

/// A host wall the editor split where a bay adjoins it, joined again for HEMIE. Derived from the
/// model: HEMIE's bay stands on a wall that runs across its opening and takes the opening (its
/// width by the bay height) out of that wall itself. So the piece that is the host wall runs on
/// across the span, gross, and the strip the editor kept over a bay lower than the wall is left
/// out (HEMIE's subtraction leaves it). The piece on the far side joins it again when they agree
/// (`join_split_walls`). The strip over a non-separated conservatory is taken out too:
/// `walls_over_conservatories` gives it an edge of its own.
pub(super) fn rejoin_bay_spans<'a>(els: Vec<El<'a>>) -> Vec<El<'a>> {
    let mut spans: BTreeMap<&str, (P, P)> = BTreeMap::new();
    let bays: BTreeSet<&str> = els
        .iter()
        .filter_map(|e| tag(e).filter(|t| t.kind == "bay").map(|t| t.id))
        .collect();
    for id in bays {
        // `bays` names a bay whose walls are not one chain.
        if let Some((_, a, b)) = bay_chain(&els, id) {
            spans.insert(id, (a, b));
        }
    }
    els.into_iter()
        .filter(|e| !is_strip(e))
        .map(|mut e| {
            if let (true, Some((id, _))) = (is_split_host(&e), host_split(&e)) {
                if let Some((a, b)) = spans.get(id) {
                    // Saved before hosts were split, a bay has no pieces and nets its opening.
                    let (p, q) = (e.pts[0], e.pts[1]);
                    let u = unit(sub(q, p));
                    let at = |x: P| dot(sub(x, p), u);
                    let ends = [p, q, *a, *b];
                    let lo = *ends
                        .iter()
                        .min_by(|x, y| at(**x).total_cmp(&at(**y)))
                        .expect("ends");
                    let hi = *ends
                        .iter()
                        .max_by(|x, y| at(**x).total_cmp(&at(**y)))
                        .expect("ends");
                    e.pts = vec![lo, hi];
                }
            }
            e
        })
        .collect()
}

/// The strip of a host wall over a bay, which `rejoin_bay_spans` leaves out, by name: the host wall, which HEMIE
/// takes across the bay with the strip in it. It takes the strip's windows, doors, vents and fans.
pub(super) fn walls_with_bay_strips<'a>(els: &[El<'a>]) -> BTreeMap<&'a str, &'a str> {
    els.iter()
        .filter(|e| is_strip(e) && over_a_bay(els, e))
        .filter_map(|strip| {
            let id = host_split(strip)?.0;
            let host = (els.iter())
                .find(|e| is_split_host(e) && host_split(e).is_some_and(|(b, _)| b == id))?;
            Some((strip.name, host.name))
        })
        .collect()
}

fn is_strip(e: &El) -> bool {
    host_split(e).is_some_and(|(_, piece)| piece == "strip")
}

fn over_a_bay(els: &[El], strip: &El) -> bool {
    let id = host_split(strip).map(|(id, _)| id);
    (els.iter().filter_map(tag)).any(|t| Some(t.id) == id && t.kind == "bay")
}

// method-note: epc-wall-over-conservatory
/// The outside walls over a conservatory open to the home. Each stands on the edge that the home and the
/// conservatory share, and goes to HEMIE as a wall on part of that edge (`strip_length`).
pub(super) fn walls_over_conservatories<'a>(els: &[El<'a>]) -> Vec<El<'a>> {
    els.iter()
        .filter(|e| is_strip(e) && !over_a_bay(els, e) && e.pts.len() == 2)
        .map(|e| El {
            row: e.row,
            name: e.name,
            zone: e.zone,
            ty: e.ty,
            pts: e.pts.clone(),
            level: e.level,
        })
        .collect()
}

/// The length of storey edge that holds the area of `strip`, a wall over a conservatory. HEMIE takes each wall at the
/// storey's `ceiling` height. As for each wall of a storey with a floor over it, the `floor_zone` at the wall's top is
/// not in the area. None when the strip has no height.
pub(super) fn strip_length(strip: &El, floor_zone: f64, ceiling: f64) -> Option<f64> {
    let edge = |key: &str| -> Option<Vec<(f64, f64)>> {
        (strip.get("geometry_face")?.get(key)?.as_array()?)
            .iter()
            .map(|q| Some((q["t"].as_f64()?, q["h"].as_f64()?)))
            .collect()
    };
    let level = |h: f64| vec![(0.0, h), (1.0, h)];
    let (top, bottom) = match (edge("top_profile"), edge("bottom_profile")) {
        (Some(top), Some(bottom)) => (top, bottom),
        _ => (level(strip.num("height")?), level(0.0)),
    };
    let at = |points: &[(f64, f64)], t: f64| {
        let k = (1..points.len().saturating_sub(1))
            .find(|&k| t <= points[k].0)
            .unwrap_or(points.len() - 1);
        let ((t0, h0), (t1, h1)) = (points[k.max(1) - 1], points[k]);
        if t1 - t0 < 1e-12 {
            h1
        } else {
            h0 + (h1 - h0) * (t - t0) / (t1 - t0)
        }
    };
    let mut ts: Vec<f64> = top.iter().chain(&bottom).map(|q| q.0).collect();
    ts.sort_by(f64::total_cmp);
    let mean: f64 = ts
        .windows(2)
        .map(|w| {
            let open = |t: f64| at(&top, t) - at(&bottom, t) - floor_zone;
            let (a, b) = (open(w[0]), open(w[1]));
            // The part of the stretch where the wall is above the conservatory's roof: a straight line cut at 0.
            let positive = match (a > 0.0, b > 0.0) {
                (true, true) => (a + b) / 2.0,
                (true, false) => a * a / (a - b) / 2.0,
                (false, true) => b * b / (b - a) / 2.0,
                (false, false) => 0.0,
            };
            positive * (w[1] - w[0])
        })
        .sum();
    Some(strip.length() * mean / ceiling)
}

/// A conservatory's host wall, split where the conservatory adjoins it. Non-separated, that span
/// is internal, between two parts of the dwelling (DESNZ-defined: a conservatory wall is an
/// edge not shared with another building part), so it is left out. Unheated, the span is a
/// sheltered wall with the unheated space type the bundle states (DESNZ-defined).
/// Separated, the host wall stays as drawn. Reads the members of every conservatory, so it
/// takes the elements before `left_out`. Returns the host walls replaced, their pieces (each with
/// its unheated space type when sheltered), the non-separated conservatory floors with their
/// conservatory's name (each its own building part), and the windows and doors in a
/// non-separated span, which are inside the dwelling and not entered (DESNZ-defined, as the span;
/// a question for DESNZ; reported).
#[allow(clippy::type_complexity)]
pub(super) fn conservatory_hosts<'a>(
    ctx: &mut Ctx,
    els: &[El<'a>],
) -> (
    BTreeSet<&'a str>,
    Vec<(El<'a>, Option<&'a str>)>,
    Vec<(String, Vec<P>)>,
    BTreeSet<&'a str>,
) {
    let (mut hosts, mut pieces, mut floors) = (BTreeSet::new(), Vec::new(), Vec::new());
    let mut inside = BTreeSet::new();
    let ids: BTreeMap<&str, Option<&str>> = els
        .iter()
        .filter_map(|e| {
            tag(e)
                .filter(|t| t.kind == "conservatory")
                .map(|t| (t.id, t.conservatory_type))
        })
        .collect();
    for (id, status) in ids {
        let name = part_name(els, id);
        let unheated = match status {
            Some("non-separated") => false,
            Some("unheated") => true,
            _ => continue, // separated stays as drawn; any other type is a `left_out` error
        };
        let (Some(left), Some(front), Some(right), Some(floor)) = (
            member(els, id, "left-wall"),
            member(els, id, "front-wall"),
            member(els, id, "right-wall"),
            member(els, id, "floor"),
        ) else {
            ctx.errors.push(with_fix(IssueFix::PlaceAgain, error("CONSERVATORY", part_path(els, id), format!("Conservatory '{name}' has lost a wall or its floor. Place the conservatory again from its host wall."))));
            continue;
        };
        let t = tag(left).expect("member");
        let host_name = t.host;
        // Its inputs, checked once for the conservatory: the eaves height (a blank one is the host
        // wall's, as the editor draws the walls, reported as a default) and the dwarf wall.
        if !unheated {
            match conservatory_eaves(els, id) {
                None => ctx.errors.push(error("CONSERVATORY", format!("{}/wallHeight", front.path()), format!("Conservatory '{name}' has no eaves height above 0 m, and its host wall '{host_name}' gives none. Enter an Eaves height on '{name}'."))),
                Some((height, derived)) => {
                    if derived {
                        ctx.derived.push(crate::DerivedDefault {
                            from: None,
                            stated: false,
                            path: front.path(),
                            field: "eavesHeight".into(),
                            value: json!(height),
                        });
                    }
                    if let Err(fault) = dwarf_wall_share(els, id, height) {
                        ctx.errors.push(error("CONSERVATORY", format!("{}/dwarfWallHeight", front.path()), fault));
                    }
                }
            }
        }
        // Split by the editor: the span is already out of the host wall.
        if !unheated && is_split_for(els, id) {
            floors.push((name.clone(), floor.pts.clone()));
            continue;
        }
        let space = if unheated {
            let Some(space) = t.adjacent_space_type else {
                ctx.errors.push(error("CONSERVATORY", format!("{}/unheated_space_type", left.path()), format!("Unheated conservatory '{name}' does not state what unheated space '{host_name}' borders. Choose the Unheated space type on '{name}': corridor, garage, roof void or stairwell.")));
                continue;
            };
            Some(space)
        } else {
            None
        };
        let Some(host) = host_wall(els, front) else {
            ctx.errors.push(with_fix(IssueFix::PlaceAgain, error("CONSERVATORY", left.path(), format!("The host wall '{host_name}' of conservatory '{name}' is not a wall of the model. Place the conservatory again from a wall."))));
            continue;
        };
        let (Some((a, _)), Some((b, _))) = (side_ends(left, host), side_ends(right, host)) else {
            ctx.errors.push(with_fix(IssueFix::PlaceAgain, error("CONSERVATORY", left.path(), format!("The side walls '{}' and '{}' of conservatory '{name}' do not each start on its host wall '{host_name}'. Place the conservatory again from that wall.", left.name, right.name))));
            continue;
        };
        let (p, q) = (host.pts[0], host.pts[1]);
        let along = |x: P| dot(sub(x, p), unit(sub(q, p)));
        let (lo, hi) = if along(a) <= along(b) { (a, b) } else { (b, a) };
        if !unheated {
            for o in covered_openings(els, host, lo, hi) {
                inside.insert(o.name);
                ctx.notices.push(notice(&o.path(), format!("'{}' is in the part of '{}' that conservatory '{name}' adjoins, which is inside the dwelling, so it is not entered.", o.name, host.name)));
            }
        }
        hosts.insert(host.name);
        let mut spans = vec![(p, lo, None), (hi, q, None)];
        if unheated {
            spans.insert(1, (lo, hi, space));
        }
        for (from, to, space) in spans {
            if dist(from, to) > GEOMETRY.outline_tol_m {
                let ty = if space.is_some() {
                    "BuildingElementAdjacentUnconditionedSpace_Simple"
                } else {
                    host.ty
                };
                let piece = El {
                    row: host.row,
                    name: host.name,
                    zone: host.zone,
                    ty,
                    pts: vec![from, to],
                    level: host.level,
                };
                pieces.push((piece, space));
            }
        }
        if !unheated {
            floors.push((name.clone(), floor.pts.clone()));
        }
    }
    (hosts, pieces, floors, inside)
}

/// The windows and doors of `host` whose middle lies between `lo` and `hi` along it.
fn covered_openings<'s, 'e: 's>(
    els: &'s [El<'e>],
    host: &'s El,
    lo: P,
    hi: P,
) -> impl Iterator<Item = &'s El<'e>> + 's {
    let (p, q) = (host.pts[0], host.pts[1]);
    let along = move |x: P| dot(sub(x, p), unit(sub(q, p)));
    let (lo, hi) = if along(lo) <= along(hi) {
        (lo, hi)
    } else {
        (hi, lo)
    };
    els.iter().filter(move |o| {
        o.host() == Some(host.name)
            && (o.ty == "BuildingElementTransparent" || o.flag("is_external_door"))
            && o.pts.len() >= 2
            && (along(o.plan_mid()) - along(lo)) > GEOMETRY.outline_tol_m
            && (along(hi) - along(o.plan_mid())) > GEOMETRY.outline_tol_m
    })
}

// ---------------------------------------------------------------------------------------------
// Bay windows

/// A bay bundle: two sides and a front facet (a bow: the facets of an arc, the middle one its
/// front), projecting from its host wall.
pub(super) struct Bay<'a> {
    level: i64,
    /// Its walls from the opening's end `a` to its end `b`; `walls[front]` is the front.
    walls: Vec<&'a El<'a>>,
    front: usize,
    a: P,
    b: P,
    parent: &'a str,
    /// Its outline in plan, every wall's corner from `a` to `b`.
    poly: Vec<P>,
}

/// The bay `attach_bays` puts on `wall`: its walls' names, and the windows in its front and in
/// its sides.
pub(super) fn bay_on<'a>(
    bays: &[Bay<'a>],
    wall: &HemieWall,
    windows: &[&'a El<'a>],
) -> Option<(String, Vec<&'a El<'a>>, Vec<&'a El<'a>>)> {
    let bay = bays.iter().find(|bay| {
        wall.source.name == bay.parent
            && wall.level == bay.level
            && seg_dist(bay.a, wall.a, wall.b) <= GEOMETRY.outline_tol_m
            && seg_dist(bay.b, wall.a, wall.b) <= GEOMETRY.outline_tol_m
    })?;
    let in_walls = |walls: Vec<&El>| -> Vec<&'a El<'a>> {
        windows
            .iter()
            .copied()
            .filter(|w| walls.iter().any(|f| w.host() == Some(f.name)))
            .collect()
    };
    let front = bay.walls[bay.front];
    let sides = bay
        .walls
        .iter()
        .copied()
        .filter(|f| !std::ptr::eq(*f, front))
        .collect();
    Some((
        quoted(&bay.walls.iter().map(|f| f.name).collect::<Vec<_>>()),
        in_walls(vec![front]),
        in_walls(sides),
    ))
}

pub(super) fn is_bay_wall(e: &El) -> bool {
    is_member_wall(e, "bay")
}

/// Whether bay wall `e` states a value that gives its bay a construction of its own. With none, the bay takes its host
/// wall's, whatever wall type or layers its walls state.
fn states_construction(e: &El) -> bool {
    [
        "u_value",
        "thermal_resistance_construction",
        "areal_heat_capacity",
    ]
    .iter()
    .any(|k| e.get(k).is_some())
}

/// The wall whose construction HEM:EPC gets for `e`: a bay wall's host wall, where `e` states no value that gives the bay its own.
pub(super) fn construction_host<'s, 'e>(els: &'s [El<'e>], e: &El) -> Option<&'s El<'e>> {
    let host = tag(e)
        .filter(|_| is_bay_wall(e) && !states_construction(e))?
        .host;
    els.iter()
        .find(|w| w.name == host && wall_kind(w) == Some(Kind::External) && !is_bay_wall(w))
}

/// The bay bundles in the model. Derived from the model: measured from the drawn members; a
/// shape HEMIE's bay cannot hold stops and names the walls.
pub(super) fn bays<'a>(ctx: &mut Ctx, els: &'a [El<'a>]) -> Vec<Bay<'a>> {
    let ids: BTreeSet<&str> = els
        .iter()
        .filter(|e| is_bay_wall(e))
        .filter_map(|e| tag(e).map(|t| t.id))
        .collect();
    let mut out = Vec::new();
    for id in ids {
        let name = part_name(els, id);
        let (Some(_), Some(front), Some(_)) = (
            member(els, id, "left-wall"),
            member(els, id, "front-wall"),
            member(els, id, "right-wall"),
        ) else {
            ctx.errors.push(with_fix(
                IssueFix::PlaceAgain,
                error(
                    "BAY",
                    part_path(els, id),
                    format!("Bay '{name}' has lost one of its walls. Place the bay again from its host wall."),
                ),
            ));
            continue;
        };
        let path = front.path();
        let host = tag(front).expect("member").host;
        let Some((chain, a, b)) = bay_chain(els, id) else {
            let walls: Vec<&str> = els
                .iter()
                .filter(|e| is_bay_wall(e) && tag(e).is_some_and(|t| t.id == id))
                .map(|e| e.name)
                .collect();
            ctx.errors.push(with_fix(IssueFix::PlaceAgain, error("BAY", path, format!("The bay walls {} are not joined end to end from one end of the opening to the other. Place the bay again from its host wall.", quoted(&walls)))));
            continue;
        };
        let names = quoted(&chain.iter().map(|f| f.name).collect::<Vec<_>>());
        let front_at = chain
            .iter()
            .position(|w| std::ptr::eq(*w, front))
            .expect("the front is a bay wall");
        // Derived from the model: the host wall runs through both ends of the opening.
        let on_line = |w: &El, p: P| {
            seg_dist(p, w.pts[0], w.pts[1]) <= GEOMETRY.outline_tol_m
                && cross(unit(sub(w.pts[1], w.pts[0])), unit(sub(b, a))).abs() < 0.05
        };
        let Some(parent) = els.iter().find(|w| {
            w.name == host
                && w.level == front.level
                && wall_kind(w).is_some()
                && !is_bay_wall(w)
                && on_line(w, a)
                && on_line(w, b)
        }) else {
            ctx.errors.push(with_fix(IssueFix::PlaceAgain, error("BAY", path, format!("The bay walls {names} do not start and end on their host wall '{host}'. Place the bay again on that wall."))));
            continue;
        };
        if wall_kind(parent) != Some(Kind::External) {
            ctx.errors.push(error("BAY", path, format!("The bay walls {names} project from '{}', which is not an external wall. Place the bay on an external wall.", parent.name)));
            continue;
        }
        // HEMIE builds the bay's glazing from the bay alone: an opening left in the covered
        // part of the parent wall would count twice.
        if let Some(o) = covered_openings(els, parent, a, b).next() {
            ctx.errors.push(error("BAY", o.path(), format!("'{}' is in the part of '{}' that bay {names} covers. Delete '{0}', or move '{0}' to a bay wall.", o.name, parent.name)));
            continue;
        }
        // DESNZ-defined: only bays that start at the base of the parent wall.
        let bases: Option<Vec<f64>> = chain
            .iter()
            .chain([&parent])
            .map(|w| ctx.need(w, "base_height"))
            .collect();
        let Some(bases) = bases else { continue };
        let parent_base = bases[bases.len() - 1];
        if bases
            .iter()
            .any(|b| (b - parent_base).abs() > GEOMETRY.outline_tol_m)
        {
            ctx.errors.push(with_fix(IssueFix::PlaceAgain, error("BAY", path, format!("The bay walls {names} do not start at the base of '{}'. A projection that starts higher or lower than its wall, such as an oriel, cannot be entered. Give the bay walls the base height of the wall.", parent.name))));
            continue;
        }
        // HEMIE's bay is symmetric: a front parallel to the opening, sides tapering equally.
        let along = unit(sub(b, a));
        let (f0, f1) = if dot(sub(front.pts[0], a), along) <= dot(sub(front.pts[1], a), along) {
            (front.pts[0], front.pts[1])
        } else {
            (front.pts[1], front.pts[0])
        };
        let (taper_a, taper_b) = (dot(sub(f0, a), along), dist(a, b) - dot(sub(f1, a), along));
        if cross(unit(sub(f1, f0)), along).abs() >= 0.05
            || (taper_a - taper_b).abs() > GEOMETRY.outline_tol_m
            || taper_a < -GEOMETRY.outline_tol_m
        {
            // method-note: epc-shapes-not-taken
            ctx.errors.push(with_fix(IssueFix::PlaceAgain, error("BAY", path, format!("The bay walls {names} are not symmetric. Give the bay two equal sides, with the front parallel to the wall and no wider than the opening (within {tol} m).", tol = GEOMETRY.outline_tol_m))));
            continue;
        }
        let mut poly = vec![a];
        poly.extend(chain.iter().scan(a, |at, w| {
            *at = w.pts[usize::from(dist(w.pts[0], *at) <= GEOMETRY.outline_tol_m)];
            Some(*at)
        }));
        out.push(Bay {
            level: front.level,
            walls: chain,
            front: front_at,
            a,
            b,
            parent: parent.name,
            poly,
        });
    }
    out
}

/// Whose roof a plane is (`roof_owner`).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum RoofOwner<'e> {
    /// A bay's: its roof, not a building part's.
    Bay,
    /// The building part at this index: a conservatory's roof part over it.
    Part(usize),
    /// A roof part over a bay or conservatory in the model that is not entered (it stops with its
    /// own error, or is left out): the plane goes with it.
    Gone,
    /// A roof part over a part that is not entered and has no error of its own: the part is not
    /// in the model (deleted, or a copy whose part has another id), or `drawn`, its walls are there
    /// but are no part (a conservatory with no tagged floor). `missing_part_roofs` stops it, naming
    /// the roof and the part.
    Missing { part: &'e str, drawn: bool },
}

/// Ours: the one owner of which part a roof plane belongs to. A plane the editor tags as the roof
/// part over a bay or a conservatory (`hemie_bundle.part`) is that part's roof, wherever its middle
/// is (a bay's slopes can run on past the wall into the house roof). Any other plane is a bay's roof
/// when its middle is over the bay; None: the building part under it decides. `conservatory_ids`:
/// each building part's conservatory bundle id (`conservatory_ids`).
pub(super) fn roof_owner<'e>(
    errors: &[ValidationError],
    els: &[El],
    bays: &[Bay],
    conservatory_ids: &[Option<&str>],
    plane: &El<'e>,
) -> Option<RoofOwner<'e>> {
    if bays.iter().any(|b| roofs_bay(b, plane)) {
        return Some(RoofOwner::Bay);
    }
    let part = roof_part_of(plane)?;
    if let Some(i) = conservatory_ids.iter().position(|c| *c == Some(part)) {
        return Some(RoofOwner::Part(i));
    }
    // A part that is not entered goes with its own error, when it has one (on a member,
    // `part_path`); otherwise its roof would be dropped silently.
    let members: BTreeSet<String> = els
        .iter()
        .filter(|e| tag(e).is_some_and(|t| t.id == part && t.kind != "roof"))
        .map(|e| e.path())
        .collect();
    if errors.iter().any(|e| members.contains(&e.path)) {
        return Some(RoofOwner::Gone);
    }
    Some(RoofOwner::Missing {
        part,
        drawn: els.iter().any(|e| {
            tag(e).is_some_and(|t| t.id == part && t.kind != "roof" && t.role.ends_with("-wall"))
        }),
    })
}

/// Ours: a roof part over a part that is not entered, with no error of its own, is no one's roof,
/// and is not dropped silently: one error per part names its planes and the part. A part not in
/// the model is named as its roof's name gives it (the editor names a part's roof "<part> roof").
pub(super) fn missing_part_roofs(ctx: &mut Ctx, els: &[El], missing: &[(&str, bool, &El)]) {
    let parts: BTreeSet<(&str, bool)> = missing.iter().map(|(p, d, _)| (*p, *d)).collect();
    for (part, drawn) in parts {
        let planes: Vec<&El> = missing
            .iter()
            .filter(|(p, _, _)| *p == part)
            .map(|(_, _, e)| *e)
            .collect();
        let roof_id = planes[0]
            .get("hemie_bundle")
            .and_then(|t| t.get("bundle_id"))
            .and_then(Value::as_str);
        let name = if drawn {
            part_name(els, part)
        } else {
            els.iter()
                .filter_map(|e| e.get("hemie_bundle"))
                .filter(|t| t.get("bundle_id").and_then(Value::as_str) == roof_id)
                .find_map(|t| t.get("bundle_name").and_then(Value::as_str))
                .map_or(part, |n| n.strip_suffix(" roof").unwrap_or(n))
                .to_string()
        };
        let names = quoted(&planes.iter().map(|e| e.name).collect::<Vec<_>>());
        let roof = if planes.len() == 1 { "Roof" } else { "Roofs" };
        let is = if planes.len() == 1 { "is" } else { "are" };
        let (path, what) = (
            planes[0].path(),
            format!("{roof} {names} {is} the roof of '{name}', which"),
        );
        ctx.errors.push(if drawn {
            with_fix(IssueFix::PlaceAgain, error("ROOF", path, format!("{what} Vulcan cannot enter as a part. Place the part again from its host wall, and fit its roof.")))
        } else {
            error("ROOF", path, format!("{what} is not in the model. Delete the roof, or draw the part again and fit its roof."))
        });
    }
}

/// A roof plane or party ceiling that is a building part's own: no bay's, and no roof part's
/// over a conservatory (`roof_owner`).
pub(super) fn own_roof(bays: &[Bay], plane: &El) -> bool {
    roof_part_of(plane).is_none() && !bays.iter().any(|b| roofs_bay(b, plane))
}

/// True when `plane` is the bay's roof: by its tag when it has one, else by its middle.
fn roofs_bay(bay: &Bay, plane: &El) -> bool {
    match roof_part_of(plane) {
        Some(part) => bay
            .walls
            .first()
            .and_then(|w| tag(w))
            .is_some_and(|t| t.id == part),
        None => inside(inner_point(&plane.pts), &bay.poly),
    }
}

/// Each bay's walls and the roof planes over it (element paths), with the building part of the
/// wall it projects from.
pub(super) fn bay_members(
    bays: &[Bay],
    walls: &[HemieWall],
    planes: &[&El],
) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    for bay in bays {
        let Some(w) = walls.iter().find(|w| {
            w.source.name == bay.parent
                && w.level == bay.level
                && seg_dist(bay.a, w.a, w.b) <= GEOMETRY.outline_tol_m
                && seg_dist(bay.b, w.a, w.b) <= GEOMETRY.outline_tol_m
        }) else {
            continue;
        };
        out.extend(bay.walls.iter().map(|f| (w.part, f.path())));
        out.extend(
            planes
                .iter()
                .filter(|p| roofs_bay(bay, p))
                .map(|p| (w.part, p.path())),
        );
    }
    out
}

/// Each bay on the HEMIE wall it projects from (`bay_window`). The bay is sent as drawn; HEMIE
/// counts a bay's floor in the floor area on the ground storey only (method-note: epc-upper-bay-floor).
#[allow(clippy::too_many_arguments)]
pub(super) fn attach_bays(
    ctx: &mut Ctx,
    bays: &[Bay],
    walls: &mut [HemieWall],
    parts: &[Part],
    planes: &[&El],
    windows: &[&El],
    doors: &[&El],
    placed: &mut BTreeSet<String>,
) {
    for bay in bays {
        let front = bay.walls[bay.front];
        let (side_a, side_b) = (&bay.walls[..bay.front], &bay.walls[bay.front + 1..]);
        let names = quoted(&bay.walls.iter().map(|f| f.name).collect::<Vec<_>>());
        let Some(wi) = walls.iter().position(|w| {
            w.source.name == bay.parent
                && w.level == bay.level
                && seg_dist(bay.a, w.a, w.b) <= GEOMETRY.outline_tol_m
                && seg_dist(bay.b, w.a, w.b) <= GEOMETRY.outline_tol_m
        }) else {
            ctx.errors.push(error(
                "BAY",
                front.path(),
                format!(
                    "The bay walls {names} are not on the wall '{}' of one building part. Move the bay so that the whole bay is on the wall of one building part.",
                    bay.parent
                ),
            ));
            continue;
        };
        if inside(
            mid(front.pts[0], front.pts[1]),
            &parts[walls[wi].part].storeys[walls[wi].storey_index],
        ) {
            ctx.errors.push(error(
                "BAY",
                front.path(),
                format!(
                    "The bay walls {names} point into the storey. Draw the bay outside its wall."
                ),
            ));
            continue;
        }
        if let Some(d) = doors
            .iter()
            .find(|d| bay.walls.iter().any(|f| d.host() == Some(f.name)))
        {
            ctx.errors.push(with_fix(
                IssueFix::Delete,
                error(
                    "BAY",
                    d.path(),
                    format!(
                        "Door '{}' is in a bay wall, which holds windows only. Delete the door, or move the door to another wall.",
                        d.name
                    ),
                ),
            ));
            continue;
        }
        let hosted = |f: &El| -> Vec<&El> {
            windows
                .iter()
                .copied()
                .filter(|w| w.host() == Some(f.name))
                .collect()
        };
        let labels = |ws: &[&El]| quoted(&ws.iter().map(|w| w.name).collect::<Vec<_>>());
        let fronts = hosted(front);
        if fronts.is_empty() {
            // Place the bay again: that redraws its window.
            ctx.errors.push(with_fix(
                IssueFix::PlaceAgain,
                error(
                    "BAY",
                    front.path(),
                    format!(
                        "Bay front '{}' has no window. Give the bay front a window.",
                        front.name
                    ),
                ),
            ));
            continue;
        }
        let mut bay_value = Map::new();
        for w in &fronts {
            placed.insert(w.name.to_string());
        }
        // HEM:EPC takes the front's windows as one: one construction (owner decision, 10 Dec).
        let front_key = window_construction(ctx, &fronts, true);
        let Some(converted) = fronts
            .iter()
            .map(|w| window(ctx, w, true, Some(&front_key)))
            .collect::<Option<Vec<Value>>>()
        else {
            continue;
        };
        // method-note: epc-bay-approximations
        // HEMIE takes one front window: the front's windows go in as one of their total area.
        let w = match merged_window(converted) {
            Ok(w) => w,
            Err(e) => {
                let names: Vec<&str> = fronts.iter().map(|w| w.name).collect();
                let at = match &e {
                    MergeError::Differ(_, j, _) | MergeError::NoSize(j, _) => *j,
                };
                ctx.errors.push(error(
                    "BAY",
                    fronts[at].path(),
                    e.message(&names, |a, b, d| {
                        bay_windows_differ(
                            &format!("Bay front windows '{a}' and '{b}'"),
                            "bay front",
                            d,
                        )
                    }),
                ));
                continue;
            }
        };
        if fronts.len() > 1 {
            let size = |key: &str| w[key].as_f64().expect("merged windows have a size");
            let (width, height) = (size("width"), size("height"));
            ctx.notices.push(notice(&fronts[0].path(), format!("Bay {names}: front windows {} go in as one window of their total area, {width:.2} × {height:.2} m (approximation).", labels(&fronts))));
        }
        bay_value.insert("front_window".into(), w);
        // method-note: epc-bay-approximations
        // DESNZ-defined: one side window serves both sides, or none. Ours (owner decision, 22 Nov):
        // sides whose windows differ in size, or a window on one side only, are entered with a
        // notice; a bow's side facets' windows are one window of their total area per side.
        if let Some(f) = side_a.iter().chain(side_b).find(|f| hosted(f).len() > 1) {
            ctx.errors.push(with_fix(
                IssueFix::Delete,
                error(
                    "BAY",
                    f.path(),
                    format!(
                        "Bay wall '{}' has {} windows. Give each bay side wall one window, or none.",
                        f.name,
                        hosted(f).len()
                    ),
                ),
            ));
            continue;
        }
        // Both sides share one window, so all their windows one construction.
        let all_sides: Vec<&El> = side_a
            .iter()
            .chain(side_b)
            .flat_map(|f| hosted(f))
            .collect();
        let side_key = (!all_sides.is_empty()).then(|| window_construction(ctx, &all_sides, true));
        // A side's windows, and their one window (`merged_window`).
        let side = |ctx: &mut Ctx, facets: &[&El]| -> Option<Option<(Vec<&El>, Value)>> {
            let ws: Vec<&El> = facets.iter().flat_map(|f| hosted(f)).collect();
            let converted: Vec<Value> = ws
                .iter()
                .map(|w| window(ctx, w, true, side_key.as_deref()))
                .collect::<Option<_>>()?;
            if ws.is_empty() {
                return Some(None);
            }
            match merged_window(converted) {
                Ok(w) => Some(Some((ws, w))),
                Err(e) => {
                    let names: Vec<&str> = ws.iter().map(|w| w.name).collect();
                    let at = match &e {
                        MergeError::Differ(_, j, _) | MergeError::NoSize(j, _) => *j,
                    };
                    ctx.errors.push(error(
                        "BAY",
                        ws[at].path(),
                        e.message(&names, |a, b, d| {
                            bay_windows_differ(
                                &format!("Bay windows '{a}' and '{b}' on one side of the bow"),
                                "two bay sides",
                                d,
                            )
                        }),
                    ));
                    None
                }
            }
        };
        let side_windows = |f: &[&El]| f.iter().flat_map(|f| hosted(f)).count();
        let merged = side_windows(side_a) > 1 || side_windows(side_b) > 1;
        for w in side_a.iter().chain(side_b).flat_map(|f| hosted(f)) {
            placed.insert(w.name.to_string());
        }
        // A side window that does not convert has already said why.
        let (Some(x), Some(y)) = (side(ctx, side_a), side(ctx, side_b)) else {
            continue;
        };
        match (x, y) {
            (None, None) => {}
            (Some((x, wx)), Some((y, wy))) => {
                // The editor's left wall is HEMIE's right side wall (the front's bearing + 90°).
                match shared_side_window(
                    (&labels(&y), wy),
                    (&labels(&x), &wx),
                    "bay",
                    &format!("Bay {names}"),
                ) {
                    Ok((shared, approximated)) => {
                        if let Some(message) = approximated {
                            ctx.notices.push(notice(&x[0].path(), message));
                        }
                        bay_value.insert("side_window".into(), shared);
                    }
                    Err(message) => {
                        ctx.errors.push(error("BAY", x[0].path(), message));
                        continue;
                    }
                }
            }
            (Some((x, mut w)), None) | (None, Some((x, mut w))) => {
                // Half its area in each side: the same glazed area, one window serving both sides.
                let width = w["width"].as_f64().unwrap_or(0.0) / 2.0;
                w["width"] = json!(width);
                let windows = if x.len() > 1 { "windows" } else { "window" };
                ctx.notices.push(notice(&x[0].path(), format!("Bay {names}: side {windows} {} on one side only entered as a window on both sides, each {width:.2} m wide, half its area (approximation).", labels(&x))));
                bay_value.insert("side_window".into(), w);
            }
        }
        // Derived from the model: the bay's depth, front width, opening width and height.
        let along = unit(sub(bay.b, bay.a));
        let front_mid = mid(front.pts[0], front.pts[1]);
        bay_value.insert(
            "bay_depth".into(),
            json!(cross(along, sub(front_mid, bay.a)).abs()),
        );
        bay_value.insert("front_facet_width".into(), json!(front.length()));
        bay_value.insert("full_opening_width".into(), json!(dist(bay.a, bay.b)));
        let heights: Vec<Option<f64>> = bay.walls.iter().map(|f| ctx.eaves(f)).collect();
        let Some(heights) = heights.into_iter().collect::<Option<Vec<f64>>>() else {
            continue;
        };
        if heights
            .iter()
            .any(|h| (h - heights[bay.front]).abs() > GEOMETRY.outline_tol_m)
        {
            ctx.errors.push(error(
                "BAY",
                front.path(),
                format!(
                    "The bay walls {names} have different heights. Give the bay walls one height."
                ),
            ));
            continue;
        }
        // The top bay of a stack: a bay above it has no bay above.
        let top = bays
            .iter()
            .filter(|o| o.poly == bay.poly || inside(inner_point(&bay.poly), &o.poly))
            .map(|o| o.level)
            .max();
        // Derived from the model, as for storey walls: the floor zone sits only between storeys.
        // A bay is part of its host storey's room, so it has a floor zone over it where it has a
        // bay above, or where its host storey has a floor over it.
        let host = &parts[walls[wi].part];
        let host_floor_over = host.floor_over[walls[wi].storey_index];
        bay_value.insert(
            "bay_height".into(),
            json!(super::parts::ceiling_under(
                heights[bay.front],
                top != Some(bay.level) || host_floor_over
            )),
        );
        // Derived from the model: the bay walls' own age band, which HEMIE takes over the part's.
        if let Some(band) = ctx.agreed(&bay.walls, "age_band") {
            bay_value.insert("age_band".into(), band.clone());
        }
        // DESNZ-defined: with no construction of their own, the bay walls take the parent
        // wall's. HEMIE takes one wall construction for a bay: stated U-values that differ go in
        // weighted by each wall's net area (ours, owner decision 10 Dec).
        if bay.walls.iter().any(|f| states_construction(f)) {
            let key =
                ctx.construction_by_area("external_wall", &bay.walls, &[], Some(&["area"]), &[]);
            bay_value.insert("wall_construction".into(), json!(key));
        }
        // Derived from the model: a roof drawn over the bay; none where nothing is drawn (HEMIE
        // takes a bay with no roof). Its type follows the drawn planes; HEMIE simplifies a pitched
        // bay roof to one slope facing out from the wall, at 45°.
        // method-note: epc-bay-approximations
        // A lower bay of a stack takes the roof drawn over it outside the bays above (a bay above
        // narrower than it); HEMIE sizes a bay roof over the whole bay.
        let over: Vec<&El> = planes
            .iter()
            .copied()
            .filter(|p| {
                roofs_bay(bay, p) && !bays.iter().any(|o| o.level > bay.level && roofs_bay(o, p))
            })
            .collect();
        if top != Some(bay.level) {
            if let Some(p) = over.first() {
                ctx.notices.push(notice(&p.path(), format!("Bay {names}: roof {} goes in as a roof over the whole bay, also where the bay above covers it (approximation).", quoted(&over.iter().map(|p| p.name).collect::<Vec<_>>()))));
            }
        }
        let flat = over.iter().filter(|p| p.num("pitch") == Some(0.0)).count();
        let construction_type = match (flat, over.len()) {
            (_, 0) => None,
            (f, n) if f == n => Some("mini_flat_roof"),
            (0, _) => Some("mini_pitched_roof"),
            _ => {
                ctx.errors.push(error("BAY", over[0].path(), format!("The bay roof {} is part flat and part pitched. Draw the bay roof all flat or all pitched.", quoted(&over.iter().map(|p| p.name).collect::<Vec<_>>()))));
                continue;
            }
        };
        // method-note: epc-bay-roof
        // HEMIE's pitched bay roof is one slope facing out from the wall, at its own 45° (it takes
        // no pitch; owner decision, 28 Nov: no notice). Any other shape (a hip) is entered as that
        // one slope, with a notice. HEMIE takes the bay from its sizes, with its ceiling at the bay's head,
        // so the walls that close a bay roof over the house wall head are left out; the method
        // note `epc-bay-approximations` and the guide say so, with no notice (owner decision, 28 Nov).
        if construction_type == Some("mini_pitched_roof") {
            let facing = front.num("orientation360");
            let taken = matches!(&over[..], [p]
                    if p.num("orientation360").zip(facing).is_some_and(|(o, f)| crate::shared_tables::same_way(bearing_gap(o, f))));
            if !taken {
                let slopes = if over.len() == 1 {
                    "roof of 1 slope".to_string()
                } else {
                    format!("roof of {} slopes", over.len())
                };
                ctx.notices.push(notice(&over[0].path(), format!("Bay {names}: {slopes} entered as one slope facing out from the wall (approximation).")));
            }
        }
        if let Some(t) = construction_type {
            let key = ctx.construction(t, &over, &[]);
            bay_value.insert("roof_construction".into(), json!(key));
        }
        // method-note: epc-bay-approximations
        // A bow: its front facet the front, the chords from the opening's ends to it the sides
        // (DESNZ-defined: depth, front facet and opening width).
        if bay.walls.len() > 3 {
            let windows = if merged {
                ", each side's windows as one window of their total area"
            } else {
                ""
            };
            // The front starts at the outline's corner `front` (the outline runs from `a`).
            let chord = dist(bay.a, bay.poly[bay.front]);
            ctx.notices.push(notice(&front.path(), format!("Bay {names}: {}-facet bow entered as a canted bay: front '{}' ({:.2} m), sides {chord:.2} m from the opening ends to the front{windows} (approximation).", bay.walls.len(), front.name, front.length())));
        }
        walls[wi]
            .value
            .insert("bay_window".into(), Value::Object(bay_value));
    }
}

// ---------------------------------------------------------------------------------------------
// Conservatories

/// The conservatory bundle's ground floor under a building part, when it is a conservatory.
fn conservatory_floor<'s, 'e>(els: &'s [El<'e>], part: &Part) -> Option<&'s El<'e>> {
    // A part stacked over the conservatory's plan cell (`parts::column`) is not on its floor.
    if part.bottom > 0 {
        return None;
    }
    let interior = interior_point(&part.poly);
    els.iter().find(|e| {
        e.ty == "BuildingElementGround"
            && e.pts.len() >= 3
            && inside(interior, &e.pts)
            && tag(e).is_some_and(|t| t.kind == "conservatory")
    })
}

/// Each building part's conservatory bundle id, for the parts that are conservatories.
pub(super) fn conservatory_ids<'e>(els: &[El<'e>], parts: &[Part]) -> Vec<Option<&'e str>> {
    parts
        .iter()
        .map(|part| {
            conservatory_floor(els, part)
                .and_then(|g| tag(g))
                .map(|t| t.id)
        })
        .collect()
}

/// Which building parts are conservatories: their ground floor is a conservatory bundle's.
/// Separated and unheated ones are already left out (`left_out`). Each is named as the editor names it,
/// and a name the main part or another conservatory has is refused: a building part's name is its key.
pub(super) fn conservatories(ctx: &mut Ctx, els: &[El], parts: &[Part]) -> Vec<Option<String>> {
    let mut named: BTreeMap<String, &str> = BTreeMap::new();
    parts
        .iter()
        .enumerate()
        .map(|(i, part)| {
            let g = conservatory_floor(els, part)?;
            // The part takes the conservatory's name, as the editor shows it.
            let name = part_name(els, tag(g).expect("conservatory floor").id);
            // DESNZ-defined: a conservatory is one storey on a slab or suspended floor.
            if part.top > 0 {
                ctx.errors.push(with_fix(IssueFix::Detach, error("CONSERVATORY", g.path(), format!("Conservatory '{name}' has {} storeys. A conservatory is a single storey. Remove what is drawn over the conservatory, or detach the conservatory: its walls and floor then become part of the dwelling.", part.top + 1))));
            }
            if !matches!(g.text("floor_type"), Some("Slab_no_edge_insulation" | "Slab_edge_insulation" | "Suspended_floor")) {
                ctx.errors.push(error("CONSERVATORY", format!("{}/floor_type", g.path()), format!("Conservatory floor '{}' is not a slab or suspended floor. Give the floor one of those floor types.", g.name)));
            }
            // The reference part is "Main" whatever it is.
            if i > 0 {
                let host = tag(g).expect("conservatory floor").host;
                if name == crate::hemie::MAIN_PART {
                    ctx.errors.push(error("CONSERVATORY", g.path(), format!("Conservatory '{name}' on wall '{host}' has the name of the main building part. Give the conservatory another name.")));
                } else if let Some(other) = named.insert(name.clone(), host) {
                    ctx.errors.push(error("CONSERVATORY", g.path(), format!("The conservatories on walls '{other}' and '{host}' are both named '{name}'. Give each its own name.")));
                }
            }
            Some(name)
        })
        .collect()
}

/// The editor's name for an opening type (`model_file_words.json`, which `hemieBundles.ts` reads too).
fn opening_type_label(window_type: &str) -> &str {
    crate::shared_tables::MODEL_FILE
        .window_opening_types
        .iter()
        .find(|(value, _)| value == window_type)
        .map_or(window_type, |(_, label)| label)
}

/// Opening type of the glazing in a conservatory wall or roof, which must be measured. Derived
/// from the model; a glazing (or section) with no opening type stated takes DESNZ's default,
/// closed (the editor's opening type shows it as the default).
fn glazing(ctx: &mut Ctx, glazing: &[&El], allowed: Option<&[&str]>, owner: &El) -> Option<String> {
    let types: BTreeSet<&str> = glazing
        .iter()
        .flat_map(|w| {
            let sections = w
                .get("window_sections")
                .and_then(Value::as_array)
                .filter(|s| !s.is_empty());
            match sections {
                Some(sections) => sections
                    .iter()
                    .map(|s| {
                        s.get("window_type")
                            .and_then(Value::as_str)
                            .unwrap_or("closed")
                    })
                    .collect(),
                None => vec!["closed"],
            }
        })
        .collect();
    let names = quoted(&glazing.iter().map(|w| w.name).collect::<Vec<_>>());
    let window_type = match types.iter().collect::<Vec<_>>()[..] {
        [t] if allowed.is_none_or(|a| a.contains(t)) => t.to_string(),
        _ => {
            ctx.errors.push(error("CONSERVATORY", owner.path(), format!("The glazing {names} of conservatory element '{}' opens as {}. A conservatory wall or roof takes one opening type{}. Choose the right opening type on the window that differs. Vulcan then gives the other windows the same.", owner.name, quoted(&types.into_iter().map(opening_type_label).collect::<Vec<_>>()), allowed.map(|a| format!(": {}", quoted(&a.iter().copied().map(opening_type_label).collect::<Vec<_>>()))).unwrap_or_default())));
            return None;
        }
    };
    glazed_area(ctx, glazing)?;
    Some(window_type)
}

/// The security risk of a conservatory wall's glazing, one for the wall: each glazing's, as a
/// window's (`security::security_risk`). Only a wall takes one: HEMIE enters a conservatory roof's
/// glazing as no security risk (`glazed_model`).
fn wall_security_risk(ctx: &mut Ctx, glazing: &[&El], owner: &El) -> Option<Option<bool>> {
    let names = quoted(&glazing.iter().map(|w| w.name).collect::<Vec<_>>());
    let risks: BTreeSet<bool> = glazing
        .iter()
        .filter_map(|w| super::security::security_risk(ctx, w))
        .collect();
    if risks.len() > 1 {
        ctx.errors.push(error(
            "CONSERVATORY",
            owner.path(),
            format!(
                "The glazing {names} of conservatory wall '{}' differs in security risk. HEM:EPC takes one security risk for the whole wall. Choose the right security risk on the window that differs. Vulcan then gives the other windows the same.",
                owner.name
            ),
        ));
        return None;
    }
    Some(risks.into_iter().next())
}

/// The summed width × height of the glazing; a missing measurement is an error.
fn glazed_area(ctx: &mut Ctx, glazing: &[&El]) -> Option<f64> {
    let areas: Option<Vec<f64>> = glazing
        .iter()
        .map(|w| Some(ctx.need(w, "width")? * ctx.need(w, "height")?))
        .collect();
    Some(areas?.iter().sum())
}

/// The wall a bundle stands on, as the editor finds it (`hemieBundleHost`): the wall its anchor's
/// tag names, else its anchor's parent element; never a strip the editor split off over a part.
fn host_wall<'s, 'e>(els: &'s [El<'e>], anchor: &El) -> Option<&'s El<'e>> {
    let named = |name: &str| {
        els.iter()
            .find(|e| e.name == name && wall_kind(e).is_some() && tag(e).is_none() && !is_strip(e))
    };
    tag(anchor)
        .and_then(|t| named(t.host))
        .or_else(|| anchor.text("parent_element").and_then(named))
}

/// A conservatory's eaves height above 0: the one it states, else its host wall's height, as the
/// editor draws its walls (derived from the model; `true` when derived).
fn conservatory_eaves(els: &[El], id: &str) -> Option<(f64, bool)> {
    let front = member(els, id, "front-wall")?;
    let stated = editor_parameters(front)
        .and_then(|p| p.get("wallHeight"))
        .and_then(Value::as_f64);
    let (height, derived) = match stated {
        Some(h) => (h, false),
        None => (host_wall(els, front)?.num("height")?, true),
    };
    (height > 0.0).then_some((height, derived))
}

/// `x` with float noise removed (to 1e-9), not rounded to a precision: what the user gave stays.
fn denoise(x: f64) -> f64 {
    (x * 1e9).round() / 1e9
}

/// The glazed share of a wall under eaves `height` above a dwarf wall: 1 − dwarf ÷ height.
fn share_above_dwarf_wall(dwarf: f64, height: f64) -> f64 {
    denoise(1.0 - dwarf / height)
}

/// The glazed share of a conservatory's walls (each but one whose glazing the user sized) under
/// eaves `height`: above its dwarf wall, or the wall glazing fraction a file saved before the dwarf
/// wall states, taken as stated. Err: the conservatory's fault, which `conservatory_hosts` reports
/// once.
fn dwarf_wall_share(els: &[El], id: &str, height: f64) -> Result<f64, String> {
    let name = part_name(els, id);
    let parameters = member(els, id, "front-wall").and_then(|a| editor_parameters(a));
    let number = |k: &str| parameters.and_then(|p| p.get(k)).and_then(Value::as_f64);
    if let Some(f) = number("wallGlazingFraction") {
        return if f > 0.0 && f <= 1.0 {
            Ok(f)
        } else {
            Err(format!("Conservatory '{name}' states a wall glazing fraction of {f}. Give '{name}' a dwarf wall from 0 m to below its eaves height ({height} m)."))
        };
    }
    let Some(dwarf) = number("dwarfWallHeight") else {
        return Err(format!(
            "Conservatory '{name}' states no dwarf wall height. Give '{name}' a dwarf wall height."
        ));
    };
    let share = share_above_dwarf_wall(dwarf, height);
    if share > 0.0 && share <= 1.0 {
        Ok(share)
    } else {
        Err(format!("Conservatory '{name}' has a dwarf wall of {dwarf} m. Give the dwarf wall a height from 0 m to below the eaves height ({height} m)."))
    }
}

/// The roof glazing fraction the conservatory states on its anchor: above 0 and up to 1. HEMIE
/// takes the glazed share of a conservatory roof as an input, which the user states. (A file saved
/// before the fraction was asked takes it from its rooflights when the editor opens it.)
fn stated_roof_fraction(ctx: &mut Ctx, els: &[El], member_el: &El, id: &str) -> Option<f64> {
    let name = part_name(els, id);
    let value = member(els, id, "front-wall")
        .and_then(|a| editor_parameters(a))
        .and_then(|p| p.get("roofGlazingFraction"))
        .and_then(Value::as_f64);
    match value {
        Some(f) if f > 0.0 && f <= 1.0 => Some(f),
        Some(f) => {
            ctx.errors.push(error(
                "CONSERVATORY",
                format!("{}/roofGlazingFraction", member_el.path()),
                format!("Conservatory '{name}' states a roof glazed share of {f}. Give the roof glazed share a value above 0 and up to 1."),
            ));
            None
        }
        None => {
            ctx.errors.push(error(
                "CONSERVATORY",
                format!("{}/roofGlazingFraction", member_el.path()),
                format!("Conservatory '{name}' states no roof glazed share. Give '{name}' a roof glazed share."),
            ));
            None
        }
    }
}

/// A conservatory wall's glazed share, which HEMIE enters per wall. The one owner of the rule.
/// A wall whose glazing the user sized: the glazing's area over the wall's length (`length`) ×
/// eaves height, which must be at most 1. Any other wall: the conservatory's `dwarf_wall_share`.
/// None, with its error, when a conservatory input is missing: `conservatory_hosts` reports that
/// once for the conservatory.
fn wall_glazing_fraction(
    ctx: &mut Ctx,
    els: &[El],
    wall: &El,
    id: &str,
    glazed: &[&El],
    length: f64,
) -> Option<f64> {
    let (height, _) = conservatory_eaves(els, id)?;
    if !glazed.iter().any(|w| tag(w).is_some_and(|t| t.sized)) {
        return dwarf_wall_share(els, id, height).ok();
    }
    let area = glazed_area(ctx, glazed)?;
    let share = denoise(area / (length * height));
    if share > 0.0 && share <= 1.0 {
        return Some(share);
    }
    ctx.errors.push(error(
        "CONSERVATORY",
        wall.path(),
        format!("The glazing of conservatory wall '{}' is {} m², more than the wall's {} m² up to the eaves. Make the glazing smaller.", wall.name, denoise(area), denoise(length * height)),
    ));
    None
}

/// The walls of each conservatory part as HEMIE conservatory walls.
pub(super) fn conservatory_walls(
    ctx: &mut Ctx,
    els: &[El],
    conservatory: &[bool],
    walls: &mut [HemieWall],
    windows: &[&El],
    doors: &[&El],
    placed: &mut BTreeSet<String>,
) {
    for wi in 0..walls.len() {
        if !conservatory[walls[wi].part] {
            continue;
        }
        let source = walls[wi].source;
        let kind = wall_kind(source).expect("wall");
        // The edge of the host wall nearest each opening, as for storey walls.
        let nearest = |o: &El| {
            let m = o.plan_mid();
            walls
                .iter()
                .enumerate()
                .filter(|(_, w)| w.source.name == source.name)
                .min_by(|(_, x), (_, y)| seg_dist(m, x.a, x.b).total_cmp(&seg_dist(m, y.a, y.b)))
                .map(|(i, _)| i)
        };
        let glazed: Vec<&El> = windows
            .iter()
            .copied()
            .filter(|w| w.host() == Some(source.name) && nearest(w) == Some(wi))
            .collect();
        // method-note: epc-conservatory-door. DESNZ-defined: solid doors are not entered in a
        // conservatory wall. A Vulcan door row carries no glazing; a glazed door's glass is part of
        // the wall glazing. The editor's Door tool refuses one on an existing building; an
        // imported model with one stops here with its fix.
        for d in doors
            .iter()
            .filter(|d| d.host() == Some(source.name) && nearest(d) == Some(wi))
        {
            placed.insert(d.name.to_string());
            ctx.errors.push(with_fix(IssueFix::Delete, error("CONSERVATORY", d.path(), format!("'{}' is a door in conservatory wall '{}'. A conservatory wall takes no door. Delete the door. The wall is glass above its dwarf wall, set on the conservatory.", d.name, source.name))));
        }
        for w in &glazed {
            placed.insert(w.name.to_string());
        }
        // The glazing is the bundle's own (its `*-glazing` members): a window drawn by hand on a
        // conservatory wall has no place in HEMIE, which glazes the wall by a fraction.
        if let Some(w) = glazed
            .iter()
            .find(|w| !tag(w).is_some_and(|t| t.role.ends_with("-glazing")))
        {
            ctx.errors.push(with_fix(IssueFix::Delete, error("CONSERVATORY", w.path(), format!("'{}' is a window drawn on conservatory wall '{}'. A conservatory wall is glazed by its glazing fraction, not by windows. Delete the window. The conservatory's dwarf wall sets the glazing of its walls.", w.name, source.name))));
            continue;
        }
        let Some(t) = tag(source) else {
            ctx.errors.push(error("CONSERVATORY", source.path(), format!("'{}' is in a conservatory but is not one of its parts. Delete '{0}', or place the conservatory again.", source.name)));
            continue;
        };
        let length = dist(walls[wi].a, walls[wi].b);
        let Some(fraction) = wall_glazing_fraction(ctx, els, source, t.id, &glazed, length) else {
            continue;
        };
        if glazed.is_empty() {
            // method-note: epc-shapes-not-taken
            ctx.errors.push(with_fix(IssueFix::PlaceAgain, error("CONSERVATORY", source.path(), format!("Conservatory wall '{}' has no glazing to take the glazing construction from. Place '{}' again.", source.name, part_name(els, t.id)))));
            continue;
        }
        let Some(window_type) =
            glazing(ctx, &glazed, Some(&CONSERVATORY_WALL_WINDOW_TYPES), source)
        else {
            continue;
        };
        let Some(risk) = wall_security_risk(ctx, &glazed, source) else {
            continue;
        };
        // HEMIE takes the close shading of a conservatory wall's glazing on the wall, as one
        // glazed element: its windows take the same.
        let shades: Vec<Value> = glazed
            .iter()
            .map(|w| {
                let mut v = json!({});
                shading::close(ctx, w, &mut v);
                v
            })
            .collect();
        if shades.iter().any(|v| *v != shades[0]) {
            ctx.errors.push(error("CONSERVATORY", source.path(), format!("The glazing {} of conservatory wall '{}' differs in close shading (overhang, side fins, obstacle). HEM:EPC takes one close shading for the whole wall. Choose the right close shading on the window that differs. Vulcan then gives the other windows the same.", quoted(&glazed.iter().map(|w| w.name).collect::<Vec<_>>()), source.name)));
            continue;
        }
        let value = &mut walls[wi].value;
        if let Some(Value::Object(shade)) = shades.into_iter().next() {
            value.extend(shade);
        }
        if let Some(band) = source.get("age_band") {
            value.insert("age_band".into(), band.clone());
        }
        value.insert("wall_type".into(), json!("conservatory"));
        value.insert("wall_exposure_type".into(), json!(kind.wall_type()));
        value.insert("glazing_fraction".into(), json!(fraction));
        value.insert("window_type".into(), json!(window_type));
        if let Some(risk) = risk {
            value.insert("is_security_risk".into(), json!(risk));
        }
        if kind == Kind::Sheltered {
            match source.text("adjacent_space_type") {
                Some(space) => {
                    walls[wi].value.insert("adjacent_space_type".into(), json!(space));
                }
                None => ctx.errors.push(error("CONSERVATORY", format!("{}/adjacent_space_type", source.path()), format!("Sheltered conservatory wall '{}' does not state the unheated space it borders. Choose its unheated space type.", source.name))),
            }
        }
        let key = window_construction(ctx, &glazed, kind == Kind::External);
        walls[wi]
            .value
            .insert("glazing_construction".into(), json!(key));
        if fraction < 1.0 {
            let construction_type = match kind {
                Kind::External => "external_wall",
                Kind::Party => "party_wall",
                Kind::Sheltered => "sheltered_wall",
            };
            let key = ctx.construction(construction_type, &[source], &[]);
            walls[wi]
                .value
                .insert("opaque_construction".into(), json!(key));
        }
    }
}

/// A conservatory's roof. Derived from the model: type, slopes and
/// glazing from the drawn planes and their rooflights; length and width are left to HEMIE, from
/// the footprint (DESNZ default). The planes are the roof part over it (the editor's roof owner),
/// or, in a file saved before, its own. HEMIE takes flat, one slope or two opposite slopes; any
/// other pitched roof (hipped, a lean-to with hip ends) is entered as the nearest of those, with a
/// notice. A roof both flat and pitched, or no roof, stops with its fix.
#[allow(clippy::too_many_arguments)]
pub(super) fn conservatory_roof(
    ctx: &mut Ctx,
    els: &[El],
    planes: &[&El],
    windows: &[&El],
    part: &str,
    top_ring: &[P],
    orient: &dyn Fn(P) -> f64,
    gables: &[(&El, Kind, P, P)],
    placed: &mut BTreeSet<String>,
) -> Option<Value> {
    // The conservatory: its walls' tag (a roof part's planes carry the part they roof).
    let front = gables.iter().find_map(|(w, ..)| {
        tag(w)
            .filter(|t| t.role == "front-wall")
            .map(|t| (*w, t.id))
    });
    let Some(first) = planes.first() else {
        // On the front wall, which holds the conservatory's fields and opens its part editor.
        ctx.errors.push(error(
            "CONSERVATORY",
            front.map_or_else(|| "/Zone".into(), |(w, _)| w.path()),
            format!("Conservatory '{part}' has no roof drawn over it. Draw its roof."),
        ));
        return None;
    };
    let flat = planes
        .iter()
        .filter(|p| p.num("pitch") == Some(0.0))
        .count();
    if flat != 0 && flat != planes.len() {
        ctx.errors.push(error("CONSERVATORY", first.path(), format!("Conservatory '{part}' has flat and pitched roof planes. Draw its roof all flat or all pitched.")));
        return None;
    }
    let lights: Vec<&El> = windows
        .iter()
        .copied()
        .filter(|w| planes.iter().any(|p| w.host() == Some(p.name)))
        .collect();
    for w in &lights {
        placed.insert(w.name.to_string());
        let mut shade = json!({});
        shading::close(ctx, w, &mut shade);
        if shade.as_object().is_some_and(|o| !o.is_empty()) {
            ctx.errors.push(error("CONSERVATORY", w.path(), format!("Rooflight '{}' of conservatory '{part}' states close shading. An existing building's conservatory roof takes none. Remove the close shading.", w.name)));
        }
    }
    let Some((front, id)) = front else {
        ctx.errors.push(with_fix(IssueFix::PlaceAgain, error("CONSERVATORY", first.path(), format!("Conservatory '{part}' has lost its front wall. Place the conservatory again from its host wall."))));
        return None;
    };
    // Its roof glazing is drawn from the stated share: a missing share is the one fault to name.
    // Named on the front wall, which holds the conservatory's fields, as its other faults are.
    let fraction = stated_roof_fraction(ctx, els, front, id)?;
    if lights.is_empty() {
        // method-note: epc-shapes-not-taken
        ctx.errors.push(with_fix(IssueFix::PlaceAgain, error("CONSERVATORY", first.path(), format!("The roof of conservatory '{part}' has no glazing to take the glazing construction from. Place '{part}' again."))));
        return None;
    }
    let window_type = glazing(ctx, &lights, None, first)?;
    let mut measured = sloped_measurements(ctx, planes)?;
    // Derived from the model: a plane's area is exported net of its glazing, so the drawn plane
    // is that area plus the glazing's.
    for (m, plane) in measured.iter_mut().zip(planes) {
        let hosted: Vec<&El> = lights
            .iter()
            .copied()
            .filter(|w| w.host() == Some(plane.name))
            .collect();
        m.area += glazed_area(ctx, &hosted)?;
    }
    let area: f64 = measured.iter().map(|m| m.area).sum();
    let key = window_construction(ctx, &lights, true);
    let mut roof = ctx.with_age_band(
        planes,
        json!({"glazing_fraction": fraction, "window_type": window_type, "glazing_construction": key}),
    );
    let opaque_type = if flat > 0 {
        "flat_roof"
    } else {
        "heated_pitched_roof"
    };
    if fraction < 1.0 {
        roof["opaque_construction"] = json!(ctx.construction(opaque_type, planes, &[]));
    }
    if flat > 0 {
        roof["roof_type"] = json!("Conservatory Flat");
        return Some(roof);
    }
    // Sides from the planes' own orientations, as for a loft roof.
    let sides = slope_sides(measured.iter().map(|m| m.orientation));
    let i = largest(&measured);
    let main = &measured[i];
    // DESNZ-defined: one, or two opposite, slopes. Ours (owner decision, 22 Nov): any other roof is
    // entered as two when a plane faces away from the largest, else as one slope facing down the
    // planes' area-weighted downslope direction, with a notice.
    let opposite = measured
        .iter()
        .any(|m| bearing_gap(m.orientation, main.orientation) > slope_away());
    let pitch_type = if opposite { "dual" } else { "mono" };
    let facing = if opposite {
        main.orientation
    } else {
        let (east, north) = measured.iter().fold((0.0, 0.0), |(e, n), m| {
            let b = m.orientation.to_radians();
            (e + m.area * b.sin(), n + m.area * b.cos())
        });
        east.atan2(north).to_degrees().rem_euclid(360.0)
    };
    // HEMIE's slope orientation is the ring's; the gables are found square to the ridge as drawn,
    // the largest plane's own rectangle (as for a room in the roof).
    let (slope_orientation, _) = slope(top_ring, facing, orient);
    let (_, u) = slope(&planes[i].pts, facing, orient);
    // ours, as for loft roofs: the area-weighted mean pitch.
    let pitch = measured.iter().map(|m| m.area * m.pitch).sum::<f64>() / area;
    let taken = matches!(sides.as_slice(), [_])
        || matches!(sides.as_slice(), [a, b] if bearing_gap(*a, *b) > slope_away());
    if !taken {
        // method-note: epc-roof-dual-pitch
        let form = if opposite {
            "a dual pitch roof".to_string()
        } else {
            format!("a mono pitch roof facing {}", compass(facing))
        };
        ctx.notices.push(notice(&first.path(), format!("Conservatory '{part}': HEM:EPC takes the roof of {} slopes as {form}, at {pitch:.1}°, the average pitch of its slopes, weighted by area.", planes.len())));
    }
    rectangularity_notice(ctx, part, &first.path(), top_ring);
    // Derived from the model: an exposed gable is a profiled external wall across the ridge at
    // that end; left and right face the slope orientation.
    let centre = centroid(top_ring);
    let left = [-u[1], u[0]];
    let gable_at = |toward: P| {
        gables.iter().any(|(w, kind, a, b)| {
            *kind == Kind::External
                && w.has_profile()
                && across_ridge(*a, *b, u)
                && dot(sub(mid(*a, *b), centre), toward) > 0.0
        })
    };
    roof["roof_type"] = json!("Conservatory Pitched");
    roof["pitch_type"] = json!(pitch_type);
    roof["slope_orientation"] = json!(slope_orientation);
    // HEMIE's blank pitch (`engine_facts` `conservatory_pitch`, 20°). The editor draws a blank pitch at 20° and leaves it
    // out (a roof part's `pitch_choice`; `roofPitch` on a conservatory saved before roofs were
    // roof parts); a chosen pitch, or planes re-pitched by hand, are sent.
    let roof_part = planes.iter().any(|p| roof_part_of(p) == Some(id));
    let typed = (pitch - crate::engine_facts::defaults().conservatory_pitch).abs() > 0.5
        || if roof_part {
            planes.iter().any(|p| {
                p.get("hemie_bundle")
                    .and_then(|t| t.get("pitch_choice"))
                    .is_some_and(|c| !c.is_null())
            })
        } else {
            editor_parameters(front).is_none_or(|p| p.contains_key("roofPitch"))
        };
    if typed {
        roof["pitch"] = json!(pitch);
    }
    let (left, right) = (gable_at(left), gable_at(scale(left, -1.0)));
    roof["is_external_left_gable_wall"] = json!(left);
    roof["is_external_right_gable_wall"] = json!(right);
    // HEMIE builds an exposed gable of a conservatory roof as wholly glazed, with no input for
    // its glazing; the drawing's gable glazing does not reach it.
    if left || right {
        ctx.notices.push(notice(&front.path(), format!("Conservatory '{part}': HEM:EPC treats the triangle of each exposed gable above the eaves as fully glazed, whatever is drawn there.")));
    }
    Some(roof)
}

// ---------------------------------------------------------------------------------------------
// Box in the roof

/// DESNZ-defined: a box-shaped room set within a pitched roof is not covered. Ours: how
/// a box room is recognised, a top floor standing clear of the walls below (it may touch them at
/// a corner, but no wall of it lies along one) under an unheated pitched roof.
pub(super) fn box_in_roof(
    ctx: &mut Ctx,
    rings: &[Vec<P>],
    top_walls: &[&El],
    planes: &[&El],
) -> bool {
    // The top storey, and the nearest storey with walls under it (a floor between may have none).
    let Some((top, below)) = rings.split_last() else {
        return false;
    };
    let Some(lower) = below.iter().rev().find(|r| !r.is_empty()) else {
        return false;
    };
    let along = |(a, b): (P, P)| {
        [a, mid(a, b), b]
            .iter()
            .all(|p| boundary_dist(*p, lower) <= GEOMETRY.outline_tol_m)
    };
    let clear = top.iter().all(|p| inside_or_on(*p, lower)) && !edges(top).any(along);
    let under_roof = planes.iter().any(|p| {
        p.num("pitch").is_some_and(|x| x > 0.0)
            && p.flag("is_unheated_pitched_roof")
            && inside_or_on(inner_point(top), &p.pts)
    });
    if clear && under_roof {
        ctx.errors.push(error("BOX_ROOM", top_walls[0].path(), format!("The top floor ({}) is a box room in the roof: a room inside a pitched roof, clear of the walls below. HEM:EPC does not take a box room in the roof yet.", quoted(&top_walls.iter().map(|w| w.name).collect::<Vec<_>>()))));
    }
    clear && under_roof
}

#[cfg(test)]
mod tests {
    use super::super::tests::*;
    use super::*;

    const WINDOW: &str = r#"HEMIE_construction_window,"{""frame_material"":""wood"",""glazing_type"":""double"",""glazing_gap"":""16"",""areal_heat_capacity"":0}""#;

    fn settings() -> String {
        format!("{SETTINGS}\n{WINDOW}")
    }

    #[allow(clippy::too_many_arguments)]
    fn opening(
        name: &str,
        host: &str,
        level: i64,
        a: P,
        b: P,
        width: f64,
        height: f64,
        extra: &str,
    ) -> String {
        format!(
            "{name},Z,BuildingElementTransparent,1,90,{width},{height},0,1,FALSE,FALSE,{host},\"{},{},{level}|{},{},{level}\",\"{extra}\"",
            a[0], a[1], b[0], b[1]
        )
    }

    const SECTIONS: &str = r#"{""window_sections"":[{""window_type"":""full opening""}]}"#;

    /// A member of an editor bundle: its `hemie_bundle` tag, CSV-escaped extra_json.
    fn member(kind: &str, role: &str, host: &str, extra: &str) -> String {
        format!(
            r#"{{""hemie_bundle"":{{""kind"":""{kind}"",""bundle_id"":""{kind}-1"",""role"":""{role}"",""host_wall"":""{host}""{extra}}}}}"#
        )
    }

    fn cell(extra: String) -> String {
        format!("\"{extra}\"")
    }

    fn bay(role: &str) -> String {
        cell(member("bay", role, "W00", ""))
    }

    /// A two-storey box with a ground-floor bay bundle on its south wall, W00.
    fn bay_house(side_windows: &[String]) -> String {
        let mut exposed: Vec<String> = box_walls(&BOX, &[0, 1]);
        exposed.push(wall("Bay W", 0, [5.0, 0.0], [5.3, -0.6], 2.8) + bay("left-wall").as_str());
        // The front wall is the bundle's anchor, a child of the host wall.
        exposed.push(
            wall("Bay S", 0, [5.3, -0.6], [6.7, -0.6], 2.8).replace(",,\"", ",W00,\"")
                + bay("front-wall").as_str(),
        );
        exposed.push(wall("Bay E", 0, [6.7, -0.6], [7.0, 0.0], 2.8) + bay("right-wall").as_str());
        exposed.push(opening(
            "Bay window",
            "Bay S",
            0,
            [5.4, -0.6],
            [6.6, -0.6],
            1.2,
            1.3,
            SECTIONS,
        ));
        exposed.extend(side_windows.iter().cloned());
        exposed.push(
            plane(
                "Bay roof",
                1,
                &[[5.0, 0.0], [5.3, -0.6], [6.7, -0.6], [7.0, 0.0]],
                0.0,
                0.0,
                false,
            ) + bay("roof").as_str(),
        );
        exposed.extend(gable_roof());
        let ground = format!(
            "{}\nBay floor,Z,BuildingElementGround,1.02,Slab_no_edge_insulation,\"5,0,0|5.3,-0.6,0|6.7,-0.6,0|7,0,0\",{}",
            ground(&BOX).replace("floor_type,coords", "floor_type,coords,extra_json"),
            bay("floor")
        );
        csv(&settings(), &exposed, &ground)
    }

    #[test]
    fn a_bay_bundle_is_a_bay_window_on_its_host_wall_with_a_flat_bay_roof() {
        let (model, errors, notices) = run(&bay_house(&[]));
        assert!(errors.is_empty(), "{errors:#?}");
        // HEMIE insulates a bay roof only by its stated thickness.
        assert!(notices.iter().any(|n| n
            .message
            .starts_with("Bay roof 'Bay roof' states no insulation thickness")));
        // One not known is as built: there is nothing to say.
        let unknown = bay_house(&[]).replace(
            "IsExistingBuilding,TRUE",
            "IsExistingBuilding,TRUE\nHEMIE_construction_mini_flat_roof,\"{\"\"insulation_location\"\":\"\"unknown\"\"}\"",
        );
        let (as_built, errors, said) = run(&unknown);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(as_built, model);
        assert!(!said.iter().any(|n| n.message.starts_with("Bay roof")));
        // A thickness with no location is still no insulation to HEMIE, so it stops.
        let thick = bay_house(&[]).replace(
            "IsExistingBuilding,TRUE",
            "IsExistingBuilding,TRUE\nHEMIE_construction_mini_flat_roof,\"{\"\"insulation_thickness\"\":100}\"",
        );
        let (_, errors, _) = run(&thick);
        assert!(
            errors
                .iter()
                .any(|e| e.path.ends_with("/Bay roof/insulation_location")
                    && e.message.contains("no insulation location")),
            "{errors:#?}"
        );
        let main = &model["Zone"]["building_parts"]["Main"];
        assert_eq!(
            model["Zone"]["building_parts"].as_object().unwrap().len(),
            1
        );
        let walls = main["walls"].as_array().unwrap();
        let with_bay: Vec<&Value> = walls
            .iter()
            .filter(|w| w.get("bay_window").is_some())
            .collect();
        assert_eq!(with_bay.len(), 1, "{walls:#?}");
        let bay = &with_bay[0]["bay_window"];
        assert!(
            (bay["bay_depth"].as_f64().unwrap() - 0.6).abs() < 1e-9,
            "{bay}"
        );
        assert!((bay["front_facet_width"].as_f64().unwrap() - 1.4).abs() < 1e-9);
        assert!((bay["full_opening_width"].as_f64().unwrap() - 2.0).abs() < 1e-9);
        // Its own roof is no floor, but the bay is part of its host's room: drawn to the floor
        // above the two-storey host, it takes the host storey's 2.55 m ceiling.
        assert!((bay["bay_height"].as_f64().unwrap() - 2.55).abs() < 1e-9);
        assert_eq!(bay["roof_construction"], "mini_flat_roof");
        assert_eq!(bay["front_window"]["width"], 1.2);
        assert!(bay.get("side_window").is_none() && bay.get("wall_construction").is_none());
        // The host wall spans the opening; the storey outline has no bay in it.
        let ring = main["storeys"][0]["floorplan"].as_str().unwrap();
        assert!(!ring.contains("-0.6"), "{ring}");
        // The bay roof is the bay's, so the main roof stays one pitched roof.
        assert_eq!(main["roof"]["roof_type"], "Unknown Pitched (Unheated)");
        // HEMIE adds the bay's footprint itself: the main floor stays the drawn outline, and the
        // dwelling's ground floor total includes the bay floor.
        assert_eq!(main["floor"]["total_area"], 49.02, "{}", main["floor"]);
    }

    #[test]
    fn a_bay_roof_with_0_mm_stated_takes_the_no_insulation_u_value() {
        // The bay roof's construction (thickness, U-value) for its fabric default.
        let bay_roof = |setting: &str| {
            let text = bay_house(&[]).replace(
                "IsExistingBuilding,TRUE",
                &format!(
                    "IsExistingBuilding,TRUE\nHEMIE_construction_mini_flat_roof,\"{setting}\""
                ),
            );
            let (model, errors, _) = run(&text);
            assert!(errors.is_empty(), "{errors:#?}");
            let c = &model["Zone"]["constructions"]["mini_flat_roof"];
            (c["insulation_thickness"].clone(), c["u_value"].clone())
        };
        assert_eq!(
            bay_roof(r#"{""insulation_thickness"":0}"#),
            (Value::Null, json!(2.3))
        );
        // No thickness keeps HEMIE's own value for a bay roof.
        assert_eq!(bay_roof("{}"), (Value::Null, Value::Null));
    }

    /// `text` with the element `name`'s pitch (the fifth column of its row) set to `pitch`.
    fn with_pitch(text: &str, name: &str, pitch: f64) -> String {
        let mut found = false;
        let out: Vec<String> = text
            .lines()
            .map(|line| {
                if !line.starts_with(&format!("{name},")) {
                    return line.to_string();
                }
                found = true;
                let mut cols: Vec<&str> = line.splitn(6, ',').collect();
                let p = format!("{pitch}");
                cols[4] = &p;
                cols.join(",")
            })
            .collect();
        assert!(found, "no row {name}");
        out.join("\n")
    }

    /// Which wall lines the existing-building conversion holds to its wall pitch range: each case
    /// sets one element's pitch to 35° and asks whether the run names it (E_EPC_HEMIE_WALLS). The
    /// editor's `takesExistingWallPitch` (`existingWallPitch.test.ts`) gives every case the same
    /// answer from the table `tests/fixtures/wall_pitch_rule.json`. WALL_PITCH_RULE_WRITE=1 writes it.
    #[test]
    fn the_wall_pitch_rule_table_is_the_conversions() {
        let tagged = |row: String, extra: &str| -> String {
            assert!(row.ends_with(','), "{row}");
            format!("{row}\"{{{extra}}}\"")
        };
        let roof_tag = |role: &str, extra: &str| {
            format!(
                r#"""hemie_bundle"":{{""kind"":""roof"",""bundle_id"":""roof-0-1"",""role"":""{role}"",""host_wall"":""W02""{extra}}}"#
            )
        };
        let split = conservatory_house("non-separated", &[0, 1]).replace(
            &wall("W02", 0, BOX[2], BOX[3], 2.8),
            &tagged(
                wall("W02", 0, BOX[2], BOX[3], 2.8),
                r#"""hemie_host_split"":{""bundle_id"":""conservatory-1"",""piece"":""host""}"#,
            ),
        );
        let with_row =
            |text: String, row: String| text.replace("\nFront,Z,", &format!("\n{row}\nFront,Z,"));
        let gable = |status: &str, vaulted: bool| {
            let text = roof_part_house(status);
            let text = if vaulted {
                text.replace(
                    &roof_part("slope:C N", ""),
                    &roof_part("slope:C N", r#",""parameters"":{""use"":""vaulted""}"#),
                )
            } else {
                text
            };
            with_row(
                text,
                wall("C roof W gable", 1, [2.0, 9.0], [2.0, 6.0], 0.8)
                    + roof_part("gable:C W", "").as_str(),
            )
        };
        let cases: Vec<(&str, String, &str, bool)> = vec![
            ("an external wall", house(gable_roof()), "W00", true),
            (
                "a party wall line",
                house(gable_roof()).replace(
                    "W01,Z,BuildingElementOpaque",
                    "W01,Z,BuildingElementPartyWall",
                ),
                "W01",
                true,
            ),
            (
                "a sheltered wall line",
                house(gable_roof()).replace(
                    "W01,Z,BuildingElementOpaque",
                    "W01,Z,BuildingElementAdjacentUnconditionedSpace_Simple",
                ),
                "W01",
                true,
            ),
            ("a door", house(gable_roof()), "Front", false),
            ("a bay's side wall", bay_house(&[]), "Bay W", false),
            ("a bay's host wall", bay_house(&[]), "W00", true),
            (
                "a non-separated conservatory's wall",
                conservatory_house("non-separated", &[0, 1]),
                "C E",
                true,
            ),
            (
                "a separated conservatory's wall",
                conservatory_house("separated", &[0, 1]),
                "C E",
                false,
            ),
            (
                "a non-separated conservatory's host wall",
                conservatory_house("non-separated", &[0, 1]),
                "W02",
                false,
            ),
            (
                "a separated conservatory's host wall",
                conservatory_house("separated", &[0, 1]),
                "W02",
                true,
            ),
            (
                "an unheated conservatory's host wall with no unheated space",
                conservatory_house("unheated", &[0, 1]),
                "W02",
                true,
            ),
            (
                "an unheated conservatory's host wall",
                conservatory_house("unheated", &[0, 1]).replace(
                    r#"""conservatory_type"":""unheated"""#,
                    r#"""conservatory_type"":""unheated"",""adjacent_space_type"":""garage"""#,
                ),
                "W02",
                false,
            ),
            (
                "a host wall the editor split for a non-separated conservatory",
                split,
                "W02",
                true,
            ),
            (
                "a roof part's cheek wall",
                with_row(
                    roof_part_house("non-separated"),
                    wall("Cheek", 1, [2.0, 9.0], [2.0, 6.0], 0.8)
                        + roof_part("cheek:C W", "").as_str(),
                ),
                "Cheek",
                false,
            ),
            (
                "a lower part's roof's cheek wall (no part)",
                with_row(
                    house(gable_roof()),
                    tagged(
                        wall("Cheek", 1, [0.0, 0.0], [8.0, 0.0], 0.8),
                        &roof_tag("cheek:W00", ""),
                    ),
                ),
                "Cheek",
                false,
            ),
            (
                "a gable under a vaulted roof part",
                gable("non-separated", true),
                "C roof W gable",
                false,
            ),
            (
                "a roof part's gable over a non-separated conservatory",
                gable("non-separated", false),
                "C roof W gable",
                true,
            ),
            (
                "a roof part's gable over a separated conservatory",
                gable("separated", false),
                "C roof W gable",
                false,
            ),
            (
                "a bay roof's piece over the loft",
                with_row(
                    house(gable_roof()),
                    tagged(
                        wall("Run on", 1, [0.0, 0.0], [8.0, 0.0], 0.8),
                        &roof_tag("slope:W00", r#",""run_on"":""loft"""#),
                    ),
                ),
                "Run on",
                false,
            ),
            (
                "a dormer's wall",
                with_row(
                    house(gable_roof()),
                    tagged(
                        wall("Dormer W", 1, [2.0, 1.0], [2.0, 2.0], 1.2),
                        r#"""dormer_bundle"":{""id"":""d1""}"#,
                    ),
                ),
                "Dormer W",
                false,
            ),
            (
                "a host wall's strip over a bay",
                with_row(
                    house(gable_roof()),
                    tagged(
                        wall("Strip", 1, [5.0, 0.0], [7.0, 0.0], 0.4),
                        r#"""hemie_host_split"":{""bundle_id"":""bay-1"",""piece"":""strip""}"#,
                    ),
                ),
                "Strip",
                false,
            ),
            (
                "a wall hosted by a separated conservatory's wall",
                with_row(
                    conservatory_house("separated", &[0, 1]),
                    wall("Hosted", 0, [6.0, 7.0], [6.0, 8.0], 1.0)
                        .replace(",FALSE,FALSE,,\"", ",FALSE,FALSE,C E,\""),
                ),
                "Hosted",
                false,
            ),
        ];
        let mut table = Vec::new();
        let checked = |text: &str| -> (Vec<ValidationError>, Vec<String>) {
            super::super::tests::PITCH_CHECKED.with(|seen| seen.borrow_mut().clear());
            let (_, errors, _) = run(text);
            (
                errors,
                super::super::tests::PITCH_CHECKED.with(|seen| seen.take()),
            )
        };
        for (case, text, name, expected) in cases {
            // At 90° the run reaches the wall pitch check, so a case that stops early cannot pass.
            let (_, at_90) = checked(&with_pitch(&text, name, 90.0));
            assert!(
                !at_90.is_empty(),
                "{case}: the run stops before the wall pitch check"
            );
            let text = with_pitch(&text, name, 35.0);
            let (errors, at_35) = checked(&text);
            let held = errors
                .iter()
                .any(|e| e.message.starts_with(&format!("'{name}' has pitch 35°")));
            assert_eq!(held, expected, "{case}: {errors:#?}");
            assert_eq!(held, at_35.iter().any(|n| n == name), "{case}");
            assert_eq!(held, at_90.iter().any(|n| n == name), "{case}");
            // Each drawn element as the editor holds it: what the rule reads.
            let rows = crate::parser::CSVParser::new()
                .parse_csv(&text)
                .expect("csv");
            let elements: Vec<Value> = super::super::elements(&rows)
                .iter()
                .map(|e| {
                    let field = |k: &str| e.row.get(k).cloned().unwrap_or(Value::Null);
                    json!({
                        "name": e.name,
                        "type": e.ty,
                        "points": e.pts.len(),
                        "is_external_door": e.flag("is_external_door"),
                        "parent_element": field("parent_element"),
                        "linked_wall": field("linked_wall"),
                        "extra_json": field("extra_json"),
                    })
                })
                .collect();
            table.push(json!({"case": case, "element": name, "held": held, "elements": elements}));
        }
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/wall_pitch_rule.json"
        );
        let text = serde_json::to_string_pretty(&table).unwrap() + "\n";
        if std::env::var("WALL_PITCH_RULE_WRITE").as_deref() == Ok("1") {
            std::fs::write(path, &text).unwrap();
        }
        assert_eq!(
            std::fs::read_to_string(path).unwrap_or_default(),
            text,
            "WALL_PITCH_RULE_WRITE=1 writes the table"
        );
    }

    /// `text` with every drawn point `dz` canvas floors higher.
    fn raised(text: &str, dz: i64) -> String {
        let is_points = |seg: &str| {
            !seg.is_empty()
                && seg
                    .chars()
                    .all(|c| c.is_ascii_digit() || ".-,|".contains(c))
                && seg.split('|').all(|p| p.split(',').count() == 3)
        };
        text.split('"')
            .map(|seg| {
                if !is_points(seg) {
                    return seg.to_string();
                }
                seg.split('|')
                    .map(|p| {
                        let v: Vec<&str> = p.split(',').collect();
                        let z = crate::builder::parse_finite(v[2]).expect("a point's z");
                        format!("{},{},{}", v[0], v[1], z + dz as f64)
                    })
                    .collect::<Vec<_>>()
                    .join("|")
            })
            .collect::<Vec<_>>()
            .join("\"")
    }

    fn bay_value(model: &Value) -> Value {
        let walls = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap();
        let with_bay: Vec<&Value> = walls
            .iter()
            .filter(|w| w.get("bay_window").is_some())
            .collect();
        assert_eq!(with_bay.len(), 1, "{walls:#?}");
        with_bay[0]["bay_window"].clone()
    }

    /// What HEM:EPC gets for a bay's walls, through the whole conversion, and what the editor hears: its host wall's
    /// construction, whatever type, layers or age band the bay states, unless it states a U-value, resistance or heat
    /// capacity; then its own, over the row. The row is the main part's (limestone, 0.45, 487500).
    #[test]
    fn a_bay_takes_its_host_walls_construction_unless_it_states_a_u_value_or_heat_capacity() {
        let main = json!({});
        let extension = json!({"wall_construction_type": "cavity", "age_band": "K"});
        let with_u = json!({"wall_construction_type": "cavity", "u_value": 0.6});
        let limestone = |u: Value, k: Value| ("limestone", u, k);
        let cavity = |u: Value, k: Value| ("cavity", u, k);
        let layers = json!([{"material": "Brick", "thickness_mm": 215}]);
        let not_read = [
            json!({}),
            json!({"wall_construction_type": "cavity"}),
            json!({"wall_construction_type": "limestone"}),
            json!({"wall_layers": layers}),
            json!({"age_band": "K"}),
        ];
        // The host, the bay's walls; the type, U-value and heat capacity HEM:EPC gets; whether they are its host's.
        let mut cases = Vec::new();
        for own in not_read {
            for (host, gets) in [
                (&main, limestone(json!(0.45), json!(487500.0))),
                (&extension, cavity(Value::Null, Value::Null)),
                (&with_u, cavity(json!(0.6), Value::Null)),
            ] {
                cases.push((host, own.clone(), gets, true));
            }
        }
        let k = json!({"areal_heat_capacity": 60000});
        let typed_k = json!({"areal_heat_capacity": 60000, "wall_construction_type": "cavity"});
        for host in [&main, &extension, &with_u] {
            cases.extend([
                (
                    host,
                    json!({"u_value": 0.3}),
                    limestone(json!(0.3), json!(487500.0)),
                    false,
                ),
                (
                    host,
                    k.clone(),
                    limestone(json!(0.45), json!(60000.0)),
                    false,
                ),
                (
                    host,
                    typed_k.clone(),
                    cavity(Value::Null, json!(60000.0)),
                    false,
                ),
            ]);
        }
        for (host, own, gets, of_host) in &cases {
            let at = format!("bay {own} on {host}");
            let text = bay_stating(host, own, 7);
            let (c, own_key) = bay_construction(&text);
            assert_eq!(own_key, !of_host, "{at}: {c}");
            assert_eq!(
                (
                    c["wall_construction_type"].as_str().unwrap(),
                    c["u_value"].clone(),
                    c["areal_heat_capacity"].clone()
                ),
                *gets,
                "{at}: {c}"
            );
            for wall in ["Bay W", "Bay S", "Bay E"] {
                let said =
                    &fabric_rows_of(&text, Value::Null)[&format!("/Zone/Z/BuildingElement/{wall}")];
                assert_eq!(said.get("host").is_some(), *of_host, "{at}: {said}");
                if *of_host {
                    assert_eq!(said["host"], "W00", "{at}");
                    for key in ["wall_construction_type", "u_value", "areal_heat_capacity"] {
                        assert_eq!(said["takes"][key], c[key], "{at}, {key}: {said}");
                    }
                    assert!(said.get("band_only").is_none(), "{at}: {said}");
                }
            }
        }
    }

    /// A file of version 6 with the same bays: it runs, and with what the open writes in it HEM:EPC gets what it got. A bay is
    /// named only where its host's construction changes: the values an address start gave the host by mistake.
    #[test]
    fn an_open_keeps_what_hem_gets_for_a_bay_and_names_it_only_where_its_host_changes() {
        let hosts = [
            json!({}),
            json!({"wall_construction_type": "cavity"}),
            json!({"wall_construction_type": "cavity", "age_band": "K"}),
        ];
        let owns = [
            json!({}),
            json!({"wall_construction_type": "solid brick"}),
            json!({"wall_layers": [{"material": "Brick", "thickness_mm": 215}]}),
            json!({"age_band": "K"}),
            json!({"u_value": 0.3}),
            json!({"wall_construction_type": "solid brick", "u_value": 0.3}),
            json!({"wall_construction_type": "solid brick", "areal_heat_capacity": 60000}),
        ];
        let stated = |v: &Value, said: &Value| {
            let mut v = v.clone();
            let own = said.pointer("/on_open/own").and_then(Value::as_object);
            v.as_object_mut()
                .unwrap()
                .extend(own.cloned().unwrap_or_default());
            v
        };
        for (host, own) in hosts.iter().flat_map(|h| owns.iter().map(move |o| (h, o))) {
            let at = format!("bay {own} on {host}");
            let old = bay_stating(host, own, 6);
            let said = fabric_rows_of(&old, Value::Null);
            let (of_host, of_bay) = (
                &said["/Zone/Z/BuildingElement/W00"],
                &said["/Zone/Z/BuildingElement/Bay S"],
            );
            assert_eq!(of_bay.pointer("/on_open/had"), None, "{at}: {of_bay}");
            let new = bay_stating(&stated(host, of_host), &stated(own, of_bay), 7);
            assert_eq!(bay_construction(&old), bay_construction(&new), "{at}");

            let of_estimate = json!(["u_value", "areal_heat_capacity"]);
            let said = fabric_rows_of(&old, of_estimate);
            let open = &said["/Zone/Z/BuildingElement/Bay S"]["on_open"];
            let follows = own
                .get("u_value")
                .or(own.get("areal_heat_capacity"))
                .is_none();
            if follows && *host != json!({}) {
                let lost = json!({"own": {}, "states": {}, "had": {"u_value": 0.45, "areal_heat_capacity": 487500.0}, "has": {}});
                assert_eq!(*open, lost, "{at}");
            } else if follows {
                assert_eq!(*open, Value::Null, "{at}");
            }
        }
    }

    /// The construction HEM:EPC gets for the bay of `text`, and whether it is the bay's own.
    fn bay_construction(text: &str) -> (Value, bool) {
        let (model, errors, _) = run(text);
        assert_eq!(errors, Vec::<ValidationError>::new(), "{text}");
        let walls = &model["Zone"]["building_parts"]["Main"]["walls"];
        let wall = (walls.as_array().unwrap().iter())
            .find(|w| w.get("bay_window").is_some())
            .unwrap();
        let own = wall["bay_window"].get("wall_construction");
        let key = own.unwrap_or(&wall["construction"]).as_str().unwrap();
        let mut c = model["Zone"]["constructions"][key].clone();
        for value in c.as_object_mut().unwrap().values_mut() {
            if let Some(number) = value.as_f64() {
                *value = json!(number);
            }
        }
        (c, own.is_some())
    }

    /// `bay_house` in a file of `version`, with the main part's external wall row, and what its host wall and each wall of the bay state.
    fn bay_stating(host: &Value, own: &Value, version: u64) -> String {
        let row = json!({"wall_construction_type": "limestone", "u_value": 0.45, "areal_heat_capacity": 487500});
        let cell = |v: &Value| v.to_string().replace('"', "\"\"");
        let fields = |v: &Value| cell(v).trim_matches(|c| c == '{' || c == '}').to_string();
        let text = bay_house(&[]).replacen(
            r#"HEMIE_construction_external_wall,"{""wall_construction_type"":""cavity""}""#,
            &format!(
                "VulcanCsvVersion,{version}\nHEMIE_construction_external_wall,\"{}\"",
                cell(&row)
            ),
            1,
        );
        let line = |l: &str| {
            if l.starts_with("W00,") {
                format!("{}\"{}\"", l, cell(host))
            } else if l.starts_with("Bay ") && l.contains("-wall\"\"") && *own != json!({}) {
                l.replacen(
                    "\"{\"\"hemie_bundle",
                    &format!("\"{{{},\"\"hemie_bundle", fields(own)),
                    1,
                )
            } else {
                l.to_string()
            }
        };
        text.lines().map(line).collect::<Vec<_>>().join("\n")
    }

    /// The editor's answer for a model file, by element path. `not_of_row`: the Metadata row an open sends.
    fn fabric_rows_of(text: &str, not_of_row: Value) -> Value {
        let rows = crate::parser::CSVParser::new().parse_csv(text).unwrap();
        let mut rows = json!(rows);
        let metadata = rows["Metadata"].as_array_mut().unwrap();
        metadata.push(json!({"Field": "NotOfRow", "Value": not_of_row}));
        serde_json::from_str(&fabric_row::fabric_rows_json(&rows.to_string()).unwrap()).unwrap()
    }

    /// A flat drawn on its own floor (F3) with a bay: the bay finds its host storey by the part's
    /// storey index, not by the canvas floor.
    #[test]
    fn a_bay_on_a_flat_drawn_on_its_own_floor_takes_its_host_storey() {
        let (model, errors, _) = run(&raised(&bay_house(&[]), 2));
        assert!(errors.is_empty(), "{errors:#?}");
        let bay = bay_value(&model);
        // The storey above the bay's host storey puts a floor zone over the bay.
        assert!(
            (bay["bay_height"].as_f64().unwrap() - 2.55).abs() < 1e-9,
            "{bay}"
        );
    }

    /// A basement drawn on canvas floor 0 under a house with a bay on its lowest storey (F2).
    #[test]
    fn a_bay_over_a_basement_on_floor_0_takes_its_host_storey() {
        let mut text = raised(&bay_house(&[]), 1).replace(
            "Floor,Z,BuildingElementGround,48,Slab_no_edge_insulation,\"0,0,1|8,0,1|8,6,1|0,6,1\"",
            "Floor,Z,BuildingElementGround,48,Heated_basement,\"0,0,0|8,0,0|8,6,0|0,6,0\"",
        );
        let basement: Vec<String> = (0..BOX.len())
            .map(|i| {
                wall(&format!("B{i}"), 0, BOX[i], BOX[(i + 1) % BOX.len()], 2.8)
                    .replace(",90,1,2.8,0,0,", ",90,1,2.8,0,-2,")
            })
            .collect();
        text = text.replacen("\nW10,", &format!("\n{}\nW10,", basement.join("\n")), 1);
        let (model, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            model["Zone"]["building_parts"]["Main"]["floor"]["floor_type"],
            "heated basement"
        );
        let bay = bay_value(&model);
        assert!(
            (bay["bay_height"].as_f64().unwrap() - 2.55).abs() < 1e-9,
            "{bay}"
        );
    }

    #[test]
    fn a_bay_exposed_floor_is_the_bays_not_a_building_parts() {
        // The editor draws an exposed floor under a bay over outside air; HEMIE takes the bay as
        // a bay window, so the floor is no building part's floor and adds nothing.
        let with_floor = bay_house(&[]).replace(
            "\nFront,Z,",
            &format!(
                "\n{}{}\nFront,Z,",
                plane(
                    "Bay soffit",
                    0,
                    &[[5.0, 0.0], [5.3, -0.6], [6.7, -0.6], [7.0, 0.0]],
                    180.0,
                    0.0,
                    false
                ),
                bay("floor")
            ),
        );
        assert!(with_floor.contains("Bay soffit"), "{with_floor}");
        let (model, errors, _) = run(&with_floor);
        assert!(errors.is_empty(), "{errors:#?}");
        let (plain, _, _) = run(&bay_house(&[]));
        assert_eq!(
            model["Zone"]["building_parts"],
            plain["Zone"]["building_parts"]
        );
    }

    #[test]
    fn bundle_members_keep_their_own_age_band() {
        let banded = |text: String, kind: &str| {
            text.replace(
                &format!(r#"""hemie_bundle"":{{""kind"":""{kind}"""#),
                &format!(r#"""age_band"":""K"",""hemie_bundle"":{{""kind"":""{kind}"""#),
            )
        };
        let (model, errors, _) = run(&banded(bay_house(&[]), "bay"));
        assert!(errors.is_empty(), "{errors:#?}");
        let bay = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|w| w.get("bay_window").cloned())
            .expect("bay");
        assert_eq!(bay["age_band"], "K", "{bay}");
        let (model, errors, _) = run(&banded(
            conservatory_house("non-separated", &[0, 1]),
            "conservatory",
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        let c = conservatory_part(&model);
        assert_eq!(c["roof"]["age_band"], "K", "{}", c["roof"]);
        for w in c["walls"].as_array().unwrap() {
            assert_eq!(w["age_band"], "K", "{w}");
        }
    }

    /// Side windows with no opening type each say so, and nothing else about the bay.
    #[test]
    fn bay_side_windows_with_no_opening_type_are_each_named() {
        let sides = [
            opening(
                "Side W",
                "Bay W",
                0,
                [5.1, -0.2],
                [5.2, -0.4],
                0.3,
                1.3,
                "{}",
            ),
            opening(
                "Side E",
                "Bay E",
                0,
                [6.8, -0.4],
                [6.9, -0.2],
                0.3,
                1.3,
                "{}",
            ),
        ];
        let (_, errors, _) = run(&bay_house(&sides));
        let messages: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
        assert_eq!(
            messages,
            [
                "Window 'Side W' does not state its opening type. Choose its opening type on the window.",
                "Window 'Side E' does not state its opening type. Choose its opening type on the window.",
            ],
            "{errors:#?}"
        );
        // On the window's opening type field, where the editor's own check names it: one message.
        assert!(
            errors.iter().all(|e| e.path.ends_with("/window_sections")),
            "{errors:#?}"
        );
    }

    /// The bay's side windows as drawn: their sizes (width × height), or none on that side.
    fn bay_sides(west: Option<(f64, f64)>, east: Option<(f64, f64)>) -> Vec<String> {
        let mut out = Vec::new();
        if let Some((w, h)) = west {
            out.push(opening(
                "Side W",
                "Bay W",
                0,
                [5.1, -0.2],
                [5.2, -0.4],
                w,
                h,
                SECTIONS,
            ));
        }
        if let Some((w, h)) = east {
            out.push(opening(
                "Side E",
                "Bay E",
                0,
                [6.8, -0.4],
                [6.9, -0.2],
                w,
                h,
                SECTIONS,
            ));
        }
        out
    }

    fn bay_window_of(model: &Value) -> Value {
        let walls = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap()
            .clone();
        walls
            .iter()
            .find_map(|w| w.get("bay_window"))
            .unwrap()
            .clone()
    }

    #[test]
    fn bay_side_windows_that_differ_in_size_are_one_side_window_of_their_mean_area_with_a_notice() {
        let (model, errors, notices) =
            run(&bay_house(&bay_sides(Some((0.3, 1.3)), Some((0.4, 1.0)))));
        assert!(errors.is_empty(), "{errors:#?}");
        let side = &bay_window_of(&model)["side_window"];
        // Their mean height, 1.15 m, and their mean area, (0.39 + 0.4) / 2 = 0.395 m².
        assert!(
            (side["height"].as_f64().unwrap() - 1.15).abs() < 1e-9,
            "{side}"
        );
        assert!(
            (side["width"].as_f64().unwrap() * 1.15 - 0.395).abs() < 1e-9,
            "{side}"
        );
        let approximated: Vec<&str> = notices
            .iter()
            .map(|n| n.message.as_str())
            .filter(|m| m.contains("(approximation)"))
            .collect();
        assert_eq!(approximated, vec!["Bay 'Bay W', 'Bay S', 'Bay E': side windows 'Side W' (0.30 × 1.30 m) and 'Side E' (0.40 × 1.00 m) entered as one side window of their mean area, 0.34 × 1.15 m (approximation)."]);
    }

    #[test]
    fn a_side_window_on_one_side_only_is_a_side_window_of_half_its_area_on_both_with_a_notice() {
        for (west, east) in [(Some((0.6, 1.2)), None), (None, Some((0.6, 1.2)))] {
            let (model, errors, notices) = run(&bay_house(&bay_sides(west, east)));
            assert!(errors.is_empty(), "{errors:#?}");
            let side = &bay_window_of(&model)["side_window"];
            assert_eq!(
                (side["width"].as_f64(), side["height"].as_f64()),
                (Some(0.3), Some(1.2)),
                "{side}"
            );
            assert!(notices.iter().any(|n| n.message.ends_with("on one side only entered as a window on both sides, each 0.30 m wide, half its area (approximation).")), "{notices:#?}");
        }
    }

    /// The bay house with its roof drawn as these planes over the bay: (pitch, orientation, plan corners).
    fn bay_house_roofed(planes: &[(f64, f64, &[P])]) -> String {
        let roofed: Vec<String> = planes
            .iter()
            .enumerate()
            .map(|(i, (pitch, orientation, pts))| {
                plane(
                    &format!("Bay roof {i}"),
                    1,
                    pts,
                    *pitch,
                    *orientation,
                    false,
                ) + bay("roof").as_str()
            })
            .collect();
        bay_house(&[])
            .lines()
            .flat_map(|line| {
                if line.starts_with("Bay roof,") {
                    roofed.clone()
                } else {
                    vec![line.to_string()]
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn a_pitched_bay_roof_is_one_slope_facing_out_at_any_pitch_and_any_other_shape_is_approximated_with_a_notice(
    ) {
        let whole: &[P] = &[[5.0, 0.0], [5.3, -0.6], [6.7, -0.6], [7.0, 0.0]];
        let notice_of = |csv: &str| {
            let (model, errors, notices) = run(csv);
            assert!(errors.is_empty(), "{errors:#?}");
            assert_eq!(
                bay_window_of(&model)["roof_construction"]
                    .as_str()
                    .map(|k| k.contains("pitched")),
                Some(true)
            );
            notices
                .iter()
                .map(|n| n.message.clone())
                .filter(|m| m.starts_with("Bay ") && m.contains("one slope facing out"))
                .collect::<Vec<_>>()
        };
        // HEMIE's own form: one slope facing out from the wall (as the front faces). Its pitch is not the notice's business.
        assert_eq!(
            notice_of(&bay_house_roofed(&[(35.0, 0.0, whole)])),
            Vec::<String>::new()
        );
        assert_eq!(
            notice_of(&bay_house_roofed(&[(40.0, 0.0, whole)])),
            Vec::<String>::new()
        );
        // A hipped roof: a slope from each wall.
        let hipped = bay_house_roofed(&[
            (
                35.0,
                0.0,
                &[[5.3, -0.6], [6.7, -0.6], [6.6, -0.4], [5.4, -0.4]],
            ),
            (
                35.0,
                270.0,
                &[[5.0, 0.0], [5.3, -0.6], [5.4, -0.4], [5.3, 0.0]],
            ),
            (
                35.0,
                90.0,
                &[[6.7, -0.6], [7.0, 0.0], [6.7, 0.0], [6.6, -0.4]],
            ),
        ]);
        assert_eq!(
            notice_of(&hipped),
            vec!["Bay 'Bay W', 'Bay S', 'Bay E': roof of 3 slopes entered as one slope facing out from the wall (approximation).".to_string()]
        );
    }

    #[test]
    fn a_bay_roof_part_whose_slopes_run_on_past_the_wall_is_still_the_bays_roof() {
        // A hipped roof part over the bay that runs on into the house roof: the side slopes'
        // middles are behind the wall line, but the tag says whose roof they are.
        let part = |role: &str| {
            cell(format!(
                r#"{{""hemie_bundle"":{{""kind"":""roof"",""bundle_id"":""roof-0-1"",""role"":""{role}"",""shape"":""hipped"",""part"":""bay-1""}}}}"#
            ))
        };
        let slopes: [(&str, f64, &[P]); 3] = [
            ("front", 0.0, &[[5.3, -0.6], [6.7, -0.6], [6.0, 0.1]]),
            (
                "Bay W",
                270.0,
                &[[5.0, 0.0], [5.3, -0.6], [6.0, 0.1], [6.0, 0.6]],
            ),
            (
                "Bay E",
                90.0,
                &[[6.7, -0.6], [7.0, 0.0], [6.0, 0.6], [6.0, 0.1]],
            ),
        ];
        let roofed: Vec<String> = slopes
            .iter()
            .map(|(wall, orientation, pts)| {
                plane(
                    &format!("Bay 1 roof {wall} slope"),
                    1,
                    pts,
                    35.0,
                    *orientation,
                    false,
                ) + part(&format!("slope:{wall}")).as_str()
            })
            .collect();
        let csv = bay_house(&[])
            .lines()
            .flat_map(|line| {
                if line.starts_with("Bay roof,") {
                    roofed.clone()
                } else {
                    vec![line.to_string()]
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let (model, errors, notices) = run(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(bay_window_of(&model)["roof_construction"]
            .as_str()
            .is_some_and(|k| k.contains("pitched")));
        assert!(
            notices.iter().any(|n| n.message
                == "Bay 'Bay W', 'Bay S', 'Bay E': roof of 3 slopes entered as one slope facing out from the wall (approximation)."),
            "{notices:#?}"
        );
    }

    /// The bay house with its roof as a roof part over `part` (the editor's tag), named Bay 1 roof.
    fn bay_roof_part_over(part: &str, drop: &[&str]) -> String {
        let roof = plane(
            "Bay 1 roof",
            1,
            &[[5.0, 0.0], [5.3, -0.6], [6.7, -0.6], [7.0, 0.0]],
            0.0,
            0.0,
            false,
        ) + cell(format!(
            r#"{{""hemie_bundle"":{{""kind"":""roof"",""bundle_id"":""roof-0-1"",""role"":""flat:Bay S"",""shape"":""flat"",""part"":""{part}"",""bundle_name"":""Bay 1 roof""}}}}"#
        ))
        .as_str();
        bay_house(&[])
            .lines()
            .filter(|line| !drop.iter().any(|d| line.starts_with(d)))
            .map(|line| {
                if line.starts_with("Bay roof,") {
                    roof.clone()
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn a_roof_part_over_a_part_not_in_the_model_stops_naming_the_roof_and_the_part() {
        // An orphan (its bay deleted) and a stale tag (a copy whose bay has another id): the roof
        // is no one's, and is named with the part it was fitted to.
        for csv in [
            bay_roof_part_over("bay-1", &["Bay W,", "Bay S,", "Bay E,", "Bay window,"]),
            bay_roof_part_over("bay-7", &[]),
        ] {
            let (_, errors, _) = run(&csv);
            let roof: Vec<&str> = errors
                .iter()
                .filter(|e| e.code == "E_EPC_HEMIE_ROOF")
                .map(|e| e.message.as_str())
                .collect();
            assert_eq!(
                roof,
                ["Roof 'Bay 1 roof' is the roof of 'Bay 1', which is not in the model. Delete the roof, or draw the part again and fit its roof."],
                "{errors:#?}"
            );
        }
    }

    #[test]
    fn a_roof_part_over_a_part_with_its_own_error_goes_with_it() {
        // The bay lost a wall: its error names the fix, and its roof adds none.
        let (_, errors, _) = run(&bay_roof_part_over("bay-1", &["Bay E,"]));
        assert!(
            errors
                .iter()
                .any(|e| e.message.contains("has lost one of its walls")),
            "{errors:#?}"
        );
        assert!(
            errors
                .iter()
                .all(|e| !e.message.contains("not in the model")),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_roof_part_over_a_part_that_is_not_entered_goes_with_its_error_or_stops_with_its_own() {
        // A conservatory with no tagged floor is no building part. Its own error names it, and its
        // roof goes with it: one message for the fault.
        let csv = roof_part_house("non-separated").replace(
            &format!(",{}", cell(conservatory("floor", "non-separated"))),
            ",",
        );
        assert!(!csv.contains(r#"""role"":""floor"""#));
        let (_, errors, _) = run(&csv);
        assert!(
            errors.iter().any(|e| e.message
                == "Conservatory 'Conservatory 1' has lost a wall or its floor. Place the conservatory again from its host wall."),
            "{errors:#?}"
        );
        assert!(
            errors.iter().all(|e| e.code != "E_EPC_HEMIE_ROOF"),
            "{errors:#?}"
        );
        // With no error of its own (a ring merged into the house part), the roof is not dropped
        // silently: it stops, naming the part whose walls are there.
        let rows = crate::parser::CSVParser::new()
            .parse_csv(&csv)
            .expect("csv");
        let els = elements(&rows);
        let roof = els.iter().find(|e| e.name == "C roof").expect("roof");
        assert_eq!(
            roof_owner(&[], &els, &[], &[None], roof),
            Some(RoofOwner::Missing {
                part: "conservatory-1",
                drawn: true
            })
        );
        // Its lost-wall error is on a member (`part_path`).
        let ctx_errors = vec![error(
            "CONSERVATORY",
            part_path(&els, "conservatory-1"),
            "Conservatory 'Conservatory 1' has lost a wall or its floor.".into(),
        )];
        assert_eq!(
            roof_owner(&ctx_errors, &els, &[], &[None], roof),
            Some(RoofOwner::Gone)
        );
    }

    #[test]
    fn a_vaulted_conservatory_roof_parts_gable_is_still_a_vaulted_gable() {
        // Only a bay roof's wall to the loft (role `cheek`) leaves the storey walls; a vaulted
        // roof part's gable over a conservatory still gets its notice.
        let csv = roof_part_house("non-separated")
            .replace(
                &roof_part("slope:C N", ""),
                &roof_part("slope:C N", r#",""parameters"":{""use"":""vaulted""}"#),
            )
            .replace(
                "\nRooflight,",
                &format!(
                    "\n{}{}\nRooflight,",
                    wall("C roof W gable", 1, [2.0, 9.0], [2.0, 6.0], 0.8),
                    roof_part("gable:C W", "")
                ),
            );
        assert!(csv.contains("C roof W gable"));
        let (_, _, notices) = run(&csv);
        assert!(
            notices.iter().any(|n| n
                .message
                .starts_with("'C roof W gable' is a gable under a vaulted ceiling")),
            "{notices:#?}"
        );
    }

    #[test]
    fn a_lower_bays_roof_outside_the_bay_above_is_its_roof_with_a_notice() {
        // The bay stacked on the first floor (bay-2 on W10); the roof part drawn over the lower bay.
        let upper = |role: &str| {
            bay(role)
                .replace("bay-1", "bay-2")
                .replace(r#"""host_wall"":""W00"""#, r#"""host_wall"":""W10"""#)
        };
        let roof_part = cell(
            r#"{""hemie_bundle"":{""kind"":""roof"",""bundle_id"":""roof-0-1"",""role"":""flat:Bay S"",""shape"":""flat"",""part"":""bay-1""}}"#
                .to_string(),
        );
        let roof = plane(
            "Bay 1 roof",
            1,
            &[[5.0, 0.0], [5.3, -0.6], [6.7, -0.6], [7.0, 0.0]],
            0.0,
            0.0,
            false,
        ) + roof_part.as_str();
        let stacked = [
            wall("Bay W1", 1, [5.0, 0.0], [5.3, -0.6], 2.8) + upper("left-wall").as_str(),
            wall("Bay S1", 1, [5.3, -0.6], [6.7, -0.6], 2.8).replace(",,\"", ",W10,\"")
                + upper("front-wall").as_str(),
            wall("Bay E1", 1, [6.7, -0.6], [7.0, 0.0], 2.8) + upper("right-wall").as_str(),
            opening(
                "Bay window 1",
                "Bay S1",
                1,
                [5.4, -0.6],
                [6.6, -0.6],
                1.2,
                1.3,
                SECTIONS,
            ),
            roof,
        ];
        let csv = bay_house(&[])
            .lines()
            .flat_map(|line| {
                if line.starts_with("Bay roof,") {
                    stacked.to_vec()
                } else {
                    vec![line.to_string()]
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let (model, errors, notices) = run(&csv);
        assert_eq!(errors, Vec::<ValidationError>::new());
        let walls = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap();
        let lower = walls
            .iter()
            .find(|w| w["storey_index"] == 0 && w.get("bay_window").is_some())
            .unwrap();
        assert_eq!(lower["bay_window"]["roof_construction"], "mini_flat_roof");
        let roofs: Vec<_> = notices
            .iter()
            .filter(|n| n.message.contains("roof 'Bay 1 roof' goes in"))
            .map(|n| n.message.as_str())
            .collect();
        assert_eq!(roofs, ["Bay 'Bay W', 'Bay S', 'Bay E': roof 'Bay 1 roof' goes in as a roof over the whole bay, also where the bay above covers it (approximation)."]);
    }

    /// The bay house with its bay a bow of 5 facets, each side facet with a 0.3 × 1.2 m window
    /// ('Bow window 0' `w0` m wide).
    fn bow_house(w0: f64) -> String {
        let corners: [P; 6] = [
            [5.0, 0.0],
            [5.1, -0.35],
            [5.5, -0.6],
            [6.5, -0.6],
            [6.9, -0.35],
            [7.0, 0.0],
        ];
        let roles = [
            "left-wall",
            "facet-1-wall",
            "front-wall",
            "facet-3-wall",
            "right-wall",
        ];
        let mut lines: Vec<String> = Vec::new();
        for (i, role) in roles.iter().enumerate() {
            let name = format!("Bow {i}");
            let mut w = wall(&name, 0, corners[i], corners[i + 1], 2.8);
            if *role == "front-wall" {
                w = w.replace(",,\"", ",W00,\"");
                lines.push(w + bay(role).as_str());
                lines.push(opening(
                    "Bay window",
                    &name,
                    0,
                    [5.6, -0.6],
                    [6.4, -0.6],
                    0.8,
                    1.2,
                    SECTIONS,
                ));
                continue;
            }
            lines.push(w + bay(role).as_str());
            let m = mid(corners[i], corners[i + 1]);
            let d = unit(sub(corners[i + 1], corners[i]));
            let width = if i == 0 { w0 } else { 0.3 };
            let half = width / 2.0;
            lines.push(opening(
                &format!("Bow window {i}"),
                &name,
                0,
                [m[0] - half * d[0], m[1] - half * d[1]],
                [m[0] + half * d[0], m[1] + half * d[1]],
                width,
                1.2,
                SECTIONS,
            ));
        }
        let ring: Vec<String> = corners.iter().map(|[x, y]| format!("{x},{y},0")).collect();
        bay_house(&[])
            .lines()
            .flat_map(|line| {
                if line.starts_with("Bay W,")
                    || line.starts_with("Bay S,")
                    || line.starts_with("Bay window,")
                {
                    vec![]
                } else if line.starts_with("Bay E,") {
                    lines.clone()
                } else if line.starts_with("Bay roof,") {
                    vec![plane("Bay roof", 1, &corners, 0.0, 0.0, false) + bay("roof").as_str()]
                } else if line.starts_with("Bay floor,") {
                    vec![line.replace("5,0,0|5.3,-0.6,0|6.7,-0.6,0|7,0,0", &ring.join("|"))]
                } else {
                    vec![line.to_string()]
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn a_bow_bay_is_entered_as_a_canted_bay_with_one_notice() {
        let (model, errors, notices) = run(&bow_house(0.3));
        assert_eq!(errors, vec![], "{errors:#?}");
        let approximated: Vec<&str> = notices
            .iter()
            .map(|n| n.message.as_str())
            .filter(|m| m.contains("(approximation)"))
            .collect();
        assert_eq!(approximated, vec!["Bay 'Bow 0', 'Bow 1', 'Bow 2', 'Bow 3', 'Bow 4': 5-facet bow entered as a canted bay: front 'Bow 2' (1.00 m), sides 0.78 m from the opening ends to the front, each side's windows as one window of their total area (approximation)."]);
        let bay = bay_window_of(&model);
        assert!(
            (bay["bay_depth"].as_f64().unwrap() - 0.6).abs() < 1e-9,
            "{bay}"
        );
        assert!((bay["front_facet_width"].as_f64().unwrap() - 1.0).abs() < 1e-9);
        assert!((bay["full_opening_width"].as_f64().unwrap() - 2.0).abs() < 1e-9);
        assert_eq!(bay["front_window"]["width"], 0.8);
        // Each side's two 0.3 × 1.2 m windows: one window of 0.72 m² at 1.2 m.
        let side = &bay["side_window"];
        assert!(
            (side["height"].as_f64().unwrap() - 1.2).abs() < 1e-9,
            "{side}"
        );
        assert!(
            (side["width"].as_f64().unwrap() - 0.6).abs() < 1e-9,
            "{side}"
        );
        // The host wall spans the opening: no storey outline holds the bow.
        let ring = model["Zone"]["building_parts"]["Main"]["storeys"][0]["floorplan"]
            .as_str()
            .unwrap();
        assert!(!ring.contains("-0.6") && !ring.contains("-0.35"), "{ring}");
    }

    #[test]
    fn a_bow_side_notice_names_all_of_its_windows() {
        let (_, errors, notices) = run(&bow_house(0.4));
        assert_eq!(errors, vec![], "{errors:#?}");
        let sides: Vec<&str> = notices
            .iter()
            .map(|n| n.message.as_str())
            .filter(|m| m.contains("side windows"))
            .collect();
        assert_eq!(sides, vec!["Bay 'Bow 0', 'Bow 1', 'Bow 2', 'Bow 3', 'Bow 4': side windows 'Bow window 0', 'Bow window 1' (0.70 × 1.20 m) and 'Bow window 3', 'Bow window 4' (0.60 × 1.20 m) entered as one side window of their mean area, 0.65 × 1.20 m (approximation)."]);
    }

    #[test]
    fn bow_windows_on_one_side_that_differ_in_more_than_size_stop_and_are_named() {
        let text: String = bow_house(0.3)
            .lines()
            .map(|line| {
                if line.starts_with("Bow window 1,") {
                    line.replace("full opening", "closed")
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let (_, errors, _) = run(&text);
        let messages: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
        assert_eq!(messages, vec!["Bay windows 'Bow window 0' and 'Bow window 1' on one side of the bow differ in opening type. HEM:EPC takes one for the two bay sides. Choose the right opening type on the window that differs. Vulcan then gives the other windows the same."]);
    }

    #[test]
    fn bay_side_windows_that_differ_in_more_than_size_stop_and_are_named() {
        let sides = [
            opening(
                "Side W",
                "Bay W",
                0,
                [5.1, -0.2],
                [5.2, -0.4],
                0.3,
                1.3,
                SECTIONS,
            ),
            opening(
                "Side E",
                "Bay E",
                0,
                [6.8, -0.4],
                [6.9, -0.2],
                0.3,
                1.0,
                SECTIONS,
            ),
        ];
        let sides = sides.map(|s| {
            s.replacen(
                "full opening",
                "closed",
                usize::from(s.starts_with("Side E")),
            )
        });
        let (_, errors, _) = run(&bay_house(&sides));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0]
                .message
                .contains("differ in opening type. HEM:EPC takes one for the two bay sides")
                && errors[0].message.contains("'Side W'")
                && errors[0].message.contains("'Side E'"),
            "{}",
            errors[0].message
        );
    }

    #[test]
    fn a_window_in_the_wall_a_bay_covers_stops_and_is_named() {
        let covered = [opening(
            "Hidden",
            "W00",
            0,
            [5.5, 0.0],
            [6.5, 0.0],
            1.0,
            1.2,
            SECTIONS,
        )];
        let (_, errors, _) = run(&bay_house(&covered));
        // The bay is not entered, so its roof is then a second roof of the part.
        assert!(
            errors.iter().any(|e| e.path.ends_with("/Hidden")
                && e.message.contains("'Hidden'")
                && e.message.contains("covers")),
            "{errors:#?}"
        );
    }

    /// HEMIE's side wall a shared side window's vent node is on (`shared_side_window`).
    fn hemie_side(node: &str) -> &'static str {
        if node.ends_with("/right_side") {
            "right"
        } else {
            "left"
        }
    }

    /// HEMIE's side wall for a side wall facing `bearing`: its right side wall faces the front's
    /// bearing + 90° (hemie building_part.py, dormer_window.py), its left - 90°.
    fn side_facing(bearing: f64, front: f64) -> &'static str {
        if (bearing - front).rem_euclid(360.0) < 180.0 {
            "right"
        } else {
            "left"
        }
    }

    const VENTS: &str = "Ventilation Systems\nName,Type,parent_element,host_element,area_cm2,vent_type,coords,extra_json";

    /// Vented side windows that are the same are still the one side window; each side's vent
    /// traces to its own row (HEMIE's left and right side walls), the front window's to its.
    #[test]
    fn vented_bay_side_windows_trace_each_side() {
        let sides = [
            opening(
                "Side W",
                "Bay W",
                0,
                [5.1, -0.2],
                [5.2, -0.4],
                0.3,
                1.3,
                SECTIONS,
            ),
            opening(
                "Side E",
                "Bay E",
                0,
                [6.8, -0.4],
                [6.9, -0.2],
                0.3,
                1.3,
                SECTIONS,
            ),
        ];
        let csv = format!("{}\n{VENTS}\nVW,Vents,Side W,,40,,,\nVE,Vents,Side E,,40,,,\nVF,Vents,Bay window,,60,,,\n", bay_house(&sides));
        let (model, errors, vents) = run_traced(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let at = |row: &str| vents[&format!("/InfiltrationVentilation/Vents/{row}")].clone();
        // Bay W faces about 243°, Bay E about 117°, the front 180°.
        assert_eq!(
            hemie_side(&at("VW")),
            side_facing(243.0, 180.0),
            "{vents:#?}"
        );
        assert_eq!(
            hemie_side(&at("VE")),
            side_facing(117.0, 180.0),
            "{vents:#?}"
        );
        assert!(
            at("VE").ends_with("/bay_window/side_window/passive_vents/0"),
            "{vents:#?}"
        );
        assert_eq!(at("VW"), format!("{}/right_side", at("VE")));
        assert!(
            at("VF").ends_with("/bay_window/front_window/passive_vents/0"),
            "{vents:#?}"
        );
        assert_eq!(model.pointer(&at("VE")), Some(&json!({"area": 40.0})));
        // Side windows whose vents differ still differ.
        let csv = csv.replace("VE,Vents,Side E,,40", "VE,Vents,Side E,,50");
        let (_, errors, _) = run_traced(&csv);
        assert!(
            errors.iter().any(|e| e.message.contains("differ")),
            "{errors:#?}"
        );
    }

    /// The same for a dormer's cheek windows, and a vent in a room-in-the-roof gable window.
    /// A flat dormer on Roof S of a room in the roof: front window DW, cheek windows DL and DR, and
    /// gable window GW in the room's west gable.
    fn dormer_and_gable_windows() -> Vec<String> {
        let dormer = |role: &str| {
            format!(
                r#""{{""dormer_bundle"":{{""bundle_id"":""d1"",""role"":""{role}"",""host_element_name"":""Roof S"",""window_name"":""DW"",""parameters"":{{""dormerType"":""flat"",""frontWallHeight"":1.2}}}}}}""#
            )
        };
        let mut exposed = heated_roof();
        exposed.push(format!(
            r#"D front,Z,BuildingElementOpaque,2.4,90,2,1.2,180,6.0,FALSE,FALSE,Roof S,"3,1,2|5,1,2",{}"#,
            dormer("front-wall-anchor")
        ));
        exposed.push(format!(
            r#"D left,Z,BuildingElementOpaque,1,90,1,1.2,270,6.0,FALSE,FALSE,,"3,1,2|3,2,2",{}"#,
            dormer("left-cheek-wall")
        ));
        exposed.push(format!(
            r#"D right,Z,BuildingElementOpaque,1,90,1,1.2,90,6.0,FALSE,FALSE,,"5,2,2|5,1,2",{}"#,
            dormer("right-cheek-wall")
        ));
        exposed.push(opening(
            "DW",
            "D front",
            2,
            [3.5, 1.0],
            [4.5, 1.0],
            1.0,
            1.0,
            SECTIONS,
        ));
        exposed.push(opening(
            "DL",
            "D left",
            2,
            [3.0, 1.2],
            [3.0, 1.6],
            0.4,
            0.6,
            SECTIONS,
        ));
        exposed.push(opening(
            "DR",
            "D right",
            2,
            [5.0, 1.6],
            [5.0, 1.2],
            0.4,
            0.6,
            SECTIONS,
        ));
        exposed.push(opening(
            "GW",
            "G W",
            2,
            [0.0, 2.5],
            [0.0, 3.5],
            1.0,
            0.8,
            SECTIONS,
        ));
        exposed
    }

    #[test]
    fn vented_dormer_side_windows_and_gable_windows_trace_to_their_rows() {
        let exposed = dormer_and_gable_windows();
        // Cheek windows that differ only in size: one window of their mean area, with a notice.
        let mut resized = exposed.clone();
        let dr = resized.iter().position(|l| l.starts_with("DR,")).unwrap();
        resized[dr] = opening(
            "DR",
            "D right",
            2,
            [5.0, 1.7],
            [5.0, 1.2],
            0.5,
            0.6,
            SECTIONS,
        );
        let (_, errors, notices) = run(&room_in_roof(resized));
        assert_eq!(errors, vec![], "{errors:#?}");
        let approximated: Vec<&str> = notices
            .iter()
            .map(|n| n.message.as_str())
            .filter(|m| m.contains("(approximation)"))
            .collect();
        assert_eq!(approximated, vec!["Dormer 'D front': side windows 'DL' (0.40 × 0.60 m) and 'DR' (0.50 × 0.60 m) entered as one side window of their mean area, 0.45 × 0.60 m (approximation)."]);
        let csv = format!(
            "{}\n{VENTS}\nVL,Vents,DL,,40,,,\nVR,Vents,DR,,40,,,\nVG,Vents,GW,,30,,,\n",
            room_in_roof(exposed)
        );
        let (model, errors, vents) = run_traced(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let at = |row: &str| vents[&format!("/InfiltrationVentilation/Vents/{row}")].clone();
        // D left faces 270°, D right 90°, the dormer front 180°.
        assert_eq!(
            hemie_side(&at("VL")),
            side_facing(270.0, 180.0),
            "{vents:#?}"
        );
        assert_eq!(
            hemie_side(&at("VR")),
            side_facing(90.0, 180.0),
            "{vents:#?}"
        );
        assert!(
            at("VR").ends_with("/side_window/passive_vents/0")
                && at("VR").contains("/roof/dormers_"),
            "{vents:#?}"
        );
        assert_eq!(at("VL"), format!("{}/right_side", at("VR")));
        assert!(
            at("VG").contains("/roof/left_gable_wall/windows/0/passive_vents/0")
                || at("VG").contains("/roof/right_gable_wall/windows/0/passive_vents/0"),
            "{vents:#?}"
        );
        assert_eq!(model.pointer(&at("VG")), Some(&json!({"area": 30.0})));
    }

    /// HEMIE stops on glazing with a U- and a g-value but neither a frame material nor a frame area
    /// fraction (`window.py` `_external_window_building_element`), so the conversion asks for one.
    #[test]
    fn conservatory_glazing_with_u_and_g_needs_a_frame() {
        let house = conservatory_house("non-separated", &[0, 1]);
        let (row, stated) = (
            r#""frame_material"":""wood"""#,
            r#""{""u_value"":1.4,""g_value"":0.5,"#,
        );
        assert!(house.contains(row));
        let asks = |extra: &str| {
            let text: String = house
                .replace(&format!(r#","{row}"#), "")
                .replace(&format!(r#""{row},"#), "")
                .lines()
                .map(|l| match l.contains(",Z,BuildingElementTransparent,") {
                    true => l.replacen("\"{", &format!("{stated}{extra}"), 1) + "\n",
                    false => l.to_string() + "\n",
                })
                .collect();
            assert!(!text.contains("frame_material"), "{text}");
            let (_, errors) = run_derived(&text);
            errors
                .iter()
                .any(|e| format!("{e:?}").contains("states no frame material"))
        };
        assert!(asks(""));
        assert!(!asks(r#"""frame_area_fraction"":0.3,"#));
    }

    /// Wherever HEMIE takes a window's g-value and frame area fraction, its blank fields show them with
    /// their source: a wall's, a roof's, a dormer's and a bay's window, and a conservatory's glazing
    /// (`glazed_model`). A stated value shows no default, and a window in a party or sheltered wall
    /// has none (`window.py` `_party_window_building_element`, `_sheltered_window_building_element`).
    #[test]
    fn each_window_hemie_takes_a_g_value_of_shows_it_and_no_other_does() {
        let with = |text: &str, stated: &str| -> String {
            text.replace(
                r#"""frame_material"":""wood"""#,
                r#"""frame_material"":""wood or PVC"""#,
            )
            .lines()
            .map(|l| match l.contains(",Z,BuildingElementTransparent,") {
                true => l.replacen("\"{", &format!("\"{{{stated}"), 1) + "\n",
                false => l.to_string() + "\n",
            })
            .collect()
        };
        // Each window's defaults for the two fields, by its name, and the conversion's errors.
        let given = |text: &str, stated: bool| {
            let (derived, errors) = run_derived(text);
            assert!(errors.is_empty(), "{errors:#?}");
            let mut found: Vec<(String, String, Value, String)> = derived
                .into_iter()
                .filter(|d| ["g_value", "frame_area_fraction"].contains(&d.field.as_str()))
                .filter(|d| d.stated == stated)
                .map(|d| {
                    let name = d.path.trim_start_matches("/Window Elements/").to_string();
                    (name, d.field, d.value, d.from.unwrap_or_default())
                })
                .collect();
            found.sort_by_key(|(name, field, ..)| (name.clone(), field.clone()));
            found
        };
        let shown = |text: &str| given(text, false);
        let sections = r#"{""window_sections"":[{""window_type"":""closed"",""width_fraction"":0.4},{""window_type"":""full opening""}]}"#;
        let wall_window = |extra: &str| {
            let mut exposed = box_walls(&BOX, &[0, 1]);
            exposed.extend(gable_roof());
            exposed.push(opening(
                "Win",
                "W01",
                0,
                [8.0, 2.0],
                [8.0, 3.0],
                1.0,
                1.2,
                extra,
            ));
            csv(&settings(), &exposed, &ground(&BOX))
        };
        let sides = [
            opening(
                "Side W",
                "Bay W",
                0,
                [5.1, -0.2],
                [5.2, -0.4],
                0.3,
                1.3,
                SECTIONS,
            ),
            opening(
                "Side E",
                "Bay E",
                0,
                [6.8, -0.4],
                [6.9, -0.2],
                0.3,
                1.3,
                SECTIONS,
            ),
        ];
        let mut in_roof = dormer_and_gable_windows();
        in_roof.push(
            opening(
                "RL",
                "Roof N",
                2,
                [3.0, 4.0],
                [4.0, 4.0],
                1.0,
                1.0,
                SECTIONS,
            )
            .replace(",1,90,", ",1,40,"),
        );
        let conservatory = conservatory_house("non-separated", &[0, 1]);
        for (text, windows) in [
            (wall_window(SECTIONS), vec!["Win"]),
            (wall_window(sections), vec!["Win"]),
            (bay_house(&sides), vec!["Bay window", "Side E", "Side W"]),
            (room_in_roof(in_roof), vec!["DL", "DR", "DW", "GW", "RL"]),
            (
                conservatory.clone(),
                vec!["CW E", "CW N", "CW W", "Rooflight"],
            ),
        ] {
            let of = |field: &str, value: f64, from: &str| {
                let row = |w: &&str| {
                    (
                        w.to_string(),
                        field.to_string(),
                        json!(value),
                        from.to_string(),
                    )
                };
                windows.iter().map(row).collect::<Vec<_>>()
            };
            let frame = of("frame_area_fraction", 0.3, "the frame material");
            let glass = of("g_value", 0.76, "the glazing type");
            let both: Vec<_> = frame
                .iter()
                .zip(&glass)
                .flat_map(|(f, g)| [f.clone(), g.clone()])
                .collect();
            assert_eq!(shown(&with(&text, "")), both);
            assert_eq!(shown(&with(&text, r#"""g_value"":0.5,"#)), frame);
            // A stated one is what the chip goes back from: its source's value, for the editor alone.
            assert_eq!(given(&with(&text, r#"""g_value"":0.5,"#), true), glass);
            assert_eq!(
                shown(&with(&text, r#"""frame_area_fraction"":0.2,"#)),
                glass
            );
        }
        // A conservatory's party wall: its glazing has none, and the others keep theirs.
        let party = conservatory.replace(
            "C E,Z,BuildingElementOpaque",
            "C E,Z,BuildingElementPartyWall",
        );
        let named: BTreeSet<String> = shown(&with(&party, ""))
            .into_iter()
            .map(|(name, ..)| name)
            .collect();
        assert_eq!(
            named.into_iter().collect::<Vec<_>>(),
            ["CW N", "CW W", "Rooflight"]
        );
        let external = "W01,Z,BuildingElementOpaque,1,90,1,2.8,0,0,FALSE,FALSE,,\"8,0,0|8,6,0\",";
        for (ty, extra) in [
            ("PartyWall", ""),
            (
                "AdjacentUnconditionedSpace_Simple",
                r#""{""adjacent_space_type"":""garage"",""wall_construction_type"":""cavity""}""#,
            ),
        ] {
            let text = wall_window(SECTIONS);
            assert!(text.contains(external), "{text}");
            let row =
                external.replace("BuildingElementOpaque", &format!("BuildingElement{ty}")) + extra;
            assert_eq!(shown(&with(&text.replace(external, &row), "")), [], "{ty}");
        }
    }

    /// HEMIE uses a window's heat capacity and mass distribution only in a party or sheltered wall
    /// (`window.py`), so a value stated on any other glazing changes nothing: the converted model is the
    /// same, and values that differ, or that no field takes, stop no run.
    #[test]
    fn a_heat_capacity_stated_on_a_window_in_an_external_element_is_not_read() {
        let sides = [
            ("Side W", "Bay W", [5.1, -0.2], [5.2, -0.4]),
            ("Side E", "Bay E", [6.8, -0.4], [6.9, -0.2]),
        ]
        .map(|(name, host, a, b)| opening(name, host, 0, a, b, 0.3, 1.3, SECTIONS));
        let conservatory = conservatory_house("non-separated", &[0, 1]);
        let party = conservatory.replace(
            "C E,Z,BuildingElementOpaque",
            "C E,Z,BuildingElementPartyWall",
        );
        // Each window states its own value: a number, a number as text, a word.
        let stating = |text: &str, only: &str| -> String {
            let mut n = 0;
            text.lines()
                .map(|l| {
                    if !l.contains(",Z,BuildingElementTransparent,") || !l.starts_with(only) {
                        return format!("{l}\n");
                    }
                    n += 1;
                    let value = [r#"41000"#, r#"""heavy"""#, r#"""52000"""#][n % 3];
                    let class = [r#"""E"""#, r#"""no class"""#, r#"""I"""#][n % 3];
                    l.replacen(
                        "\"{",
                        &format!(r#""{{""areal_heat_capacity"":{value},""mass_distribution_class"":{class},"#),
                        1,
                    ) + "\n"
                })
                .collect()
        };
        for text in [
            bay_house(&sides),
            room_in_roof(dormer_and_gable_windows()),
            conservatory.clone(),
        ] {
            let plain = run(&text);
            assert!(plain.1.is_empty(), "{:#?}", plain.1);
            let stated = run(&stating(&text, ""));
            assert!(stated.1.is_empty(), "{:#?}", stated.1);
            assert_eq!(stated.0, plain.0);
            // Each stated value has one notice, on its window, and no other notice changes. (The two runs
            // had the same notices while nothing told the assessor that the value counts for nothing.)
            let (unused, others): (Vec<_>, Vec<_>) = stated
                .2
                .into_iter()
                .partition(|n| n.code == crate::target_mappings::TARGET_UNUSED_INPUT);
            assert_eq!(format!("{others:?}"), format!("{:?}", plain.2));
            let mut paths: Vec<&str> = unused.iter().map(|n| n.path.as_str()).collect();
            paths.sort_unstable();
            let mut expected: Vec<String> = text
                .lines()
                .filter(|l| l.contains(",Z,BuildingElementTransparent,"))
                .flat_map(|l| {
                    let name = l.split(',').next().unwrap();
                    ["areal_heat_capacity", "mass_distribution_class"]
                        .map(|field| format!("/Zone/Z/BuildingElement/{name}/{field}"))
                })
                .collect();
            expected.sort_unstable();
            assert_eq!(paths, expected);
            assert!(!plain
                .2
                .iter()
                .any(|n| n.code == crate::target_mappings::TARGET_UNUSED_INPUT));
        }
        // In a party wall HEMIE reads both, so a value that it cannot take still stops the run there.
        let (_, errors, notices) = run(&stating(&party, "CW E"));
        assert!(!notices
            .iter()
            .any(|n| n.code == crate::target_mappings::TARGET_UNUSED_INPUT));
        let paths: Vec<&str> = errors.iter().map(|e| e.path.as_str()).collect();
        assert!(
            paths
                .iter()
                .any(|p| p.ends_with("CW E/areal_heat_capacity")),
            "{errors:#?}"
        );
    }

    #[test]
    fn equal_bay_side_windows_are_the_side_window() {
        let sides = [
            opening(
                "Side W",
                "Bay W",
                0,
                [5.1, -0.2],
                [5.2, -0.4],
                0.3,
                1.3,
                SECTIONS,
            ),
            opening(
                "Side E",
                "Bay E",
                0,
                [6.8, -0.4],
                [6.9, -0.2],
                0.3,
                1.3,
                SECTIONS,
            ),
        ];
        let (model, errors, _) = run(&bay_house(&sides));
        assert!(errors.is_empty(), "{errors:#?}");
        let walls = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap()
            .clone();
        let bay = walls.iter().find_map(|w| w.get("bay_window")).unwrap();
        assert_eq!(bay["side_window"]["width"], 0.3);
    }

    /// The glazing the fixture conservatory states: 0.75 of each wall, 0.3 of the roof.
    const STATED: &str =
        r#"{""wallHeight"":2.4,""wallGlazingFraction"":0.75,""roofGlazingFraction"":0.3}"#;

    fn conservatory(role: &str, status: &str) -> String {
        let parameters = if role == "front-wall" {
            format!(r##",""parameters"":{STATED},""bundle_name"":""Conservatory 1"""##)
        } else {
            String::new()
        };
        member(
            "conservatory",
            role,
            "W02",
            &format!(r##",""conservatory_type"":""{status}""{parameters}"##),
        )
    }

    /// A box with a lean-to conservatory bundle on its north wall, W02, which stays one wall.
    /// `levels` are the box's storeys; its loft roof sits on the top one.
    /// A conservatory with a type HEM:EPC does not take is asked for it by the part editor's one
    /// control, not by the type's code values.
    #[test]
    fn a_conservatory_with_an_unknown_type_names_the_control_that_sets_it() {
        let (_, errors, _) = run(&conservatory_house("open", &[0, 1]));
        let typed: Vec<&str> = errors
            .iter()
            .filter(|e| e.message.contains("states the type"))
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(
            typed,
            ["Conservatory 'Conservatory 1' states the type 'open', which HEM:EPC does not take. Set conservatory 'Conservatory 1' as heated and open."],
            "{errors:#?}"
        );
    }

    fn conservatory_house(status: &str, levels: &[i64]) -> String {
        let c = |role: &str| cell(conservatory(role, status));
        let glazing = |role: &str| conservatory(role, status);
        let mut exposed: Vec<String> = box_walls(&BOX, levels);
        exposed.push(wall("C E", 0, [6.0, 6.0], [6.0, 9.0], 2.4) + c("right-wall").as_str());
        exposed.push(
            wall("C N", 0, [6.0, 9.0], [2.0, 9.0], 2.4).replace(",,\"", ",W02,\"")
                + c("front-wall").as_str(),
        );
        exposed.push(
            wall("C W", 0, [2.0, 9.0], [2.0, 6.0], 2.4)
                + c("left-wall").as_str().replace(
                    r#"{""hemie_bundle"""#,
                    r#"{""geometry_face"":{""top_profile"":[{""h"":2.4},{""h"":3.2}]},""hemie_bundle"""#,
                ).as_str(),
        );
        exposed.push(sill(
            0.6,
            opening(
                "CW E",
                "C E",
                0,
                [6.0, 7.0],
                [6.0, 8.0],
                2.0,
                1.2,
                &glazing("right-glazing"),
            ),
        ));
        exposed.push(sill(
            0.6,
            opening(
                "CW N",
                "C N",
                0,
                [5.0, 9.0],
                [3.0, 9.0],
                3.0,
                1.6,
                &glazing("front-glazing"),
            ),
        ));
        exposed.push(sill(
            1.2,
            opening(
                "CW W",
                "C W",
                0,
                [2.0, 8.0],
                [2.0, 7.0],
                2.4,
                1.8,
                &glazing("left-glazing"),
            ),
        ));
        // Its area is net of the 3 m² rooflight, as the editor exports it.
        exposed.push(
            plane(
                "C roof",
                1,
                &[[2.0, 6.0], [6.0, 6.0], [6.0, 9.0], [2.0, 9.0]],
                15.0,
                0.0,
                false,
            )
            .replacen(",10,", ",7,", 1)
                + c("roof").as_str(),
        );
        exposed.push(opening(
            "Rooflight",
            "C roof",
            1,
            [3.0, 7.0],
            [5.0, 7.0],
            2.0,
            1.5,
            &glazing("roof-glazing"),
        ));
        let top = *levels.last().unwrap() + 1;
        exposed.extend(gable_roof().into_iter().map(|r| {
            r.replace(",2|", &format!(",{top}|"))
                .replace(",2\",", &format!(",{top}\","))
        }));
        let ground = format!(
            "{}\nC floor,Z,BuildingElementGround,12,Slab_no_edge_insulation,\"2,6,0|6,6,0|6,9,0|2,9,0\",{}",
            ground(&BOX).replace("floor_type,coords", "floor_type,coords,extra_json"),
            c("floor")
        );
        csv(&settings(), &exposed, &ground)
    }

    /// An opening row with its base `height` above the floor in place of 1 m.
    fn sill(height: f64, row: String) -> String {
        row.replacen(",0,1,FALSE,", &format!(",0,{height},FALSE,"), 1)
    }

    /// A storey drawn over a conservatory with a floor of no walls between them is a part of its
    /// own, stacked over the conservatory, and is not a conservatory (nor named as one). An upper
    /// storey that overhangs the conservatory with no floor between is refused, as before.
    #[test]
    fn a_storey_over_a_conservatory_is_not_a_conservatory() {
        let over: [P; 4] = [[2.0, 6.0], [6.0, 6.0], [6.0, 9.0], [2.0, 9.0]];
        let rows: Vec<String> = box_walls(&over, &[2])
            .into_iter()
            .chain([
                plane("Over floor", 2, &over, 180.0, 0.0, false),
                plane("Over roof", 3, &over, 0.0, 0.0, false),
            ])
            .collect();
        let with = |rows: &[String]| {
            conservatory_house("non-separated", &[0, 1]).replacen(
                &format!("Exposed Elements\n{HEADER}\n"),
                &format!("Exposed Elements\n{HEADER}\n{}\n", rows.join("\n")),
                1,
            )
        };
        let (model, errors, _) = run(&with(&rows));
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = model["Zone"]["building_parts"].as_object().unwrap();
        let conservatories: Vec<&String> = parts
            .iter()
            .filter(|(_, p)| p.get("is_non_separated_conservatory").is_some())
            .map(|(name, _)| name)
            .collect();
        assert_eq!(conservatories.len(), 1, "{parts:#?}");
        let stacked: Vec<&Value> = parts
            .values()
            .filter(|p| p.get("base_height").is_some())
            .collect();
        assert_eq!(stacked.len(), 1, "{parts:#?}");
        assert_eq!(stacked[0]["base_height"], 5.6);
        assert!(stacked[0].get("is_non_separated_conservatory").is_none());
        // F2 drawn over the house and the conservatory, with no floor between: as before, the
        // conservatory has two storeys.
        let overhang: [P; 8] = [
            [0.0, 0.0],
            [8.0, 0.0],
            [8.0, 6.0],
            [6.0, 6.0],
            [6.0, 9.0],
            [2.0, 9.0],
            [2.0, 6.0],
            [0.0, 6.0],
        ];
        let house = conservatory_house("non-separated", &[0]);
        let rows = box_walls(&overhang, &[1]);
        let text = house.replacen(
            &format!("Exposed Elements\n{HEADER}\n"),
            &format!("Exposed Elements\n{HEADER}\n{}\n", rows.join("\n")),
            1,
        );
        let (_, errors, _) = run(&text);
        assert!(
            errors.iter().any(|e| e
                .message
                .contains("has 2 storeys. A conservatory is a single storey")),
            "{errors:#?}"
        );
    }

    /// A building part's name is its key in the model: a conservatory named as the main part, or as
    /// another conservatory, is refused with one message naming both, not written over the other.
    #[test]
    fn a_conservatory_named_as_another_part_is_refused() {
        let conservatory = |id: &str, host: &str, name: &str, x: f64| {
            // A blank name: none saved, so the part is its front wall's name, "{id} front", less " front".
            let tag = |role: &str| {
                let mut t = json!({"kind": "conservatory", "bundle_id": id, "role": role, "host_wall": host});
                if !name.is_empty() {
                    t["bundle_name"] = json!(name);
                }
                json!({"hemie_bundle": t})
            };
            let square = format!("{x},0,0|{},0,0|{},3,0|{x},3,0", x + 3.0, x + 3.0);
            [
                json!({"Name": format!("{id} front"), "Type": "BuildingElementOpaque", "coords": format!("{x},3,0|{},3,0", x + 3.0), "extra_json": tag("front-wall")}),
                json!({"Name": format!("{id} floor"), "Type": "BuildingElementGround", "floor_type": "Suspended_floor", "coords": square, "extra_json": tag("floor")}),
            ]
        };
        let refusals = |names: [&str; 2]| {
            let rows: Rows = BTreeMap::from([(
                "Ground Elements".to_string(),
                conservatory("c-1", "Wall (S)", names[0], 10.0)
                    .into_iter()
                    .chain(conservatory("c-2", "Wall (N)", names[1], 20.0))
                    .map(|row| serde_json::from_value(row).unwrap())
                    .collect(),
            )]);
            let els = elements(&rows);
            let part = |x: f64| Part {
                poly: vec![[x, 0.0], [x + 3.0, 0.0], [x + 3.0, 3.0], [x, 3.0]],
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
            let model = Value::Null;
            let mut ctx = Ctx::new(&model, &rows);
            let named = conservatories(&mut ctx, &els, &[part(0.0), part(10.0), part(20.0)]);
            let messages: Vec<String> = ctx.errors.into_iter().map(|e| e.message).collect();
            (named, messages)
        };
        assert_eq!(
            refusals(["Conservatory 1", "Conservatory 1"]).1,
            ["The conservatories on walls 'Wall (S)' and 'Wall (N)' are both named 'Conservatory 1'. Give each its own name."]
        );
        assert_eq!(
            refusals(["Main", "Conservatory 2"]).1,
            ["Conservatory 'Main' on wall 'Wall (S)' has the name of the main building part. Give the conservatory another name."]
        );
        assert_eq!(
            refusals(["", "c-1"]).1,
            ["The conservatories on walls 'Wall (S)' and 'Wall (N)' are both named 'c-1'. Give each its own name."]
        );
        assert_eq!(
            refusals(["Conservatory 1", "Conservatory 2"]),
            (
                vec![
                    None,
                    Some("Conservatory 1".into()),
                    Some("Conservatory 2".into())
                ],
                Vec::<String>::new()
            )
        );
    }

    fn conservatory_part(model: &Value) -> &Value {
        &model["Zone"]["building_parts"]["Conservatory 1"]
    }

    #[test]
    fn a_door_into_a_non_separated_conservatory_is_inside_the_dwelling_and_left_out() {
        let text = conservatory_house("non-separated", &[0, 1]).replace(
            "\n\nGround Elements",
            &format!(
                "\n{}\n\nGround Elements",
                door("Patio", "W02", [5.0, 6.0], [3.0, 6.0])
            ),
        );
        let (model, errors, notices) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(notices.iter().any(|n| n.path.ends_with("/Patio")
            && n.message
                .contains("inside the dwelling, so it is not entered")));
        let doors = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|w| w["doors"].as_array())
            .flatten()
            .count();
        assert_eq!(doors, 1, "only the front door");
    }

    #[test]
    fn a_non_separated_conservatory_is_a_conservatory_building_part() {
        let (model, errors, notices) = run(&conservatory_house("non-separated", &[0, 1]));
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = &model["Zone"]["building_parts"];
        let c = conservatory_part(&model);
        assert_eq!(c["is_non_separated_conservatory"], true);
        // DESNZ: a conservatory's walls run to the eaves, with no storey gap.
        assert!((c["storeys"][0]["ceiling_height"].as_f64().unwrap() - 2.4).abs() < 1e-9);
        let fractions: Vec<f64> = c["walls"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| {
                assert_eq!(w["wall_type"], "conservatory", "{w}");
                assert_eq!(w["window_type"], "closed");
                assert!(w.get("windows").is_none());
                w["glazing_fraction"].as_f64().unwrap()
            })
            .collect();
        // The fraction the conservatory states, on every wall: nothing is derived from the
        // drawn glazing (the west glazing's 1.2 m sill once gave 0.5 there).
        assert_eq!(fractions, [0.75, 0.75, 0.75]);
        let roof = &c["roof"];
        assert_eq!(roof["roof_type"], "Conservatory Pitched");
        assert_eq!(roof["pitch_type"], "mono");
        assert_eq!(roof["pitch"], 15.0);
        assert!((roof["glazing_fraction"].as_f64().unwrap() - 0.3).abs() < 1e-9);
        assert_eq!(roof["opaque_construction"], "heated_pitched_roof");
        // Facing north (the slope), the profiled west gable is on the left.
        assert_eq!(roof["is_external_left_gable_wall"], true);
        assert_eq!(roof["is_external_right_gable_wall"], false);
        assert!(notices.iter().any(|n| n.message.contains("fully glazed")));
        // The opening type shows "Closed (default)": no notice repeats it.
        assert!(!notices
            .iter()
            .any(|n| n.message.contains("opens as closed")));
        let main = &parts["Main"];
        assert!(main.get("is_non_separated_conservatory").is_none());
        // The host wall is internal where the conservatory adjoins it: the main part's ground
        // outline keeps W02 on either side only.
        let ground_walls = main["walls"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|w| w["storey_index"] == 0)
            .count();
        assert_eq!(ground_walls, 5, "{main}");
    }

    /// Each conservatory wall's glazing fraction, in the order HEMIE lists the walls.
    fn wall_fractions(text: &str) -> Vec<f64> {
        let (model, errors, _) = run(text);
        assert!(errors.is_empty(), "{errors:#?}");
        conservatory_part(&model)["walls"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| w["glazing_fraction"].as_f64().unwrap())
            .collect()
    }

    #[test]
    fn a_dwarf_wall_gives_each_wall_the_share_of_the_eaves_height_above_it() {
        let house = conservatory_house("non-separated", &[0, 1]);
        let dwarf = |parameters: &str| wall_fractions(&with_parameters(&house, "W02", parameters));
        // As stated before (0.75), from a 0.6 m dwarf wall under a 2.4 m eaves.
        assert_eq!(
            dwarf(r#"{""wallHeight"":2.4,""dwarfWallHeight"":0.6,""roofGlazingFraction"":0.3}"#),
            [0.75, 0.75, 0.75]
        );
        // A saved 0.3 under 2.1 m reads as the dwarf wall 2.1 − 0.3 × 2.1, which the editor
        // stores exactly: the fraction comes back as 0.3, not 0.29999999999999993.
        let read = 2.1 - 0.3 * 2.1;
        assert_ne!(1.0 - read / 2.1, 0.3);
        assert_eq!(
            dwarf(&format!(
                r#"{{""wallHeight"":2.1,""dwarfWallHeight"":{read},""roofGlazingFraction"":0.3}}"#
            )),
            [0.3, 0.3, 0.3]
        );
    }

    #[test]
    fn a_wall_glazing_the_user_sized_gives_its_wall_its_own_share() {
        // The north glazing, 3.0 × 1.6 m, sized by the user on the 4 m wall under a 2.4 m eaves:
        // 4.8 ÷ 9.6. The other walls keep the stated share.
        let house = conservatory_house("non-separated", &[0, 1]).replace(
            r#"""role"":""front-glazing"""#,
            r#"""role"":""front-glazing"",""sized"":true"#,
        );
        let mut fractions = wall_fractions(&house);
        fractions.sort_by(f64::total_cmp);
        assert_eq!(fractions, [0.5, 0.75, 0.75]);
    }

    #[test]
    fn a_dwarf_wall_share_keeps_what_the_user_gave_and_a_saved_fraction_comes_back_exactly() {
        // Not rounded to a precision: 0.65 m under a 2.4 m eaves, and a dwarf wall just under it.
        let house = conservatory_house("non-separated", &[0, 1]);
        let dwarf = |d: f64| {
            wall_fractions(&with_parameters(
                &house,
                "W02",
                &format!(
                    r#"{{""wallHeight"":2.4,""dwarfWallHeight"":{d},""roofGlazingFraction"":0.3}}"#
                ),
            ))
        };
        assert_eq!(dwarf(0.65), [0.729166667; 3]);
        assert_eq!(dwarf(2.399), [0.000416667; 3]);
        // Every eaves height from 2.00 to 3.20 m and fraction from 0.01 to 1.00: the editor reads a
        // saved fraction as the dwarf wall H − f × H, and the share above it is f again, exactly.
        for h in 200..=320 {
            for f in 1..=100 {
                let (h, f) = (f64::from(h) / 100.0, f64::from(f) / 100.0);
                assert_eq!(share_above_dwarf_wall(h - f * h, h), f, "{h} m, {f}");
            }
        }
    }

    #[test]
    fn a_wall_glazing_sized_past_its_wall_is_an_error_naming_the_wall() {
        // The 3.0 × 1.6 m north glazing, sized, on the 4 m wall under a 1 m eaves: 4.8 m² of 4 m².
        let house = with_parameters(
            &conservatory_house("non-separated", &[0, 1]).replace(
                r#"""role"":""front-glazing"""#,
                r#"""role"":""front-glazing"",""sized"":true"#,
            ),
            "W02",
            r#"{""wallHeight"":1,""dwarfWallHeight"":0.6,""roofGlazingFraction"":0.3}"#,
        );
        let (_, errors, _) = run(&house);
        assert!(
            errors.iter().any(|e| e.path.ends_with("/C N")
                && e.message.contains("is 4.8 m², more than the wall's 4 m²")),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_conservatory_fault_is_reported_once() {
        let house = conservatory_house("non-separated", &[0, 1]);
        let count = |text: &str, needle: &str| {
            let (_, errors, _) = run(text);
            errors.iter().filter(|e| e.message.contains(needle)).count()
        };
        // No dwarf wall, or one above the eaves: one error, not one per wall.
        let no_dwarf = with_parameters(
            &house,
            "W02",
            r#"{""wallHeight"":2.4,""roofGlazingFraction"":0.3}"#,
        );
        assert_eq!(count(&no_dwarf, "states no dwarf wall height"), 1);
        let high = with_parameters(
            &house,
            "W02",
            r#"{""wallHeight"":2.4,""dwarfWallHeight"":2.5,""roofGlazingFraction"":0.3}"#,
        );
        assert_eq!(
            count(
                &high,
                "has a dwarf wall of 2.5 m. Give the dwarf wall a height from 0 m to below the eaves height (2.4 m)."
            ),
            1
        );
        assert_eq!(count(&high, "glazed share"), 0);
        // No eaves height and no host wall to take it from: one eaves error, and nothing about the
        // dwarf wall it states.
        let hostless = with_parameters(
            &house,
            "W02",
            r#"{""dwarfWallHeight"":0.6,""roofGlazingFraction"":0.3}"#,
        )
        .replace(r#"""host_wall"":""W02"""#, r#"""host_wall"":""Gone"""#)
        .replace(",W02,\"", ",,\"");
        let (_, errors, _) = run(&hostless);
        assert_eq!(
            errors
                .iter()
                .filter(|e| e.message.contains("has no eaves height"))
                .count(),
            1,
            "{errors:#?}"
        );
        assert!(
            !errors.iter().any(|e| e.message.contains("dwarf wall")),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_conservatory_finds_its_host_wall_as_the_editor_does() {
        // Its tag names a wall that is gone; its front wall's parent element is W02 (2.8 m), as
        // the editor's `hemieBundleHost` reads it: the eaves height defaults to that wall's.
        let house = with_parameters(
            &conservatory_house("non-separated", &[0, 1]),
            "W02",
            r#"{""dwarfWallHeight"":0.7,""roofGlazingFraction"":0.3}"#,
        )
        .replace(r#"""host_wall"":""W02"""#, r#"""host_wall"":""Gone"""#);
        let (mut derived, errors) = run_derived(&house);
        derived.retain(|d| d.path.starts_with("/Zone/"));
        assert!(
            !errors.iter().any(|e| e.message.contains("eaves")),
            "{errors:#?}"
        );
        assert_eq!(derived.len(), 1, "{derived:#?}");
        assert_eq!(derived[0].value, 2.8);
    }

    #[test]
    fn a_conservatory_roof_glazing_with_no_opening_type_is_closed() {
        // A hand-drawn rooflight that opens beside the editor's, which states none (closed): two
        // opening types on one roof, not the one that is stated.
        let house = conservatory_house("non-separated", &[0, 1]).replace(
            "\n\nGround Elements",
            &format!(
                "\n{}\n\nGround Elements",
                opening(
                    "Hand light",
                    "C roof",
                    1,
                    [3.0, 8.0],
                    [4.0, 8.0],
                    1.0,
                    0.5,
                    r#"{""window_sections"":[{""window_type"":""half opening top""}]}"#
                )
            ),
        );
        let (_, errors, _) = run(&house);
        assert!(
            errors.iter().any(|e| e
                .message
                .contains(r#"opens as 'Does not open', 'Hinged, top half only'"#)),
            "{errors:#?}"
        );
    }

    #[test]
    fn conservatory_rooflights_that_differ_in_security_risk_still_run() {
        // HEMIE enters a conservatory roof's glazing as no security risk, whatever is stated
        // (roof.py ConservatoryFlatRoof/ConservatoryPitchedRoof glazed_model): a mix is no fault.
        let house = conservatory_house("non-separated", &[0, 1]).replace(
            "\n\nGround Elements",
            &format!(
                "\n{}\n{}\n\nGround Elements",
                opening(
                    "Risk light",
                    "C roof",
                    1,
                    [3.0, 8.0],
                    [4.0, 8.0],
                    1.0,
                    0.5,
                    r#"{""security_risk"":true}"#
                ),
                opening(
                    "Safe light",
                    "C roof",
                    1,
                    [4.0, 8.0],
                    [5.0, 8.0],
                    1.0,
                    0.5,
                    r#"{""security_risk"":false}"#
                )
            ),
        );
        let (model, errors, _) = run(&house);
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(conservatory_part(&model)["roof"]
            .get("is_security_risk")
            .is_none());
    }

    #[test]
    fn conservatory_rooflights_that_differ_in_opening_type_stop_with_the_named_fix() {
        let light = |name: &str, x: f64, opens: &str| {
            opening(
                name,
                "C roof",
                1,
                [x, 8.0],
                [x + 1.0, 8.0],
                1.0,
                0.5,
                &format!(r#"{{""window_sections"":[{{""window_type"":""{opens}""}}]}}"#),
            )
        };
        let house = |second: &str| {
            conservatory_house("non-separated", &[0, 1]).replace(
                "\n\nGround Elements",
                &format!(
                    "\n{}\n{}\n\nGround Elements",
                    light("Light A", 3.0, "closed"),
                    light("Light B", 4.0, second)
                ),
            )
        };
        let (_, errors, _) = run(&house("top third opening"));
        assert!(
            errors.iter().any(|e| e.message.contains("'Light A', 'Light B'")
                && e.message.contains("opens as 'Does not open', 'Hinged, top third only'.")
                && e.message.ends_with("Choose the right opening type on the window that differs. Vulcan then gives the other windows the same.")),
            "{errors:#?}"
        );
        // The fix: the same opening type on both.
        let (_, errors, _) = run(&house("closed"));
        assert!(
            !errors.iter().any(|e| e.message.contains("opening type")),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_conservatory_with_a_dwarf_wall_and_no_roof_glazing_fraction_is_asked_for_one() {
        // Its rooflights give no roof glazing fraction: the editor reads one from them only when it
        // opens a file saved before the fraction was asked.
        let house = with_parameters(
            &conservatory_house("non-separated", &[0, 1]),
            "W02",
            r#"{""wallHeight"":2.4,""dwarfWallHeight"":0.6}"#,
        );
        let (_, errors, _) = run(&house);
        // One fault, named on the front wall, which holds the field (the editor shows it there once).
        let share: Vec<_> = errors
            .iter()
            .filter(|e| e.message.contains("states no roof glazed share"))
            .collect();
        assert_eq!(share.len(), 1, "{errors:#?}");
        assert!(
            share[0]
                .message
                .ends_with("Give 'Conservatory 1' a roof glazed share."),
            "{}",
            share[0].message
        );
        assert!(
            share[0].path.ends_with("/C N/roofGlazingFraction"),
            "{}",
            share[0].path
        );
    }

    #[test]
    fn a_fully_glazed_conservatory_roof_has_a_glazing_fraction_of_one() {
        // The rooflight is the whole plane, so the plane's exported net area is 0.
        let house = with_parameters(
            &conservatory_house("non-separated", &[0, 1]),
            "W02",
            r#"{""wallHeight"":2.4,""wallGlazingFraction"":0.75,""roofGlazingFraction"":1}"#,
        );
        let csv: String = house
            .lines()
            .map(|l| {
                if l.starts_with("C roof,") {
                    l.replacen(",7,", ",0,", 1)
                } else {
                    l.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let (model, errors, _) = run(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &conservatory_part(&model)["roof"];
        assert_eq!(roof["glazing_fraction"], 1.0);
        assert!(roof.get("opaque_construction").is_none());
    }

    #[test]
    fn conservatory_glazing_close_shading_is_on_its_wall() {
        let with_overhang = |l: &str| {
            l.replacen(
                r#"{""hemie_bundle"""#,
                r#"{""overhang"":""roof eaves overhang"",""hemie_bundle"""#,
                1,
            )
        };
        let csv: String = conservatory_house("non-separated", &[0, 1])
            .lines()
            .map(|l| {
                if l.starts_with("CW N,") {
                    with_overhang(l)
                } else {
                    l.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let (model, errors, _) = run(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let shaded: Vec<&Value> = conservatory_part(&model)["walls"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|w| w.get("overhang").is_some())
            .collect();
        assert_eq!(shaded.len(), 1);
        assert_eq!(shaded[0]["overhang"], "roof eaves overhang");
    }

    #[test]
    fn conservatory_wall_glazing_that_differs_in_security_risk_stops_until_it_is_the_same() {
        // The assessor chose the front wall glazing's security risk, and a second glazing on that
        // wall, as a file saved with one can hold, has `second` chosen.
        let with_second = |second: bool| -> String {
            let risk = |l: &str, name: &str, risk: bool| {
                l.replacen("CW N,", &format!("{name},"), 1).replacen(
                    r#"{""hemie_bundle"""#,
                    &format!(r#"{{""security_risk"":{risk},""_security_risk_chosen"":true,""hemie_bundle"""#),
                    1,
                )
            };
            conservatory_house("non-separated", &[0, 1])
                .lines()
                .flat_map(|l| {
                    if l.starts_with("CW N,") {
                        vec![risk(l, "CW N", true), risk(l, "CW N2", second)]
                    } else {
                        vec![l.to_string()]
                    }
                })
                .collect::<Vec<_>>()
                .join("\n")
        };
        let (_, errors, _) = run(&with_second(false));
        assert!(
            errors
                .iter()
                .any(|e| e.message.ends_with("Choose the right security risk on the window that differs. Vulcan then gives the other windows the same.")),
            "{errors:#?}"
        );
        // The fix: the same security risk on both.
        let (model, errors, _) = run(&with_second(true));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(conservatory_part(&model)["walls"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w["is_security_risk"] == true));
    }

    #[test]
    fn windows_in_a_roof_take_no_security_risk_unless_the_assessor_chose_one() {
        // A dormer's window, a room in the roof's gable window and a roof window are in the roof:
        // No, as HEMIE takes a window in a roof, and the editor shows it as the default.
        let risks = |model: &Value| {
            let mut found = Vec::new();
            fn walk(v: &Value, found: &mut Vec<Value>) {
                match v {
                    Value::Object(m) => {
                        if let Some(r) = m.get("is_security_risk") {
                            found.push(r.clone());
                        }
                        m.values().for_each(|x| walk(x, found));
                    }
                    Value::Array(a) => a.iter().for_each(|x| walk(x, found)),
                    _ => {}
                }
            }
            walk(&model["Zone"]["building_parts"]["Main"]["roof"], &mut found);
            found
        };
        let mut windows = dormer_and_gable_windows();
        // A roof window in the room's north slope.
        windows.push(r#"RL,Z,BuildingElementTransparent,1,40,1,1,0,6,FALSE,FALSE,Roof N,"3,4,2|4,4,2","{""window_sections"":[{""window_type"":""full opening""}]}""#.to_string());
        let text = room_in_roof(windows);
        let (model, errors, _) = run(&text);
        assert!(errors.is_empty(), "{errors:#?}");
        let sent = risks(&model);
        assert!(
            !sent.is_empty() && sent.iter().all(|r| r == false),
            "{sent:?}"
        );
        let (derived, _) = run_derived(&text);
        for name in ["DW", "GW", "RL"] {
            let d = derived
                .iter()
                .find(|d| {
                    d.path == format!("/Window Elements/{name}") && d.field == "security_risk"
                })
                .unwrap_or_else(|| panic!("{name}: {derived:#?}"));
            assert_eq!(
                (&d.value, d.from.as_deref()),
                (&json!(false), Some("a window in a roof")),
                "{name}"
            );
        }
        // The assessor's choice wins.
        let chosen: Vec<String> = dormer_and_gable_windows()
            .into_iter()
            .map(|l| {
                if l.starts_with("GW,") {
                    l.replacen(
                        r#"{""window_sections"""#,
                        r#"{""security_risk"":true,""_security_risk_chosen"":true,""window_sections"""#,
                        1,
                    )
                } else {
                    l
                }
            })
            .collect();
        let (model, errors, _) = run(&room_in_roof(chosen));
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(risks(&model).contains(&json!(true)));
    }

    #[test]
    fn conservatory_wall_glazing_on_the_ground_floor_is_a_security_risk() {
        // No choice: the glazing is on the building's ground floor, so each wall takes Yes.
        let (model, errors, _) = run(&conservatory_house("non-separated", &[0, 1]));
        assert!(errors.is_empty(), "{errors:#?}");
        let walls = conservatory_part(&model)["walls"].as_array().unwrap();
        let risks: Vec<&Value> = walls
            .iter()
            .filter_map(|w| w.get("is_security_risk"))
            .collect();
        assert!(
            !risks.is_empty() && risks.iter().all(|r| **r == true),
            "{walls:#?}"
        );
    }

    /// The fixture conservatory under a dual pitch roof whose ridge runs north from the house, its
    /// front (north) wall the profiled gable.
    fn dual_conservatory_house() -> String {
        let roof_cell = cell(conservatory("roof", "non-separated"));
        let lean_to = plane(
            "C roof",
            1,
            &[[2.0, 6.0], [6.0, 6.0], [6.0, 9.0], [2.0, 9.0]],
            15.0,
            0.0,
            false,
        )
        .replacen(",10,", ",7,", 1)
            + roof_cell.as_str();
        let dual = [
            plane(
                "C roof W",
                1,
                &[[2.0, 9.0], [2.0, 6.0], [4.0, 6.0], [4.0, 9.0]],
                20.0,
                270.0,
                false,
            ),
            plane(
                "C roof E",
                1,
                &[[6.0, 6.0], [6.0, 9.0], [4.0, 9.0], [4.0, 6.0]],
                20.0,
                90.0,
                false,
            ),
        ]
        .map(|p| p.replacen(",10,", ",7,", 1) + roof_cell.as_str())
        .join("\n");
        let glazing = conservatory("roof-glazing", "non-separated");
        conservatory_house("non-separated", &[0, 1])
            .replace(&lean_to, &dual)
            .replace(
                &opening("Rooflight", "C roof", 1, [3.0, 7.0], [5.0, 7.0], 2.0, 1.5, &glazing),
                &[
                    opening("RL W", "C roof W", 1, [2.5, 7.0], [3.5, 7.0], 2.0, 1.5, &glazing),
                    opening("RL E", "C roof E", 1, [4.5, 7.0], [5.5, 7.0], 2.0, 1.5, &glazing),
                ]
                .join("\n"),
            )
            .replace(r#"{""geometry_face"":{""top_profile"":[{""h"":2.4},{""h"":3.2}]},"#, "{")
            .replace(
                r#"{""hemie_bundle"":{""kind"":""conservatory"",""bundle_id"":""conservatory-1"",""role"":""front-wall"""#,
                r#"{""geometry_face"":{""top_profile"":[{""h"":2.4},{""h"":3.1},{""h"":2.4}]},""hemie_bundle"":{""kind"":""conservatory"",""bundle_id"":""conservatory-1"",""role"":""front-wall"""#,
            )
    }

    #[test]
    fn a_dual_pitch_conservatory_roof_has_its_front_gable() {
        let (model, errors, notices) = run(&dual_conservatory_house());
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &conservatory_part(&model)["roof"];
        assert_eq!(roof["pitch_type"], "dual", "{roof}");
        assert!((roof["glazing_fraction"].as_f64().unwrap() - 0.3).abs() < 1e-9);
        // The front (north) wall is the one exposed gable, on one side of the slope it faces.
        assert_ne!(
            roof["is_external_left_gable_wall"], roof["is_external_right_gable_wall"],
            "{roof}"
        );
        assert!(notices.iter().any(|n| n.message.contains("fully glazed")));
    }

    /// The gable is found square to the ridge as drawn: on a plan whose minimum rectangle is
    /// turned 45° from the ridge (a parallelogram), the front wall is still the exposed gable.
    #[test]
    fn a_conservatory_on_a_plan_turned_from_its_ridge_keeps_its_front_gable() {
        let house = [
            ("2,6,0|6,6,0|6,9,0|2,9,0", "2,6,0|6,6,0|9,9,0|5,9,0"),
            ("6,6,0|6,9,0", "6,6,0|9,9,0"),
            ("6,9,0|2,9,0", "9,9,0|5,9,0"),
            ("2,9,0|2,6,0", "5,9,0|2,6,0"),
            ("6,7,0|6,8,0", "7,7,0|8,8,0"),
            ("5,9,0|3,9,0", "8,9,0|6,9,0"),
            ("2,8,0|2,7,0", "4,8,0|3,7,0"),
            // The roof runs past the walls, to cover all of the plan.
            ("2,9,1|2,6,1|4,6,1|4,9,1", "2,9,1|2,6,1|5.5,6,1|5.5,9,1"),
            ("6,6,1|6,9,1|4,9,1|4,6,1", "9,6,1|9,9,1|5.5,9,1|5.5,6,1"),
        ]
        .iter()
        .fold(dual_conservatory_house(), |h, (from, to)| {
            assert_eq!(h.matches(from).count(), 1, "{from}");
            h.replace(from, to)
        });
        let (model, errors, _) = run(&house);
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &conservatory_part(&model)["roof"];
        assert_eq!(roof["pitch_type"], "dual", "{roof}");
        assert_ne!(
            roof["is_external_left_gable_wall"], roof["is_external_right_gable_wall"],
            "{roof}"
        );
    }

    /// A roof part member over conservatory-1 (the editor's roof owner tags each slope and its glazing with the part).
    fn roof_part(role: &str, extra: &str) -> String {
        cell(format!(
            r#"{{""hemie_bundle"":{{""kind"":""roof"",""bundle_id"":""roof-0-1"",""role"":""{role}"",""shape"":""mono"",""part"":""conservatory-1""{extra}}}}}"#
        ))
    }

    /// The fixture conservatory with its roof as a roof part over it: the same plane and rooflight.
    fn roof_part_house(status: &str) -> String {
        conservatory_house(status, &[0, 1])
            .replace(
                &cell(conservatory("roof", status)),
                &roof_part("slope:C N", ""),
            )
            .replace(
                &format!(",\"{}\"", conservatory("roof-glazing", status)),
                &format!(",{}", roof_part("glazing:C N", "")),
            )
    }

    /// The fixture conservatory's roof as roof part planes: (name, corners, area, pitch, bearing).
    fn roof_part_planes(planes: &[(&str, &[P], f64, f64, f64)]) -> String {
        let lean_to = plane(
            "C roof",
            1,
            &[[2.0, 6.0], [6.0, 6.0], [6.0, 9.0], [2.0, 9.0]],
            15.0,
            0.0,
            false,
        )
        .replacen(",10,", ",7,", 1)
            + roof_part("slope:C N", "").as_str();
        let drawn: Vec<String> = planes
            .iter()
            .map(|(name, pts, area, pitch, bearing)| {
                plane(name, 1, pts, *pitch, *bearing, false).replacen(
                    ",10,",
                    &format!(",{area},"),
                    1,
                ) + roof_part(&format!("slope:{name}"), "").as_str()
            })
            .collect();
        // The rooflight goes on the first plane.
        roof_part_house("non-separated")
            .replace(&lean_to, &drawn.join("\n"))
            .replace(",C roof,", &format!(",{},", planes[0].0))
            .replace(
                r#"{""geometry_face"":{""top_profile"":[{""h"":2.4},{""h"":3.2}]},"#,
                "{",
            )
    }

    #[test]
    fn a_conservatorys_roof_part_converts_as_its_own_roof_did() {
        let (own, errors, own_notices) = run(&conservatory_house("non-separated", &[0, 1]));
        assert!(errors.is_empty(), "{errors:#?}");
        let (part, errors, part_notices) = run(&roof_part_house("non-separated"));
        assert!(errors.is_empty(), "{errors:#?}");
        // The same planes, retagged: the same building parts, byte for byte, and the same notices.
        assert_eq!(
            serde_json::to_string(&part["Zone"]["building_parts"]).unwrap(),
            serde_json::to_string(&own["Zone"]["building_parts"]).unwrap()
        );
        let messages =
            |n: &[SchemaOmission]| n.iter().map(|n| n.message.clone()).collect::<Vec<_>>();
        assert_eq!(messages(&part_notices), messages(&own_notices));
    }

    #[test]
    fn a_hipped_conservatory_roof_is_entered_as_one_slope_or_two_with_a_notice() {
        // A lean-to with hip ends: the north slope with the larger area, hips east and west.
        let north: &[P] = &[[2.0, 9.0], [6.0, 9.0], [4.0, 7.0]];
        let east: &[P] = &[[6.0, 6.0], [6.0, 9.0], [4.0, 7.0], [4.0, 6.0]];
        let west: &[P] = &[[2.0, 9.0], [2.0, 6.0], [4.0, 6.0], [4.0, 7.0]];
        let (model, errors, notices) = run(&roof_part_planes(&[
            ("R N", north, 5.0, 20.0, 0.0),
            ("R E", east, 2.0, 20.0, 90.0),
            ("R W", west, 2.0, 20.0, 270.0),
        ]));
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &conservatory_part(&model)["roof"];
        assert_eq!(roof["roof_type"], "Conservatory Pitched", "{roof}");
        assert_eq!(roof["pitch_type"], "mono", "{roof}");
        // Drawn at the default 20° with no pitch chosen: none is sent.
        assert!(roof.get("pitch").is_none(), "{roof}");
        assert!(notices.iter().any(|n| n.message == "Conservatory 'Conservatory 1': HEM:EPC takes the roof of 3 slopes as a mono pitch roof facing north, at 20.0°, the average pitch of its slopes, weighted by area."), "{notices:#?}");
        // Its two larger slopes face each other: two opposite slopes, a chosen pitch sent.
        let dual = roof_part_planes(&[
            ("R E", east, 6.0, 25.0, 90.0),
            ("R W", west, 6.0, 25.0, 270.0),
            ("R N", north, 1.0, 25.0, 0.0),
        ])
        .replace(
            r#",""part"":""conservatory-1"""#,
            r#",""part"":""conservatory-1"",""pitch_choice"":25"#,
        );
        let (model, errors, notices) = run(&dual);
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &conservatory_part(&model)["roof"];
        assert_eq!(roof["pitch_type"], "dual", "{roof}");
        assert!(
            (roof["pitch"].as_f64().unwrap() - 25.0).abs() < 1e-9,
            "{roof}"
        );
        assert!(
            notices.iter().any(|n| n
                .message
                .contains("takes the roof of 3 slopes as a dual pitch roof")),
            "{notices:#?}"
        );
    }

    #[test]
    fn a_conservatory_roof_part_plane_whose_middle_is_over_the_house_is_still_the_conservatorys() {
        // The roof part's second plane reaches back over the house: its middle is inside the box,
        // but its tag says whose roof it is.
        let front: &[P] = &[[2.0, 7.5], [6.0, 7.5], [6.0, 9.0], [2.0, 9.0]];
        let back: &[P] = &[[2.0, 4.0], [6.0, 4.0], [6.0, 7.5], [2.0, 7.5]];
        let (model, errors, notices) = run(&roof_part_planes(&[
            ("R N", front, 6.0, 20.0, 0.0),
            ("R S", back, 4.0, 20.0, 180.0),
        ]));
        assert!(errors.is_empty(), "{errors:#?}");
        // Both slopes are the conservatory's roof, facing each other; the house roof is its own.
        let roof = &conservatory_part(&model)["roof"];
        assert_eq!(roof["roof_type"], "Conservatory Pitched", "{roof}");
        assert_eq!(roof["pitch_type"], "dual", "{roof}");
        // The conservatory's 20° is not averaged into the house roof's 40°.
        let main = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(main["custom_pitch"], 40.0, "{main}");
        assert!(
            !notices.iter().any(|n| n
                .message
                .contains("'Main': HEM:EPC takes one pitch for the roof")),
            "{notices:#?}"
        );
    }

    #[test]
    fn a_bay_roofs_piece_over_the_loft_is_left_out_with_a_notice() {
        let piece = |role: &str, run_on: &str| {
            cell(format!(
                r#"{{""hemie_bundle"":{{""kind"":""roof"",""bundle_id"":""roof-0-1"",""role"":""{role}"",""shape"":""hipped"",""part"":""bay-1""{run_on}}}}}"#
            ))
        };
        let roofed = [
            plane(
                "Bay 1 roof front slope",
                1,
                &[[5.0, 0.0], [5.3, -0.6], [6.7, -0.6], [7.0, 0.0]],
                35.0,
                0.0,
                false,
            ) + piece("slope:Bay S", "").as_str(),
            plane(
                "Bay 1 roof front slope over the loft",
                1,
                &[[5.0, 0.0], [7.0, 0.0], [6.0, 0.4]],
                35.0,
                0.0,
                true,
            ) + piece("loft:Bay S", r#",""run_on"":""loft"""#).as_str(),
        ];
        let csv = bay_house(&[])
            .lines()
            .flat_map(|line| {
                if line.starts_with("Bay roof,") {
                    roofed.to_vec()
                } else {
                    vec![line.to_string()]
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let (model, errors, notices) = run(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        assert!(bay_window_of(&model)["roof_construction"]
            .as_str()
            .is_some_and(|k| k.contains("pitched")));
        assert!(
            notices.iter().any(|n| n.code == crate::target_mappings::TARGET_ELEMENT_OMITTED
                && n.message
                    == "Vulcan does not enter 'Bay 1 roof front slope over the loft' in the model. It is the part of the roof over the loft, behind the house wall. The loft ceiling under it is entered."),
            "{notices:#?}"
        );
        assert!(!serde_json::to_string(&model)
            .unwrap()
            .contains("over the loft"));
    }

    #[test]
    fn an_approximated_mono_conservatory_roof_faces_its_planes_weighted_downslope() {
        // An east hip, the largest plane with the rooflight, and the north slope in two pieces:
        // three planes in two directions, none facing away from the largest.
        let north_a: &[P] = &[[2.0, 9.0], [4.0, 9.0], [4.0, 6.0], [2.0, 6.0]];
        let north_b: &[P] = &[[4.0, 9.0], [6.0, 9.0], [4.0, 7.0]];
        let east: &[P] = &[[6.0, 6.0], [6.0, 9.0], [4.0, 7.0], [4.0, 6.0]];
        let (model, errors, notices) = run(&roof_part_planes(&[
            ("R E", east, 3.5, 20.0, 90.0),
            ("R N1", north_a, 3.0, 20.0, 0.0),
            ("R N2", north_b, 3.0, 20.0, 0.0),
        ]));
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &conservatory_part(&model)["roof"];
        assert_eq!(roof["pitch_type"], "mono", "{roof}");
        // Down the area-weighted sum of the downslopes (north-east), not the largest plane's
        // east; the notice counts the planes, not their two directions.
        assert!(notices.iter().any(|n| n.message == "Conservatory 'Conservatory 1': HEM:EPC takes the roof of 3 slopes as a mono pitch roof facing north-east, at 20.0°, the average pitch of its slopes, weighted by area."), "{notices:#?}");
    }

    #[test]
    fn a_conservatory_roof_part_flat_and_pitched_or_missing_stops_with_its_fix() {
        let north: &[P] = &[[2.0, 9.0], [6.0, 9.0], [6.0, 7.0], [2.0, 7.0]];
        let back: &[P] = &[[2.0, 7.0], [6.0, 7.0], [6.0, 6.0], [2.0, 6.0]];
        let (_, errors, _) = run(&roof_part_planes(&[
            ("R N", north, 5.0, 20.0, 0.0),
            ("R B", back, 4.0, 0.0, 0.0),
        ]));
        assert!(errors.iter().any(|e| e.message == "Conservatory 'Conservatory 1' has flat and pitched roof planes. Draw its roof all flat or all pitched."), "{errors:#?}");
        // No roof: the plane and its rooflight gone.
        let house = roof_part_house("non-separated");
        let none: String = house
            .lines()
            .filter(|l| !l.starts_with("C roof,") && !l.starts_with("Rooflight,"))
            .collect::<Vec<_>>()
            .join("\n");
        let (_, errors, _) = run(&none);
        // On the front wall, which opens the part editor that holds Add roof: not on the zone.
        assert!(
            errors.iter().any(|e| e.message
                == "Conservatory 'Conservatory 1' has no roof drawn over it. Draw its roof."
                && e.path.ends_with("/C N")),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_separated_conservatorys_roof_part_is_left_out_with_it() {
        let (model, errors, notices) = run(&roof_part_house("separated"));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            model["Zone"]["building_parts"].as_object().unwrap().len(),
            1
        );
        assert!(notices.iter().any(
            |n| n.message.contains("separated conservatory") && n.message.contains("left out")
        ));
    }

    #[test]
    fn a_conservatory_on_a_bungalow_is_its_own_building_part() {
        let (model, errors, _) = run(&conservatory_house("non-separated", &[0]));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(
            conservatory_part(&model)["is_non_separated_conservatory"],
            true
        );
        assert_eq!(
            model["Zone"]["building_parts"].as_object().unwrap().len(),
            2
        );
    }

    #[test]
    fn separated_and_unheated_conservatories_are_left_out_with_a_notice() {
        let sheltered =
            r#"HEMIE_construction_sheltered_wall,"{""wall_construction_type"":""cavity""}""#;
        for status in ["separated", "unheated"] {
            let house = conservatory_house(status, &[0, 1])
                .replace(
                    r#""conservatory_type"":""unheated"""#,
                    r#""conservatory_type"":""unheated"",""adjacent_space_type"":""garage"""#,
                )
                .replacen("Postcode,", &format!("{sheltered}\nPostcode,"), 1);
            let (model, errors, notices) = run(&house);
            assert!(errors.is_empty(), "{status}: {errors:#?}");
            let parts = model["Zone"]["building_parts"].as_object().unwrap();
            assert_eq!(parts.len(), 1, "{status}");
            let ground: Vec<&Value> = parts["Main"]["walls"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|w| w["storey_index"] == 0)
                .collect();
            if status == "separated" {
                // The host wall stays one external wall.
                assert_eq!(ground.len(), 4, "{ground:#?}");
            } else {
                // DESNZ-defined: the host wall is sheltered where the unheated
                // conservatory adjoins it, with the space type the bundle states.
                assert_eq!(ground.len(), 6, "{ground:#?}");
                let shelt: Vec<&&Value> = ground
                    .iter()
                    .filter(|w| w["wall_type"] == "sheltered")
                    .collect();
                assert_eq!(shelt.len(), 1, "{ground:#?}");
                assert_eq!(shelt[0]["adjacent_space_type"], "garage");
                assert_eq!(shelt[0]["construction"], "sheltered_wall");
            }
            assert!(
                notices
                    .iter()
                    .any(|n| n.message.contains(&format!("{status} conservatory"))
                        && n.message.contains("left out")),
                "{status}: {notices:#?}"
            );
        }
        // No space type: the converter cannot choose one.
        let (_, errors, _) = run(&conservatory_house("unheated", &[0, 1]));
        assert!(
            errors
                .iter()
                .any(|e| e.message.contains("does not state what unheated space")
                    && e.path.ends_with("/unheated_space_type")),
            "{errors:#?}"
        );
    }

    /// The strip of the host wall behind an unheated conservatory is the same wall, so it keeps the
    /// wall's edited layers.
    #[test]
    fn a_wall_with_edited_layers_keeps_them_behind_an_unheated_conservatory() {
        let layers = json!([{"material": "Brick", "thickness_mm": 225}]);
        let sheltered =
            r#"HEMIE_construction_sheltered_wall,"{""wall_construction_type"":""cavity""}""#;
        let house = conservatory_house("unheated", &[0])
            .replace(
                r#""conservatory_type"":""unheated"""#,
                r#""conservatory_type"":""unheated"",""adjacent_space_type"":""garage"""#,
            )
            .replacen("Postcode,", &format!("{sheltered}\nPostcode,"), 1);
        let extra = json!({ "wall_layers": layers })
            .to_string()
            .replace('"', "\"\"");
        // Every wall of the house has them, the conservatory's host included.
        let house: Vec<String> = house
            .lines()
            .map(|line| {
                if line.starts_with("W0") {
                    line.replacen("\",", &format!("\",\"{extra}\""), 1)
                } else {
                    line.into()
                }
            })
            .collect();
        let (model, errors, _) = run(&house.join("\n"));
        assert!(errors.is_empty(), "{errors:#?}");
        let strip = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|w| w["wall_type"] == "sheltered")
            .unwrap();
        let construction = &model["Zone"]["constructions"][strip["construction"].as_str().unwrap()];
        assert_eq!(construction["construction_type"], "sheltered_wall");
        assert_eq!(construction["layers"], layers);
    }

    #[test]
    fn a_box_room_inside_a_pitched_roof_stops_as_box_in_roof() {
        let inner: [P; 4] = [[2.0, 2.0], [6.0, 2.0], [6.0, 4.0], [2.0, 4.0]];
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed
            .extend((0..4).map(|i| wall(&format!("Box{i}"), 2, inner[i], inner[(i + 1) % 4], 2.2)));
        exposed.extend(gable_roof());
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0].message.contains("box room in the roof"),
            "{}",
            errors[0].message
        );
        // Touching the walls below at a corner only, it is still a box room.
        let touching: [P; 4] = [[0.0, 3.0], [3.0, 1.0], [6.0, 3.0], [3.0, 5.0]];
        let mut exposed = box_walls(&BOX, &[0, 1]);
        exposed.extend((0..4).map(|i| {
            wall(
                &format!("Box{i}"),
                2,
                touching[i],
                touching[(i + 1) % 4],
                2.2,
            )
        }));
        exposed.extend(gable_roof());
        let (_, errors, _) = run(&csv(SETTINGS, &exposed, &ground(&BOX)));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0].message.contains("box room in the roof"),
            "{}",
            errors[0].message
        );
    }

    fn room_in_roof(extra: Vec<String>) -> String {
        let mut exposed = extra;
        exposed.push(gable("G W", [0.0, 0.0], [0.0, 6.0]));
        exposed.push(gable("G E", [8.0, 0.0], [8.0, 6.0]));
        let mut all = box_walls(&BOX, &[0, 1]);
        all.extend(exposed);
        csv(&settings(), &all, &ground(&BOX))
    }

    #[test]
    fn a_flat_dormer_bundle_is_a_flat_dormer_with_no_pitch() {
        let mut exposed = heated_roof();
        exposed.push(r#"D front,Z,BuildingElementOpaque,2.4,90,2,1.2,180,6.0,FALSE,FALSE,Roof S,"3,1,2|5,1,2","{""dormer_bundle"":{""role"":""front-wall-anchor"",""host_element_name"":""Roof S"",""window_name"":""DW"",""parameters"":{""dormerType"":""flat"",""frontWallHeight"":1.2}}}""#.to_string());
        exposed.push(opening(
            "DW",
            "D front",
            2,
            [3.5, 1.0],
            [4.5, 1.0],
            1.0,
            1.0,
            SECTIONS,
        ));
        let exposed_with_band: Vec<String> = exposed
            .iter()
            .map(|r| {
                r.replace(
                    r#""{""dormer_bundle"""#,
                    r#""{""age_band"":""K"",""dormer_bundle"""#,
                )
            })
            .collect();
        let (model, errors, _) = run(&room_in_roof(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        let dormers: Vec<&Value> = [
            "dormers_in_slope_orientation",
            "dormers_opposite_slope_orientation",
        ]
        .iter()
        .flat_map(|k| room[*k].as_array().unwrap())
        .collect();
        assert_eq!(dormers.len(), 1, "{room:#}");
        assert_eq!(dormers[0]["roof_pitch_type"], "flat");
        assert!(dormers[0].get("roof_pitch").is_none());
        // The dormer keeps its own age band.
        let (model, errors, _) = run(&room_in_roof(exposed_with_band));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        let banded = [
            "dormers_in_slope_orientation",
            "dormers_opposite_slope_orientation",
        ]
        .iter()
        .flat_map(|k| room[*k].as_array().unwrap())
        .any(|d| d["age_band"] == "K");
        assert!(banded, "{room:#}");
    }

    /// A dormer drawn starting below the base of its roof slope starts at the base, with a
    /// notice: HEM:EPC measures it up from there, and the start sets only its heights.
    #[test]
    fn a_dormer_below_its_slope_base_starts_at_the_base() {
        let mut exposed = heated_roof();
        exposed.push(r#"D front,Z,BuildingElementOpaque,2.4,90,2,1.2,180,5.0,FALSE,FALSE,Roof S,"3,1,2|5,1,2","{""dormer_bundle"":{""role"":""front-wall-anchor"",""host_element_name"":""Roof S"",""window_name"":""DW"",""parameters"":{""dormerType"":""flat"",""frontWallHeight"":1.2}}}""#.to_string());
        exposed.push(opening(
            "DW",
            "D front",
            2,
            [3.5, 1.0],
            [4.5, 1.0],
            1.0,
            1.0,
            SECTIONS,
        ));
        let (model, errors, notices) = run(&room_in_roof(exposed));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        let dormer = [
            "dormers_in_slope_orientation",
            "dormers_opposite_slope_orientation",
        ]
        .iter()
        .flat_map(|k| room[*k].as_array().unwrap())
        .next()
        .unwrap();
        assert_eq!(dormer["dormer_base_height"], 0.0);
        assert!(
            notices.iter().any(|n| n.message
                == "Dormer 'D front' starts 0.60 m below the base of roof 'Roof S'. HEM:EPC measures a dormer up from the base of its roof slope, so Vulcan enters it at the base of the slope."),
            "{notices:#?}"
        );
    }

    /// A dormer shape the editor does not offer (an imported or hand-edited file) stops, naming
    /// the shapes the dormer editor offers.
    #[test]
    fn a_dormer_of_a_shape_vulcan_does_not_know_stops_and_names_the_shapes() {
        let mut exposed = heated_roof();
        exposed.push(r#"D front,Z,BuildingElementOpaque,2.4,90,2,1.2,180,6.0,FALSE,FALSE,Roof S,"3,1,2|5,1,2","{""dormer_bundle"":{""role"":""front-wall-anchor"",""host_element_name"":""Roof S"",""window_name"":""DW"",""parameters"":{""dormerType"":""eyebrow"",""frontWallHeight"":1.2}}}""#.to_string());
        exposed.push(opening(
            "DW",
            "D front",
            2,
            [3.5, 1.0],
            [4.5, 1.0],
            1.0,
            1.0,
            SECTIONS,
        ));
        let (_, errors, _) = run(&room_in_roof(exposed));
        let messages: Vec<&str> = errors
            .iter()
            .filter(|e| e.path.ends_with("/D front/dormer_shape"))
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(
            messages,
            ["Dormer 'D front' has shape 'eyebrow', which Vulcan does not know. Choose its Dormer shape: Flat, Mono, Dual or Hip."],
            "{errors:#?}"
        );
    }

    #[test]
    fn a_dormer_pitch_is_sent_only_when_stated() {
        let dormer = |parameters: &str| {
            let mut exposed = heated_roof();
            exposed.push(format!(r#"D front,Z,BuildingElementOpaque,2.4,90,2,1.2,180,6.0,FALSE,FALSE,Roof S,"3,1,2|5,1,2","{{""dormer_bundle"":{{""role"":""front-wall-anchor"",""host_element_name"":""Roof S"",""window_name"":""DW"",""parameters"":{{""dormerType"":""mono-pitch"",""frontWallHeight"":1.2{parameters}}}}}}}""#));
            exposed.push(opening(
                "DW",
                "D front",
                2,
                [3.5, 1.0],
                [4.5, 1.0],
                1.0,
                1.0,
                SECTIONS,
            ));
            let (model, errors, _) = run(&room_in_roof(exposed));
            assert!(errors.is_empty(), "{errors:#?}");
            let room = &model["Zone"]["building_parts"]["Main"]["roof"];
            [
                "dormers_in_slope_orientation",
                "dormers_opposite_slope_orientation",
            ]
            .iter()
            .flat_map(|k| room[*k].as_array().unwrap().clone())
            .next()
            .unwrap_or_else(|| panic!("{room:#}"))
        };
        // Left blank: HEM:EPC applies its own default.
        assert!(dormer("").get("roof_pitch").is_none());
        assert_eq!(dormer(r#",""dormerRoofPitch"":30"#)["roof_pitch"], 30.0);
    }

    /// A roof room with heated slopes south and north (y extents) and a flat plane, drawn with
    /// truncated gables on a floor at 5.6 m, under a flat plane at 7.9 m.
    fn flat_roof_room(slope_s: f64, flat: (f64, f64), slope_n: (f64, f64)) -> String {
        let truncated = |name: &str, x: f64| {
            format!(
                "{name},Z,BuildingElementOpaque,1,90,1,0,0,5.6,FALSE,FALSE,,\"{x},0,2|{x},6,2\",\"{{\"\"geometry_face\"\":{{\"\"top_profile\"\":[{{\"\"h\"\":0}},{{\"\"h\"\":2.3}},{{\"\"h\"\":2.3}},{{\"\"h\"\":0}}]}}}}\""
            )
        };
        let mut all = box_walls(&BOX, &[0, 1]);
        all.extend([
            truncated("G W", 0.0),
            truncated("G E", 8.0),
            plane(
                "Slope S",
                2,
                &[[0.0, 0.0], [8.0, 0.0], [8.0, slope_s], [0.0, slope_s]],
                40.0,
                180.0,
                false,
            ),
            plane(
                "Slope N",
                2,
                &[
                    [0.0, slope_n.0],
                    [8.0, slope_n.0],
                    [8.0, slope_n.1],
                    [0.0, slope_n.1],
                ],
                40.0,
                0.0,
                false,
            ),
            plane(
                "Ceiling",
                2,
                &[[0.0, flat.0], [8.0, flat.0], [8.0, flat.1], [0.0, flat.1]],
                0.0,
                0.0,
                false,
            )
            .replace(",5.6,FALSE,", ",7.9,FALSE,"),
        ]);
        csv(&settings(), &all, &ground(&BOX))
    }

    #[test]
    fn a_flat_ceiling_in_a_roof_room_is_its_ceiling_width_and_height() {
        let (model, errors, _) = run(&flat_roof_room(2.5, (2.5, 3.5), (3.5, 6.0)));
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(room["roof_type"], "Room In Roof");
        assert!(
            (room["ceiling_width"].as_f64().unwrap() - 1.0).abs() < 1e-9,
            "{room:#}"
        );
        // The highest point is the flat ceiling: 7.9 m over a floor at 5.6 m.
        assert!(
            (room["maximum_ceiling_height"].as_f64().unwrap() - 2.3).abs() < 1e-9,
            "{room:#}"
        );
        // The surfaces above a flat ceiling take the unheated pitched roof construction.
        assert_eq!(
            room["unheated_pitched_roof_construction"],
            "unheated_pitched_roof"
        );
    }

    #[test]
    fn a_mono_roof_room_takes_a_flat_ceiling_between_its_slope_and_high_wall() {
        // One slope from the south knee wall up to y 4, then a flat ceiling to the north wall.
        let csv = flat_roof_room(4.0, (4.0, 6.0), (6.0, 6.0))
            .lines()
            .filter(|l| !l.starts_with("Slope N,"))
            .collect::<Vec<_>>()
            .join("\n")
            .replace(
                "\nCeiling,",
                &format!(
                    "\n{}\n{}\nCeiling,",
                    wall("Knee S", 2, [0.0, 0.0], [8.0, 0.0], 1.0),
                    wall("High N", 2, [8.0, 6.0], [0.0, 6.0], 2.3)
                ),
            );
        let (model, errors, _) = run(&csv);
        assert!(errors.is_empty(), "{errors:#?}");
        let room = &model["Zone"]["building_parts"]["Main"]["roof"];
        assert_eq!(room["pitch_type"], "mono");
        assert!(
            (room["ceiling_width"].as_f64().unwrap() - 2.0).abs() < 1e-9,
            "{room:#}"
        );
        // The high north wall is the back wall, not a knee wall: only the south knee counts.
        assert_eq!(room["average_knee_wall_height"], 1.0);
        assert!(room.get("back_wall").is_some() && room.get("front_knee_wall").is_some());
    }

    #[test]
    fn a_flat_section_beside_the_slopes_stops_and_is_named() {
        // Slopes meet at y 3 to 5; the flat plane is beyond the north slope, not under the ridge.
        let (_, errors, _) = run(&flat_roof_room(3.0, (5.0, 6.0), (3.0, 5.0)));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(
            errors[0].message.contains("Flat roof 'Ceiling'"),
            "{}",
            errors[0].message
        );
    }

    /// The anchor's tag, with these parameters (CSV-escaped JSON) after its host wall.
    fn with_parameters(text: &str, host: &str, parameters: &str) -> String {
        let anchor = format!(r#"""role"":""front-wall"",""host_wall"":""{host}"""#);
        assert!(text.contains(&anchor));
        // The fixture conservatory's own parameters give way to these.
        text.replace(&format!(r#",""parameters"":{STATED}"#), "")
            .replace(&anchor, &format!(r#"{anchor},""parameters"":{parameters}"#))
    }

    #[test]
    fn a_conservatory_with_no_eaves_height_takes_its_host_walls() {
        let house = conservatory_house("non-separated", &[0, 1]);
        // Blank: the host wall's 2.8 m, reported as a default on the conservatory, and no error
        // asks for it. The dwarf wall's share is read against it: 1 − 0.7 ÷ 2.8.
        let blank = with_parameters(
            &house,
            "W02",
            r#"{""dwarfWallHeight"":0.7,""roofGlazingFraction"":0.3}"#,
        );
        let (mut derived, errors) = run_derived(&blank);
        // The element defaults: the envelope area is always reported.
        derived.retain(|d| d.path.starts_with("/Zone/"));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(derived.len(), 1, "{derived:#?}");
        assert_eq!(derived[0].field, "eavesHeight");
        assert_eq!(derived[0].value, 2.8);
        assert!(derived[0].path.ends_with("/C N"), "{}", derived[0].path);
        assert_eq!(wall_fractions(&blank), [0.75, 0.75, 0.75]);
        // Stated: no default is reported.
        let (mut derived, _) = run_derived(&with_parameters(
            &house,
            "W02",
            r#"{""wallHeight"":2.4,""dwarfWallHeight"":0.6,""roofGlazingFraction"":0.3}"#,
        ));
        derived.retain(|d| d.path.starts_with("/Zone/"));
        assert!(derived.is_empty(), "{derived:#?}");
        let (model, errors, _) = run(&with_parameters(
            &house,
            "W02",
            r#"{""width"":4,""wallHeight"":2.4,""wallGlazingFraction"":0.75,""roofGlazingFraction"":0.3}"#,
        ));
        assert!(errors.is_empty(), "{errors:#?}");
        // A pitch the editor did not state but the plane carries (edited on the plane) is sent.
        assert_eq!(conservatory_part(&model)["roof"]["pitch"], 15.0);
        // A blank pitch, drawn at HEMIE's own default (20°): no pitch is sent.
        let blank = with_parameters(
            &house.replace(
                "C roof,Z,BuildingElementOpaque,7,15,",
                "C roof,Z,BuildingElementOpaque,7,20,",
            ),
            "W02",
            r#"{""width"":4,""wallHeight"":2.4,""wallGlazingFraction"":0.75,""roofGlazingFraction"":0.3}"#,
        );
        let (model, errors, _) = run(&blank);
        assert!(errors.is_empty(), "{errors:#?}");
        let roof = &conservatory_part(&model)["roof"];
        assert!(roof.get("pitch").is_none(), "{roof}");
        let (model, _, _) = run(&with_parameters(
            &house,
            "W02",
            r#"{""width"":4,""wallHeight"":2.4,""wallGlazingFraction"":0.75,""roofGlazingFraction"":0.3,""roofPitch"":15}"#,
        ));
        assert_eq!(conservatory_part(&model)["roof"]["pitch"], 15.0);
    }

    #[test]
    fn a_top_bay_with_no_roof_goes_in_with_none() {
        let roofless: String = bay_house(&[])
            .lines()
            .filter(|line| !line.starts_with("Bay roof,"))
            .collect::<Vec<_>>()
            .join("\n");
        let (model, errors, _) = run(&with_parameters(
            &roofless,
            "W00",
            r#"{""openingWidth"":2}"#,
        ));
        // HEMIE takes a bay with no roof; the editor asks for the roof (`hemieBundleMissing`).
        assert_eq!(errors, Vec::<ValidationError>::new());
        assert!(bay_window_of(&model).get("roof_construction").is_none());
        // A roof chosen as none, saved before the roof was derived, is entered with none.
        let (_, errors, _) = run(&with_parameters(&roofless, "W00", r#"{""roof"":""none""}"#));
        assert!(errors.is_empty(), "{errors:#?}");
    }

    #[test]
    fn a_window_drawn_on_a_conservatory_wall_stops_and_is_named() {
        let house = conservatory_house("non-separated", &[0, 1]).replace(
            "\n\nGround Elements",
            &format!(
                "\n{}\n\nGround Elements",
                opening("Hand", "C E", 0, [6.0, 6.2], [6.0, 6.6], 0.4, 1.0, "")
            ),
        );
        let (_, errors, _) = run(&house);
        assert!(
            errors.iter().any(|e| e.path.ends_with("/Hand")
                && e.message.contains("glazed by its glazing fraction")
                && e.fix == Some(IssueFix::Delete)),
            "{errors:#?}"
        );
    }

    /// HEM:EPC takes no door in a conservatory wall. An imported model with one stops, and the part
    /// editor offers to delete it: a glazed door's glass is part of the wall glazing.
    #[test]
    fn a_door_in_a_conservatory_wall_stops_and_is_named() {
        let house = conservatory_house("non-separated", &[0, 1]).replace(
            "\n\nGround Elements",
            &format!(
                "\n{}\n\nGround Elements",
                door("Garden", "C E", [6.0, 6.2], [6.0, 7.0])
            ),
        );
        let (_, errors, notices) = run(&house);
        assert!(
            errors.iter().any(|e| e.path.ends_with("/Garden")
                && e.message.contains("Delete the door.")
                && e.fix == Some(IssueFix::Delete)),
            "{errors:#?}"
        );
        assert!(
            notices
                .iter()
                .all(|n| !n.message.contains("carry no glazing")),
            "{notices:#?}"
        );
    }

    /// The part editor offers each bay refusal's one fix: an asymmetric bay is placed again from
    /// its parameters; a second window in a facet is deleted.
    #[test]
    fn bay_refusals_name_their_fix() {
        let fix_of = |csv: &str, text: &str| {
            let (_, errors, _) = run(csv);
            errors
                .iter()
                .find(|e| e.message.contains(text))
                .unwrap_or_else(|| panic!("{errors:#?}"))
                .fix
        };
        // The front ends 0.25 m further along: the sides taper unequally.
        let asymmetric = bay_house(&[]).replace("6.7,-0.6", "6.95,-0.6");
        assert_eq!(
            fix_of(&asymmetric, "are not symmetric"),
            Some(IssueFix::PlaceAgain)
        );
        let front = [opening(
            "Hand",
            "Bay S",
            0,
            [5.4, -0.6],
            [5.9, -0.6],
            0.5,
            1.0,
            SECTIONS,
        )];
        // Two front windows that differ only in size go in as one (`a_bay_fronts_windows_go_in_as_one`).
        let (_, errors, _) = run(&bay_house(&front));
        assert_eq!(errors, Vec::<ValidationError>::new());
        // No front window: the bay's own window is placed again from its parameters.
        let bare = bay_house(&[])
            .lines()
            .filter(|l| !l.starts_with("Bay window,"))
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(fix_of(&bare, "has no window"), Some(IssueFix::PlaceAgain));
        let side = ["Side 1", "Side 2"].map(|name| {
            opening(
                name,
                "Bay W",
                0,
                [5.1, -0.2],
                [5.2, -0.4],
                0.1,
                1.0,
                SECTIONS,
            )
        });
        assert_eq!(
            fix_of(&bay_house(&side), "Give each bay side wall one window"),
            Some(IssueFix::Delete)
        );
    }

    /// A bay drawn into the storey (sides and front inside its host wall) stops: HEMIE's bay
    /// projects out from the wall.
    #[test]
    fn a_bay_pointing_into_the_storey_stops_and_is_named() {
        let inward = bay_house(&[]).replace(",-0.6", ",0.6");
        assert_ne!(inward, bay_house(&[]));
        let (_, errors, _) = run(&inward);
        let messages: Vec<&str> = errors
            .iter()
            .filter(|e| e.code == "E_EPC_HEMIE_BAY")
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(
            messages,
            ["The bay walls 'Bay W', 'Bay S', 'Bay E' point into the storey. Draw the bay outside its wall."],
            "{errors:#?}"
        );
    }

    /// A bay whose ends lie on two building parts' walls (the host wall runs under two parts)
    /// stops: HEMIE puts a bay on one wall of one part.
    #[test]
    fn a_bay_across_two_building_parts_stops_and_is_named() {
        // The upper storey covers x 0 to 6 only, so the ground storey splits into two parts at
        // x = 6, inside the bay's opening (x 5 to 7).
        let text = bay_house(&[]);
        let upper: Vec<String> = box_walls(&[[0.0, 0.0], [6.0, 0.0], [6.0, 6.0], [0.0, 6.0]], &[1]);
        let mut lines: Vec<String> = text
            .lines()
            .filter(|l| !l.starts_with("W1"))
            .map(str::to_string)
            .collect();
        let at = lines.iter().position(|l| l.starts_with("W00,")).unwrap();
        for (i, w) in upper.into_iter().enumerate() {
            lines.insert(at + i, w);
        }
        let (_, errors, _) = run(&lines.join("\n"));
        let messages: Vec<&str> = errors
            .iter()
            .filter(|e| e.code == "E_EPC_HEMIE_BAY")
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(
            messages,
            ["The bay walls 'Bay W', 'Bay S', 'Bay E' are not on the wall 'W00' of one building part. Move the bay so that the whole bay is on the wall of one building part."],
            "{errors:#?}"
        );
    }

    /// The bay front's windows go in as HEMIE's one front window of their total area, with a
    /// notice; windows that differ in more than size stop, naming them and what differs.
    #[test]
    fn a_bay_fronts_windows_go_in_as_one() {
        let hand = |extra: &str| {
            opening(
                "Hand",
                "Bay S",
                0,
                [5.4, -0.6],
                [5.9, -0.6],
                0.5,
                1.0,
                extra,
            )
        };
        let (model, errors, notices) = run(&bay_house(&[hand(SECTIONS)]));
        assert_eq!(errors, Vec::<ValidationError>::new());
        let front = &bay_window_of(&model)["front_window"];
        // 1.2 × 1.3 + 0.5 × 1.0 = 2.06 m² over their widths together, 1.7 m.
        assert!(
            (front["width"].as_f64().unwrap() - 1.7).abs() < 1e-9,
            "{front:#}"
        );
        assert!(
            (front["height"].as_f64().unwrap() * 1.7 - 2.06).abs() < 1e-9,
            "{front:#}"
        );
        let merged: Vec<_> = notices
            .iter()
            .filter(|n| n.message.contains("front windows"))
            .map(|n| n.message.as_str())
            .collect();
        assert_eq!(merged, ["Bay 'Bay W', 'Bay S', 'Bay E': front windows 'Bay window', 'Hand' go in as one window of their total area, 1.70 × 1.21 m (approximation)."]);
        let other = r#"{""window_sections"":[{""window_type"":""fixed""}]}"#;
        let (_, errors, _) = run(&bay_house(&[hand(other)]));
        let messages: Vec<_> = errors.iter().map(|e| e.message.as_str()).collect();
        assert_eq!(messages, ["Bay front windows 'Bay window' and 'Hand' differ in opening type. HEM:EPC takes one for the bay front. Choose the right opening type on the window that differs. Vulcan then gives the other windows the same."]);
    }

    /// Bay front windows whose U-values differ go in as one window with their area-weighted
    /// U-value (owner decision, 10 Dec), with a notice; one stating no U-value still stops.
    #[test]
    fn bay_front_windows_with_different_u_values_go_in_area_weighted() {
        let with_u = |extra: &str, u: f64| {
            extra.replace(
                r#"""full opening""}]}"#,
                &format!(r#"""full opening""}}],""u_value"":{u}}}"#),
            )
        };
        let hand = opening(
            "Hand",
            "Bay S",
            0,
            [5.4, -0.6],
            [5.9, -0.6],
            0.5,
            1.0,
            &with_u(SECTIONS, 2.8),
        );
        let stated: String = bay_house(std::slice::from_ref(&hand))
            .lines()
            .map(|l| {
                if l.starts_with("Bay window,") {
                    with_u(l, 1.4)
                } else {
                    l.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let (model, errors, notices) = run(&stated);
        assert_eq!(errors, Vec::<ValidationError>::new());
        let key = bay_window_of(&model)["front_window"]["construction"]
            .as_str()
            .unwrap()
            .to_string();
        // (1.56 m² × 1.4 + 0.5 m² × 2.8) / 2.06 m².
        let u = model["Zone"]["constructions"][&key]["u_value"]
            .as_f64()
            .unwrap();
        assert!((u - (1.56 * 1.4 + 0.5 * 2.8) / 2.06).abs() < 1e-9, "{u}");
        assert!(
            notices.iter().any(|n| n.message
                == "Vulcan enters 'Bay window' and 'Hand' with one U-value, 1.74 W/m²K, their mean weighted by area (U 1.4, U 2.8; approximation)."),
            "{notices:#?}"
        );
        // A window with no width: no weight is guessed; the refusal names the missing width,
        // not the U-values, which are there.
        let no_size = stated.replacen(
            "Hand,Z,BuildingElementTransparent,1,90,0.5,",
            "Hand,Z,BuildingElementTransparent,1,90,,",
            1,
        );
        assert_ne!(no_size, stated);
        let (_, errors, notices) = run(&no_size);
        assert!(
            errors
                .iter()
                .any(|e| e.message == "'Hand' has no width. Enter the width on the element."),
            "{errors:#?}"
        );
        assert!(
            !errors.iter().any(|e| e.message.contains("U-value")),
            "{errors:#?}"
        );
        assert!(
            !notices
                .iter()
                .any(|n| n.message.contains("with one U-value")),
            "{notices:#?}"
        );
        // One window stating no U-value: there is no U to weight, so it stops, naming both and
        // the fix the assessor can make (not "draw them as separate elements": a bay cannot).
        let (_, errors, _) = run(&bay_house(&[hand]));
        assert!(
            errors.iter().any(|e| e.message.contains("their U-values or resistances differ")
                && e.message.ends_with("Give each a U-value or a resistance, and Vulcan enters their area-weighted U-value.")),
            "{errors:#?}"
        );
    }

    #[test]
    fn bay_walls_with_different_u_values_go_in_weighted_by_net_area() {
        let with_u = |csv: &str, name: &str, u: f64| -> String {
            csv.lines()
                .map(|l| {
                    if l.starts_with(&format!("{name},")) {
                        l.replacen(
                            r#"{""hemie_bundle"""#,
                            &format!(r#"{{""u_value"":{u},""hemie_bundle"""#),
                            1,
                        )
                    } else {
                        l.to_string()
                    }
                })
                .collect::<Vec<_>>()
                .join("\n")
        };
        let base = bay_house(&[]).replacen(
            "Bay S,Z,BuildingElementOpaque,1,",
            "Bay S,Z,BuildingElementOpaque,2,",
            1,
        );
        let stated = with_u(
            &with_u(&with_u(&base, "Bay W", 0.3), "Bay S", 0.6),
            "Bay E",
            0.3,
        );
        let (model, errors, notices) = run(&stated);
        assert_eq!(errors, Vec::<ValidationError>::new());
        let key = bay_window_of(&model)["wall_construction"]
            .as_str()
            .unwrap()
            .to_string();
        // (1 m² × 0.3 + 2 m² × 0.6 + 1 m² × 0.3) / 4 m².
        let u = model["Zone"]["constructions"][&key]["u_value"]
            .as_f64()
            .unwrap();
        assert!((u - 0.45).abs() < 1e-9, "{u}");
        assert!(
            notices.iter().any(|n| n.message
                == "Vulcan enters 'Bay W', 'Bay S' and 'Bay E' with one U-value, 0.45 W/m²K, their mean weighted by area (U 0.3, U 0.6; approximation)."),
            "{notices:#?}"
        );
        // A wall with no area: refused by name, not weighted.
        let no_size = stated.replacen(
            "Bay S,Z,BuildingElementOpaque,2,",
            "Bay S,Z,BuildingElementOpaque,,",
            1,
        );
        let (_, errors, _) = run(&no_size);
        assert!(
            errors
                .iter()
                .any(|e| e.message == "'Bay S' has no area. Enter the area on the element."),
            "{errors:#?}"
        );
    }

    #[test]
    fn bay_front_windows_with_different_g_values_name_the_fix() {
        let with_g = |extra: &str, g: f64| {
            extra.replace(
                r#"""full opening""}]}"#,
                &format!(r#"""full opening""}}],""u_value"":1.4,""g_value"":{g}}}"#),
            )
        };
        let hand = opening(
            "Hand",
            "Bay S",
            0,
            [5.4, -0.6],
            [5.9, -0.6],
            0.5,
            1.0,
            &with_g(SECTIONS, 0.5),
        );
        let stated: String = bay_house(&[hand])
            .lines()
            .map(|l| {
                if l.starts_with("Bay window,") {
                    with_g(l, 0.63)
                } else {
                    l.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let (_, errors, _) = run(&stated);
        let message = errors
            .iter()
            .map(|e| e.message.as_str())
            .find(|m| m.contains("but they state different values"))
            .unwrap_or_else(|| panic!("{errors:#?}"));
        assert!(message.contains("'Bay window', 'Hand'"), "{message}");
        assert!(
            message.ends_with(". Give these elements the same g-value."),
            "{message}"
        );
    }

    /// Bay windows with no width or height are refused by name, not merged as zero.
    #[test]
    fn bay_windows_with_no_size_are_refused() {
        let differ = |a: &str, b: &str, _: &Differences| format!("{a} {b}");
        for (second, expected) in [
            (
                json!({"height": 1.0}),
                "Bay window 'B' has no width. Enter its width.",
            ),
            (
                json!({"width": 1.0, "height": 0.0}),
                "Bay window 'B' has no height. Enter its height.",
            ),
        ] {
            let Err(e) = merged_window(vec![json!({"width": 1.0, "height": 1.0}), second]) else {
                panic!("merged a window with no size");
            };
            assert_eq!(e.message(&["A", "B"], differ), expected);
        }
    }

    #[test]
    fn a_conservatory_floor_of_another_type_is_refused_on_its_floor_type() {
        let house = conservatory_house("non-separated", &[0, 1]);
        let other = house.replacen(",12,Slab_no_edge_insulation,", ",12,Heated_basement,", 1);
        assert_ne!(other, house);
        let (_, errors, _) = run(&other);
        assert!(
            errors
                .iter()
                .any(|e| e.path.ends_with("/C floor/floor_type")
                    && e.message.contains("is not a slab or suspended floor")),
            "{errors:#?}"
        );
    }

    #[test]
    fn a_conservatory_stating_no_glazing_fraction_stops() {
        let house = with_parameters(
            &conservatory_house("non-separated", &[0, 1]),
            "W02",
            r#"{""wallHeight"":2.4}"#,
        );
        let (_, errors, _) = run(&house);
        assert_eq!(
            errors
                .iter()
                .filter(|e| e.message.contains("states no dwarf wall height"))
                .count(),
            1,
            "{errors:#?}"
        );
        assert!(
            errors
                .iter()
                .any(|e| e.message.contains("states no roof glazed share")),
            "{errors:#?}"
        );
    }

    /// The house's `host` row replaced by the editor's pieces of it, split for `bundle`: each
    /// (name, from, to, base, height, piece), the first the host itself.
    #[allow(clippy::type_complexity)]
    fn split_host(
        text: &str,
        host: &str,
        bundle: &str,
        pieces: &[(&str, P, P, f64, f64, &str)],
    ) -> String {
        let rows: Vec<String> = pieces
            .iter()
            .enumerate()
            .map(|(i, (name, a, b, base, height, piece))| {
                let flag = if i == 0 { r#",""host"":true"# } else { "" };
                format!(
                    "{name},Z,BuildingElementOpaque,1,90,1,{height},0,{base},FALSE,FALSE,,\"{},{},0|{},{},0\",\"{{\"\"hemie_host_split\"\":{{\"\"bundle_id\"\":\"\"{bundle}\"\",\"\"piece\"\":\"\"{piece}\"\"{flag}}}}}\"",
                    a[0], a[1], b[0], b[1]
                )
            })
            .collect();
        let line = text
            .lines()
            .find(|l| l.starts_with(&format!("{host},")) && l.ends_with(",0\","))
            .unwrap_or_else(|| panic!("no row {host}"));
        text.replacen(line, &rows.join("\n"), 1)
    }

    fn bay_walls(model: &Value) -> Vec<Value> {
        model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|w| w.get("bay_window").cloned())
            .collect()
    }

    #[test]
    fn a_bay_on_a_host_the_editor_split_is_entered_once_on_the_span() {
        // The 8 m wall W00 with the bay's 2 m opening (5 to 7 m) taken out: 0–5 m and 7–8 m,
        // and over a bay lower than the wall, a strip the editor keeps.
        let (whole, errors, _) = run(&bay_house(&[]));
        assert!(errors.is_empty(), "{errors:#?}");
        let house = split_host(
            &bay_house(&[]),
            "W00",
            "bay-1",
            &[
                ("W00", [0.0, 0.0], [5.0, 0.0], 0.0, 2.8, "start"),
                ("W00 (2)", [7.0, 0.0], [8.0, 0.0], 0.0, 2.8, "end"),
                (
                    "W00 over the bay (2)",
                    [5.0, 0.0],
                    [7.0, 0.0],
                    2.4,
                    0.4,
                    "strip",
                ),
            ],
        );
        let (model, errors, _) = run(&house);
        assert!(errors.is_empty(), "{errors:#?}");
        // One HEMIE wall carries the bay, its opening the full 2 m, as on the unsplit wall. The
        // strip is left to HEMIE's subtraction, so nothing is taken out twice. The pieces agree,
        // so they are one wall (0 to 8 m) again: the same walls, in the same order, as unsplit.
        let main = |m: &Value| m["Zone"]["building_parts"]["Main"].clone();
        assert_eq!(main(&model), main(&whole));

        // A piece that differs (here its age band) stays a wall of its own (7 to 8 m).
        let differs = house.replacen(
            r#"""piece"":""end""}"#,
            r#"""piece"":""end""},""age_band"":""F"""#,
            1,
        );
        let (model, errors, _) = run(&differs);
        assert!(errors.is_empty(), "{errors:#?}");
        let ring = model["Zone"]["building_parts"]["Main"]["storeys"][0]["floorplan"]
            .as_str()
            .unwrap();
        assert_eq!(ring, "LINEARRING (0 0, 7 0, 8 0, 8 6, 0 6, 0 0)");
    }

    /// HEMIE takes a bay's opening (its width by the bay height) out of its host wall, with the
    /// wall's windows and doors, so the check that the wall is not negative counts it and names it.
    #[test]
    fn the_wall_area_check_counts_and_names_a_bay_opening() {
        let (whole, errors, _) = run(&bay_house(&[]));
        assert!(errors.is_empty(), "{errors:#?}");
        let main = &whole["Zone"]["building_parts"]["Main"];
        let ceiling = main["storeys"][0]["ceiling_height"].as_f64().unwrap();
        let bay = &bay_walls(&whole)[0];
        let bay_area =
            bay["full_opening_width"].as_f64().unwrap() * bay["bay_height"].as_f64().unwrap();
        // The wall's front door.
        let host = main["walls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|w| w.get("bay_window").is_some())
            .unwrap();
        let drawn: f64 = ["windows", "doors"]
            .iter()
            .flat_map(|k| host[*k].as_array().into_iter().flatten())
            .map(|o| o["width"].as_f64().unwrap() * o["height"].as_f64().unwrap())
            .sum();
        // A window that fits the 8 m wall with the door, but not beside the bay's opening too.
        let height = 2.0;
        let width = ((8.0 * ceiling - drawn - bay_area) / height * 100.0).ceil() / 100.0 + 0.1;
        assert!(drawn + width * height < 8.0 * ceiling, "{width}");
        let wide = opening(
            "Wide",
            "W00",
            0,
            [0.5, 0.0],
            [4.5, 0.0],
            width,
            height,
            SECTIONS,
        );
        let (_, errors, _) = run(&bay_house(&[wide]));
        let found: Vec<&str> = errors
            .iter()
            .filter(|e| e.code == "E_EPC_HEMIE_OPENING")
            .map(|e| e.message.as_str())
            .collect();
        assert_eq!(found.len(), 1, "{errors:#?}");
        assert!(
            found[0].starts_with(
                "The openings 'Wide', 'Front' and the bay 'Bay W', 'Bay S', 'Bay E' take "
            ),
            "{}",
            found[0]
        );
    }

    /// A bay's windows sit in walls the bay's height, from its host wall's base: one too tall for
    /// that goes in at the tallest height the bay takes, wider, with a notice naming it.
    #[test]
    fn a_bay_window_too_tall_for_the_bay_is_entered_at_the_tallest_height() {
        let drawn = opening(
            "Bay window",
            "Bay S",
            0,
            [5.4, -0.6],
            [6.6, -0.6],
            1.2,
            1.3,
            SECTIONS,
        );
        let tall = opening(
            "Bay window",
            "Bay S",
            0,
            [5.4, -0.6],
            [6.6, -0.6],
            1.2,
            2.6,
            SECTIONS,
        );
        // With no width to widen it, the error is on the drawn window's width.
        let narrow = tall.replacen(",90,1.2,2.6,", ",90,,2.6,", 1);
        assert_ne!(narrow, tall);
        let (_, errors, _) = run(&bay_house(&[]).replacen(&drawn, &narrow, 1));
        assert!(
            errors.iter().any(|e| e.path.ends_with("/Bay window/width")),
            "{errors:#?}"
        );
        let (model, errors, notices) = run(&bay_house(&[]).replacen(&drawn, &tall, 1));
        assert!(errors.is_empty(), "{errors:#?}");
        let found: Vec<_> = notices
            .iter()
            .filter(|n| n.path.ends_with("/Bay window"))
            .collect();
        assert_eq!(found.len(), 1, "{notices:#?}");
        assert!(
            found[0].message.starts_with("HEM:EPC puts the top of each window 0.25 m under its ceiling, so bay window 'Bay window' in the bay 'Bay W', 'Bay S', 'Bay E', 2.60 m tall, would start below the ground. Vulcan enters it "),
            "{}",
            found[0].message
        );
        // The same area, at the tallest height the bay takes.
        let bay = model["Zone"]["building_parts"]["Main"]["walls"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|w| w.get("bay_window"))
            .unwrap();
        let front = &bay["front_window"];
        let (w, h) = (
            front["width"].as_f64().unwrap(),
            front["height"].as_f64().unwrap(),
        );
        assert!(h < 2.6 && (w * h - 1.2 * 2.6).abs() < 1e-9, "{front:#}");
    }

    /// A window on the far piece of a split host goes on the joined wall, with the other openings
    /// and vents of both pieces, and the walls after it keep their place.
    #[test]
    fn a_split_hosts_far_piece_brings_its_openings_to_the_joined_wall() {
        let far = opening(
            "Far window",
            "W00 (2)",
            0,
            [7.2, 0.0],
            [7.8, 0.0],
            0.6,
            1.0,
            SECTIONS,
        );
        let house = split_host(
            &bay_house(&[far]),
            "W00",
            "bay-1",
            &[
                ("W00", [0.0, 0.0], [7.0, 0.0], 0.0, 2.8, "start"),
                ("W00 (2)", [7.0, 0.0], [8.0, 0.0], 0.0, 2.8, "end"),
            ],
        );
        let (model, errors, _) = run(&house);
        assert!(errors.is_empty(), "{errors:#?}");
        let main = &model["Zone"]["building_parts"]["Main"];
        assert_eq!(
            main["storeys"][0]["floorplan"],
            "LINEARRING (0 0, 8 0, 8 6, 0 6, 0 0)"
        );
        let walls = main["walls"].as_array().unwrap();
        let front = &walls[0];
        assert!(front.get("bay_window").is_some(), "{front:#}");
        assert_eq!(front["windows"].as_array().unwrap().len(), 1, "{front:#}");
        let indices: Vec<u64> = walls
            .iter()
            .filter(|w| w["storey_index"] == 0)
            .map(|w| w["floorplan_index"].as_u64().unwrap())
            .collect();
        assert_eq!(indices, [0, 1, 2, 3]);
    }

    /// The joined wall keeps the host piece's identity when the host piece comes second round the
    /// floor plan, and when it is drawn against the plan's direction: its bay's windows are still
    /// checked, and the joined wall is named for it.
    #[test]
    fn a_split_host_second_round_the_plan_keeps_its_bay() {
        let drawn = opening(
            "Bay window",
            "Bay S",
            0,
            [5.4, -0.6],
            [6.6, -0.6],
            1.2,
            1.3,
            SECTIONS,
        );
        let tall = opening(
            "Bay window",
            "Bay S",
            0,
            [5.4, -0.6],
            [6.6, -0.6],
            1.2,
            2.6,
            SECTIONS,
        );
        for host in [([7.0, 0.0], [8.0, 0.0]), ([8.0, 0.0], [7.0, 0.0])] {
            let house = split_host(
                &bay_house(&[]).replacen(&drawn, &tall, 1),
                "W00",
                "bay-1",
                &[
                    ("W00", host.0, host.1, 0.0, 2.8, "end"),
                    ("W00 (2)", [0.0, 0.0], [5.0, 0.0], 0.0, 2.8, "start"),
                ],
            );
            let (_, errors, notices) = run(&house);
            assert!(errors.is_empty(), "{host:?} {errors:#?}");
            let found: Vec<_> = notices
                .iter()
                .filter(|n| {
                    n.message
                        .contains("bay window 'Bay window' in the bay 'Bay W', 'Bay S', 'Bay E'")
                })
                .collect();
            assert_eq!(found.len(), 1, "{host:?} {notices:#?}");
            let (model, errors, _) = run(&split_host(
                &bay_house(&[]),
                "W00",
                "bay-1",
                &[
                    ("W00", host.0, host.1, 0.0, 2.8, "end"),
                    ("W00 (2)", [0.0, 0.0], [5.0, 0.0], 0.0, 2.8, "start"),
                ],
            ));
            assert!(errors.is_empty(), "{host:?} {errors:#?}");
            assert_eq!(
                model["Zone"]["building_parts"]["Main"]["storeys"][0]["floorplan"],
                "LINEARRING (0 0, 8 0, 8 6, 0 6, 0 0)"
            );
            assert_eq!(bay_walls(&model).len(), 1);
        }
    }

    #[test]
    fn a_conservatory_on_a_host_the_editor_split_has_its_span_already_out() {
        let (whole, errors, _) = run(&conservatory_house("non-separated", &[0, 1]));
        assert!(errors.is_empty(), "{errors:#?}");
        // W02 (8,6)→(0,6) with the conservatory's span (6 to 2 m along x) taken out.
        let house = split_host(
            &conservatory_house("non-separated", &[0, 1]),
            "W02",
            "conservatory-1",
            &[
                ("W02", [8.0, 6.0], [6.0, 6.0], 0.0, 2.8, "start"),
                ("W02 (2)", [2.0, 6.0], [0.0, 6.0], 0.0, 2.8, "end"),
            ],
        );
        let (model, errors, _) = run(&house);
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = |m: &Value| {
            let p = &m["Zone"]["building_parts"];
            (
                p["Main"]["storeys"][0]["floorplan"].clone(),
                p["Main"]["walls"].as_array().unwrap().len(),
                p["Conservatory 1"]["walls"].clone(),
                p["Conservatory 1"]["storeys"].clone(),
            )
        };
        assert_eq!(parts(&model), parts(&whole));
    }

    /// A bungalow the editor placed a part on (its CSV), with the window fabric the base model
    /// leaves to each window, and the bay window's opening type, which the user states.
    fn editor_fixture(text: &str) -> String {
        text.replacen(
            "IsExistingBuilding,TRUE",
            "HEMIE_construction_window,\"{\"\"frame_material\"\":\"\"wood or PVC\"\",\"\"glazing_type\"\":\"\"double\"\",\"\"glazing_gap\"\":16}\"\nIsExistingBuilding,TRUE",
            1,
        )
        .replacen(
            r#""role"":""front-window"",""host_wall"":""Wall (S)""},"#,
            r#""role"":""front-window"",""host_wall"":""Wall (S)""},""window_sections"":[{""window_type"":""full opening""}],"#,
            1,
        )
    }

    #[test]
    fn editor_split_bays_are_entered_once_on_the_wall_across_their_opening() {
        // The bungalow's 11.08 m south wall with a 2.40 m bay opening from 0.80 m: the editor's
        // pieces are 0.80 m and 7.88 m; over a 2.0 m bay on the 2.40 m wall a strip stays.
        for (fixture, height) in [
            (
                include_str!("../../../apps/cli/src/__tests__/fixtures/bungalow_box_bay.csv"),
                2.4,
            ),
            (
                include_str!("../../../apps/cli/src/__tests__/fixtures/bungalow_low_box_bay.csv"),
                2.0,
            ),
        ] {
            let (model, errors, _) = run(&editor_fixture(fixture));
            assert!(errors.is_empty(), "{errors:#?}");
            let bays = bay_walls(&model);
            assert_eq!(bays.len(), 1, "{height}");
            assert!((bays[0]["full_opening_width"].as_f64().unwrap() - 2.4).abs() < 1e-9);
            // The host piece runs on across the opening and joins the piece beyond it: one wall,
            // as drawn. The strip is HEMIE's subtraction, not a wall of its own.
            let ring = model["Zone"]["building_parts"]["Main"]["storeys"][0]["floorplan"]
                .as_str()
                .unwrap();
            assert!(!ring.contains("-3.14 -4.66"), "{ring}");
            assert!(!ring.contains("-5.54 -4.66"), "{ring}");
            // A bungalow bay is the top bay: it takes its wall height.
            assert!((bays[0]["bay_height"].as_f64().unwrap() - height).abs() < 1e-9);
        }
    }

    const HIGH_WINDOW: &str = include_str!("../tests/fixtures/conservatory_walls/high_window.csv");
    const WHOLE_WALL: &str = include_str!("../tests/fixtures/conservatory_walls/whole_wall.csv");
    const TWO_STOREYS: &str = include_str!("../tests/fixtures/conservatory_walls/two_storeys.csv");
    const TWO_ON_ONE_LINE: &str =
        include_str!("../tests/fixtures/conservatory_walls/two_on_one_line.csv");
    const TALL_LEAN_TO: &str =
        include_str!("../tests/fixtures/conservatory_walls/tall_lean_to.csv");

    /// The main part's south walls on its lowest storey (y = -4.66), each with its length, and that storey's outline.
    fn south_walls(model: &Value) -> (Vec<(f64, Value)>, Vec<P>) {
        let main = &model["Zone"]["building_parts"]["Main"];
        let ring =
            super::super::linear_ring(main["storeys"][0]["floorplan"].as_str().unwrap()).unwrap();
        let south = |i: usize| (ring[i][1] + 4.66).abs() < 1e-4;
        let walls = (main["walls"].as_array().unwrap().iter())
            .filter(|w| w["storey_index"] == 0)
            .map(|w| (w["floorplan_index"].as_u64().unwrap() as usize, w.clone()))
            .filter(|(i, _)| south(*i) && south((i + 1) % ring.len()))
            .map(|(i, w)| (dist(ring[i], ring[(i + 1) % ring.len()]), w))
            .collect();
        (walls, ring)
    }

    /// The outside wall above a conservatory open to the home is a wall of its own area at the storey's ceiling height,
    /// on part of the edge the two share: its area over that height is its length. By hand, on the 11.08 m south wall:
    #[test]
    fn the_wall_over_a_conservatory_is_a_wall_on_part_of_the_shared_edge() {
        let window = |name: &str, from: f64| {
            let row = HIGH_WINDOW
                .lines()
                .find(|l| l.starts_with("High window,"))
                .unwrap();
            row.replace("High window,", &format!("{name},"))
                .replace("-3.340,", &format!("{from},"))
                .replace("-2.340,", &format!("{},", from + 1.0))
        };
        let glazing = "Conservatory 1 front glazing,";
        let whole_with_windows = WHOLE_WALL.replacen(
            glazing,
            &format!(
                "{}\n{}\n{glazing}",
                window("One", -3.34),
                window("Two", 1.0)
            ),
            1,
        );
        for (name, csv, beside, over, windows) in [
            // 3 m × (2.4 - 2.0) m = 1.2 m² at 2.4 m, with a window wider than its 0.5 m of wall.
            ("3 m", HIGH_WINDOW, vec![2.0, 6.08], vec![0.5], 1),
            // 11.08 m × 0.4 m = 4.432 m² at 2.4 m. No wall is left beside it.
            ("whole", WHOLE_WALL, vec![], vec![1.8467], 0),
            (
                "whole, windows",
                &whole_with_windows,
                vec![],
                vec![1.8467],
                2,
            ),
            // 2.75 m walls with a floor over them: a 2.5 m ceiling, and 3 m × (2.5 - 2.1) m = 1.2 m² under it.
            ("two storeys", TWO_STOREYS, vec![2.0, 6.08], vec![0.48], 0),
            // 2.0 m and 2.1 m eaves: 3 × 0.4 and 3 × 0.3 m² at 2.4 m.
            (
                "two",
                TWO_ON_ONE_LINE,
                vec![1.0, 1.54, 1.0, 1.54],
                vec![0.5, 0.375],
                0,
            ),
            // The roof meets the 5 m wall at 2.1 + 2 tan 20° = 2.828 m: 3 m × 2.172 m = 6.516 m² at 5 m.
            ("lean-to", TALL_LEAN_TO, vec![2.0, 6.08], vec![1.3032], 0),
        ] {
            let (model, errors, notices) = run(&editor_fixture(csv));
            assert!(errors.is_empty(), "{name}: {errors:#?}");
            let (walls, ring) = south_walls(&model);
            let mut lengths: Vec<f64> = walls.iter().map(|(l, _)| *l).collect();
            let mut expected: Vec<f64> = beside.iter().chain(&over).copied().collect();
            lengths.sort_by(f64::total_cmp);
            expected.sort_by(f64::total_cmp);
            assert_eq!(lengths.len(), expected.len(), "{name}: {lengths:?}");
            for (is, want) in lengths.iter().zip(&expected) {
                assert!((is - want).abs() < 1e-3, "{name}: {lengths:?} {expected:?}");
            }
            // The strip's windows are in it.
            let placed: usize = walls
                .iter()
                .filter(|(l, _)| over.iter().any(|o| (l - o).abs() < 1e-3))
                .map(|(_, w)| w["windows"].as_array().unwrap().len())
                .sum();
            assert_eq!(placed, windows, "{name}");
            // The home's floor area stays: 11.08 m × 7.12 m.
            assert!((signed_area(&ring) - 78.8896).abs() < 1e-3, "{name}");
            assert!(
                !notices
                    .iter()
                    .any(|n| n.message.contains("not counted") || n.message.contains("beside it")),
                "{name}: {notices:#?}"
            );
        }
    }

    /// The air test divides by HEMIE's envelope area, which counts the wall over the conservatory. By hand, 2.4 m walls and
    /// 2.0 m eaves: 3 m: 33.4 × 2.4 + 1.2 + 7 × 2.0 + 2 × (78.89 + 6.0) = 265.14; whole: 25.32 × 2.4 + 4.43 + 15.08 × 2.0
    /// + 2 × (78.89 + 22.16) = 297.46.
    #[test]
    fn the_wall_over_a_conservatory_is_in_the_air_test_area() {
        for (csv, by_hand) in [(HIGH_WINDOW, 265.14), (WHOLE_WALL, 297.46)] {
            let (model, errors, _) = run(&editor_fixture(csv));
            assert!(errors.is_empty(), "{errors:#?}");
            let zone = model["Zone"].as_object().unwrap();
            let area = super::super::envelope::envelope_area(zone, false).unwrap();
            assert!((area - by_hand).abs() < 0.02, "{area} {by_hand}");
        }
    }

    /// HEMIE counts the wall over the conservatory in the ground floor's exposed perimeter, so a floor that states no
    /// U-value goes with the one HEMIE works out for the outside walls at its edge. By hand, 78.89 m² with 33.4 m or
    /// 25.32 m of wall 0.415 m thick (U 0.18), and 100 mm at 0.035 W/mK (age band K): B' = 4.724 or 6.231 m.
    /// Slab: d_t = 0.415 + 1.5 × (0.17 + 2.857) = 4.956. U = 1.5 / (0.457 B' + d_t) = 0.2108 where d_t ≥ B', else
    /// 3 / (πB' + d_t) × ln(πB'/d_t + 1) = 0.1956.
    /// Suspended, 33.4 m: d_g = 0.733, U_g = 3 / 15.574 × ln(21.25) = 0.5887, U_x = (0.108 + 1.0875) / 4.724 = 0.2531,
    /// U = 1 / (1/0.8418 + 0.2 + 2.857 + 0.212) = 0.2244.
    #[test]
    fn a_floor_beside_a_wall_over_a_conservatory_keeps_its_own_u_value() {
        for (csv, slab, suspended) in [(HIGH_WINDOW, 0.2108, 0.2244), (WHOLE_WALL, 0.1956, 0.2112)]
        {
            let without_u = csv.replace(
                r#"""u_value"":0.13,""thermal_resistance_floor_construction"":6.12,"#,
                "",
            );
            let void = without_u.replace("Slab_no_edge_insulation", "Suspended_floor");
            // A floor that states its U-value keeps it.
            for (csv, by_hand) in [(csv, 0.13), (&without_u, slab), (&void, suspended)] {
                let (model, errors, _) = run(&editor_fixture(csv));
                assert!(errors.is_empty(), "{errors:#?}");
                let zone = &model["Zone"];
                let main = &zone["building_parts"]["Main"]["floor"]["construction"];
                let u = zone["constructions"][main.as_str().unwrap()]["u_value"].as_f64();
                assert!((u.unwrap() - by_hand).abs() < 1e-4, "{u:?} {by_hand}");
                // No floor's construction is left that no part has.
                let parts = zone["building_parts"].as_object().unwrap();
                let used: BTreeSet<&str> = parts
                    .values()
                    .filter_map(|part| part["floor"]["construction"].as_str())
                    .collect();
                let floors: BTreeSet<&str> = (zone["constructions"].as_object().unwrap().iter())
                    .filter(|(_, c)| c["construction_type"].as_str().unwrap().contains("floor"))
                    .map(|(key, _)| key.as_str())
                    .collect();
                assert_eq!(used, floors);
            }
        }
    }

    /// The wall over a conservatory is no edge of the floor: with party walls on the other sides, the floor has no
    /// outside wall and the message says so. It gave a floor "too small", with 0.00 m of outside wall.
    #[test]
    fn a_floor_with_only_the_wall_over_a_conservatory_has_no_outside_wall() {
        let mut csv = WHOLE_WALL.to_string();
        for side in ["E", "N", "W"] {
            let wall = format!("\nWall ({side}),Zone 1,");
            csv = csv.replace(
                &format!("{wall}BuildingElementOpaque"),
                &format!("{wall}BuildingElementPartyWall"),
            );
        }
        let (_, errors, _) = run(&editor_fixture(&csv));
        let says = |words: &str| errors.iter().filter(|e| e.message.contains(words)).count();
        assert_eq!(
            (says("has no outside wall around it"), says("too small")),
            (1, 0),
            "{errors:#?}"
        );
    }

    /// A door in the wall over a conservatory (onto its roof or a balcony) goes to HEMIE in that wall: 3 m × 2.172 m =
    /// 6.516 m² of wall in a 5 m storey, 1.3032 m long.
    #[test]
    fn a_door_in_the_wall_over_a_conservatory_is_in_that_wall() {
        let door = "Roof Door,Zone 1,BuildingElementOpaque,1.52,90,0.8,1.9,180,2.9,FALSE,TRUE,Wall (S) over the conservatory,\"-3.300,-4.660,0.000|-2.500,-4.660,0.000\",\"{\"\"solar_absorption_coeff\"\":0.6,\"\"u_value\"\":1.4,\"\"colour\"\":\"\"Intermediate\"\"}\"\nFront Door,";
        let (model, errors, _) = run(&editor_fixture(&TALL_LEAN_TO.replacen(
            "Front Door,",
            door,
            1,
        )));
        assert!(errors.is_empty(), "{errors:#?}");
        let (walls, _) = south_walls(&model);
        for (length, wall) in &walls {
            let doors = wall["doors"].as_array().map_or(0, Vec::len);
            let over = (length - 1.3032).abs() < 1e-3;
            assert_eq!(doors, usize::from(over), "{length}: {wall:#}");
        }
    }

    /// An existing building takes no drawn thermal bridge: HEMIE gives the whole dwelling one, by its age band. So a
    /// bridge drawn on the wall over a conservatory changes nothing.
    #[test]
    fn a_thermal_bridge_on_the_wall_over_a_conservatory_changes_nothing() {
        let table = "\nThermal Bridging Elements,,,,,,,,,\nName,Zone,Type,heat_transfer_coeff,length,linear_thermal_transmittance,parent_element,coords,extra_json\nTB E4,Zone 1,ThermalBridgeLinear,,3,0.3,Wall (S) over the conservatory,\"-4.340,-4.660,0.000|-1.340,-4.660,0.000\",\"{\"\"junction_type\"\":\"\"E4\"\"}\"\n";
        let csv = editor_fixture(HIGH_WINDOW);
        let (model, errors, _) = run(&format!("{csv}{table}"));
        assert!(errors.is_empty(), "{errors:#?}");
        assert_eq!(model["Zone"], run(&csv).0["Zone"]);
    }

    /// Openings larger than the wall over the conservatory are refused with its own size.
    #[test]
    fn a_window_too_large_for_the_wall_over_a_conservatory_is_refused() {
        let (_, errors, _) = run(&editor_fixture(&HIGH_WINDOW.replace(
            "High window,Zone 1,BuildingElementTransparent,0.3,90,1,0.3,",
            "High window,Zone 1,BuildingElementTransparent,1.3,90,2.6,0.5,",
        )));
        assert_eq!(errors.len(), 1, "{errors:#?}");
        assert!(errors[0].message.starts_with("The openings 'High window' take 1.30 m² of wall 'Wall (S) over the conservatory', more than the 1.20 m² of wall HEM:EPC takes there (0.50 m long by the 2.4 m ceiling height)."), "{errors:#?}");
    }

    /// A fan or an air vent in the wall over a part goes to HEMIE in that wall: over a conservatory its own, over a bay
    /// the wall that the bay stands on.
    #[test]
    fn a_fan_or_vent_in_the_wall_over_a_part_goes_to_hemie() {
        let low_bay =
            include_str!("../../../apps/cli/src/__tests__/fixtures/bungalow_low_box_bay.csv");
        for (csv, strip, x, holds) in [
            (HIGH_WINDOW, "Wall (S) over the conservatory", -2.0, 0.5),
            (low_bay, "Wall (S) over the bay (2)", -4.0, 11.08),
        ] {
            let fans = format!("Fan,MechanicalVentilation,,,,{strip},,2.2,,180,90,Intermittent MEV,\"{x},-4.660,0.000\",\nVent,Vents,,,,{strip},,2.2,50,180,90,,\"{x},-4.660,0.000\",\nBackground Vent 1,Vents,");
            let (model, errors, _) = run(&editor_fixture(&csv.replacen(
                "Background Vent 1,Vents,",
                &fans,
                1,
            )));
            assert!(errors.is_empty(), "{errors:#?}");
            let (walls, _) = south_walls(&model);
            let (_, wall) = walls
                .iter()
                .find(|(l, _)| (l - holds).abs() < 1e-3)
                .unwrap();
            assert!(wall["mechanical_vents"].get("Fan").is_some(), "{wall:#}");
            assert_eq!(
                wall["passive_vents"].as_array().unwrap().len(),
                1,
                "{wall:#}"
            );
        }
    }

    #[test]
    fn an_editor_split_conservatory_is_its_own_part_with_its_span_out() {
        let (model, errors, _) = run(&editor_fixture(include_str!(
            "../../../apps/cli/src/__tests__/fixtures/bungalow_conservatory_dual.csv"
        )));
        assert!(errors.is_empty(), "{errors:#?}");
        let parts = &model["Zone"]["building_parts"];
        assert_eq!(
            parts["Conservatory 1"]["is_non_separated_conservatory"],
            true
        );
        assert_eq!(
            parts["Conservatory 1"]["walls"].as_array().unwrap().len(),
            3
        );
        // The main part's ground ring runs round the span (its two ends on the wall), not along it.
        let ring = parts["Main"]["storeys"][0]["floorplan"].as_str().unwrap();
        assert!(
            ring.contains("-2.2 -4.66") && ring.contains("1.4 -4.66"),
            "{ring}"
        );
    }
}

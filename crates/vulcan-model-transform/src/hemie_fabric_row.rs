// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! What an element takes from its Fabric tab row: its construction type, whose row it is, and the row's facts it takes.
//!
//! ours: a row's insulation and U-value describe the elements of the model's age band. An element of another band takes
//! neither: it is as built for its band until it states something. It takes every other fact of the row
//! (`hemie_tables.json` `row_by_band`). A row's U-value, layers and heat capacity describe a wall of the row's wall type:
//! a wall that states a type of its own, the same or another, takes none of them (`own_type`). In an older file it took
//! them all, so an open of that file states them on it and says where its construction still differs ([`OnOpen`]). The rows are read here only: the conversion asks
//! [`Ctx::row_for`], and the editor's panel, the row's count and the open step ask [`fabric_rows_json`] (the WASM's
//! `fabric_rows`), which answers from the same conversion.

use super::*;

/// The first model file version whose Fabric tab rows hold for the model's age band, and the row's wall type, only.
const BAND_ROW_CSV_VERSION: u64 = 7;

/// How an element states a U-value of its own.
const OWN_U: [&str; 5] = [
    "u_value",
    "thermal_resistance_construction",
    "thermal_resistance_floor_construction",
    "vulcan_assembly_v1",
    "wall_layers",
];

/// The field in which `e`, built as `construction_type`, states a U-value of its own that the conversion reads: layers and a
/// build-up on a wall it sends as layers only, a floor's construction resistance on a ground floor only, not a park home's.
fn own_u(construction_type: &str, e: &El) -> Option<&'static str> {
    let layered = matches!(construction_type, "external_wall" | "sheltered_wall");
    let read = |key: &str| match key {
        "vulcan_assembly_v1" | "wall_layers" => layered,
        "thermal_resistance_floor_construction" => {
            e.ty == "BuildingElementGround" && construction_type != "park_home_floor"
        }
        _ => true,
    };
    (OWN_U.into_iter()).find(|key| read(key) && e.get(key).is_some_and(|v| *v != json!([])))
}

/// The element's field for a row's `field`.
fn element_field(field: &str) -> &str {
    match field {
        "layers" => "wall_layers",
        field => field,
    }
}

/// A row's `value` as an element states it: the edge insulation as its list of items (`edge_insulation` in `hemie.rs`
/// reads it back).
fn element_value(field: &str, value: &Value) -> Value {
    let Some(kinds) = value.as_object().filter(|_| field == "edge_insulation") else {
        return value.clone();
    };
    let item = |(kind, stated): (&String, &Value)| {
        let mut item = stated.as_object()?.clone();
        if let Some(r) = item.remove("thermal_resistance") {
            item.insert("edge_thermal_resistance".into(), r);
        }
        item.insert("type".into(), json!(kind));
        Some(Value::Object(item))
    };
    Value::Array(kinds.iter().filter_map(item).collect())
}

/// A construction's value for the open notice: layers, edge insulation and a build-up that gives no layers in words, any
/// other as it is.
fn shown(field: &str, value: &Value) -> Value {
    match (field, value) {
        ("layers", Value::Array(rows)) => json!(wall_layers_text(rows)),
        ("vulcan_assembly_v1", envelope) => match layers::wall_layer(envelope, None) {
            Err(lacks) => json!(format!("no {lacks}")),
            Ok(layer) => json!(wall_layers_text(&[layer])),
        },
        ("edge_insulation", Value::Object(kinds)) => {
            let units = [
                ("width", "", " m wide"),
                ("depth", "", " m deep"),
                ("thickness", "", " m thick"),
                ("material", "", ""),
                ("thermal_conductivity", "", " W/m·K"),
                ("thermal_resistance", "R ", " m²·K/W"),
            ];
            let one = |(kind, stated): (&String, &Value)| {
                let details = units.iter().filter_map(|(key, before, unit)| {
                    let value = stated.get(*key).filter(|v| !v.is_null())?;
                    let text = value.as_str().map_or(value.to_string(), str::to_string);
                    Some(format!("{before}{text}{unit}"))
                });
                (std::iter::once(kind.clone()).chain(details))
                    .collect::<Vec<_>>()
                    .join(", ")
            };
            json!(kinds.iter().map(one).collect::<Vec<_>>().join("; "))
        }
        _ => value.clone(),
    }
}

/// What one element takes from its row.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct FabricRow {
    construction_type: String,
    /// The row's facts the element takes.
    takes: Map<String, Value>,
    /// The element's age band, when the row's insulation and U-value are not for it.
    other_band: Option<String>,
    /// The element is a wall that states a wall type of its own: the row's U-value, layers and heat capacity are not for it.
    own_type: bool,
    /// For an element of another band than the model's, or a wall of its own type: the row's facts that are not for it, less those
    /// the element states and those that say no more than as built. It does not take them. In a file older than the
    /// rule it takes them; there a roof with no location, which had no insulation, has 0 mm.
    band_only: Map<String, Value>,
    /// The element is of another band, or a wall of its own type, in a file older than the rule: it still takes the whole row.
    older: bool,
    /// In a file older than the rule: a roof whose thickness has no location, which stopped the run. It now has a
    /// location not known.
    unlocated: bool,
}

/// What the open of a file older than the rule does to an element of another band than the model's.
struct OnOpen {
    /// The element's fields that the open writes: what it took from its row and its construction uses.
    own: Map<String, Value>,
    /// The same, by the row's field, as the notice shows them.
    states: Map<String, Value>,
    /// Where its construction, with those fields, is not the one HEM got before: what it had, and what it has now. Both
    /// empty when HEM gets the same.
    had: Map<String, Value>,
    has: Map<String, Value>,
}

/// A row's value that says no more than as built: HEMIE's own default.
fn as_built(value: &Value) -> bool {
    matches!(value, Value::Null | Value::Bool(false))
        || matches!(value.as_str(), Some("" | "as built" | "unknown"))
}

impl Settings<'_> {
    fn construction_row(&mut self, construction_type: &str) -> Map<String, Value> {
        let field = format!("{SETTING}construction_{construction_type}");
        let parsed = match self.cell(&field) {
            Some(Value::String(s)) => serde_json::from_str::<Map<String, Value>>(s).ok(),
            Some(Value::Object(map)) => Some(map.clone()),
            Some(_) => None,
            None => Some(Map::new()),
        };
        parsed.unwrap_or_else(|| {
            self.missing.entry(field).or_default();
            Map::new()
        })
    }

    /// The row for a construction no element is drawn as: a floor or party wall the model leaves out, the space beside a
    /// room in the roof, a vaulted ceiling's loft roof. No element can state its facts, so it takes the whole row. The
    /// window row's age band is each window's own field in HEMIE, not its construction's: `window_age_band`.
    pub(super) fn row_of_no_element(&mut self, construction_type: &str) -> Map<String, Value> {
        let mut row = self.construction_row(construction_type);
        if construction_type == "window" {
            row.remove("age_band");
        }
        row
    }

    /// The age band of the windows that state none: when they were fitted, from the window row.
    pub(super) fn window_age_band(&mut self) -> Option<Value> {
        self.construction_row("window")
            .remove("age_band")
            .filter(|band| !band.is_null())
    }

    /// The element's age band where it is not the model's: its own, else a door's wall's, which HEMIE gives the door
    /// (`wall.py`). None for a construction whose values do not come from the element's band.
    fn other_band(&self, construction_type: &str, e: &El) -> Option<String> {
        let table = &HEMIE.row_by_band;
        if table.no_band.iter().any(|t| t == construction_type) {
            return None;
        }
        let own = e.text("age_band").or_else(|| {
            let host = construction_type.ends_with("_door").then(|| e.host())??;
            let wall = self
                .csv
                .values()
                .flatten()
                .find(|row| row.get("Name").and_then(Value::as_str) == Some(host))?;
            [
                wall.get("age_band"),
                wall.get("extra_json").and_then(|x| x.get("age_band")),
            ]
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .find(|band| !band.is_empty())
        })?;
        let model = self.raw(&format!("{SETTING}age_band"))?.as_str()?;
        (own != model).then(|| own.to_string())
    }

    /// What `e`, built as `construction_type`, takes from that type's row. A roof as built has a location not known,
    /// because HEMIE gives a roof with no location no insulation (`enter_zero_insulation`). One with a U-value of its own is
    /// so only where the row states a location: HEMIE then still reads whether there is one, in its air leakage estimate. A ground floor's own construction resistance is its insulation (`floor`), so it takes none.
    fn fabric_row(&mut self, construction_type: &str, e: &El) -> FabricRow {
        let mut row = self.row_of_no_element(construction_type);
        let own = |key: &str| e.get(element_field(key)).is_some_and(|v| *v != json!([]));
        if own("thermal_resistance_floor_construction") {
            row.remove("insulation_thickness");
            row.remove("insulation_thermal_conductivity");
        }
        let mut said = FabricRow {
            construction_type: construction_type.into(),
            ..FabricRow::default()
        };
        let band = self.other_band(construction_type, e);
        said.own_type = matches!(construction_type, "external_wall" | "sheltered_wall")
            && e.text("wall_construction_type").is_some();
        if band.is_none() && !said.own_type {
            said.takes = row;
            return said;
        }
        let table = &HEMIE.row_by_band;
        let not_for_it = |key: &String| {
            (band.is_some() && table.model_band.contains(key))
                || (said.own_type && table.own_type.contains(key))
        };
        let own_u = own_u(construction_type, e).is_some();
        let located = band.is_some()
            && table.located.iter().any(|t| t == construction_type)
            && (!own_u
                || row
                    .get("insulation_location")
                    .is_some_and(|at| !at.is_null()));
        let mut takes = row.clone();
        takes.retain(|key, _| !not_for_it(key));
        if located {
            takes.insert("insulation_location".into(), json!("unknown"));
        }
        said.band_only = row.clone();
        said.band_only.retain(|key, value| {
            not_for_it(key) && !as_built(value) && !own(key) && !(key == "u_value" && own_u)
        });
        if !crate::builder::vulcan_csv_version(self.csv).is_ok_and(|v| v < BAND_ROW_CSV_VERSION) {
            said.takes = takes;
            said.other_band = band;
            return said;
        }
        let had = |key: &str| e.get(key).or_else(|| row.get(key).filter(|v| !v.is_null()));
        if located && !own_u && had("insulation_location").is_none() && had("u_value").is_none() {
            match had("insulation_thickness") {
                Some(mm) => said.unlocated = mm.as_f64() != Some(0.0),
                // DESNZ-defined (HEMIE): a bay roof with no thickness has no insulation at any location.
                None if construction_type.starts_with("mini_") => {}
                None => {
                    said.band_only
                        .insert("insulation_thickness".into(), json!(0));
                }
            }
        }
        said.older = true;
        said.takes = row;
        said
    }
}

impl Ctx<'_> {
    /// The row's facts that `elements`, which share one construction of `construction_type`, take.
    pub(super) fn row_for(
        &mut self,
        construction_type: &str,
        elements: &[&El],
    ) -> Map<String, Value> {
        let loft = matches!(
            construction_type,
            "unheated_pitched_roof" | "thatched_roof" | "park_home_pitched_roof"
        );
        let vault = |e: &&&El| loft && heated_slope(e);
        // Heated slopes with no room under them go in as a loft roof (`roof`): the loft's row is not theirs.
        if elements.iter().any(|e| vault(&e)) {
            let heated = FabricRow {
                construction_type: "heated_pitched_roof".into(),
                ..FabricRow::default()
            };
            let slopes = elements.iter().filter(vault);
            self.fabric_rows
                .extend(slopes.map(|e| (e.path(), heated.clone())));
            return self.settings.row_of_no_element(construction_type);
        }
        let mut first = None;
        for e in elements {
            let row = self.settings.fabric_row(construction_type, e);
            first.get_or_insert_with(|| row.takes.clone());
            self.fabric_rows.insert(e.path(), row);
        }
        first.unwrap_or_else(|| self.settings.row_of_no_element(construction_type))
    }
}

/// The ground floor construction of a floor type.
fn ground_floor_construction(floor_type: &str) -> Option<&'static str> {
    Some(match floor_type {
        "Slab_no_edge_insulation" => "not_edge_insulated_ground_attached_floor",
        "Slab_edge_insulation" => "edge_insulated_ground_attached_floor",
        "Suspended_floor" => "suspended_floor",
        "Heated_basement" => "heated_basement_floor",
        "Unheated_basement" => "unheated_basement_floor",
        _ => return None,
    })
}

/// The level of the room in the roof, when the top floor is one.
fn room_level(els: &[El]) -> Option<i64> {
    let walls = room_rule_walls(els);
    let floors = room_floors(&walls, &drawn_roof_rooms(els, &walls));
    (walls.iter().map(|(w, _)| w.level).max()).filter(|top| floors.contains(top))
}

/// The construction type of an element the conversion did not get to (a model still being drawn), from how it is
/// drawn. None for one HEM:EPC gives no construction. `room`: the level of the room in the roof, if one is drawn.
fn drawn_type(e: &El, els: &[El], room: Option<i64>, park_home: bool) -> Option<&'static str> {
    use crate::builder::{pitch_facing, PitchFacing};
    let line = e.pts.len() == 2;
    let facing = e.num("pitch").map(pitch_facing);
    // A bay's, conservatory's or dormer's elements keep their own constructions on a park home.
    let of_part = e.bundle().is_some()
        || (e.get("hemie_bundle"))
            .is_some_and(|t| t["kind"] == "bay" || t["kind"] == "conservatory");
    let park_home = park_home && !of_part;
    match e.ty {
        "BuildingElementTransparent" => Some("window"),
        "BuildingElementPartyWall" => line.then_some("party_wall"),
        "BuildingElementAdjacentUnconditionedSpace_Simple" if line => Some("sheltered_wall"),
        "BuildingElementAdjacentUnconditionedSpace_Simple" => {
            (facing == Some(PitchFacing::Down)).then_some("above_internal_unconditioned_area_floor")
        }
        "BuildingElementGround" if park_home => Some("park_home_floor"),
        "BuildingElementGround" => e.text("floor_type").and_then(ground_floor_construction),
        "BuildingElementAdjacentConditionedSpace" => {
            if parts::is_party_ceiling(e) {
                Some("party_ceiling")
            } else {
                parts::is_party_floor(e).then_some("party_floor")
            }
        }
        "BuildingElementOpaque" if e.flag("is_external_door") => {
            let host = e
                .host()
                .and_then(|host| els.iter().find(|h| h.name == host));
            Some(match host.and_then(wall_kind) {
                Some(Kind::Party | Kind::Sheltered) => "party_or_sheltered_door",
                _ => "external_door",
            })
        }
        "BuildingElementOpaque" if line => Some(if park_home && Some(e.level) != room {
            "park_home_wall"
        } else {
            "external_wall"
        }),
        "BuildingElementOpaque" => {
            let flat = e.num("pitch")? == 0.0;
            let tag = e.get("hemie_bundle");
            if tag.is_some_and(|t| t["kind"] == "bay" && t["role"] == "roof")
                || bundles::roof_part_kind(els, e) == Some("bay")
            {
                return Some(if flat {
                    "mini_flat_roof"
                } else {
                    "mini_pitched_roof"
                });
            }
            let ceiling = room.is_some_and(|room| e.level == room || e.level == room + 1);
            match facing? {
                PitchFacing::Down => Some("above_external_area_floor"),
                PitchFacing::Up if flat && ceiling => Some("unheated_pitched_roof"),
                PitchFacing::Up if flat && park_home => Some("park_home_flat_roof"),
                PitchFacing::Up if flat => Some("flat_roof"),
                PitchFacing::Up if heated_slope(e) => Some("heated_pitched_roof"),
                PitchFacing::Up if park_home && !ceiling => Some("park_home_pitched_roof"),
                PitchFacing::Up if e.get("thatched") == Some(&json!(true)) => Some("thatched_roof"),
                PitchFacing::Up => Some("unheated_pitched_roof"),
                PitchFacing::Vertical => None,
            }
        }
        _ => None,
    }
}

/// The construction HEM:EPC gets for `e` alone, built as `kind`, less what says no more than as built.
fn built(ctx: &mut Ctx, kind: &str, e: &El) -> Map<String, Value> {
    let key = if e.ty == "BuildingElementGround" && kind != "park_home_floor" {
        floor(ctx, e, 1.0).and_then(|floor| floor["construction"].as_str().map(str::to_string))
    } else {
        Some(ctx.construction(kind, &[e], &[]))
    };
    let mut c = key
        .and_then(|key| ctx.constructions.by_name[&key].as_object().cloned())
        .unwrap_or_default();
    c.retain(|_, value| {
        !matches!(value, Value::Null | Value::Bool(false)) && *value != json!("as built")
    });
    // 0 mm leaves out the location (`enter_zero_insulation`), which still sets the roof's type.
    if let Some(at) = ctx
        .constructions
        .location
        .take()
        .filter(|at| at != "unknown")
    {
        c.entry("insulation_location").or_insert(at);
    }
    // HEMIE adds its retrofit layer only to the layers it builds (`wall.py` `layers`).
    if c.contains_key("layers") {
        c.remove("retrofit_insulation");
    }
    // One number is one value, however the row or the element writes it (487500 or 487500.0).
    for value in c.values_mut() {
        if let Some(number) = value.as_f64() {
            *value = json!(number);
        }
    }
    c
}

/// What an open does to `e`, of another band than the model's or a wall of its own type, in a file older than the rule: `before` reads the file as it
/// is, `after` by the rule. The notice's words come from this one comparison of the two constructions.
fn on_open(before: &mut Ctx, after: &mut Ctx, e: &El, row: &FabricRow) -> OnOpen {
    let kind = row.construction_type.as_str();
    let with = |own: &Map<String, Value>| {
        let mut stated = e.row.clone();
        let mut extra = (e.row.get("extra_json").and_then(Value::as_object))
            .cloned()
            .unwrap_or_default();
        extra.extend(own.clone());
        stated.insert("extra_json".into(), Value::Object(extra));
        stated
    };
    let mut now = |own: &Map<String, Value>| {
        let row = with(own);
        let e = El {
            row: &row,
            pts: e.pts.clone(),
            ..*e
        };
        built(after, kind, &e)
    };
    // What the editor's host says the external wall row holds for walls of no type of their own only: `e` had it by
    // mistake, so it does not state it. Another row's values are the assessor's.
    let mistaken = (before.settings.raw("NotOfRow"))
        .filter(|_| row.own_type && kind == "external_wall")
        .and_then(Value::as_array);
    let not_its = |field: &String| mistaken.is_some_and(|fields| fields.contains(&json!(field)));
    let mut own = Map::new();
    for (field, value) in row.band_only.iter().filter(|(field, _)| !not_its(field)) {
        own.insert(element_field(field).into(), element_value(field, value));
    }
    let mut has = now(&own);
    let mut states = Map::new();
    for (field, value) in row.band_only.iter().filter(|(field, _)| !not_its(field)) {
        // A value its construction does not use (a retrofit layer beside its own layers) is not written.
        let mut less = own.clone();
        less.remove(element_field(field));
        let without = now(&less);
        if without == has {
            own = less;
        } else {
            states.insert(field.clone(), shown(field, value));
        }
    }
    let mut had = built(before, kind, e);
    let same: Vec<String> = (had.iter())
        .filter(|(field, value)| has.get(*field) == Some(value))
        .map(|(field, _)| field.clone())
        .collect();
    let layers = has.get("layers").cloned();
    for field in same {
        had.remove(&field);
        has.remove(&field);
    }
    // The run stopped on a roof with no location, so it had no result to compare.
    if row.unlocated {
        had.clear();
        has.clear();
    }
    // It lost the row's U-value to a statement of its own, which is what it has now.
    if had.contains_key("u_value") && !has.contains_key("u_value") {
        if let Some(layers) = layers {
            has.insert("layers".into(), layers);
        } else if let Some((key, value)) = own_u(kind, e).and_then(|key| Some((key, e.get(key)?))) {
            has.insert(key.into(), value.clone());
        }
    }
    let words = |c: Map<String, Value>| {
        c.into_iter()
            .map(|(field, value)| {
                let value = shown(&field, &value);
                (field, value)
            })
            .collect()
    };
    OnOpen {
        own,
        states,
        had: words(had),
        has: words(has),
    }
}

/// The rows as a file of the rule's first version holds them.
fn of_the_rules_version(rows: &Rows) -> Rows {
    let mut rows = rows.clone();
    let metadata = rows.entry("Metadata".into()).or_default();
    metadata.retain(|row| row.get("Field") != Some(&json!("VulcanCsvVersion")));
    let version = json!({"Field": "VulcanCsvVersion", "Value": BAND_ROW_CSV_VERSION});
    metadata.push(version.as_object().unwrap().clone().into_iter().collect());
    rows
}

/// What each element takes from its Fabric tab row, for the editor (the WASM's `fabric_rows`): the model's element rows
/// by section, as [`room_in_roof_errors_json`] takes them, with its Metadata rows. Returns a JSON map from element path
/// to `{"construction_type", "takes": {<field>: <value>}}`, or null for an element HEM:EPC gives no construction. An
/// element of another band also has `"other_band"`, a wall of its own type `"own_type"`, and both `"band_only"` ([`FabricRow`]), when there is something to say. In a
/// file older than the rule it has `"on_open"` instead ([`OnOpen`]: `own`, `states` and, where HEM gets another
/// construction, `had` and `has`), which for an external wall of its own type leaves out the fields that a Metadata row `NotOfRow` lists, and `"unlocated"`; a roof there whose location an earlier version sent and this one leaves
/// out ([`Ctx::enter_zero_insulation`]) has `"not_insulated"`. A bay wall for which HEM:EPC gets its host wall's construction ([`bundles::construction_host`]) has
/// `"host"`, that wall's name, and `takes` is that construction; in an older file its `"on_open"` is what the open changes of it. It is the conversion's own answer; an element the conversion did not get to is answered as it is
/// drawn.
pub fn fabric_rows_json(rows_json: &str) -> Result<String, String> {
    let rows = editor_rows(rows_json)?;
    let mut model = json!({"Zone": {"Z": {}}});
    if let Some(build_type) = Ctx::new(&json!({}), &rows)
        .settings
        .raw("General_build_type")
    {
        model["General"] = json!({ "build_type": build_type });
    }
    let mut ctx = Ctx::new(&model, &rows);
    convert(&mut ctx, &rows);
    let els = elements(&rows);
    let room = room_level(&els);
    let park_home = is_park_home(&model);
    let mut answer = Map::new();
    // Each element is compared alone. A ground floor that states a resistance takes the U-value the build works out from it
    // and the whole floor (`derive_ground_u_values`), the same in both files: any value stands for it.
    let mut alone = json!({"Zone": {}});
    for e in els.iter().filter(|e| e.ty == "BuildingElementGround") {
        alone["Zone"][e.zone]["BuildingElement"][e.name]["u_value"] = json!(0.1);
    }
    let after_rows = of_the_rules_version(&rows);
    let older = crate::builder::vulcan_csv_version(&rows).is_ok_and(|v| v < BAND_ROW_CSV_VERSION);
    let mut before = Ctx::new(&alone, &rows);
    before.constructions.not_insulated = std::mem::take(&mut ctx.constructions.not_insulated);
    let mut after = Ctx::new(&alone, &after_rows);
    for e in &els {
        let path = e.path();
        let host = bundles::construction_host(&els, e);
        let of = host.unwrap_or(e);
        let row = ctx.fabric_rows.get(&of.path()).cloned().or_else(|| {
            let construction_type = drawn_type(of, &els, room, park_home)?;
            Some(ctx.settings.fabric_row(construction_type, of))
        });
        if let (Some(host), Some(row)) = (host, &row) {
            let mut takes = built(&mut before, &row.construction_type, host);
            takes.remove("construction_type");
            let mut said =
                json!({"construction_type": "external_wall", "takes": takes, "host": host.name});
            if row.older {
                let open = on_open(&mut before, &mut after, host, row);
                if !(open.had.is_empty() && open.has.is_empty()) {
                    said["on_open"] =
                        json!({"own": {}, "states": {}, "had": open.had, "has": open.has});
                }
            }
            answer.entry(path).or_insert(said);
            continue;
        }
        let row = row.map(|row| {
            let mut said =
                json!({ "construction_type": row.construction_type, "takes": row.takes });
            if row.own_type {
                said["own_type"] = json!(true);
            }
            if row.other_band.is_some() {
                said["other_band"] = json!(row.other_band);
            }
            if !row.older && !row.band_only.is_empty() {
                said["band_only"] = Value::Object(row.band_only);
            } else if row.older {
                let open = on_open(&mut before, &mut after, e, &row);
                if !(open.own.is_empty() && open.had.is_empty() && open.has.is_empty()) {
                    said["on_open"] = json!({ "own": open.own, "states": open.states });
                }
                if !(open.had.is_empty() && open.has.is_empty()) {
                    said["on_open"]["had"] = Value::Object(open.had);
                    said["on_open"]["has"] = Value::Object(open.has);
                }
            }
            if row.unlocated {
                said["unlocated"] = json!(true);
            }
            if older && HEMIE.row_by_band.located.contains(&row.construction_type) {
                built(&mut before, &row.construction_type, e);
            }
            if older && before.constructions.not_insulated.contains(&path) {
                said["not_insulated"] = json!(true);
            }
            said
        });
        answer.entry(path).or_insert(row.unwrap_or(Value::Null));
    }
    Ok(Value::Object(answer).to_string())
}

/// Each element the conversion gave a construction is of the type [`drawn_type`] reads from how it is drawn, but a flat
/// plane over part of a room's floor. Every conversion test runs it, so the two cannot part.
#[cfg(test)]
pub(super) fn drawn_types_are_the_conversions(model: &Value, rows: &Rows) {
    let mut ctx = Ctx::new(model, rows);
    convert(&mut ctx, rows);
    let els = elements(rows);
    let room = room_level(&els);
    // An answer is by name, so of two elements of one name it is one's only.
    let alone = |e: &&El| els.iter().filter(|o| o.name == e.name).count() == 1;
    for e in (els.iter().filter(alone)).filter(|e| e.num("pitch") != Some(0.0)) {
        if let Some(row) = ctx.fabric_rows.get(&e.path()) {
            let drawn = drawn_type(e, &els, room, is_park_home(model));
            assert_eq!(drawn, Some(row.construction_type.as_str()), "{}", e.name);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{
        box_walls, construction_fields, csv, gable_roof, ground, heated_roof, house,
        orchestrator_schema, run, BOX, SETTINGS,
    };
    use super::*;

    /// Each construction type HEM:EPC gives an element, with an element drawn as it.
    fn kinds() -> Vec<(&'static str, Value)> {
        let line = |ty: &str| json!({"Type": ty, "coords": "0,0,0|8,0,0", "pitch": 90});
        let plane = |ty: &str, pitch: f64, more: Value| {
            let mut row = json!({"Type": ty, "coords": "0,0,2|8,0,2|8,6,2|0,6,2", "pitch": pitch});
            let more = more.as_object().unwrap().clone();
            row.as_object_mut().unwrap().extend(more);
            row
        };
        let (opaque, simple) = (
            "BuildingElementOpaque",
            "BuildingElementAdjacentUnconditionedSpace_Simple",
        );
        let conditioned = "BuildingElementAdjacentConditionedSpace";
        let floor = |floor_type: &str| {
            plane(
                "BuildingElementGround",
                180.0,
                json!({"floor_type": floor_type}),
            )
        };
        let door = |host: &str| {
            let mut row = line(opaque);
            row["is_external_door"] = json!(true);
            row["parent_element"] = json!(host);
            row
        };
        let loft = json!({"is_unheated_pitched_roof": true});
        let bay = json!({"hemie_bundle": {"kind": "bay", "role": "roof", "bundle_id": "b"}});
        let party = json!({"_vulcan_ui_party_element": true});
        vec![
            ("external_wall", line(opaque)),
            ("sheltered_wall", line(simple)),
            ("party_wall", line("BuildingElementPartyWall")),
            ("external_door", door("Outside")),
            ("party_or_sheltered_door", door("Corridor")),
            ("window", line("BuildingElementTransparent")),
            ("flat_roof", plane(opaque, 0.0, json!({}))),
            ("unheated_pitched_roof", plane(opaque, 40.0, loft)),
            ("heated_pitched_roof", plane(opaque, 40.0, json!({}))),
            ("mini_flat_roof", plane(opaque, 0.0, bay.clone())),
            ("mini_pitched_roof", plane(opaque, 40.0, bay)),
            (
                "thatched_roof",
                plane(
                    opaque,
                    40.0,
                    json!({"is_unheated_pitched_roof": true, "thatched": true}),
                ),
            ),
            ("above_external_area_floor", plane(opaque, 180.0, json!({}))),
            (
                "above_internal_unconditioned_area_floor",
                plane(simple, 180.0, json!({})),
            ),
            ("party_floor", plane(conditioned, 180.0, party.clone())),
            ("party_ceiling", plane(conditioned, 0.0, party)),
            (
                "not_edge_insulated_ground_attached_floor",
                floor("Slab_no_edge_insulation"),
            ),
            (
                "edge_insulated_ground_attached_floor",
                floor("Slab_edge_insulation"),
            ),
            ("suspended_floor", floor("Suspended_floor")),
            ("heated_basement_floor", floor("Heated_basement")),
            ("unheated_basement_floor", floor("Unheated_basement")),
            ("park_home_wall", line(opaque)),
            ("park_home_floor", floor("Suspended_floor")),
            ("park_home_flat_roof", plane(opaque, 0.0, json!({}))),
            (
                "park_home_pitched_roof",
                plane(opaque, 40.0, json!({"is_unheated_pitched_roof": true})),
            ),
        ]
    }

    fn build_type(kind: &str) -> &'static str {
        if kind.starts_with("park_home") {
            "park home"
        } else {
            "house"
        }
    }

    /// The model's rows: `row` for `kind`, the element, and the walls a door can be in.
    fn model_of(kind: &str, row: &Value, element: &Value, version: u64) -> Rows {
        let host = |name: &str, ty: &str| json!({"Name": name, "Zone": "Z", "Type": ty, "coords": "0,0,0|8,0,0", "pitch": 90});
        serde_json::from_value(json!({
            "Metadata": [
                {"Field": "VulcanCsvVersion", "Value": version},
                {"Field": "HEMIE_age_band", "Value": "D"},
                {"Field": "Postcode", "Value": "MK40 1AA"},
                {"Field": format!("HEMIE_construction_{kind}"), "Value": row},
                {"Field": "General_build_type", "Value": build_type(kind)},
            ],
            "Exposed Elements": [
                element,
                host("Outside", "BuildingElementOpaque"),
                host("Corridor", "BuildingElementAdjacentUnconditionedSpace_Simple"),
            ],
        }))
        .unwrap()
    }

    /// A value the converter reads for a fact of a row.
    fn value_of(fact: &str) -> Value {
        match fact {
            "u_value" => json!(0.31),
            "retrofit_insulation" | "is_insulated" => json!(true),
            "insulation_location" => json!("unknown"),
            "insulation_thickness" => json!(100),
            "areal_heat_capacity" => json!(50000),
            "edge_insulation" => json!({"horizontal": {"width": 0.6}}),
            "wall_construction_type" => json!("cavity"),
            "glazing_type" => json!("double"),
            "mass_distribution_class"
            | "colour"
            | "surface_material"
            | "finish"
            | "roof_characteristics" => json!("stated"),
            _ => json!(0.4),
        }
    }

    /// Every construction type, with every field HEM:EPC's schema gives it, on an element of no band, of the model's band and of
    /// another: the converter's own construction holds the fact, or not, as the rule says, and the editor's answer is
    /// the same. The two lists are the rule: a field new to the schema is in neither, and fails until it is given to one.
    #[test]
    fn each_fact_of_each_row_goes_to_the_elements_of_the_models_band_only() {
        let insulation_or_u = [
            "u_value",
            "layers",
            "retrofit_insulation",
            "is_insulated",
            "insulation_location",
            "insulation_thickness",
            "insulation_type",
            "insulation_thermal_conductivity",
            "edge_insulation",
        ];
        let every = [
            "wall_construction_type",
            "areal_heat_capacity",
            "mass_distribution_class",
            "colour",
            "solar_absorption_coefficient",
            "surface_material",
            "finish",
            "ceiling_thickness",
            "ceiling_thermal_conductivity",
            "joist_depth",
            "percentage_area_of_timber_joists",
            "roof_characteristics",
            "rafter_depth",
            "percentage_area_of_timber_rafters",
            "air_gap_thermal_resistance",
            "internal_finish_thickness",
            "internal_finish_thermal_conductivity",
        ];
        // Their values do not come from the element's band.
        let any_band = ["window", "party_wall", "party_floor", "party_ceiling"];
        let schema = orchestrator_schema();
        for (kind, drawn) in kinds() {
            let mut facts = construction_fields(&schema, kind);
            facts.remove("construction_type");
            for (fact, band) in facts
                .iter()
                .flat_map(|f| [None, Some("D"), Some("K")].map(|b| (f.as_str(), b)))
            {
                assert!(
                    any_band.contains(&kind)
                        || insulation_or_u.contains(&fact) != every.contains(&fact),
                    "{kind} {fact}: is it insulation or a U-value?"
                );
                let mut element = drawn.clone();
                element["Name"] = json!("E");
                element["Zone"] = json!("Z");
                if let Some(band) = band {
                    element["extra_json"] = json!({ "age_band": band });
                }
                let value = value_of(fact);
                let mut row = json!({ fact: value });
                // A roof's thickness counts at a location only.
                if HEMIE.row_by_band.located.iter().any(|k| k == kind) {
                    row["insulation_location"] = value_of("insulation_location");
                }
                let rows = model_of(kind, &row, &element, 7);
                let takes = band != Some("K") || any_band.contains(&kind) || every.contains(&fact);
                let said: Value =
                    serde_json::from_str(&fabric_rows_json(&json!(rows).to_string()).unwrap())
                        .unwrap();
                let said = &said["/Zone/Z/BuildingElement/E"];
                let at = format!("{kind} {fact} on band {band:?}: {said}");
                assert_eq!(said["construction_type"], kind, "{at}");
                // A roof as built has a location not known.
                let located = fact == "insulation_location" && !takes;
                assert_eq!(said["takes"].get(fact).is_some(), takes || located, "{at}");
                let other = band == Some("K") && !any_band.contains(&kind);
                assert_eq!(said.get("other_band").is_some(), other, "{at}");

                let model = json!({"General": {"build_type": build_type(kind)}, "Zone": {"Z": {"BuildingElement": {}}}});
                let mut ctx = Ctx::new(&model, &rows);
                let els = elements(&rows);
                let e = els.iter().find(|e| e.name == "E").unwrap();
                let key = if e.ty == "BuildingElementGround" {
                    let floor = floor(&mut ctx, e, 48.0).expect(&at);
                    floor["construction"].as_str().unwrap().to_string()
                } else {
                    ctx.construction(kind, &[e], &[])
                };
                let built = &ctx.constructions.by_name[&key];
                match fact {
                    // An insulated door with no U-value is uninsulated, whatever its band (`epc-insulated-door`).
                    "is_insulated" => assert!(built.get(fact).is_none(), "{at}: {built}"),
                    // A location not known goes in as the roof as built (`a_roof_not_known_is_as_hemie_builds_it_and_an_element_of_another_band_is_as_in_its_own`).
                    "insulation_location" => {}
                    // The standard configuration, as for a floor that states no details.
                    "edge_insulation" if !takes => {
                        assert_eq!(built[fact], json!({"vertical": {}}), "{at}")
                    }
                    _ => assert_eq!(
                        built.get(fact) == Some(&value),
                        takes || located,
                        "{at}: {built}"
                    ),
                }
            }
        }
    }

    /// A 0 mm row on a D house says nothing of a K floor, and a 100 mm row on a K house nothing of a B floor, which
    /// HEM:EPC gives no insulation: the floor's own band decides whether it is uninsulated.
    #[test]
    fn a_floor_of_another_band_is_as_built_for_its_band() {
        let floor_mm = |model: &str, own: Option<&str>, row: u64| {
            let own = own.map_or(String::new(), |b| format!(r#""{{""age_band"":""{b}""}}""#));
            let ground = format!(
                "{},{own}",
                ground(&BOX).replace("floor_type,coords", "floor_type,coords,extra_json")
            );
            let settings = format!(
                "{}\nVulcanCsvVersion,7\nHEMIE_construction_not_edge_insulated_ground_attached_floor,\"{{\"\"insulation_thickness\"\":{row}}}\"",
                SETTINGS.replace("HEMIE_age_band,I", &format!("HEMIE_age_band,{model}"))
            );
            let mut exposed = box_walls(&BOX, &[0, 1]);
            exposed.extend(gable_roof());
            let (model, errors, _) = run(&csv(&settings, &exposed, &ground));
            assert!(errors.is_empty(), "{errors:#?}");
            let zone = &model["Zone"];
            let floor = &zone["building_parts"]["Main"]["floor"];
            zone["constructions"][floor["construction"].as_str().unwrap()]
                .get("insulation_thickness")
                .cloned()
        };
        assert_eq!(floor_mm("D", None, 0), Some(json!(UNINSULATED_FLOOR_MM)));
        assert_eq!(floor_mm("D", Some("K"), 0), None);
        assert_eq!(floor_mm("K", None, 100), Some(json!(100)));
        assert_eq!(
            floor_mm("K", Some("B"), 100),
            Some(json!(UNINSULATED_FLOOR_MM))
        );
    }

    /// What an open of an older file states on an element of another band, and what the editor says it does not take: the
    /// row's facts that are for the model's band only, less its own and the defaults. A roof with no location had no
    /// insulation, so it has 0 mm; one whose thickness has no location stopped the run, so the open asks for a check.
    #[test]
    fn an_element_of_another_band_is_told_what_of_the_row_is_not_for_it() {
        let wall = json!({"Type": "BuildingElementOpaque", "coords": "0,0,0|8,0,0", "pitch": 90});
        let roof = json!({"Type": "BuildingElementOpaque", "coords": "0,0,2|8,0,2|8,6,2|0,6,2", "pitch": 0});
        let bay = json!({"hemie_bundle": {"kind": "bay", "role": "roof", "bundle_id": "b"}});
        let said = |kind: &str, drawn: &Value, row: Value, own: Value, version: u64| {
            let mut element = drawn.clone();
            element["Name"] = json!("E");
            element["Zone"] = json!("Z");
            let mut extra = own.as_object().unwrap().clone();
            extra.entry("age_band").or_insert(json!("K"));
            if kind == "mini_flat_roof" {
                extra.extend(bay.as_object().unwrap().clone());
            }
            element["extra_json"] = Value::Object(extra);
            let rows = model_of(kind, &row, &element, version);
            let mut said: Value =
                serde_json::from_str(&fabric_rows_json(&json!(rows).to_string()).unwrap()).unwrap();
            let said = said["/Zone/Z/BuildingElement/E"].take();
            assert_eq!(said["construction_type"], kind);
            assert_eq!(
                said.get("other_band").is_some(),
                version == 7 && own.get("age_band").is_none()
            );
            (
                (said.get("band_only").or(said.pointer("/on_open/states")))
                    .cloned()
                    .unwrap_or(json!({})),
                said.get("unlocated").is_some(),
            )
        };
        let insulated = json!({"wall_construction_type": "cavity", "retrofit_insulation": true, "u_value": 0.31});
        for version in [6, 7] {
            let wall =
                |row: &Value, own: Value| said("external_wall", &wall, row.clone(), own, version).0;
            let both = json!({"retrofit_insulation": true, "u_value": 0.31});
            assert_eq!(wall(&insulated, json!({})), both);
            // Its own wall type is not its insulation.
            assert_eq!(
                wall(&insulated, json!({"wall_construction_type": "solid brick"})),
                both
            );
            assert_eq!(
                wall(&insulated, json!({"thermal_resistance_construction": 3})),
                json!({"retrofit_insulation": true})
            );
            assert_eq!(
                wall(
                    &insulated,
                    json!({"retrofit_insulation": false, "u_value": 0.2})
                ),
                json!({})
            );
            assert_eq!(wall(&insulated, json!({"age_band": "D"})), json!({}));
            assert_eq!(
                wall(&json!({"retrofit_insulation": false}), json!({})),
                json!({})
            );
        }
        let flat = |row: Value, own: Value, version| said("flat_roof", &roof, row, own, version);
        let joists = json!({"insulation_location": "at_joists"});
        let thick = json!({"insulation_thickness": 100});
        assert_eq!(flat(joists.clone(), json!({}), 6), (joists.clone(), false));
        assert_eq!(
            flat(json!({}), json!({}), 6),
            (json!({"insulation_thickness": 0}), false)
        );
        assert_eq!(flat(json!({}), json!({}), 7), (json!({}), false));
        assert_eq!(flat(json!({}), joists, 6), (json!({}), false));
        assert_eq!(
            flat(json!({}), json!({"u_value": 0.2}), 6),
            (json!({}), false)
        );
        assert_eq!(flat(json!({}), thick.clone(), 6), (json!({}), true));
        assert_eq!(flat(thick.clone(), json!({}), 6), (thick.clone(), true));
        assert_eq!(flat(json!({}), thick, 7), (json!({}), false));
        assert_eq!(
            flat(json!({}), json!({"insulation_thickness": 0}), 6),
            (json!({}), false)
        );
        // A bay roof with no thickness has no insulation at any location.
        let bay = |row: Value, version| said("mini_flat_roof", &roof, row, json!({}), version);
        let unknown = json!({"insulation_location": "unknown"});
        assert_eq!(bay(json!({}), 6), (json!({}), false));
        assert_eq!(bay(unknown.clone(), 6), (json!({}), false));
        assert_eq!(bay(unknown, 7), (json!({}), false));
        let thick = json!({"insulation_thickness": 100});
        assert_eq!(bay(thick.clone(), 6), (thick, true));
    }

    /// The converter's own construction of element E, on a file of `version`.
    fn construction_of(kind: &str, row: &Value, element: &Value, version: u64) -> Value {
        construction_in(kind, model_of(kind, row, element, version))
    }

    fn construction_in(kind: &str, rows: Rows) -> Value {
        let model = json!({"General": {"build_type": build_type(kind)},
            "Zone": {"Z": {"BuildingElement": {"E": {"u_value": 0.2}}}}});
        let mut ctx = Ctx::new(&model, &rows);
        let els = elements(&rows);
        let e = els.iter().find(|e| e.name == "E").unwrap();
        let key = if e.ty == "BuildingElementGround" {
            let floor = floor(&mut ctx, e, 48.0).unwrap();
            floor["construction"].as_str().unwrap().to_string()
        } else {
            ctx.construction(kind, &[e], &[])
        };
        ctx.constructions.by_name[&key].clone()
    }

    /// A roof as built is HEMIE's own answer for its type and band, in its U-value and its air leakage: under the row a new
    /// home starts with, with a location the assessor states as not known, and in a home of another band. HEMIE's answers
    /// are in `data/engine-facts/roof_locations.json`. An element of another band is also what it is in a home of its
    /// own band, for every construction type.
    #[test]
    fn a_roof_not_known_is_as_hemie_builds_it_and_an_element_of_another_band_is_as_in_its_own() {
        let hemie: Value = serde_json::from_str(include_str!(
            "../../../data/engine-facts/roof_locations.json"
        ))
        .unwrap();
        // HEMIE's U-value and whether its air leakage estimate reads insulation.
        let answer = |kind: &str, band: usize, c: &Value| {
            let row = (hemie["roofs"].as_array().unwrap().iter())
                .find(|r| {
                    r["construction_type"] == kind
                        && r["insulation_location"] == c["insulation_location"]
                        && r["insulation_thickness"].as_f64() == c["insulation_thickness"].as_f64()
                })
                .unwrap_or_else(|| panic!("HEMIE was not asked for {kind} {c}"));
            let u = c["u_value"].as_f64().or(row["u_value"][band].as_f64());
            (u, row["insulated"][band].as_bool())
        };
        // HEMIE takes a flat roof or loft with no location as uninsulated, so as built is not known; a bay roof as built is
        // uninsulated. Where the band has no insulation, HEMIE stops on a flat roof, and Vulcan states the U-value (E96, E149).
        let as_built = |kind: &str, band: usize| {
            let blank = !matches!(kind, "flat_roof" | "unheated_pitched_roof");
            let c =
                json!({"insulation_location": if blank { Value::Null } else { json!("unknown") }});
            match answer(kind, band, &c) {
                (None, _) => (Some(NO_INSULATION_ROOF_U), Some(false)),
                (_, Some(false)) if kind == "heated_pitched_roof" => {
                    (Some(NO_INSULATION_ROOF_U), Some(false))
                }
                built => built,
            }
        };
        let not_known = json!({"insulation_location": "unknown"});
        let nothing = json!({});
        for ((i, band), (kind, drawn)) in ('A'..='M')
            .map(String::from)
            .enumerate()
            .flat_map(|b| kinds().into_iter().map(move |k| (b.clone(), k)))
        {
            if HEMIE.row_by_band.no_band.iter().any(|k| k == kind) {
                continue;
            }
            let roof = kind.ends_with("_roof");
            let located = HEMIE.row_by_band.located.iter().any(|k| k == kind);
            let start = if located { &not_known } else { &nothing };
            let built = |row: &Value, own: &Value, model: &str| {
                let mut element = drawn.clone();
                element["Name"] = json!("E");
                element["Zone"] = json!("Z");
                let mut extra = own.as_object().unwrap().clone();
                extra.extend(drawn["extra_json"].as_object().cloned().unwrap_or_default());
                extra.insert("age_band".into(), json!(band));
                element["extra_json"] = json!(extra);
                let mut rows = model_of(kind, row, &element, 7);
                let settings = rows.get_mut("Metadata").unwrap().iter_mut();
                for row in settings.filter(|row| row["Field"] == "HEMIE_age_band") {
                    row.insert("Value".into(), json!(model));
                }
                construction_in(kind, rows)
            };
            let another = if band == "D" { "K" } else { "D" };
            for own in [
                nothing.clone(),
                json!({"u_value": 0.2}),
                json!({"insulation_thickness": 100}),
            ] {
                let thick = own.get("insulation_thickness").is_some();
                if thick && !located {
                    continue;
                }
                let c = built(start, &own, &band);
                let at = format!("{kind} {own} of band {band}: {c}");
                assert_eq!(built(start, &own, another), c, "{at}");
                if thick {
                    let mut stated = not_known.clone();
                    stated["insulation_thickness"] = json!(100);
                    assert_eq!(answer(kind, i, &c), answer(kind, i, &stated), "{at}");
                }
            }
            if !roof {
                continue;
            }
            let mut homes = vec![
                (start, &nothing, band.as_str()),
                (&nothing, &nothing, another),
            ];
            if located {
                homes.extend([
                    (start, &not_known, band.as_str()),
                    (&nothing, &not_known, band.as_str()),
                    (&nothing, &not_known, another),
                ]);
            }
            for (row, own, model) in homes {
                let c = built(row, own, model);
                assert_eq!(
                    answer(kind, i, &c),
                    as_built(kind, i),
                    "{kind} of band {band}, row {row}, own {own}, in a home of band {model}: {c}"
                );
            }
        }
    }

    /// A bay roof with no thickness goes in with no location, wherever the assessor says its insulation is; one with a
    /// thickness or a U-value keeps it.
    #[test]
    fn a_bay_roof_with_no_thickness_goes_in_with_no_location() {
        for (kind, drawn) in (kinds().into_iter()).filter(|(kind, _)| kind.starts_with("mini_")) {
            let (cold, warm) = roof_locations(kind == "mini_flat_roof");
            for (at, band) in (cold.into_iter().chain([warm]))
                .flat_map(|at| [json!({}), json!({"age_band": "K"})].map(|band| (at, band)))
            {
                for (more, kept) in [
                    (json!({}), false),
                    (json!({"insulation_thickness": 100}), true),
                    (json!({"u_value": 0.2}), true),
                ] {
                    let mut element = drawn.clone();
                    element["Name"] = json!("E");
                    element["Zone"] = json!("Z");
                    let mut extra = band.as_object().unwrap().clone();
                    extra.extend(more.as_object().unwrap().clone());
                    extra.insert("insulation_location".into(), json!(at));
                    element["extra_json"] = json!(extra);
                    let mut expected = more.clone();
                    if kept {
                        expected["insulation_location"] = json!(at);
                    }
                    let c = construction_of(kind, &json!({}), &element, 7);
                    let said = format!("{kind} {at} {band} {more}: {c}");
                    let c = c.as_object().unwrap();
                    for key in ["insulation_location", "insulation_thickness", "u_value"] {
                        assert_eq!(c.get(key), expected.get(key), "{key}, {said}");
                    }
                }
            }
        }
    }

    /// Every field of every construction type, stated by the row of an older file, on an element of another band that
    /// states nothing and on one with each statement of its own that can compete with it. The open says that nothing
    /// changed only where the converter gives the opened element the construction it had, and the cases where it does not
    /// are the ones listed here, worked out from HEMIE's rules by hand.
    #[test]
    fn an_open_says_what_changes_for_every_field_and_every_statement_of_an_elements_own() {
        let layers = json!([{"material": "Brick", "thickness_mm": 215}]);
        let build_up = json!({"thermalResistanceConstruction_m2K_W": 2.5, "arealHeatCapacity_J_m2K": 60000,
            "assemblySnapshot": {"layers": [{"kind": "solid", "materialId": "brick", "thickness_m": 0.3}]}});
        let owns = [
            ("nothing", json!({})),
            ("u_value", json!({"u_value": 0.2})),
            ("resistance", json!({"thermal_resistance_construction": 3})),
            (
                "floor resistance",
                json!({"thermal_resistance_floor_construction": 2}),
            ),
            (
                "thin deck",
                json!({"thermal_resistance_floor_construction": 0.05}),
            ),
            ("build-up", json!({"vulcan_assembly_v1": build_up})),
            ("layers", json!({"wall_layers": layers})),
            ("no layers", json!({"wall_layers": []})),
            ("retrofit", json!({"retrofit_insulation": true})),
            ("thickness", json!({"insulation_thickness": 50})),
            ("0 mm", json!({"insulation_thickness": 0})),
            ("location", json!({"insulation_location": "unknown"})),
            (
                "edge",
                json!({"edge_insulation": [{"type": "vertical", "depth": 0.5}]}),
            ),
        ];
        let schema = orchestrator_schema();
        let mut wrong = Vec::new();
        for (kind, drawn) in kinds() {
            if HEMIE.row_by_band.no_band.iter().any(|k| k == kind) {
                continue;
            }
            let mut facts = construction_fields(&schema, kind);
            facts.remove("construction_type");
            let rows = (facts.iter())
                .map(|fact| {
                    let value = if fact == "layers" {
                        json!([{"material": "PIR", "thickness_mm": 90}])
                    } else {
                        value_of(fact)
                    };
                    (fact.clone(), json!({ fact.as_str(): value }))
                })
                .chain([("no fact".to_string(), json!({}))]);
            for ((fact, row), (own_name, own)) in
                rows.flat_map(|row| owns.iter().map(move |own| (row.clone(), own)))
            {
                let mut element = drawn.clone();
                element["Name"] = json!("E");
                element["Zone"] = json!("Z");
                let mut extra = own.as_object().unwrap().clone();
                extra.insert("age_band".into(), json!("K"));
                extra.extend(drawn["extra_json"].as_object().cloned().unwrap_or_default());
                element["extra_json"] = json!(extra);
                let rows = model_of(kind, &row, &element, 6);
                let mut said: Value =
                    serde_json::from_str(&fabric_rows_json(&json!(rows).to_string()).unwrap())
                        .unwrap();
                let said = said["/Zone/Z/BuildingElement/E"].take();
                let at = format!("{kind}, row {fact}, own {own_name}: {said}");
                assert_eq!(said["construction_type"], kind, "{at}");
                if said.get("unlocated").is_some() {
                    continue;
                }
                let open = &said["on_open"];
                let old = construction_of(kind, &row, &element, 6);
                extra.extend(open["own"].as_object().cloned().unwrap_or_default());
                element["extra_json"] = json!(extra);
                let new = construction_of(kind, &row, &element, 7);
                let changed = open.get("had").is_some();
                // By hand. Layers of its own were not used under the row's U-value, nor the row's layers under its own U-value
                // now. A deck's resistance below HEMIE's gives no U-value, so the row's was used.
                let of_wall = matches!(kind, "external_wall" | "sheltered_wall");
                let own_value = matches!(*own_name, "u_value" | "resistance");
                let expected = (of_wall
                    && fact == "u_value"
                    && matches!(*own_name, "build-up" | "layers"))
                    || (of_wall && fact == "layers" && own_value)
                    || (kind == "suspended_floor" && fact == "u_value" && *own_name == "thin deck");
                if changed != expected {
                    wrong.push(at.clone());
                }
                if changed {
                    assert_ne!(open["had"], open["has"], "{at}");
                }
                let hem = |c: &Value| {
                    let mut c = c.as_object().unwrap().clone();
                    c.retain(|key, v| {
                        !(*v == json!(false)
                            || *v == json!("as built")
                            || (key == "retrofit_insulation" && old.get("layers").is_some()))
                    });
                    c
                };
                assert_eq!(hem(&old) == hem(&new), !changed, "{at}\n{old}\n{new}");
            }
        }
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    /// The values an address start puts on the row for the main dwelling's walls (limestone, 0.45 lodged), on each wall of
    /// the home: a wall that states no type of its own takes them, wherever and whenever it is drawn; one that states a
    /// type, the row's or another, is as built for its type and band until it states a value.
    #[test]
    fn a_wall_that_states_its_own_type_takes_no_u_value_or_heat_capacity() {
        let row = json!({"wall_construction_type": "limestone", "u_value": 0.45, "areal_heat_capacity": 487500,
            "layers": [{"material": "Stone", "thickness_mm": 500}], "mass_distribution_class": "E", "retrofit_insulation": true});
        let layers = json!([{"material": "Brick", "thickness_mm": 215}]);
        let part =
            |role: &str| json!({"hemie_bundle": {"kind": "roof", "role": role, "bundle_id": "r"}});
        let cavity = json!({"wall_construction_type": "cavity"});
        let with = |more: Value| {
            let mut own = cavity.clone();
            own.as_object_mut()
                .unwrap()
                .extend(more.as_object().unwrap().clone());
            own
        };
        // What the wall states; the type, U-value and heat capacity HEM:EPC gets.
        let (u, k) = (json!(0.45), json!(487500));
        let none = Value::Null;
        let cases = [
            (
                "a main wall, or one drawn later",
                json!({}),
                "limestone",
                &u,
                &k,
            ),
            (
                "a main gable over a flat roof",
                part("gable:Flat"),
                "limestone",
                &u,
                &k,
            ),
            ("a main knee wall", part("knee:Front"), "limestone", &u, &k),
            (
                "its own layers under the row's U-value",
                json!({"wall_layers": layers}),
                "limestone",
                &u,
                &k,
            ),
            (
                "an extension of the main's band",
                cavity.clone(),
                "cavity",
                &none,
                &none,
            ),
            (
                "of the main's type and band",
                json!({"wall_construction_type": "limestone", "age_band": "D"}),
                "limestone",
                &none,
                &none,
            ),
            (
                "of its type, another band",
                json!({"wall_construction_type": "limestone", "age_band": "K"}),
                "limestone",
                &none,
                &none,
            ),
            (
                "another band and no type",
                json!({"age_band": "K"}),
                "limestone",
                &none,
                &k,
            ),
            (
                "its own U-value",
                with(json!({"u_value": 0.6})),
                "cavity",
                &json!(0.6),
                &none,
            ),
            (
                "its own layers",
                with(json!({"wall_layers": layers})),
                "cavity",
                &none,
                &none,
            ),
            (
                "system-built too",
                with(json!({"u_value": 2.0, "areal_heat_capacity": 390000.0})),
                "cavity",
                &json!(2.0),
                &json!(390000.0),
            ),
        ];
        for ((name, own, wall_type, u, k), (kind, drawn)) in cases.iter().flat_map(|c| {
            (kinds().into_iter())
                .filter(|(kind, _)| matches!(*kind, "external_wall" | "sheltered_wall"))
                .map(move |k| (c, k))
        }) {
            let mut element = drawn.clone();
            element["Name"] = json!("E");
            element["Zone"] = json!("Z");
            element["extra_json"] = own.clone();
            let c = construction_of(kind, &row, &element, 7);
            let at = format!("{kind}, {name}: {c}");
            let of = |key: &str| c.get(key).cloned().unwrap_or(Value::Null);
            assert_eq!(c["wall_construction_type"], *wall_type, "{at}");
            assert_eq!(of("u_value"), **u, "{at}");
            assert_eq!(of("areal_heat_capacity"), **k, "{at}");
            let typed = own.get("wall_construction_type").is_some();
            let own_layers = own.get("wall_layers").is_some();
            assert_eq!(
                c.get("layers") == Some(&row["layers"]),
                !typed && own.get("age_band").is_none(),
                "{at}"
            );
            assert_eq!(typed && own_layers, of("layers") == layers && typed, "{at}");
            assert_eq!(of("mass_distribution_class").is_null(), typed, "{at}");
            // A file older than the rule: the wall took the whole row, and still does.
            let old = construction_of(kind, &row, &element, 6);
            let stated = |key: &str| own.get(key).unwrap_or(&row[key]).clone();
            assert_eq!(old["u_value"], stated("u_value"), "{at}");
            assert_eq!(
                old["areal_heat_capacity"],
                stated("areal_heat_capacity"),
                "{at}"
            );
        }
        // A park home's walls state no type, and take their own row.
        let park = |own: Value| {
            let drawn = json!({"Name": "E", "Zone": "Z", "Type": "BuildingElementOpaque", "coords": "0,0,0|8,0,0", "pitch": 90, "extra_json": own});
            construction_of("park_home_wall", &json!({"u_value": 0.45}), &drawn, 7)["u_value"]
                .clone()
        };
        assert_eq!(park(json!({})), 0.45);
        assert_eq!(park(json!({"age_band": "K"})), Value::Null);
    }

    /// A door with no band is of its wall's, as HEMIE takes it.
    #[test]
    fn a_door_in_a_wall_of_another_band_does_not_take_the_rows_u_value() {
        for (wall, takes) in [("K", false), ("D", true)] {
            let door = json!({"Name": "E", "Zone": "Z", "Type": "BuildingElementOpaque", "coords": "1,0,0|2,0,0",
                "is_external_door": true, "parent_element": "Outside"});
            let mut rows = model_of("external_door", &json!({"u_value": 1.4}), &door, 7);
            let walls = rows.get_mut("Exposed Elements").unwrap();
            walls[1].insert("extra_json".into(), json!({ "age_band": wall }));
            let said: Value =
                serde_json::from_str(&fabric_rows_json(&json!(rows).to_string()).unwrap()).unwrap();
            let said = &said["/Zone/Z/BuildingElement/E"];
            assert_eq!(said["takes"].get("u_value").is_some(), takes, "{said}");
            assert_eq!(said.get("other_band"), (!takes).then_some(&json!("K")));
        }
    }

    /// Heated slopes over a storey go in as a loft roof: they take nothing of the loft's row, which goes in whole for
    /// every band and version, and the editor hears that they are heated slopes.
    #[test]
    fn a_vaulted_ceiling_takes_nothing_from_its_row_and_keeps_its_result() {
        let mut roofs = Vec::new();
        for version in [6, 7] {
            let slopes = heated_roof()
                .into_iter()
                .map(|p| p + r#""{""age_band"":""F"",""u_value"":0.5}""#)
                .collect();
            let text = house(slopes).replace(
                "IsExistingBuilding,TRUE",
                &format!("IsExistingBuilding,TRUE\nVulcanCsvVersion,{version}\nHEMIE_construction_unheated_pitched_roof,\"{{\"\"insulation_location\"\":\"\"at_joists\"\",\"\"insulation_thickness\"\":270}}\""),
            );
            let (model, errors, _) = run(&text);
            assert!(errors.is_empty(), "{errors:#?}");
            roofs.push(model["Zone"].clone());
            let rows = crate::parser::CSVParser::new().parse_csv(&text).unwrap();
            let said: Value =
                serde_json::from_str(&fabric_rows_json(&json!(rows).to_string()).unwrap()).unwrap();
            let heated = json!({"construction_type": "heated_pitched_roof", "takes": {}});
            assert_eq!(said["/Zone/Z/BuildingElement/Roof S"], heated);
            // Slopes with 0 mm At rafters go in as a loft roof with no location: an older file's are named.
            let bare = r#"""u_value"":0.5,""insulation_location"":""at_rafters"",""insulation_thickness"":0}"#;
            let rows = crate::parser::CSVParser::new()
                .parse_csv(&text.replace(r#"""u_value"":0.5}"#, bare))
                .unwrap();
            let said: Value =
                serde_json::from_str(&fabric_rows_json(&json!(rows).to_string()).unwrap()).unwrap();
            assert_eq!(
                said["/Zone/Z/BuildingElement/Roof S"].get("not_insulated"),
                (version == 6).then_some(&json!(true))
            );
        }
        assert_eq!(roofs[0], roofs[1]);
        assert_eq!(
            roofs[0]["building_parts"]["Main"]["roof"]["roof_type"],
            "Cold Pitched (Unheated)"
        );
    }
}

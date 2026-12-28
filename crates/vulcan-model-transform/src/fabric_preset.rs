// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Fabric presets: the `FabricPreset` Metadata row, the dwelling's presets. A preset is a named set
//! of values for one construction type (a wall, a window). Each type has a first preset (`values`,
//! named as the row) and may have more (`presets`, version 2). An element follows its type's first
//! preset, or the one it names (`preset_id` in its `extra_json`). For each value the preset holds
//! and the element does not state itself, the converter gives the element the preset's value as if
//! the element stated it (`follow`), so the merged model holds ordinary element values. A preset is
//! for FHS or for HEM:EPC new build (`family`); a preset for the other family is not used. An
//! existing building takes its fabric from the age band and constructions, so a preset there is
//! not used either; it stays in the file for a switch back to new build, and the Fabric tab lists
//! it as not used. This module owns the rules: the editor reads the built-in presets, the values a
//! preset holds, a preset's check and the values each element takes from here, through the
//! browser WASM builds (`fabric_presets`, `fabric_preset_check`, `fabric_preset_element`,
//! `fabric_preset_family`): the hosted app's and the Community editor's export the same functions.

use crate::builder::{map_csv_type_to_schema_type, BuildError, JSONBuilder};
use crate::ModelProfile;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

pub(crate) const FABRIC_PRESET_ROW: &str = "FabricPreset";

/// The `extra_json` key that names the preset an element follows, by its id. An element that names
/// none follows its type's first preset. Not HEM input: the converter reads it, and never merges it.
/// The editor writes it too (`model_file_words.json`).
pub(crate) fn preset_id_key() -> &'static str {
    &crate::shared_tables::MODEL_FILE.keys.preset_id
}

/// The newest preset version this converter reads. Version 2 adds `presets`, more than one preset
/// per construction type; version 3 makes internal walls a type of their own (`internal_wall`),
/// apart from walls to unheated space (`adjacent_wall`). A preset without `version` is version 1.
const VERSION: u64 = 3;

/// The built-in presets the Fabric tab offers, as the JSON a model's `FabricPreset` row stores.
/// Text, so a model that picks one saves its keys in this order.
///
/// AD L 2026 limiting values: the limiting U-values of Approved Document L 2026 Volume 1, Table 3.1
/// (walls 0.26, party walls 0.20, roofs 0.16, windows and doors 1.6). A party wall's limit is for
/// the whole wall, both leaves (`u_value_whole_wall`). The floor limit is U 0.18, but the floor
/// calculation derives a floor's U-value, so the preset gives the floor's construction resistance,
/// R 4.5, in its place. The table's rooflight limit, 2.2, is a second window preset, "Rooflight",
/// which a rooflight chooses in the editor; a rooflight that chooses none takes the window value.
/// Not in the table, and as the Part L 2021 defaults file (`defaults_partyL2021.json`) states
/// them: walls to unheated space and internal walls at the wall limit, 0.26, and the window
/// g-value 0.63, which the rooflight takes too. It was named "Part L 2021" until 27 Nov 2026
/// (`RENAMED_FABRIC_PRESETS`).
///
/// HEM case study: the fabric of the shipped HEM case study defaults file
/// (`defaults_targetHEMCaseStudy.json`), its `wall 4` and `wall 5` (an internal wall and a wall to
/// unheated space, one value for both), `roof 0`, `ground` and `window 0` values where they differ from the standard template.
/// The ground's U-value is left out: the floor calculation derives it. Its other differences
/// (ventilation keys, the ground's floor type, wall 5's unconditioned-space resistance) are not
/// fabric and are left out too.
///
/// The HEM:EPC new-build one: the FHS notional dwelling's fabric, offered as a choice the user
/// makes, never as a default: an EPC rates what was built, and HEM:EPC's defaults file states no
/// U-values. U-values from `hem_fhs_upstream/src/future_homes_standard/future_homes_standard_notional.rs`
/// (walls and walls to unheated space, roofs, doors, windows; the ground floor's resistance). The
/// notional sets a value by heat-flow direction; a preset's rows do not follow pitch. So an
/// exposed floor (an opaque element at pitch 180) counts as a wall, a floor or ceiling next to
/// unheated space as a wall to unheated space (0.18, not 0.13 or 0.11), internal walls take the
/// same 0.18 as before version 3, and a rooflight as a window (1.2,
/// not 1.7). Its name and the Fabric table's hover line say so. The ground's U-value is left out
/// as above. The notional sets no g-value; the window's comes from the standard template
/// (`defaults_template.json`).
pub const BUILT_IN_FABRIC_PRESETS: &str = r#"[
  {"version":3,"name":"AD L 2026 limiting values","family":"fhs","values":{"wall":{"u_value":0.26},"party_wall":{"u_value_whole_wall":0.2},"adjacent_wall":{"u_value":0.26},"internal_wall":{"u_value":0.26},"roof":{"u_value":0.16},"door":{"u_value":1.6},"ground_floor":{"thermal_resistance_floor_construction":4.5},"window":{"u_value":1.6,"g_value":0.63}},"presets":[{"id":"ad-l-2026-rooflight","row":"window","name":"Rooflight","values":{"u_value":2.2,"g_value":0.63}}]},
  {"version":3,"name":"HEM case study","family":"fhs","values":{"adjacent_wall":{"u_value":0.18},"internal_wall":{"u_value":0.18},"roof":{"u_value":0.1},"ground_floor":{"thermal_resistance_floor_construction":5.5},"window":{"g_value":0.45}}},
  {"version":3,"name":"FHS notional (walls, roofs, doors, windows)","family":"epc","values":{"wall":{"u_value":0.18},"adjacent_wall":{"u_value":0.18},"internal_wall":{"u_value":0.18},"roof":{"u_value":0.11},"door":{"u_value":1},"ground_floor":{"thermal_resistance_floor_construction":6.12},"window":{"u_value":1.2,"g_value":0.75}}}
]"#;

/// Built-in presets that a release renamed, each as models saved it then (`from`) and the
/// built-in it is now (`to`, by name). A model that states one with exactly those values takes the
/// built-in in full; the editor renames it on open and says so. A preset with the old name and
/// other values is the user's, and keeps them.
pub const RENAMED_FABRIC_PRESETS: &str = r#"[
  {"from":{"name":"Part L 2021","family":"fhs","values":{"wall":{"u_value":0.26},"adjacent_wall":{"u_value":0.26},"roof":{"u_value":0.16},"door":{"u_value":1.6},"ground_floor":{"thermal_resistance_floor_construction":4.5},"window":{"u_value":1.6,"g_value":0.63}}},"to":"AD L 2026 limiting values"}
]"#;

/// The built-in a renamed built-in is now (`RENAMED_FABRIC_PRESETS`); None for any other preset.
fn renamed_built_in(json: &Value) -> Option<Value> {
    let renamed: Vec<Value> =
        serde_json::from_str(RENAMED_FABRIC_PRESETS).expect("the renamed built-ins are JSON");
    let to = renamed.iter().find_map(|entry| {
        let from = &entry["from"];
        // A preset with build-ups or more presets is the user's own: the built-in had none.
        (json.get("buildUps").is_none()
            && json.get("presets").is_none()
            && ["name", "family", "values"]
                .iter()
                .all(|key| json.get(*key) == from.get(*key)))
        .then(|| entry["to"].clone())
    })?;
    let built_in: Vec<Value> =
        serde_json::from_str(BUILT_IN_FABRIC_PRESETS).expect("the built-ins are JSON");
    built_in.into_iter().find(|preset| preset["name"] == to)
}

/// Where an element stores a value: a CSV column, or its `extra_json`. A preset value goes where
/// the element's own would, so every reader takes it as the element's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum At {
    Column,
    Extra,
}

/// What a preset value must be.
#[derive(Debug, Clone, Copy)]
enum Kind {
    /// A number in a range: min, max, whether min is excluded, and the unit. With unit "%" the
    /// value and its range are shares, and the editor shows them in %: so does a message.
    Number(f64, f64, bool, &'static str),
    Text,
    /// A colour the converter reads (`epc_mappings::solar_absorption_coeff`): Light, Intermediate or Dark.
    Colour,
    /// A class name or a number (a heat capacity: "Medium", or J/m²·K).
    TextOrNumber,
    List,
    /// One of the listed names.
    Choice(&'static [&'static str]),
    /// An angle Approved Document O's tables list: 10° to 90° in steps of 10°.
    Angle,
    /// A window's parts that open: a list of parts, each with the values `PART_FIELDS` allows.
    Parts,
}

/// A value a preset holds that elements follow: the element's key, its name in a message (the
/// editor's label), where the element stores it and what it must be. The editor's list of preset
/// fields (`geometry-editor` `lib/elementPresetFields.ts`, `PRESET_FIELDS`) holds the same followed
/// fields: `fabricPresetParity.test.ts` checks it.
#[derive(Debug)]
struct Field {
    key: &'static str,
    label: &'static str,
    at: At,
    kind: Kind,
}

const W: &str = " W/m²·K";
const RSI: &str = " m²·K/W";
const U: Field = Field {
    key: "u_value",
    label: "U-value",
    at: At::Extra,
    kind: Kind::Number(0.0, 10.0, true, W),
};
const R: Field = Field {
    key: "thermal_resistance_construction",
    label: "thermal resistance",
    at: At::Extra,
    kind: Kind::Number(0.0, 20.0, true, RSI),
};
const COLOUR: Field = Field {
    key: "colour",
    label: "colour",
    at: At::Extra,
    kind: Kind::Colour,
};
const SOLAR: Field = Field {
    key: "solar_absorption_coeff",
    label: "solar absorption",
    at: At::Extra,
    kind: Kind::Number(0.0, 1.0, false, ""),
};
const HEAT: Field = Field {
    key: "areal_heat_capacity",
    label: "heat capacity per area",
    at: At::Extra,
    kind: Kind::TextOrNumber,
};
const MASS: Field = Field {
    key: "mass_distribution_class",
    label: "mass distribution",
    at: At::Extra,
    kind: Kind::Text,
};
const G: Field = Field {
    key: "g_value",
    label: "g-value",
    at: At::Extra,
    kind: Kind::Number(0.0, 1.0, false, ""),
};
const FREE: Field = Field {
    key: "free_area_height",
    label: "free area height",
    at: At::Column,
    kind: Kind::Number(0.0, 20.0, true, " m"),
};
const FRAME: Field = Field {
    key: "frame_area_fraction",
    label: "frame area fraction",
    at: At::Column,
    kind: Kind::Number(0.0, 1.0, false, ""),
};
const TREATMENT: Field = Field {
    key: "treatment",
    label: "blinds or curtains",
    at: At::Extra,
    kind: Kind::List,
};
const SECTIONS: Field = Field {
    key: "window_sections",
    label: "part that opens",
    at: At::Extra,
    kind: Kind::List,
};
// A whole-wall U-value may be 0 (the schema's minimum): a solid or filled, sealed party wall.
const WHOLE: Field = Field {
    key: "u_value_whole_wall",
    label: "whole-wall U-value",
    at: At::Extra,
    kind: Kind::Number(0.0, 10.0, false, W),
};
/// A party wall's resistance from the room to the cavity (to the middle of a solid or filled and
/// sealed wall), as the element states it (`construction_basis` half); HEM adds the cavity's.
const PARTY_R: Field = Field {
    key: "thermal_resistance_construction",
    label: "construction resistance",
    at: At::Extra,
    kind: Kind::Number(0.0, 20.0, true, RSI),
};
/// The party wall cavity types every target takes. Not a defined resistance: HEM:FHS a9 does not
/// take it, and it needs the cavity's own resistance, which a preset does not hold.
const CAVITY: Field = Field {
    key: "party_wall_cavity_type",
    label: "cavity type",
    at: At::Extra,
    kind: Kind::Choice(&[
        "solid",
        "unfilled_unsealed",
        "unfilled_sealed",
        "filled_sealed",
        "filled_unsealed",
    ]),
};
/// The lining of a cavity that takes one (`epc_mappings::LINED_PARTY_WALL_CAVITIES`): every new
/// build target takes both.
const LINING: Field = Field {
    key: "party_wall_lining_type",
    label: "lining type",
    at: At::Extra,
    kind: Kind::Choice(&["wet_plaster", "dry_lined"]),
};
const R_FLOOR: Field = Field {
    key: "thermal_resistance_floor_construction",
    label: "construction resistance",
    at: At::Extra,
    kind: Kind::Number(0.0, 20.0, true, RSI),
};

const OPENING_PART: Field = Field {
    key: crate::window_open_area::OPENING_PART_KEY,
    label: "part that opens",
    at: At::Extra,
    kind: Kind::Choice(&["whole", "top", "bottom"]),
};
fn opening_style() -> Field {
    Field {
        key: crate::window_open_area::opening_style_key(),
        label: "how it opens",
        at: At::Extra,
        kind: Kind::Choice(&[
            "side_hung",
            "top_hung",
            "bottom_hung",
            "centre_pivot",
            "sash",
            "sliding",
            "tilt_and_turn",
        ]),
    }
}
fn opening_angle() -> Field {
    Field {
        key: crate::window_open_area::opening_angle_key(),
        label: "opens to",
        at: At::Extra,
        kind: Kind::Angle,
    }
}
fn width_share() -> Field {
    Field {
        key: crate::window_open_area::width_fraction_key(),
        label: "part width",
        at: At::Extra,
        kind: Kind::Number(0.0, 1.0, true, "%"),
    }
}
const OPEN_AREA: Field = Field {
    key: "max_window_open_area",
    label: "open area",
    at: At::Column,
    kind: Kind::Number(0.0, 20.0, false, " m²"),
};
const PARTS: Field = Field {
    key: "window_part_list",
    label: "parts that open",
    at: At::Extra,
    kind: Kind::Parts,
};
/// The values one part that opens in a preset may state. No mid height: a preset holds no height
/// above the ground; the part's Part that opens places it on each window.
static PART_FIELDS: LazyLock<[Field; 6]> = LazyLock::new(|| {
    [
        FREE,
        OPEN_AREA,
        OPENING_PART,
        opening_style(),
        opening_angle(),
        width_share(),
    ]
});

const OPAQUE: &[Field] = &[U, R, COLOUR, SOLAR, HEAT, MASS];
static WINDOW: LazyLock<[Field; 12]> = LazyLock::new(|| {
    [
        U,
        R,
        G,
        FREE,
        FRAME,
        TREATMENT,
        SECTIONS,
        OPENING_PART,
        opening_style(),
        opening_angle(),
        width_share(),
        PARTS,
    ]
});

/// The construction types a preset has values for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum FabricRow {
    Wall,
    PartyWall,
    /// A wall, floor or ceiling next to unheated space.
    AdjacentWall,
    /// A wall between heated spaces (version 3; before, an adjacent wall).
    InternalWall,
    Roof,
    GroundFloor,
    Window,
    Door,
}

impl FabricRow {
    const ALL: [Self; 8] = [
        Self::Wall,
        Self::PartyWall,
        Self::AdjacentWall,
        Self::InternalWall,
        Self::Roof,
        Self::GroundFloor,
        Self::Window,
        Self::Door,
    ];

    fn key(self) -> &'static str {
        match self {
            Self::Wall => "wall",
            Self::PartyWall => "party_wall",
            Self::AdjacentWall => "adjacent_wall",
            Self::InternalWall => "internal_wall",
            Self::Roof => "roof",
            Self::GroundFloor => "ground_floor",
            Self::Window => "window",
            Self::Door => "door",
        }
    }

    fn from_key(key: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|row| row.key() == key)
    }

    /// The construction type in a message, in the assessor's words.
    fn label(self) -> &'static str {
        match self {
            Self::Wall => "external wall",
            Self::PartyWall => "party wall",
            Self::AdjacentWall => "wall to unheated space",
            Self::InternalWall => "internal wall",
            Self::Roof => "roof",
            Self::GroundFloor => "ground floor",
            Self::Window => "window",
            Self::Door => "door",
        }
    }

    /// The values a preset of this type may hold, which elements follow, in the editor's order.
    /// Not a ground floor's U-value: the floor calculation (`ground_u_value.rs`) derives it from the
    /// construction's resistance and the drawing. A party wall holds its whole-wall U-value (the
    /// target mapping drops it where the target takes none), its construction resistance, its
    /// cavity type and the lining that cavity takes. Each opaque type holds the heat capacity and the mass distribution the
    /// external walls hold.
    fn fields(self) -> &'static [Field] {
        match self {
            // The drawing decides whether a roof is an unheated pitched roof, not its preset.
            Self::Wall | Self::Roof | Self::Door => OPAQUE,
            Self::Window => &*WINDOW,
            Self::PartyWall => &[WHOLE, PARTY_R, CAVITY, LINING, HEAT, MASS],
            Self::AdjacentWall | Self::InternalWall => &[U, HEAT, MASS],
            Self::GroundFloor => &[R_FLOOR, HEAT, MASS],
        }
    }

    fn field(self, key: &str) -> Option<&'static Field> {
        self.fields().iter().find(|field| field.key == key)
    }

    /// The key values the Fabric table shows and edits for the type.
    fn preset_keys(self) -> &'static [&'static str] {
        match self {
            Self::Wall | Self::AdjacentWall | Self::InternalWall | Self::Roof | Self::Door => {
                &["u_value"]
            }
            Self::PartyWall => &["u_value_whole_wall"],
            Self::GroundFloor => &["thermal_resistance_floor_construction"],
            Self::Window => &["u_value", "g_value"],
        }
    }

    /// The element values that keep a preset value off: the value itself, the other way of
    /// stating it, and a build-up where the layers write it. The layers give no party wall a
    /// whole-wall U-value (`assembly_u_value.rs`), so only its own keeps the preset's off; they
    /// give its construction resistance and heat capacity. A colour and a solar absorption state
    /// one thing; a window's parts state their own free heights. A window's own parts, free area
    /// height or open area keep a preset's parts off.
    fn blocking_keys(self, key: &str) -> &'static [&'static str] {
        match (self, key) {
            (Self::PartyWall, "u_value_whole_wall") => &["u_value_whole_wall"],
            // A wall's own cavity decides whether it takes a lining: the preset's is for its own cavity.
            (Self::PartyWall, "party_wall_lining_type") => {
                &["party_wall_lining_type", "party_wall_cavity_type"]
            }
            (Self::GroundFloor, "thermal_resistance_floor_construction") => &[
                "thermal_resistance_floor_construction",
                "vulcan_assembly_v1",
            ],
            (Self::Window, "u_value" | "thermal_resistance_construction") => {
                &["u_value", "thermal_resistance_construction"]
            }
            (_, "u_value" | "thermal_resistance_construction") => &[
                "u_value",
                "thermal_resistance_construction",
                "vulcan_assembly_v1",
            ],
            (_, "areal_heat_capacity") => &["areal_heat_capacity", "vulcan_assembly_v1"],
            (_, "colour" | "solar_absorption_coeff") => &["colour", "solar_absorption_coeff"],
            (_, "free_area_height") => &["free_area_height", "window_part_list"],
            (Self::Window, "window_part_list") => &[
                "window_part_list",
                "free_area_height",
                "max_window_open_area",
            ],
            _ => self
                .field(key)
                .map_or(&[], |field| std::slice::from_ref(&field.key)),
        }
    }

    /// Every element value that keeps one of the row's key values off: the element's own fabric.
    fn own_keys(self) -> Vec<&'static str> {
        let mut keys = Vec::new();
        for key in self.preset_keys() {
            for own in self.blocking_keys(key) {
                if !keys.contains(own) {
                    keys.push(*own);
                }
            }
        }
        keys
    }

    /// Each value a preset of the type gives, with the element keys that keep it off
    /// (`blocking_keys`): the editor reads which own value a fault on a key is about.
    fn blocking(self) -> serde_json::Map<String, Value> {
        let mut out = serde_json::Map::new();
        for key in self.fields().iter().map(|field| field.key) {
            for blocked in std::iter::once(key).chain(self.blocking_keys(key).iter().copied()) {
                if !out.contains_key(blocked) {
                    out.insert(blocked.to_string(), json!(self.blocking_keys(blocked)));
                }
            }
        }
        out
    }

    /// The construction types in a message, more than one: "windows".
    fn plural(self) -> &'static str {
        match self {
            Self::Wall => "external walls",
            Self::PartyWall => "party walls",
            Self::AdjacentWall => "walls to unheated space",
            Self::InternalWall => "internal walls",
            Self::Roof => "roofs",
            Self::GroundFloor => "ground floors",
            Self::Window => "windows",
            Self::Door => "doors",
        }
    }

    /// The row an element's CSV row counts under, as the defaults file's elements are matched:
    /// an opaque element is a door by its `is_external_door` column, else a roof by its `pitch`
    /// column's band, else a wall.
    pub(crate) fn of_element(
        schema_element_type: &str,
        element_row: &BTreeMap<String, Value>,
    ) -> Option<Self> {
        match schema_element_type {
            "BuildingElementTransparent" => Some(Self::Window),
            "BuildingElementGround" => Some(Self::GroundFloor),
            "BuildingElementPartyWall" => Some(Self::PartyWall),
            "BuildingElementAdjacentConditionedSpace" => Some(Self::InternalWall),
            "BuildingElementAdjacentUnconditionedSpace_Simple" => Some(Self::AdjacentWall),
            "BuildingElementOpaque" if JSONBuilder::row_external_door_flag(element_row) => {
                Some(Self::Door)
            }
            "BuildingElementOpaque"
                if JSONBuilder::row_effective_pitch_degrees_for_opaque_template(element_row)
                    .is_some_and(JSONBuilder::pitch_degrees_matches_roof_variant) =>
            {
                Some(Self::Roof)
            }
            "BuildingElementOpaque" => Some(Self::Wall),
            _ => None,
        }
    }
}

/// Every value a preset holds, each with its name once: for a message and the Fabric table.
fn all_fields() -> impl Iterator<Item = &'static Field> {
    let mut seen = BTreeSet::new();
    FabricRow::ALL
        .into_iter()
        .flat_map(FabricRow::fields)
        .filter(move |field| seen.insert(field.key))
}

/// A value in a message: "the U-value", or the key as written when no preset holds it.
fn value_words(key: &str) -> String {
    all_fields().find(|field| field.key == key).map_or_else(
        || format!("\"{key}\""),
        |field| format!("the {}", field.label),
    )
}

/// One more preset of a construction type (`presets`, version 2): elements that name it by `id`
/// follow it.
#[derive(Debug, Clone, PartialEq)]
struct TypePreset {
    id: String,
    row: FabricRow,
    name: String,
    values: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct FabricPreset {
    pub name: String,
    /// Each type's first preset.
    values: BTreeMap<FabricRow, Map<String, Value>>,
    presets: Vec<TypePreset>,
}

/// Why an element's preset is not known: the model does not have the preset it names, or that
/// preset is for another construction type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum MissingPreset {
    NotHeld,
    OtherType { name: String, row: FabricRow },
}

impl MissingPreset {
    /// What is wrong, and what to do, for the element named `element` of type `row`.
    pub(crate) fn message(&self, element: &str, row: FabricRow) -> String {
        match self {
            Self::NotHeld => format!("{element} uses a preset that this model does not have. Give the element its type's first preset in the Fabric tab."),
            Self::OtherType { name, row: other } => format!(
                "{element} uses the preset {name}, which is for {}, not {wanted}. Choose a preset for {wanted}.",
                other.plural(),
                wanted = row.plural()
            ),
        }
    }
}

/// The preset id an element names (`preset_id`); None when it names none.
fn named_preset(element_row: &BTreeMap<String, Value>) -> Option<&str> {
    element_row
        .get("extra_json")
        .and_then(|extra| extra.get(preset_id_key()))
        .and_then(Value::as_str)
        .filter(|id| !id.trim().is_empty())
}

/// A number in a CSV cell: a number, or text that reads as one.
fn cell_number(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(n) => n.as_f64(),
        Value::String(text) => crate::builder::parse_finite(text),
        _ => None,
    }
    .filter(|n: &f64| n.is_finite())
}

/// Where an element's preset values came from, in a message, and the values.
type Taken = (String, Map<String, Value>);

impl FabricPreset {
    /// The preset an element of type `row` follows: the one it names, else the type's first
    /// (None). The name in a message.
    fn follows(
        &self,
        row: FabricRow,
        element_row: &BTreeMap<String, Value>,
    ) -> Result<Option<&TypePreset>, MissingPreset> {
        let Some(id) = named_preset(element_row) else {
            return Ok(None);
        };
        let preset = self
            .presets
            .iter()
            .find(|preset| preset.id == id)
            .ok_or(MissingPreset::NotHeld)?;
        if preset.row != row {
            return Err(MissingPreset::OtherType {
                name: preset.name.clone(),
                row: preset.row,
            });
        }
        Ok(Some(preset))
    }

    /// The values an element's CSV row takes from the preset it follows: each value the row does
    /// not state itself, in a column or in `extra_json`, with the preset's name in a message. A
    /// free area height above the window's height is the window's height. None when it takes none.
    pub(crate) fn values_for(
        &self,
        row: FabricRow,
        element_row: &BTreeMap<String, Value>,
    ) -> Result<Option<Taken>, MissingPreset> {
        let followed = self.follows(row, element_row)?;
        let (source, values) = match followed {
            Some(preset) => (format!("the preset \"{}\"", preset.name), &preset.values),
            None => match self.values.get(&row) {
                Some(values) => (format!("the fabric preset \"{}\"", self.name), values),
                None => return Ok(None),
            },
        };
        let mut takes: Map<String, Value> = values
            .iter()
            .filter(|(key, _)| {
                !row.blocking_keys(key)
                    .iter()
                    .any(|own| states_own(row, element_row, own))
            })
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        let height = cell_number(element_row.get("height"));
        if let (Some(free), Some(height)) = (takes.get_mut("free_area_height"), height) {
            if free.as_f64().is_some_and(|free| free > height) {
                *free = json!(height);
            }
        }
        Ok((!takes.is_empty()).then_some((source, takes)))
    }

    /// The id of the preset an element follows; None for its type's first.
    fn followed_id(&self, row: FabricRow, element_row: &BTreeMap<String, Value>) -> Option<String> {
        self.follows(row, element_row)
            .ok()
            .flatten()
            .map(|preset| preset.id.clone())
    }
}

/// The element's row states its own `key`: `stated`, except that a legacy list of airflow
/// divisions (`[{"mid_height_air_flow_path": h}]`, saved on single-opening windows) states no parts
/// of the window's own, so a preset's parts or free area height replace it, and a party wall's
/// U-value keeps the preset's construction resistance off unless it means the whole wall
/// (`target_mappings::map_party_wall`): a whole-wall one gives no resistance, and one with no
/// meaning stays the assessor's to resolve, as before presets held a resistance.
fn states_own(row: FabricRow, element_row: &BTreeMap<String, Value>, key: &str) -> bool {
    if row == FabricRow::PartyWall && key == "u_value" {
        let meaning = element_row
            .get("extra_json")
            .and_then(|extra| extra.get("u_value_interpretation"))
            .or_else(|| element_row.get("u_value_interpretation"))
            .and_then(Value::as_str);
        return meaning != Some("whole_wall") && stated(element_row, key);
    }
    if key == "window_part_list" {
        let list = element_row
            .get("extra_json")
            .and_then(|extra| extra.get(key))
            .or_else(|| element_row.get(key))
            .and_then(Value::as_array);
        if list.is_some_and(|parts| crate::target_mappings::is_legacy_airflow_list(parts)) {
            return false;
        }
    }
    stated(element_row, key)
}

/// The element's row states `key`, in a column or in `extra_json`.
fn stated(element_row: &BTreeMap<String, Value>, key: &str) -> bool {
    let extra = element_row.get("extra_json").and_then(Value::as_object);
    [element_row.get(key), extra.and_then(|e| e.get(key))]
        .into_iter()
        .flatten()
        .any(|v| !v.is_null() && v != "")
}

fn invalid(message: String) -> BuildError {
    BuildError::new("E068", &message)
}

/// How the converter names a model's preset that is not a preset at all.
const ROW_SUBJECT: &str = "Vulcan cannot read the model's fabric presets";

/// The model's presets for this conversion.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum ModelPreset {
    /// No `FabricPreset` row.
    Absent,
    /// A preset of the other family, or any preset when the zone takes its HEMIE form: elements
    /// keep the presets they name, unused, for a switch back.
    Unused,
    Used(FabricPreset),
}

/// The model's presets for this conversion. A preset of the other family, or any preset when the
/// zone takes its HEMIE form (`hemie_form`, from `takes_hemie_form`; the Fabric tab says it is not
/// used there), is not used. A malformed preset is an error.
pub(crate) fn read(
    csv_data: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    profile: ModelProfile,
    hemie_form: bool,
) -> Result<ModelPreset, BuildError> {
    let absent = if hemie_form {
        ModelPreset::Unused
    } else {
        ModelPreset::Absent
    };
    let Some(cell) = csv_data
        .get("Metadata")
        .into_iter()
        .flatten()
        .find_map(|row| {
            (row.get("Field").and_then(Value::as_str) == Some(FABRIC_PRESET_ROW))
                .then(|| row.get("Value").cloned())
                .flatten()
        })
    else {
        return Ok(absent);
    };
    let json = match cell {
        Value::String(text) if text.trim().is_empty() => return Ok(absent),
        Value::String(text) => serde_json::from_str::<Value>(&text)
            .map_err(|_| invalid(format!("{ROW_SUBJECT}: the text is not JSON.")))?,
        Value::Null => return Ok(absent),
        other => other,
    };
    let json = renamed_built_in(&json).unwrap_or(json);
    let (preset, family) =
        parse(&json, ROW_SUBJECT).map_err(|problem| invalid(problem.message()))?;
    if Some(family) != taken_family(profile, hemie_form) {
        return Ok(ModelPreset::Unused);
    }
    Ok(ModelPreset::Used(preset))
}

/// What each element took from the preset it follows, by zone and element name: where the values
/// came from, in a message, and the keys.
pub(crate) type Followed = BTreeMap<(String, String), (String, Vec<String>)>;

/// Gives each element row the values of the preset it follows that it does not state itself,
/// where the element's own would be (its section's column for the key, else the field's place), so every later reader takes them
/// as the element's: the one owner of a preset's values in a run. Returns what each element took,
/// and each element whose preset is not known (zone, name and the message: E073). An element on a
/// model with no presets that names one is not known either; on an unused preset it keeps the
/// preset it names for a switch back.
pub(crate) fn follow(
    csv_data: &mut BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    preset: &ModelPreset,
) -> (Followed, Vec<(String, String, String)>) {
    let mut followed = Followed::new();
    let mut missing = Vec::new();
    if *preset == ModelPreset::Unused {
        return (followed, missing);
    }
    // The element sections (`model_file_words.json`): a preset's values reach each.
    for section in crate::shared_tables::strs(&crate::shared_tables::MODEL_FILE.element_sections) {
        for row in csv_data.get_mut(section).into_iter().flatten() {
            let text = |key: &str| row.get(key).and_then(Value::as_str).map(str::to_string);
            let (Some(zone), Some(name), Some(csv_type)) =
                (text("Zone"), text("Name"), text("Type"))
            else {
                continue;
            };
            let schema_type = map_csv_type_to_schema_type(&csv_type);
            let Some(kind) = FabricRow::of_element(&schema_type, row) else {
                continue;
            };
            let taken = match preset {
                ModelPreset::Used(preset) => preset.values_for(kind, row),
                _ if named_preset(row).is_some() => Err(MissingPreset::NotHeld),
                _ => Ok(None),
            };
            match taken {
                Err(problem) => missing.push((zone, name.clone(), problem.message(&name, kind))),
                Ok(Some((source, mut values))) => {
                    let half = partition_half(&schema_type, row);
                    if half == Some(true) {
                        values.retain(|key, value| !half_number(key, value));
                    }
                    let whole = half == Some(false)
                        && HALF_KEYS.iter().any(|key| values.contains_key(*key));
                    let keys: Vec<String> = values.keys().cloned().collect();
                    for (key, value) in values {
                        // A section with a column for the key owns it: a blank cell there keeps
                        // an `extra_json` value out (the contract's merge precedence).
                        let at = kind.field(&key).map_or(At::Extra, |field| field.at);
                        if at == At::Column || row.contains_key(&key) {
                            row.insert(key, value);
                        } else {
                            extra_json(row).insert(key, value);
                        }
                    }
                    if whole {
                        extra_json(row).insert("construction_basis".into(), json!("full"));
                    }
                    followed.insert((zone, name), (source, keys));
                }
                Ok(None) => {}
            }
        }
    }
    (followed, missing)
}

/// The row's `extra_json` object, made when it has none.
fn extra_json(row: &mut BTreeMap<String, Value>) -> &mut Map<String, Value> {
    let extra = row
        .entry("extra_json".to_string())
        .or_insert_with(|| json!({}));
    if !extra.is_object() {
        *extra = json!({});
    }
    extra.as_object_mut().expect("an object")
}

/// The values a wall between two heated spaces states for half its construction, as
/// `target_mappings::map_partition` reads them: a number for one of these keys, in a column or in
/// `extra_json`. A preset's U-value or resistance, as the defaults file's, is the whole
/// construction's.
const HALF_KEYS: [&str; 3] = [
    "thermal_resistance_construction",
    "u_value",
    "areal_heat_capacity",
];

/// A preset value that cannot join a partition's own half-construction numbers: a number for one of
/// `HALF_KEYS`. A heat capacity class is the full depth's on every scale (`map_partition` never
/// doubles one), so it joins them.
fn half_number(key: &str, value: &Value) -> bool {
    HALF_KEYS.contains(&key) && value.is_number()
}

/// How a wall between two heated spaces takes its preset's values. None for any other element, or
/// one that states its construction basis. `Some(true)`: the row states half-construction numbers
/// of its own, so a preset U-value or resistance (the whole construction's) cannot join them; the
/// row keeps its own, and the conversion asks for the rest, as before. `Some(false)`: the row states
/// none, so it takes the preset's as the whole construction's (`construction_basis: "full"`).
fn partition_half(schema_type: &str, row: &BTreeMap<String, Value>) -> Option<bool> {
    (schema_type == "BuildingElementAdjacentConditionedSpace" && !stated(row, "construction_basis"))
        .then(|| {
            HALF_KEYS.iter().any(|key| {
                let column = row.get(*key).filter(|v| !v.is_null() && *v != "");
                column
                    .or_else(|| row.get("extra_json").and_then(|extra| extra.get(*key)))
                    .and_then(Value::as_f64)
                    .is_some()
            })
        })
}

/// What is wrong with a preset: the preset it names (`Fabric preset "Spec"`) and the reason,
/// apart, so a caller can show the reason alone without reading the message back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FabricPresetProblem {
    pub subject: String,
    /// Why, without a full stop.
    pub reason: String,
}

impl FabricPresetProblem {
    fn new(subject: impl Into<String>, reason: impl Into<String>) -> Self {
        Self {
            subject: subject.into(),
            reason: reason.into(),
        }
    }

    /// The whole sentence: `Fabric preset "Spec": it has no values.`
    pub fn message(&self) -> String {
        format!("{}: {}.", self.subject, self.reason)
    }
}

/// The keys a preset may state. `id` and `buildUps` are the editor's; the converter does not read them.
const PRESET_KEYS: [&str; 7] = [
    "version", "id", "name", "family", "values", "buildUps", "presets",
];
/// The keys one more preset of a type may state. `buildUp`, `copied` (the values an element takes
/// once, when it is placed with the preset or takes it: a window's size, sill and shading) and
/// `file` (the name of the preset's file) are the editor's.
const TYPE_PRESET_KEYS: [&str; 7] = ["id", "row", "name", "values", "buildUp", "copied", "file"];

/// A preset and its family from its JSON; the error says what is wrong. `subject` names JSON
/// with no name.
fn parse(json: &Value, subject: &str) -> Result<(FabricPreset, &'static str), FabricPresetProblem> {
    let name = json
        .get("name")
        .and_then(Value::as_str)
        .filter(|name| !name.trim().is_empty())
        .ok_or_else(|| FabricPresetProblem::new(subject, "it has no name"))?
        .to_string();
    let named = format!("Fabric preset \"{name}\"");
    let fail = |reason: String| FabricPresetProblem::new(named.clone(), reason);
    // A key this converter does not know is a newer preset's: refused, so it is never left unused.
    if let Some(key) = json.as_object().and_then(|object| {
        object
            .keys()
            .find(|key| !PRESET_KEYS.contains(&key.as_str()))
    }) {
        return Err(fail(format!("it does not take \"{key}\"")));
    }
    let version = match json.get("version") {
        None => 1,
        Some(version) => match version.as_u64() {
            Some(n @ 1..=VERSION) => n,
            Some(n) if n > VERSION => {
                return Err(fail(format!(
                "it is version {n}, and this Vulcan reads versions 1 to {VERSION}. Update Vulcan"
            )))
            }
            _ => return Err(fail("its version must be 1, 2 or 3".to_string())),
        },
    };
    let family = match json.get("family").and_then(Value::as_str) {
        Some("fhs") => "fhs",
        Some("epc") => "epc",
        _ => return Err(fail("family must be \"fhs\" or \"epc\"".to_string())),
    };
    let mut values = parse_values(json.get("values")).map_err(fail)?;
    // Before version 3 the adjacent wall values were the internal walls' too.
    if version < 3 && !values.contains_key(&FabricRow::InternalWall) {
        if let Some(adjacent) = values.get(&FabricRow::AdjacentWall).cloned() {
            values.insert(FabricRow::InternalWall, adjacent);
        }
    }
    let presets = match json.get("presets") {
        None => Vec::new(),
        Some(_) if version < 2 => {
            return Err(fail("its presets list needs version 2 or 3".to_string()))
        }
        Some(list) => parse_type_presets(list).map_err(fail)?,
    };
    Ok((
        FabricPreset {
            name,
            values,
            presets,
        },
        family,
    ))
}

fn parse_values(values: Option<&Value>) -> Result<BTreeMap<FabricRow, Map<String, Value>>, String> {
    let values = values
        .and_then(Value::as_object)
        .ok_or_else(|| "it has no values".to_string())?;
    let mut parsed = BTreeMap::new();
    for (row_key, row_values) in values {
        let row = FabricRow::from_key(row_key)
            .ok_or_else(|| format!("\"{row_key}\" is not a construction type"))?;
        let what = format!("the {}", row.label());
        parsed.insert(row, parse_row_values(row, row_values, &what)?);
    }
    Ok(parsed)
}

/// The values a preset of type `row` holds; `what` names it in a message ("the window").
fn parse_row_values(
    row: FabricRow,
    values: &Value,
    what: &str,
) -> Result<Map<String, Value>, String> {
    let values = values
        .as_object()
        .ok_or_else(|| format!("{what} values are not a list of values"))?;
    for (key, value) in values {
        let field = row
            .field(key)
            .ok_or_else(|| format!("{what} values do not take {}", value_words(key)))?;
        if key == "party_wall_cavity_type" && value == "defined_resistance" {
            return Err(format!(
                "{what} cavity type cannot be a defined resistance: a preset does not hold the cavity's own resistance"
            ));
        }
        check_value(field, value, what)?;
    }
    if values.contains_key("u_value") && values.contains_key("thermal_resistance_construction") {
        return Err(format!(
            "{what} values take a U-value or a thermal resistance, not both"
        ));
    }
    if values.contains_key("party_wall_lining_type")
        && !values
            .get("party_wall_cavity_type")
            .and_then(Value::as_str)
            .is_some_and(|cavity| crate::epc_mappings::LINED_PARTY_WALL_CAVITIES.contains(&cavity))
    {
        return Err(format!(
            "{what} lining type needs a cavity that takes a lining: unfilled, or filled and unsealed"
        ));
    }
    Ok(values.clone())
}

/// What is wrong with one value of a preset; `what` names its holder in a message ("the window").
fn check_value(field: &Field, value: &Value, what: &str) -> Result<(), String> {
    let label = field.label;
    let fits = match field.kind {
        Kind::Number(min, max, min_exclusive, unit) => {
            let number = value
                .as_f64()
                .filter(|n| n.is_finite())
                .ok_or_else(|| format!("{what} {label} is not a number"))?;
            if number > max
                || (if min_exclusive {
                    number <= min
                } else {
                    number < min
                })
            {
                let shown = |n: f64| {
                    if unit == "%" {
                        (n * 1e8).round() / 1e6
                    } else {
                        n
                    }
                };
                let (number, min, max) = (shown(number), shown(min), shown(max));
                return Err(format!(
                    "{what} {label} {number} is outside {min} to {max}{unit}"
                ));
            }
            true
        }
        Kind::Text => value.as_str().is_some_and(|text| !text.trim().is_empty()),
        Kind::Colour => value
            .as_str()
            .and_then(crate::epc_mappings::solar_absorption_coeff)
            .is_some(),
        Kind::TextOrNumber => {
            value.as_str().is_some_and(|text| !text.trim().is_empty())
                || value.as_f64().is_some_and(|n| n.is_finite() && n > 0.0)
        }
        Kind::List => value.is_array(),
        Kind::Choice(names) => value.as_str().is_some_and(|name| names.contains(&name)),
        Kind::Angle => value.as_f64().is_some_and(|angle| {
            crate::window_open_area::ANGLES
                .iter()
                .any(|a| f64::from(*a) == angle)
        }),
        Kind::Parts => {
            let parts = value
                .as_array()
                .filter(|parts| !parts.is_empty())
                .ok_or_else(|| format!("{what} {label} are not a list of parts"))?;
            for (index, part) in parts.iter().enumerate() {
                check_part(part, &format!("{what} opening {}", index + 1))?;
            }
            true
        }
    };
    if !fits {
        let should = match field.kind {
            Kind::List => "a list",
            Kind::Colour => "Light, Intermediate or Dark",
            Kind::Choice(_) => "a choice Vulcan knows",
            Kind::Angle => "10 to 90 degrees in steps of 10",
            _ => "a value",
        };
        return Err(format!("{what} {label} is not {should}"));
    }
    Ok(())
}

/// What is wrong with one part that opens in a window preset's parts (`PART_FIELDS`); `what` names
/// it in a message ("the window opening 2").
fn check_part(part: &Value, what: &str) -> Result<(), String> {
    let part = part
        .as_object()
        .ok_or_else(|| format!("{what} is not a part that opens"))?;
    for (key, value) in part {
        let field = PART_FIELDS
            .iter()
            .find(|field| field.key == key)
            .ok_or_else(|| format!("{what} does not take {}", value_words(key)))?;
        check_value(field, value, what)?;
    }
    Ok(())
}

/// More presets per construction type (`presets`): each with an id, a type, a name and values.
fn parse_type_presets(list: &Value) -> Result<Vec<TypePreset>, String> {
    let list = list
        .as_array()
        .ok_or_else(|| "its presets are not a list".to_string())?;
    let mut presets: Vec<TypePreset> = Vec::new();
    for (index, entry) in list.iter().enumerate() {
        let number = index + 1;
        let entry = entry
            .as_object()
            .ok_or_else(|| format!("preset {number} in its list is not a preset"))?;
        if let Some(key) = entry
            .keys()
            .find(|key| !TYPE_PRESET_KEYS.contains(&key.as_str()))
        {
            return Err(format!(
                "preset {number} in its list does not take \"{key}\""
            ));
        }
        let name = entry
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| !name.trim().is_empty())
            .ok_or_else(|| format!("preset {number} in its list has no name"))?
            .to_string();
        let id = entry
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.trim().is_empty())
            .ok_or_else(|| format!("the preset {name} has no id"))?
            .to_string();
        let row_key = entry.get("row").and_then(Value::as_str).unwrap_or_default();
        let row = FabricRow::from_key(row_key).ok_or_else(|| {
            format!("the preset {name} is for \"{row_key}\", which is not a construction type")
        })?;
        let what = format!("the {} preset {name}", row.label());
        let values = parse_row_values(
            row,
            entry
                .get("values")
                .ok_or_else(|| format!("{what} has no values"))?,
            &what,
        )?;
        if entry.get("buildUp").is_some_and(|id| !id.is_string()) {
            return Err(format!("the build-up of {what} is not an assembly id"));
        }
        if entry
            .get("copied")
            .is_some_and(|copied| !copied.is_object())
        {
            return Err(format!(
                "the values copied once of {what} are not a list of values"
            ));
        }
        if entry.get("file").is_some_and(|file| !file.is_string()) {
            return Err(format!("the file of {what} is not a file name"));
        }
        if presets.iter().any(|other| other.id == id) {
            return Err(format!(
                "the presets {name} and {} have the same id",
                presets
                    .iter()
                    .find(|other| other.id == id)
                    .expect("found")
                    .name
            ));
        }
        if presets
            .iter()
            .any(|other| other.row == row && other.name == name)
        {
            return Err(format!("two {} presets are named {name}", row.label()));
        }
        presets.push(TypePreset {
            id,
            row,
            name,
            values,
        });
    }
    Ok(presets)
}

/// The built-in presets, the key values the Fabric table shows per construction type, every value
/// a preset of each type may hold (`fields`: its key and where the element stores it), each value's
/// name and the renamed built-ins, for the editor: `{"built_in": [...], "keys": {"wall":
/// ["u_value"], ...}, "fields": {"wall": [{"key": "u_value", "at": "extra"}, ...]}, "labels":
/// {"u_value": "U-value", ...}, "renamed": [{"from": {...}, "to": "..."}], "hemie_band_defaults":
/// {...}}`. The last is what HEMIE takes by age band for an existing building's blank roof or
/// floor value (`hemie.rs` `hemie_band_defaults`), which the Fabric tab shows as placeholders.
pub fn fabric_presets() -> String {
    let keys: Map<String, Value> = FabricRow::ALL
        .into_iter()
        .map(|row| (row.key().to_string(), json!(row.preset_keys())))
        .collect();
    let fields: Map<String, Value> = FabricRow::ALL
        .into_iter()
        .map(|row| {
            let list: Vec<Value> = row
                .fields()
                .iter()
                .map(|field| json!({"key": field.key, "at": if field.at == At::Column { "column" } else { "extra" }}))
                .collect();
            (row.key().to_string(), Value::Array(list))
        })
        .collect();
    let labels: Map<String, Value> = all_fields()
        .map(|field| (field.key.to_string(), json!(field.label)))
        .collect();
    format!(
        r#"{{"built_in":{BUILT_IN_FABRIC_PRESETS},"keys":{},"fields":{},"labels":{},"renamed":{RENAMED_FABRIC_PRESETS},"hemie_band_defaults":{}}}"#,
        Value::Object(keys),
        Value::Object(fields),
        Value::Object(labels),
        crate::hemie::hemie_band_defaults()
    )
}

/// What is wrong with a preset's JSON text (a saved preset file, an edited preset), in the words
/// the converter uses for a model's; None for a valid preset of either family.
pub fn fabric_preset_problem(text: &str) -> Option<FabricPresetProblem> {
    const SUBJECT: &str = "Not a fabric preset";
    match serde_json::from_str::<Value>(text) {
        Ok(json) => parse(&json, SUBJECT).err(),
        Err(_) => Some(FabricPresetProblem::new(SUBJECT, "the text is not JSON")),
    }
}

/// The family of presets a profile takes; none when the zone takes its HEMIE form, where the
/// age band gives the fabric.
fn taken_family(profile: ModelProfile, hemie_form: bool) -> Option<&'static str> {
    (!hemie_form).then(|| profile.fabric_preset_family())
}

/// The family of presets a target takes, for the editor: `profile` is the wire name of its
/// [`ModelProfile`] (`fhs`, `epc`, `core`), and `hemie_form` whether the model takes its HEMIE
/// form. An error for a profile the converter does not know.
pub fn fabric_preset_family(
    profile: &str,
    hemie_form: bool,
) -> Result<Option<&'static str>, String> {
    let profile: ModelProfile = serde_json::from_value(Value::String(profile.to_string()))
        .map_err(|_| format!("\"{profile}\" is not a model profile"))?;
    Ok(taken_family(profile, hemie_form))
}

/// What the converter does with an element under a preset: `{"row": "wall", "preset": null,
/// "takes": {...}, "own_keys": [...]}`, the construction type it counts under, the id of the preset
/// it follows (null: its type's first), the values it takes (each one it does not state itself)
/// and the values that state its own fabric. With `"missing"`, the reason the preset it names is
/// not known (the run stops: E073), and it takes nothing. None for an element no construction type
/// covers. `element` holds its CSV columns and `extra_json`; `preset` is the preset the target
/// takes (None: takes is empty). An error says what is wrong with `preset`.
pub fn fabric_preset_element(
    preset: Option<&Value>,
    element_type: &str,
    element: &BTreeMap<String, Value>,
) -> Result<Option<Value>, String> {
    // A renamed built-in gives the values of the built-in it became, as the model's run does (`read`).
    let preset = preset
        .map(|json| renamed_built_in(json).unwrap_or_else(|| json.clone()))
        .map(|json| parse(&json, "Not a fabric preset"))
        .transpose()
        .map_err(|problem| problem.message())?;
    let schema_type = map_csv_type_to_schema_type(element_type);
    let Some(row) = FabricRow::of_element(&schema_type, element) else {
        return Ok(None);
    };
    let mut out = json!({
        "row": row.key(),
        "preset": Value::Null,
        "takes": {},
        "own_keys": row.own_keys(),
        "blocking": row.blocking(),
    });
    if let Some((preset, _)) = preset {
        match preset.values_for(row, element) {
            Ok(takes) => {
                out["preset"] = json!(preset.followed_id(row, element));
                let mut takes = takes.map(|(_, values)| values).unwrap_or_default();
                // As the run takes them (`follow`).
                if partition_half(&schema_type, element) == Some(true) {
                    takes.retain(|key, value| !half_number(key, value));
                }
                out["takes"] = Value::Object(takes);
            }
            Err(problem) => {
                out["preset"] = json!(named_preset(element));
                let name = ["Name", "name"]
                    .iter()
                    .find_map(|key| element.get(*key).and_then(Value::as_str))
                    .unwrap_or("The element");
                out["missing"] = json!(problem.message(name, row));
            }
        }
    }
    Ok(Some(out))
}

/// The editor's reading of [`fabric_preset_problem`], as both browser WASM builds export it
/// (`fabric_preset_check`): JSON `{"message", "reason"}`, the whole sentence and its reason alone;
/// empty for a valid preset.
pub fn fabric_preset_check(text: &str) -> String {
    fabric_preset_problem(text)
        .map(|problem| {
            json!({ "message": problem.message(), "reason": problem.reason }).to_string()
        })
        .unwrap_or_default()
}

/// The editor's reading of [`fabric_preset_family`]: `fhs`, `epc`, or empty for none.
pub fn fabric_preset_family_name(profile: &str, hemie_form: bool) -> Result<String, String> {
    fabric_preset_family(profile, hemie_form).map(|family| family.unwrap_or_default().to_string())
}

/// The editor's reading of [`fabric_preset_element`] over JSON text: `null` for an element no
/// construction type covers, `{"row", "preset", "takes", "own_keys"}` (and `"missing"`), or
/// `{"error"}` when the preset is not valid (the converter refuses that model: E068). An error when
/// an argument is not JSON.
pub fn fabric_preset_element_json(
    preset_json: Option<&str>,
    element_type: &str,
    element_json: &str,
) -> Result<String, String> {
    let not_json = |what: &str, e: serde_json::Error| format!("{what} is not JSON: {e}");
    let preset = preset_json
        .map(serde_json::from_str::<Value>)
        .transpose()
        .map_err(|e| not_json("the preset", e))?;
    let element = serde_json::from_str(element_json).map_err(|e| not_json("the element", e))?;
    let out = match fabric_preset_element(preset.as_ref(), element_type, &element) {
        Ok(info) => info.unwrap_or(Value::Null),
        Err(error) => json!({ "error": error }),
    };
    Ok(out.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn csv(preset: Value, existing: bool) -> BTreeMap<String, Vec<BTreeMap<String, Value>>> {
        let mut rows = vec![BTreeMap::from([
            ("Field".to_string(), json!(FABRIC_PRESET_ROW)),
            ("Value".to_string(), json!(preset.to_string())),
        ])];
        if existing {
            rows.push(BTreeMap::from([
                ("Field".to_string(), json!("IsExistingBuilding")),
                ("Value".to_string(), json!(true)),
            ]));
        }
        BTreeMap::from([("Metadata".to_string(), rows)])
    }

    fn used(model: ModelPreset) -> FabricPreset {
        match model {
            ModelPreset::Used(preset) => preset,
            other => panic!("not used: {other:?}"),
        }
    }

    /// The values an element takes, without where they came from.
    fn takes(
        preset: &FabricPreset,
        row: FabricRow,
        element: &BTreeMap<String, Value>,
    ) -> Option<Map<String, Value>> {
        preset
            .values_for(row, element)
            .unwrap()
            .map(|(_, values)| values)
    }

    fn preset(family: &str) -> Value {
        json!({"name": "Spec", "family": family, "values": {
            "wall": {"u_value": 0.2}, "ground_floor": {"thermal_resistance_floor_construction": 4.5},
            "window": {"u_value": 1.4, "g_value": 0.6},
        }})
    }

    #[test]
    fn an_element_takes_each_preset_value_it_does_not_state() {
        let preset = used(read(&csv(preset("fhs"), false), ModelProfile::Fhs, false).unwrap());
        let row = |extra: Value| BTreeMap::from([("extra_json".to_string(), extra)]);
        assert_eq!(
            takes(&preset, FabricRow::Wall, &row(json!({}))),
            Some(Map::from_iter([("u_value".into(), json!(0.2))]))
        );
        // A resistance, a U-value column or a build-up is the wall's own.
        assert_eq!(
            takes(
                &preset,
                FabricRow::Wall,
                &row(json!({"thermal_resistance_construction": 2}))
            ),
            None
        );
        assert_eq!(
            takes(
                &preset,
                FabricRow::Wall,
                &BTreeMap::from([("u_value".to_string(), json!(0.3))])
            ),
            None
        );
        assert_eq!(
            takes(
                &preset,
                FabricRow::Wall,
                &row(json!({"vulcan_assembly_v1": {}}))
            ),
            None
        );
        // A window stating its g-value takes only the U-value; a ground U-value keeps no resistance off.
        assert_eq!(
            takes(&preset, FabricRow::Window, &row(json!({"g_value": 0.7}))),
            Some(Map::from_iter([("u_value".into(), json!(1.4))]))
        );
        assert!(takes(
            &preset,
            FabricRow::GroundFloor,
            &row(json!({"u_value": 0.17}))
        )
        .is_some());
        assert_eq!(takes(&preset, FabricRow::Roof, &row(json!({}))), None);
    }

    #[test]
    fn the_target_family_and_an_existing_building_decide_the_preset() {
        assert_eq!(
            read(&csv(preset("epc"), false), ModelProfile::Fhs, false).unwrap(),
            ModelPreset::Unused
        );
        assert!(matches!(
            read(&csv(preset("epc"), false), ModelProfile::Epc, false).unwrap(),
            ModelPreset::Used(_)
        ));
        // An existing building does not use it; the row stays for a switch back to new build.
        assert_eq!(
            read(&csv(preset("epc"), true), ModelProfile::Epc, true).unwrap(),
            ModelPreset::Unused
        );
        assert_eq!(
            read(&BTreeMap::new(), ModelProfile::Epc, false).unwrap(),
            ModelPreset::Absent
        );
        assert_eq!(
            read(&BTreeMap::new(), ModelProfile::Epc, true).unwrap(),
            ModelPreset::Unused
        );
    }

    #[test]
    fn the_editor_reads_an_elements_row_and_the_values_it_takes() {
        let partl: Value =
            serde_json::from_str::<Value>(BUILT_IN_FABRIC_PRESETS).unwrap()[0].clone();
        let element =
            |fields: Value| -> BTreeMap<String, Value> { serde_json::from_value(fields).unwrap() };
        // `blocking` is read on its own below.
        let without_blocking = |rule: Option<Value>| {
            rule.map(|mut rule| {
                rule.as_object_mut().unwrap().remove("blocking");
                rule
            })
        };
        let read = |kind: &str, fields: Value| {
            without_blocking(fabric_preset_element(Some(&partl), kind, &element(fields)).unwrap())
        };
        // Each key with the element keys that keep it off: a wall's own build-up keeps its U-value off.
        let wall = fabric_preset_element(
            Some(&partl),
            "BuildingElementOpaque",
            &element(json!({"pitch": 90})),
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            wall["blocking"]["u_value"],
            json!([
                "u_value",
                "thermal_resistance_construction",
                "vulcan_assembly_v1"
            ])
        );
        // An opaque element: a door by its flag, a roof by its pitch band, else a wall.
        assert_eq!(
            read("BuildingElementOpaque", json!({"pitch": 90})),
            Some(
                json!({"row": "wall", "preset": null, "takes": {"u_value": 0.26},
                "own_keys": ["u_value", "thermal_resistance_construction", "vulcan_assembly_v1"]})
            )
        );
        assert_eq!(
            read("BuildingElementOpaque", json!({"pitch": 40})).unwrap()["takes"],
            json!({"u_value": 0.16})
        );
        assert_eq!(
            read("BuildingElementOpaque", json!({"pitch": "40"})).unwrap()["row"],
            "roof"
        );
        assert_eq!(
            read(
                "BuildingElementOpaque",
                json!({"pitch": 90, "is_external_door": "TRUE"})
            )
            .unwrap()["takes"],
            json!({"u_value": 1.6})
        );
        // A resistance in extra_json or a U-value column is the wall's own.
        assert_eq!(
            read(
                "BuildingElementOpaque",
                json!({"pitch": 90, "extra_json": {"thermal_resistance_construction": 2}})
            )
            .unwrap()["takes"],
            json!({})
        );
        assert_eq!(
            read(
                "BuildingElementOpaque",
                json!({"pitch": 90, "u_value": 0.3})
            )
            .unwrap()["takes"],
            json!({})
        );
        // A window stating its g-value takes only the U-value; a ground U-value keeps no resistance off.
        assert_eq!(
            read(
                "BuildingElementTransparent",
                json!({"extra_json": {"g_value": 0.7}})
            )
            .unwrap()["takes"],
            json!({"u_value": 1.6})
        );
        assert_eq!(
            read(
                "BuildingElementGround",
                json!({"extra_json": {"u_value": 0.2}})
            ),
            Some(
                json!({"row": "ground_floor", "preset": null, "takes": {"thermal_resistance_floor_construction": 4.5},
                "own_keys": ["thermal_resistance_floor_construction", "vulcan_assembly_v1"]})
            )
        );
        // A party wall takes the whole-wall U-value; only its own keeps it off.
        assert_eq!(
            read(
                "BuildingElementPartyWall",
                json!({"extra_json": {"vulcan_assembly_v1": {}}})
            ),
            Some(
                json!({"row": "party_wall", "preset": null, "takes": {"u_value_whole_wall": 0.2},
                "own_keys": ["u_value_whole_wall"]})
            )
        );
        assert_eq!(
            read(
                "BuildingElementPartyWall",
                json!({"extra_json": {"u_value_whole_wall": 0}})
            )
            .unwrap()["takes"],
            json!({})
        );
        assert_eq!(read("Vents", json!({})), None);
        // No preset: the row and the own keys, nothing taken.
        assert_eq!(
            without_blocking(
                fabric_preset_element(None, "BuildingElementTransparent", &element(json!({})))
                    .unwrap()
            ),
            Some(json!({"row": "window", "preset": null, "takes": {},
                "own_keys": ["u_value", "thermal_resistance_construction", "g_value"]}))
        );
        assert!(fabric_preset_element(
            Some(&json!({"name": "X"})),
            "BuildingElementOpaque",
            &element(json!({}))
        )
        .unwrap_err()
        .contains("family must be"));
    }

    /// AD L 2026 Volume 1, Table 3.1: walls 0.26, party walls 0.20, roofs 0.16, windows and doors 1.6.
    #[test]
    fn the_ad_l_2026_preset_states_the_table_3_1_limits() {
        let built_in: Vec<Value> = serde_json::from_str(BUILT_IN_FABRIC_PRESETS).unwrap();
        let adl = &built_in[0];
        assert_eq!(adl["name"], "AD L 2026 limiting values");
        assert_eq!(adl["family"], "fhs");
        for (row, key, value) in [
            ("wall", "u_value", 0.26),
            ("party_wall", "u_value_whole_wall", 0.2),
            ("roof", "u_value", 0.16),
            ("window", "u_value", 1.6),
            ("door", "u_value", 1.6),
        ] {
            assert_eq!(adl["values"][row][key], json!(value), "{row}");
        }
    }

    fn two_windows() -> Value {
        json!({"name": "Spec", "family": "fhs", "version": 2,
        "values": {"window": {"u_value": 1.4, "g_value": 0.6}, "wall": {"u_value": 0.2}},
        "presets": [
            {"id": "a1", "row": "window", "name": "Rooflight", "values": {"u_value": 2.0, "free_area_height": 1.5,
                "frame_area_fraction": 0.2, "window_sections": [{"window_type": "top_hung"}]}},
            {"id": "b2", "row": "wall", "name": "Timber-clad wall", "values": {"u_value": 0.22, "colour": "Dark",
                "areal_heat_capacity": "Light", "mass_distribution_class": "IE: Mass divided over internal and external side"}},
        ]})
    }

    fn element_row(fields: Value) -> BTreeMap<String, Value> {
        serde_json::from_value(fields).unwrap()
    }

    #[test]
    fn an_element_follows_the_preset_it_names_field_by_field() {
        let preset = used(read(&csv(two_windows(), false), ModelProfile::Fhs, false).unwrap());
        // No name: the type's first preset.
        assert_eq!(
            preset
                .values_for(FabricRow::Window, &element_row(json!({})))
                .unwrap(),
            Some((
                "the fabric preset \"Spec\"".into(),
                Map::from_iter([
                    ("u_value".into(), json!(1.4)),
                    ("g_value".into(), json!(0.6))
                ])
            ))
        );
        // A named preset gives every value it holds that the element does not state; it holds no
        // g-value, so the window takes none, and the free area height is no more than the window.
        let (source, values) = preset
            .values_for(
                FabricRow::Window,
                &element_row(
                    json!({"height": "1.2", "extra_json": {"preset_id": "a1", "u_value": 1.8}}),
                ),
            )
            .unwrap()
            .unwrap();
        assert_eq!(source, "the preset \"Rooflight\"");
        assert_eq!(
            Value::Object(values),
            json!({"free_area_height": 1.2, "frame_area_fraction": 0.2, "window_sections": [{"window_type": "top_hung"}]})
        );
        // A window's parts state their own free heights; a stated part list keeps it off.
        let parts = element_row(
            json!({"extra_json": {"preset_id": "a1", "window_part_list": [{"free_area_height": 0.5}]}}),
        );
        assert!(!takes(&preset, FabricRow::Window, &parts)
            .unwrap()
            .contains_key("free_area_height"));
        // A colour and a solar absorption state one thing; a build-up gives U and heat capacity.
        let wall = element_row(
            json!({"extra_json": {"preset_id": "b2", "solar_absorption_coeff": 0.5, "vulcan_assembly_v1": {}}}),
        );
        assert_eq!(
            Value::Object(takes(&preset, FabricRow::Wall, &wall).unwrap()),
            json!({"mass_distribution_class": "IE: Mass divided over internal and external side"})
        );
        // A preset it names that the model does not have, or one for another type, is not known.
        let missing = element_row(json!({"extra_json": {"preset_id": "zz"}}));
        assert_eq!(
            preset.values_for(FabricRow::Wall, &missing),
            Err(MissingPreset::NotHeld)
        );
        let wrong = element_row(json!({"extra_json": {"preset_id": "a1"}}));
        let problem = preset.values_for(FabricRow::Wall, &wrong).unwrap_err();
        assert_eq!(
            problem.message("Wall (S)", FabricRow::Wall),
            "Wall (S) uses the preset Rooflight, which is for windows, not external walls. Choose a preset for external walls."
        );
        assert_eq!(
            MissingPreset::NotHeld.message("Wall (S)", FabricRow::Wall),
            "Wall (S) uses a preset that this model does not have. Give the element its type's first preset in the Fabric tab."
        );
    }

    #[test]
    fn follow_writes_each_value_where_the_elements_own_would_be() {
        let mut data = csv(two_windows(), false);
        data.insert(
            "Window Elements".into(),
            vec![element_row(
                json!({"Name": "W1", "Zone": "Z", "Type": "BuildingElementTransparent",
            "height": 1.0, "frame_area_fraction": "", "extra_json": {"preset_id": "a1"}}),
            )],
        );
        data.insert("Exposed Elements".into(), vec![
            element_row(json!({"Name": "Wall", "Zone": "Z", "Type": "BuildingElementOpaque", "pitch": 90, "extra_json": "{}"})),
            element_row(json!({"Name": "Lost", "Zone": "Z", "Type": "BuildingElementOpaque", "pitch": 90, "extra_json": {"preset_id": "gone"}})),
        ]);
        let preset = read(&data, ModelProfile::Fhs, false).unwrap();
        let (followed, missing) = follow(&mut data, &preset);
        let window = &data["Window Elements"][0];
        assert_eq!(window["free_area_height"], json!(1.0));
        assert_eq!(window["frame_area_fraction"], json!(0.2));
        assert_eq!(
            window["extra_json"],
            json!({"preset_id": "a1", "u_value": 2.0, "window_sections": [{"window_type": "top_hung"}]})
        );
        assert_eq!(
            data["Exposed Elements"][0]["extra_json"],
            json!({"u_value": 0.2})
        );
        assert_eq!(
            followed[&("Z".to_string(), "W1".to_string())],
            (
                "the preset \"Rooflight\"".to_string(),
                vec![
                    "u_value".into(),
                    "free_area_height".into(),
                    "frame_area_fraction".into(),
                    "window_sections".into()
                ]
            )
        );
        assert_eq!(
            missing,
            vec![(
                "Z".into(),
                "Lost".into(),
                MissingPreset::NotHeld.message("Lost", FabricRow::Wall)
            )]
        );
        // No presets in the model: an element that names one is not known. An unused preset: kept.
        let mut lone = BTreeMap::from([(
            "Exposed Elements".to_string(),
            data["Exposed Elements"].clone(),
        )]);
        assert_eq!(follow(&mut lone.clone(), &ModelPreset::Absent).1.len(), 1);
        assert_eq!(
            follow(&mut lone, &ModelPreset::Unused),
            (Followed::new(), Vec::new())
        );
    }

    /// A partition's own U-value is for half its construction (`map_partition`); a preset's is
    /// the whole construction's, as the defaults file's is, and the row says so.
    #[test]
    fn a_partition_takes_its_presets_u_value_as_the_whole_constructions() {
        let preset =
            json!({"name": "Spec", "family": "fhs", "values": {"adjacent_wall": {"u_value": 0.3}}});
        let partition = |extra: Value| {
            element_row(
                json!({"Name": "P", "Zone": "Z", "Type": "BuildingElementAdjacentConditionedSpace", "extra_json": extra}),
            )
        };
        let mut data = csv(preset, false);
        data.insert(
            "Non-Exposed Elements".into(),
            vec![
                partition(json!({})),
                partition(json!({"areal_heat_capacity": "Medium"})),
                partition(json!({"areal_heat_capacity": 20000})),
                partition(json!({"construction_basis": "half"})),
            ],
        );
        let model = read(&data, ModelProfile::Fhs, false).unwrap();
        follow(&mut data, &model);
        let basis: Vec<Value> = data["Non-Exposed Elements"]
            .iter()
            .map(|row| row["extra_json"]["construction_basis"].clone())
            .collect();
        assert_eq!(
            basis,
            vec![json!("full"), json!("full"), Value::Null, json!("half")]
        );
        // A partition with a heat capacity number of its own (half its construction) takes no
        // preset U-value: the run asks for its own, as before.
        assert_eq!(
            data["Non-Exposed Elements"][2]["extra_json"].get("u_value"),
            None
        );
        assert_eq!(
            data["Non-Exposed Elements"][0]["extra_json"]["u_value"],
            json!(0.3)
        );
        let preset =
            json!({"name": "Spec", "family": "fhs", "values": {"adjacent_wall": {"u_value": 0.3}}});
        let element = partition(json!({"areal_heat_capacity": 20000}));
        let read = fabric_preset_element(
            Some(&preset),
            "BuildingElementAdjacentConditionedSpace",
            &element,
        )
        .unwrap()
        .unwrap();
        assert_eq!(read["takes"], json!({}));
    }

    #[test]
    fn a_preset_states_its_version_and_only_the_keys_this_converter_reads() {
        let check = |json: Value| fabric_preset_problem(&json.to_string()).map(|p| p.reason);
        assert_eq!(check(two_windows()), None);
        let mut newer = two_windows();
        newer["version"] = json!(4);
        assert_eq!(
            check(newer).unwrap(),
            "it is version 4, and this Vulcan reads versions 1 to 3. Update Vulcan"
        );
        let mut odd = two_windows();
        odd["version"] = json!("2");
        assert_eq!(check(odd).unwrap(), "its version must be 1, 2 or 3");
        let mut old = two_windows();
        old.as_object_mut().unwrap().remove("version");
        assert_eq!(check(old).unwrap(), "its presets list needs version 2 or 3");
        let mut unknown = two_windows();
        unknown["types"] = json!([]);
        assert_eq!(check(unknown).unwrap(), "it does not take \"types\"");
        for (entry, reason) in [
            (json!(1), "preset 1 in its list is not a preset"),
            (
                json!({"id": "x", "row": "wall", "values": {}}),
                "preset 1 in its list has no name",
            ),
            (
                json!({"name": "A", "row": "wall", "values": {}}),
                "the preset A has no id",
            ),
            (
                json!({"id": "x", "name": "A", "row": "attic", "values": {}}),
                "the preset A is for \"attic\", which is not a construction type",
            ),
            (
                json!({"id": "x", "name": "A", "row": "wall"}),
                "the external wall preset A has no values",
            ),
            (
                json!({"id": "x", "name": "A", "row": "wall", "values": {}, "colour": "Dark"}),
                "preset 1 in its list does not take \"colour\"",
            ),
            (
                json!({"id": "x", "name": "A", "row": "wall", "values": {"g_value": 0.5}}),
                "the external wall preset A values do not take the g-value",
            ),
            (
                json!({"id": "x", "name": "A", "row": "wall", "values": {}, "buildUp": 3}),
                "the build-up of the external wall preset A is not an assembly id",
            ),
            (
                json!({"id": "a1", "name": "A", "row": "wall", "values": {}}),
                "the presets A and Rooflight have the same id",
            ),
            (
                json!({"id": "x", "name": "Rooflight", "row": "window", "values": {}}),
                "two window presets are named Rooflight",
            ),
        ] {
            let mut preset = two_windows();
            preset["presets"]
                .as_array_mut()
                .unwrap()
                .insert(0, entry.clone());
            if reason.contains("same id") || reason.contains("two window") {
                preset["presets"].as_array_mut().unwrap().remove(0);
                preset["presets"].as_array_mut().unwrap().push(entry);
            }
            assert_eq!(check(preset).as_deref(), Some(reason));
        }
    }

    #[test]
    fn a_preset_holds_the_fields_elements_follow_and_checks_each_one() {
        let check = |row: &str, values: Value| {
            fabric_preset_problem(
                &json!({"name": "S", "family": "fhs", "values": {row: values}}).to_string(),
            )
            .map(|p| p.reason)
        };
        assert_eq!(
            check(
                "roof",
                json!({"u_value": 0.1, "colour": "Light",
            "solar_absorption_coeff": 0.4, "areal_heat_capacity": 19000, "mass_distribution_class": "M: Mass divided evenly"})
            ),
            None
        );
        assert_eq!(
            check(
                "window",
                json!({"thermal_resistance_construction": 0.5, "g_value": 0.5, "free_area_height": 1,
            "frame_area_fraction": 0.3, "treatment": [], "window_sections": []})
            ),
            None
        );
        assert_eq!(
            check("wall", json!({"is_unheated_pitched_roof": true})).unwrap(),
            "the external wall values do not take \"is_unheated_pitched_roof\""
        );
        assert_eq!(
            check(
                "wall",
                json!({"u_value": 0.2, "thermal_resistance_construction": 3})
            )
            .unwrap(),
            "the external wall values take a U-value or a thermal resistance, not both"
        );
        assert_eq!(
            check("wall", json!({"colour": ""})).unwrap(),
            "the external wall colour is not Light, Intermediate or Dark"
        );
        assert_eq!(
            check("roof", json!({"is_unheated_pitched_roof": true})).unwrap(),
            "the roof values do not take \"is_unheated_pitched_roof\""
        );
        assert_eq!(
            check("window", json!({"treatment": {}})).unwrap(),
            "the window blinds or curtains is not a list"
        );
        assert_eq!(
            check("window", json!({"frame_area_fraction": 1.2})).unwrap(),
            "the window frame area fraction 1.2 is outside 0 to 1"
        );
        assert_eq!(
            check("door", json!({"areal_heat_capacity": -1})).unwrap(),
            "the door heat capacity per area is not a value"
        );
        // The editor reads each type's fields and where the element stores them.
        let catalogue: Value = serde_json::from_str(&fabric_presets()).unwrap();
        assert_eq!(
            catalogue["fields"]["window"][3],
            json!({"key": "free_area_height", "at": "column"})
        );
        assert_eq!(
            catalogue["fields"]["party_wall"],
            json!([{"key": "u_value_whole_wall", "at": "extra"},
                {"key": "thermal_resistance_construction", "at": "extra"},
                {"key": "party_wall_cavity_type", "at": "extra"},
                {"key": "party_wall_lining_type", "at": "extra"},
                {"key": "areal_heat_capacity", "at": "extra"},
                {"key": "mass_distribution_class", "at": "extra"}])
        );
        assert_eq!(catalogue["labels"]["window_sections"], "part that opens");
    }

    #[test]
    fn the_editor_reads_the_preset_an_element_follows() {
        let preset = two_windows();
        let read = |fields: Value| {
            fabric_preset_element(
                Some(&preset),
                "BuildingElementTransparent",
                &element_row(fields),
            )
            .unwrap()
            .unwrap()
        };
        assert_eq!(read(json!({}))["preset"], Value::Null);
        let named = read(json!({"extra_json": {"preset_id": "a1"}}));
        assert_eq!(named["preset"], "a1");
        assert_eq!(named["takes"]["u_value"], 2.0);
        let lost = read(json!({"name": "Window 3", "extra_json": {"preset_id": "zz"}}));
        assert_eq!(lost["preset"], "zz");
        assert_eq!(lost["takes"], json!({}));
        assert_eq!(
            lost["missing"],
            MissingPreset::NotHeld.message("Window 3", FabricRow::Window)
        );
    }

    #[test]
    fn a_model_with_a_renamed_built_in_takes_the_built_in_it_became() {
        let renamed: Vec<Value> = serde_json::from_str(RENAMED_FABRIC_PRESETS).unwrap();
        let old = renamed[0]["from"].clone();
        let preset = used(read(&csv(old.clone(), false), ModelProfile::Fhs, false).unwrap());
        assert_eq!(preset.name, "AD L 2026 limiting values");
        let party = BTreeMap::new();
        assert_eq!(
            takes(&preset, FabricRow::PartyWall, &party),
            Some(Map::from_iter([("u_value_whole_wall".into(), json!(0.2))]))
        );
        // The old name and values with build-ups is the user's own preset too.
        let mut with_build_ups = old.clone();
        with_build_ups["buildUps"] = json!({"wall": "a"});
        assert_eq!(renamed_built_in(&with_build_ups), None);
        // The old name with other values is the user's own preset.
        let mut own = old;
        own["values"]["wall"]["u_value"] = json!(0.3);
        let preset = used(read(&csv(own, false), ModelProfile::Fhs, false).unwrap());
        assert_eq!(preset.name, "Part L 2021");
        assert_eq!(takes(&preset, FabricRow::PartyWall, &party), None);
        // Every renamed preset names a built-in, and its old values are a valid preset.
        for entry in &renamed {
            assert_eq!(fabric_preset_problem(&entry["from"].to_string()), None);
            assert!(renamed_built_in(&entry["from"]).is_some(), "{entry}");
        }
    }

    /// Party walls, ground floors, internal walls and walls to unheated space hold the heat
    /// capacity and mass distribution the external walls hold; a party wall also its construction
    /// resistance and cavity type. Each element takes the values it does not state itself, where
    /// its own would be; its own value or a build-up keeps the preset's off.
    #[test]
    fn every_opaque_type_holds_its_heat_capacity_and_mass_distribution() {
        let mass = "D: Mass equally distributed";
        let preset = json!({"name": "Spec", "family": "epc", "version": 3, "values": {
            "party_wall": {"thermal_resistance_construction": 0.5, "party_wall_cavity_type": "filled_sealed",
                "areal_heat_capacity": "Medium", "mass_distribution_class": mass},
            "ground_floor": {"thermal_resistance_floor_construction": 4.5, "areal_heat_capacity": "Heavy", "mass_distribution_class": mass},
            "internal_wall": {"u_value": 0.5, "areal_heat_capacity": "Light", "mass_distribution_class": mass},
            "adjacent_wall": {"u_value": 0.3, "areal_heat_capacity": 110000, "mass_distribution_class": mass},
        }});
        assert_eq!(fabric_preset_problem(&preset.to_string()), None);
        let row = |section_type: &str, name: &str, extra: Value| {
            element_row(
                json!({"Name": name, "Zone": "Z", "Type": section_type, "extra_json": extra}),
            )
        };
        let mut data = csv(preset, false);
        data.insert(
            "Non-Exposed Elements".into(),
            vec![
                row("BuildingElementPartyWall", "Party", json!({})),
                // Its own heat capacity and resistance keep the preset's off; a build-up keeps both off.
                row(
                    "BuildingElementPartyWall",
                    "Own",
                    json!({"areal_heat_capacity": "Heavy", "thermal_resistance_construction": 0.7}),
                ),
                row(
                    "BuildingElementPartyWall",
                    "Layers",
                    json!({"vulcan_assembly_v1": {}}),
                ),
                row(
                    "BuildingElementAdjacentConditionedSpace",
                    "Internal",
                    json!({}),
                ),
                // Half-construction numbers of its own: the preset's U-value cannot join them; its class can.
                row(
                    "BuildingElementAdjacentConditionedSpace",
                    "Half",
                    json!({"u_value": 1.2}),
                ),
                row(
                    "BuildingElementAdjacentUnconditionedSpace_Simple",
                    "Unheated",
                    json!({}),
                ),
            ],
        );
        let mut floor = row("BuildingElementGround", "Floor", json!({}));
        // A CSV column owns its key: the preset's value goes there.
        floor.insert("mass_distribution_class".into(), json!(""));
        data.insert("Ground Elements".into(), vec![floor]);
        let model = read(&data, ModelProfile::Epc, false).unwrap();
        let (_, missing) = follow(&mut data, &model);
        assert!(missing.is_empty());
        let extra = |section: &str, index: usize| data[section][index]["extra_json"].clone();
        assert_eq!(
            extra("Non-Exposed Elements", 0),
            json!({"thermal_resistance_construction": 0.5, "party_wall_cavity_type": "filled_sealed",
                "areal_heat_capacity": "Medium", "mass_distribution_class": mass})
        );
        assert_eq!(
            extra("Non-Exposed Elements", 1),
            json!({"areal_heat_capacity": "Heavy", "thermal_resistance_construction": 0.7,
                "party_wall_cavity_type": "filled_sealed", "mass_distribution_class": mass})
        );
        assert_eq!(
            extra("Non-Exposed Elements", 2),
            json!({"vulcan_assembly_v1": {}, "party_wall_cavity_type": "filled_sealed", "mass_distribution_class": mass})
        );
        assert_eq!(
            extra("Non-Exposed Elements", 3),
            json!({"u_value": 0.5, "areal_heat_capacity": "Light", "mass_distribution_class": mass, "construction_basis": "full"})
        );
        assert_eq!(
            extra("Non-Exposed Elements", 4),
            json!({"u_value": 1.2, "areal_heat_capacity": "Light", "mass_distribution_class": mass})
        );
        assert_eq!(
            extra("Non-Exposed Elements", 5),
            json!({"u_value": 0.3, "areal_heat_capacity": 110000, "mass_distribution_class": mass})
        );
        let floor = &data["Ground Elements"][0];
        assert_eq!(floor["mass_distribution_class"], json!(mass));
        assert_eq!(
            floor["extra_json"],
            json!({"thermal_resistance_floor_construction": 4.5, "areal_heat_capacity": "Heavy"})
        );
        // The editor reads the same values.
        let model = json!({"name": "Spec", "family": "epc", "values": {"party_wall": {"party_wall_cavity_type": "solid"}}});
        assert_eq!(
            fabric_preset_element(
                Some(&model),
                "BuildingElementPartyWall",
                &element_row(json!({"extra_json": {}}))
            )
            .unwrap()
            .unwrap()["takes"],
            json!({"party_wall_cavity_type": "solid"})
        );
        // Each value is checked as the external walls' are; a cavity takes no defined resistance.
        let check = |row: &str, values: Value| {
            fabric_preset_problem(
                &json!({"name": "S", "family": "fhs", "values": {row: values}}).to_string(),
            )
            .map(|p| p.reason)
        };
        assert_eq!(
            check(
                "party_wall",
                json!({"party_wall_cavity_type": "defined_resistance"})
            )
            .unwrap(),
            "the party wall cavity type cannot be a defined resistance: a preset does not hold the cavity's own resistance"
        );
        assert_eq!(
            check("party_wall", json!({"thermal_resistance_construction": 0})).unwrap(),
            "the party wall construction resistance 0 is outside 0 to 20 m²·K/W"
        );
        assert_eq!(
            check("ground_floor", json!({"areal_heat_capacity": ""})).unwrap(),
            "the ground floor heat capacity per area is not a value"
        );
        assert_eq!(
            check("internal_wall", json!({"mass_distribution_class": ""})).unwrap(),
            "the internal wall mass distribution is not a value"
        );
        assert_eq!(
            check("adjacent_wall", json!({"colour": "Dark"})).unwrap(),
            "the wall to unheated space values do not take the colour"
        );
        // A lining goes with a cavity that takes one; a wall's own cavity keeps the preset's lining off.
        assert_eq!(
            check(
                "party_wall",
                json!({"party_wall_cavity_type": "filled_unsealed", "party_wall_lining_type": "dry_lined"})
            ),
            None
        );
        for values in [
            json!({"party_wall_lining_type": "dry_lined"}),
            json!({"party_wall_cavity_type": "solid", "party_wall_lining_type": "dry_lined"}),
        ] {
            assert_eq!(
                check("party_wall", values).unwrap(),
                "the party wall lining type needs a cavity that takes a lining: unfilled, or filled and unsealed"
            );
        }
        assert_eq!(
            check("party_wall", json!({"party_wall_cavity_type": "unfilled_sealed", "party_wall_lining_type": "unknown"})).unwrap(),
            "the party wall lining type is not a choice Vulcan knows"
        );
        let lined = json!({"name": "S", "family": "epc", "values": {"party_wall": {"party_wall_cavity_type": "unfilled_unsealed", "party_wall_lining_type": "wet_plaster"}}});
        let takes = |extra: Value| {
            fabric_preset_element(
                Some(&lined),
                "BuildingElementPartyWall",
                &element_row(json!({"extra_json": extra})),
            )
            .unwrap()
            .unwrap()["takes"]
                .clone()
        };
        assert_eq!(
            takes(json!({})),
            json!({"party_wall_cavity_type": "unfilled_unsealed", "party_wall_lining_type": "wet_plaster"})
        );
        assert_eq!(takes(json!({"party_wall_cavity_type": "solid"})), json!({}));
    }

    /// A party wall's own U-value keeps the preset's construction resistance off unless it means
    /// the whole wall, which gives no resistance. One with no meaning fails the run until the
    /// assessor chooses one (`map_party_wall`): the preset does not choose for them.
    #[test]
    fn a_party_wall_half_u_value_keeps_the_preset_resistance_off_and_a_whole_wall_one_does_not() {
        let preset = json!({"name": "S", "family": "fhs", "values": {"party_wall": {"thermal_resistance_construction": 0.5}}});
        let takes = |extra: Value| {
            fabric_preset_element(
                Some(&preset),
                "BuildingElementPartyWall",
                &element_row(json!({"extra_json": extra})),
            )
            .unwrap()
            .unwrap()["takes"]
                .clone()
        };
        assert_eq!(
            takes(json!({"u_value": 0.4, "u_value_interpretation": "half_construction"})),
            json!({})
        );
        assert_eq!(takes(json!({"u_value": 0.4})), json!({}));
        assert_eq!(
            takes(json!({"u_value": 0.2, "u_value_interpretation": "whole_wall"})),
            json!({"thermal_resistance_construction": 0.5})
        );
    }

    /// A preset heat capacity number is the whole construction's: an internal wall that states
    /// half-construction numbers of its own takes none; one that states none takes it whole
    /// (`construction_basis` full), which the divided-half contract halves and the full-partition
    /// contract keeps.
    #[test]
    fn a_preset_heat_capacity_number_is_the_whole_partitions() {
        let preset = json!({"name": "S", "family": "fhs", "values": {"internal_wall": {"u_value": 0.5, "areal_heat_capacity": 110000}}});
        let mut data = csv(preset, false);
        let internal = |extra: Value| {
            element_row(
                json!({"Name": "I", "Zone": "Z", "Type": "BuildingElementAdjacentConditionedSpace", "extra_json": extra}),
            )
        };
        data.insert(
            "Non-Exposed Elements".into(),
            vec![
                internal(json!({"thermal_resistance_construction": 0.6})),
                internal(json!({})),
            ],
        );
        let model = read(&data, ModelProfile::Fhs, false).unwrap();
        follow(&mut data, &model);
        assert_eq!(
            data["Non-Exposed Elements"][0]["extra_json"],
            json!({"thermal_resistance_construction": 0.6})
        );
        let whole = &data["Non-Exposed Elements"][1];
        assert_eq!(whole["extra_json"]["areal_heat_capacity"], json!(110000));
        assert_eq!(whole["extra_json"]["construction_basis"], json!("full"));
        // The builder has merged the row's values into the element before the contract maps it.
        let output = || json!({"type": "BuildingElementAdjacentConditionedSpace", "area": 10, "pitch": 90, "areal_heat_capacity": 110000});
        let mut divided = output();
        crate::target_mappings::map_divided_opening_half_partition_element(
            whole,
            &mut divided,
            "w",
            0.0,
        );
        assert_eq!(divided["areal_heat_capacity"], json!(55000.0));
        let mut full = output();
        crate::target_mappings::map_physical_opening_full_partition_element(
            whole, &mut full, "w", true, 0.0,
        );
        assert_eq!(full["areal_heat_capacity"], json!(110000));
    }

    /// Internal walls and walls to unheated space are two types (version 3). An older preset's
    /// adjacent wall values were for both, so its internal walls keep them.
    #[test]
    fn internal_walls_and_walls_to_unheated_space_follow_their_own_presets() {
        let internal = element_row(json!({"extra_json": {}}));
        let unheated = element_row(json!({}));
        assert_eq!(
            FabricRow::of_element("BuildingElementAdjacentConditionedSpace", &internal),
            Some(FabricRow::InternalWall)
        );
        assert_eq!(
            FabricRow::of_element(
                "BuildingElementAdjacentUnconditionedSpace_Simple",
                &unheated
            ),
            Some(FabricRow::AdjacentWall)
        );
        let split = used(
            read(
                &csv(
                    json!({"name": "S", "family": "fhs", "version": 3, "values": {
                        "adjacent_wall": {"u_value": 0.3}, "internal_wall": {"u_value": 0.5}}}),
                    false,
                ),
                ModelProfile::Fhs,
                false,
            )
            .unwrap(),
        );
        assert_eq!(
            takes(&split, FabricRow::InternalWall, &internal),
            Some(Map::from_iter([("u_value".into(), json!(0.5))]))
        );
        assert_eq!(
            takes(&split, FabricRow::AdjacentWall, &unheated),
            Some(Map::from_iter([("u_value".into(), json!(0.3))]))
        );
        // Version 3 with walls to unheated space only: internal walls take the defaults file.
        let only = used(
            read(
                &csv(
                    json!({"name": "S", "family": "fhs", "version": 3, "values": {"adjacent_wall": {"u_value": 0.3}}}),
                    false,
                ),
                ModelProfile::Fhs,
                false,
            )
            .unwrap(),
        );
        assert_eq!(takes(&only, FabricRow::InternalWall, &internal), None);
        // Versions 1 and 2: the adjacent wall values are the internal walls' too.
        for version in [json!(null), json!(1), json!(2)] {
            let mut old = json!({"name": "S", "family": "fhs", "values": {"adjacent_wall": {"u_value": 0.3}}});
            if !version.is_null() {
                old["version"] = version;
            }
            let old = used(read(&csv(old, false), ModelProfile::Fhs, false).unwrap());
            assert_eq!(
                takes(&old, FabricRow::InternalWall, &internal),
                Some(Map::from_iter([("u_value".into(), json!(0.3))]))
            );
        }
        assert_eq!(
            MissingPreset::OtherType {
                name: "Loft hatch wall".into(),
                row: FabricRow::AdjacentWall
            }
            .message("Wall 3", FabricRow::InternalWall),
            "Wall 3 uses the preset Loft hatch wall, which is for walls to unheated space, not internal walls. Choose a preset for internal walls."
        );
    }

    /// The values an element takes once, when it is placed with a preset or takes it (a window's
    /// size, sill and shading), and the preset's file: the editor's. The converter does not read
    /// them; it checks their form.
    #[test]
    fn a_preset_may_hold_values_copied_once_and_its_file_name() {
        let check = |entry: Value| {
            fabric_preset_problem(
                &json!({"name": "S", "family": "fhs", "version": 3, "values": {}, "presets": [entry]})
                    .to_string(),
            )
            .map(|p| p.reason)
        };
        let window = |extra: Value| {
            let mut entry = json!({"id": "w", "row": "window", "name": "Plot 7 window", "values": {"u_value": 1.4}});
            for (key, value) in extra.as_object().unwrap() {
                entry[key] = value.clone();
            }
            entry
        };
        assert_eq!(
            check(window(
                json!({"copied": {"width": 1.2, "height": 1.5, "base_height": 0.9,
                "shading": [{"type": "overhang", "depth": 0.1, "distance": 0.1}]}, "file": "plot_7_window.json"})
            )),
            None
        );
        assert_eq!(
            check(window(json!({"copied": [1]}))).as_deref(),
            Some("the values copied once of the window preset Plot 7 window are not a list of values")
        );
        assert_eq!(
            check(window(json!({"file": 7}))).as_deref(),
            Some("the file of the window preset Plot 7 window is not a file name")
        );
        // The converter takes nothing from them: the window follows the U-value only.
        let preset = used(
            read(
                &csv(
                    json!({"name": "S", "family": "fhs", "version": 3, "values": {},
                        "presets": [window(json!({"copied": {"width": 3.0}}))]}),
                    false,
                ),
                ModelProfile::Fhs,
                false,
            )
            .unwrap(),
        );
        assert_eq!(
            Value::Object(
                takes(
                    &preset,
                    FabricRow::Window,
                    &element_row(json!({"width": 1.0, "extra_json": {"preset_id": "w"}}))
                )
                .unwrap()
            ),
            json!({"u_value": 1.4})
        );
    }

    /// A window follows its preset's free area height, how it opens and its parts; the preset gives
    /// no open area (the converter reads it from Approved Document O, `target_mappings`). A legacy
    /// list of airflow divisions is no parts of the window's own: the preset's replace it. The
    /// window's own parts, free area height or open area keep the preset's parts off.
    #[test]
    fn a_window_follows_its_presets_opening_and_parts_but_no_open_area() {
        let parts = json!([{"_vulcan_ui_opening_part": "top", "free_area_height": 0.5,
            "_vulcan_overheating_opening_style": "top_hung", "_vulcan_overheating_opening_angle": 30}]);
        let mut data = csv(
            json!({"name": "S", "family": "fhs", "version": 3, "values": {"window": {"free_area_height": 1.0,
                "_vulcan_overheating_opening_style": "side_hung", "_vulcan_overheating_opening_angle": 30,
                "_vulcan_width_fraction": 0.5, "window_part_list": parts}}}),
            false,
        );
        let window = |name: &str, extra: Value, own: Value| {
            let mut row = json!({"Name": name, "Zone": "Z", "Type": "BuildingElementTransparent",
                "width": 1.2, "height": 1.5, "free_area_height": "", "max_window_open_area": "", "extra_json": extra});
            row.as_object_mut()
                .unwrap()
                .extend(own.as_object().unwrap().clone());
            element_row(row)
        };
        data.insert(
            "Window Elements".into(),
            vec![
                window("W1", json!({}), json!({})),
                window("W2", json!({"window_part_list": [{"mid_height_air_flow_path": 1.5}]}), json!({})),
                window("W3", json!({}), json!({"max_window_open_area": 0.5})),
                window("W4", json!({}), json!({"free_area_height": 0.6})),
                window("W5", json!({"window_part_list": [{"mid_height": 1.5, "free_area_height": 1, "max_window_open_area": 0.4}],
                    "_vulcan_overheating_opening_style": "sash"}), json!({})),
            ],
        );
        let preset = read(&data, ModelProfile::Fhs, false).unwrap();
        follow(&mut data, &preset);
        let windows = &data["Window Elements"];
        let extra = |i: usize, key: &str| windows[i]["extra_json"][key].clone();
        for i in [0, 1] {
            assert_eq!(windows[i]["max_window_open_area"], json!(""), "{i}");
            assert_eq!(windows[i]["free_area_height"], json!(1.0), "{i}");
            assert_eq!(extra(i, "window_part_list"), parts, "{i}");
            assert_eq!(
                extra(i, "_vulcan_overheating_opening_style"),
                json!("side_hung")
            );
            assert_eq!(extra(i, "_vulcan_width_fraction"), json!(0.5));
        }
        assert_eq!(windows[2]["max_window_open_area"], json!(0.5));
        assert_eq!(extra(2, "window_part_list"), Value::Null);
        assert_eq!(windows[3]["free_area_height"], json!(0.6));
        assert_eq!(extra(3, "window_part_list"), Value::Null);
        assert_eq!(extra(4, "window_part_list")[0]["mid_height"], json!(1.5));
        assert_eq!(extra(4, "_vulcan_overheating_opening_style"), json!("sash"));
        assert_eq!(extra(4, "_vulcan_overheating_opening_angle"), json!(30));
    }

    #[test]
    fn the_built_in_presets_are_valid_and_keep_their_text() {
        let built_in: Vec<Value> = serde_json::from_str(BUILT_IN_FABRIC_PRESETS).unwrap();
        assert_eq!(built_in.len(), 3);
        // Version 3: internal walls and walls to unheated space are two types, each as before.
        for preset in &built_in {
            assert_eq!(preset["version"], 3, "{preset}");
            assert_eq!(
                preset["values"]["internal_wall"], preset["values"]["adjacent_wall"],
                "{preset}"
            );
        }
        // AD L 2026: rooflights at the Table 3.1 limit, a second window preset a window chooses.
        let adl = &built_in[0];
        assert_eq!(adl["name"], "AD L 2026 limiting values");
        assert_eq!(
            adl["presets"],
            json!([{"id": "ad-l-2026-rooflight", "row": "window", "name": "Rooflight",
                "values": {"u_value": 2.2, "g_value": 0.63}}])
        );
        for preset in &built_in {
            assert_eq!(fabric_preset_problem(&preset.to_string()), None, "{preset}");
        }
        let presets = fabric_presets();
        assert!(presets.contains(BUILT_IN_FABRIC_PRESETS));
        let presets: Value = serde_json::from_str(&presets).unwrap();
        assert_eq!(presets["keys"]["window"], json!(["u_value", "g_value"]));
        assert_eq!(
            presets["keys"]["ground_floor"],
            json!(["thermal_resistance_floor_construction"])
        );
        assert_eq!(
            presets["labels"]["thermal_resistance_floor_construction"],
            "construction resistance"
        );
        assert_eq!(presets["keys"]["party_wall"], json!(["u_value_whole_wall"]));
        assert_eq!(presets["renamed"][0]["to"], "AD L 2026 limiting values");
    }

    /// The FHS notional dwelling's U-values (`future_homes_standard_notional.rs`), with the
    /// standard template's window g-value: the notional sets none.
    #[test]
    fn the_fhs_notional_choice_takes_the_templates_window_g_value() {
        let template: Value = serde_json::from_str(include_str!(
            "../../../data/defaults/defaults_template.json"
        ))
        .unwrap();
        let built_in: Vec<Value> = serde_json::from_str(BUILT_IN_FABRIC_PRESETS).unwrap();
        let notional = built_in
            .iter()
            .find(|p| p["name"] == "FHS notional (walls, roofs, doors, windows)")
            .unwrap();
        assert_eq!(notional["family"], "epc");
        assert_eq!(
            notional["values"]["window"]["g_value"],
            template["Zone"]["zone 1"]["BuildingElement"]["window 0"]["g_value"]
        );
    }

    #[test]
    fn a_saved_preset_file_is_checked_in_the_converters_words() {
        assert_eq!(
            fabric_preset_problem("{").map(|p| p.message()),
            Some("Not a fabric preset: the text is not JSON.".into())
        );
        assert_eq!(
            fabric_preset_problem(r#"{"family":"fhs"}"#).map(|p| p.message()),
            Some("Not a fabric preset: it has no name.".into())
        );
        assert_eq!(
            fabric_preset_problem(r#"{"name":"Spec","family":"sap","values":{}}"#)
                .map(|p| p.message()),
            Some(r#"Fabric preset "Spec": family must be "fhs" or "epc"."#.into())
        );
        assert_eq!(
            fabric_preset_problem(
                r#"{"name":"Spec","family":"fhs","values":{"wall":{"u_value":0}}}"#
            )
            .map(|p| p.message()),
            Some(
                r#"Fabric preset "Spec": the external wall U-value 0 is outside 0 to 10 W/m²·K."#
                    .into()
            )
        );
        assert_eq!(
            fabric_preset_problem(
                r#"{"name":"Spec","family":"epc","values":{"wall":{"u_value":0.2}}}"#
            ),
            None
        );
        // A saved preset's id and build-ups are the editor's: the converter takes the preset with them.
        assert_eq!(
            fabric_preset_problem(
                r#"{"name":"Spec","id":"0b9e1c52-5d43-4c56-9a1e-2f3c7a1b8d10","family":"fhs","values":{"wall":{"u_value":0.2}},"buildUps":{"wall":"a"}}"#
            ),
            None
        );
    }

    #[test]
    fn a_malformed_preset_is_an_error() {
        for (values, message) in [
            (
                json!({"wall": {"u_value": "0.2"}}),
                "the external wall U-value is not a number",
            ),
            (
                json!({"window": {"g_value": 1.5}}),
                "the window g-value 1.5 is outside 0 to 1",
            ),
            (
                json!({"ground_floor": {"u_value": 0.2}}),
                "the ground floor values do not take the U-value",
            ),
            (
                json!({"window": {"psi": 0.1}}),
                "the window values do not take \"psi\"",
            ),
            (json!({"attic": {}}), "\"attic\" is not a construction type"),
        ] {
            let text = json!({"name": "Spec", "family": "fhs", "values": values});
            let error = read(&csv(text, false), ModelProfile::Fhs, false).unwrap_err();
            assert!(error.message.contains(message), "{}", error.message);
        }
    }

    #[test]
    fn a_check_gives_the_reason_apart_from_the_preset_it_names() {
        let text = json!({"name": "Say \"hi\": now", "family": "fhs", "values": {"attic": {}}});
        let problem = fabric_preset_problem(&text.to_string()).unwrap();
        assert_eq!(problem.reason, "\"attic\" is not a construction type");
        assert_eq!(
            problem.message(),
            "Fabric preset \"Say \"hi\": now\": \"attic\" is not a construction type."
        );
        assert_eq!(
            fabric_preset_problem("{").unwrap().reason,
            "the text is not JSON"
        );
    }

    #[test]
    fn the_family_a_target_takes_is_none_for_an_existing_building() {
        assert_eq!(fabric_preset_family("fhs", false), Ok(Some("fhs")));
        assert_eq!(fabric_preset_family("core", false), Ok(Some("fhs")));
        assert_eq!(fabric_preset_family("epc", false), Ok(Some("epc")));
        assert_eq!(fabric_preset_family("epc", true), Ok(None));
        assert!(fabric_preset_family("sap", false).is_err());
    }

    #[test]
    fn the_editor_readings_say_what_is_not_json() {
        assert_eq!(fabric_preset_family_name("epc", true), Ok(String::new()));
        assert!(
            fabric_preset_element_json(Some("{"), "BuildingElementOpaque", "{}")
                .unwrap_err()
                .starts_with("the preset is not JSON")
        );
        assert!(
            fabric_preset_element_json(None, "BuildingElementOpaque", "[")
                .unwrap_err()
                .starts_with("the element is not JSON")
        );
    }
}

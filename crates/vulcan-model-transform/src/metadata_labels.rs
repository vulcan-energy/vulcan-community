// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The words Global Settings shows for each Metadata row and choice, so a message names the field
//! the assessor sees, never the row key. The editor's copies are `METADATA_INPUT_LABELS`
//! (`packages/geometry-editor/src/lib/globalSettingsValidation.ts`) and `GLOBAL_SETTINGS_CHOICES`
//! (`.../lib/globalSettingsFormRows.ts`); a test below holds them equal.

use serde_json::Value;

/// Metadata rows that set a model input, with their Global Settings labels. A present row with no
/// value is E066 (`builder.rs`); the appliance rows only on a target that takes them.
pub(crate) const METADATA_INPUTS: &[(&str, &str)] = &[
    ("NumberOfBedrooms", "Number of bedrooms"),
    ("NumberOfWetRooms", "Number of wet rooms"),
    ("GroundFloorArea", "Ground floor area (m²)"),
    ("HeatingControlType", "Heating control type"),
    ("PartGcompliance", "Part G compliance"),
    (
        "PartO_active_cooling_required",
        "Part O active cooling required",
    ),
    ("AirPermeability_test_pressure", "Test pressure"),
    ("AirPermeability_test_result", "Test result"),
    (
        "AirPermeability_ventilation_zone_height",
        "Ventilation zone height (m)",
    ),
    ("Ventilation_shield_class", "Shield class"),
    ("Ventilation_terrain_class", "Terrain class"),
    ("Ventilation_altitude", "Altitude (m)"),
    (
        "Ventilation_ventilation_zone_base_height",
        "Ventilation zone base height (m)",
    ),
    ("Ventilation_noise_nuisance", "Noise nuisance"),
    (
        "Ventilation_cross_vent_possible",
        "Cross ventilation possible",
    ),
    ("BuildingLength", "Building length (m)"),
    ("BuildingWidth", "Building width (m)"),
    ("NumberOfHotTappedRooms", "Number of hot-tapped rooms"),
    ("NumberOfUtilityRooms", "Number of utility rooms"),
    ("NumberOfBathrooms", "Number of bathrooms"),
    (
        "NumberOfSanitaryAccommodations",
        "Number of sanitary accommodations",
    ),
    ("NumberOfHabitableRooms", "Number of habitable rooms"),
    (
        "KitchenExtractorHoodExternal",
        "Kitchen cooker hood extracts to outside",
    ),
    ("General_build_type", "Build type"),
    ("General_built_form", "SAP built form"),
    ("General_storeys_in_dwelling", "Storeys in dwelling"),
    ("General_storey_of_dwelling", "Storey of dwelling"),
    ("General_storeys_in_building", "Storeys in building"),
    ("IsExistingBuilding", "Existing building"),
    ("HasElectricitySmartMeter", "Electricity smart meter"),
    ("ElectricitySmartMeterGUID", "Smart meter GUID"),
    ("Appliances_has_dryer", "Has a clothes dryer"),
    ("Appliances_has_dishwasher", "Has a dishwasher"),
    (
        "Appliances_has_separate_fridge_or_freezer",
        "Has a separate fridge or freezer",
    ),
];

/// The Global Settings choices, by row and stored value, with the words the form shows.
const CHOICES: &[(&str, &str, &str)] = &[
    (
        "HeatingControlType",
        "SeparateTempControl",
        "Separate temperature control",
    ),
    (
        "HeatingControlType",
        "SeparateTimeAndTempControl",
        "Separate time and temperature control",
    ),
    ("ColdWaterSource", "mains water", "Mains water"),
    ("ColdWaterSource", "header tank", "Header tank"),
    ("Ventilation_shield_class", "Open", "Open"),
    ("Ventilation_shield_class", "Normal", "Normal"),
    ("Ventilation_shield_class", "Shielded", "Shielded"),
    ("Ventilation_terrain_class", "OpenWater", "Open water"),
    ("Ventilation_terrain_class", "OpenField", "Open field"),
    ("Ventilation_terrain_class", "Suburban", "Suburban"),
    ("Ventilation_terrain_class", "Urban", "Urban"),
];

/// The emitter default settings, with the labels the space heating's emitter defaults show.
pub(crate) const PRODUCT_SETTINGS: [(&str, &str); 3] = [
    (
        crate::epc_products::RADIATOR_SETTING,
        "Radiator for the model",
    ),
    (
        crate::epc_products::UFH_SETTING,
        "Underfloor heating for the model",
    ),
    (
        crate::epc_products::RADIATOR_LENGTH_SETTING,
        "Radiator length when not drawn",
    ),
];

/// Model inputs outside METADATA_INPUTS that Global Settings shows (`UNREAD_ONLY_INPUT_LABELS`).
const OTHER_INPUTS: [(&str, &str); 1] = [("ColdWaterSource", "Cold water source")];

/// The label of a Metadata row a message names. A row with none is an error that says so, so a
/// message never shows a row key.
pub(crate) fn label(row: &str) -> Result<&'static str, crate::builder::BuildError> {
    METADATA_INPUTS
        .iter()
        .chain(&OTHER_INPUTS)
        .chain(&PRODUCT_SETTINGS)
        .find(|(key, _)| *key == row)
        .map(|(_, label)| *label)
        .ok_or_else(|| {
            crate::builder::BuildError::new(
                "E_NO_LABEL",
                &format!("Vulcan has no label for the model setting '{row}'."),
            )
        })
}

/// An energy supply's name as the editor shows it: a supply the assessor named stays as named.
pub(crate) fn supply_label(name: &str) -> &str {
    // The default energy supplies' names as the editor shows them (`model_file_words.json`, which
    // `systemEditorUtils.ts` reads too).
    crate::shared_tables::MODEL_FILE
        .supply_labels
        .iter()
        .find(|(key, _)| key == name)
        .map_or(name, |(_, label)| label.as_str())
}

/// Where the assessor enters a Metadata row.
pub(crate) fn place(row: &str) -> &'static str {
    if PRODUCT_SETTINGS.iter().any(|(key, _)| *key == row) {
        "the space heating's emitter defaults"
    } else {
        "Global Settings"
    }
}

/// Rows outside `CHOICES` that the assessor picks from a list or as Yes or No. The editor's
/// `settingsVerb` (`globalSettingsValidation.ts`) words its own messages the same way.
const CHOSEN_ROWS: &[&str] = &[
    "PartGcompliance",
    "Ventilation_noise_nuisance",
    "KitchenExtractorHoodExternal",
    "PartO_active_cooling_required",
    "HasElectricitySmartMeter",
    "IsExistingBuilding",
    "Ventilation_cross_vent_possible",
    "Appliances_has_dryer",
    "Appliances_has_dishwasher",
    "Appliances_has_separate_fridge_or_freezer",
    "General_build_type",
    "General_built_form",
    "AirPermeability_test_pressure",
    crate::epc_products::RADIATOR_SETTING,
    crate::epc_products::UFH_SETTING,
    crate::epc_products::RADIATOR_LENGTH_SETTING,
];

/// How a message asks for a row: a list or Yes/No is chosen, any other value entered.
pub(crate) fn verb(row: &str) -> &'static str {
    if CHOICES.iter().any(|(r, _, _)| *r == row) || CHOSEN_ROWS.contains(&row) {
        "Choose"
    } else {
        "Enter"
    }
}

/// A row's value as Global Settings shows it: a choice's words, Yes or No.
pub(crate) fn value_text(row: &str, value: &Value) -> String {
    match value {
        Value::Bool(true) => "Yes".to_string(),
        Value::Bool(false) => "No".to_string(),
        Value::String(text) => CHOICES
            .iter()
            .find(|(key, stored, _)| *key == row && stored == text)
            .map_or_else(|| text.clone(), |(_, _, words)| (*words).to_string()),
        other => other.to_string(),
    }
}

/// The editor's field labels (`field_labels.json`, which the editor's `FIELD_LABELS` reads), as
/// running text: a capitalised word goes lower case; "U-value" and acronyms stay.
static EDITOR_WORDS: std::sync::LazyLock<Vec<(String, String)>> = std::sync::LazyLock::new(|| {
    let labels: serde_json::Map<String, Value> =
        serde_json::from_str(include_str!("field_labels.json")).expect("field labels");
    labels
        .into_iter()
        .map(|(key, label)| (key, running_text(label.as_str().expect("a label is text"))))
        .collect()
});

/// A label in running text, as the editor's `plainLabel` writes it.
fn running_text(label: &str) -> String {
    let chars: Vec<char> = label.chars().collect();
    chars
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let start = i == 0 || !chars[i - 1].is_alphanumeric();
            let lower_next = chars.get(i + 1).is_some_and(|n| n.is_lowercase());
            if start && c.is_uppercase() && lower_next {
                c.to_ascii_lowercase()
            } else {
                *c
            }
        })
        .collect()
}

/// `field_words` where a sentence starts with them: "Free area height".
pub(crate) fn field_words_at_start(key: &str) -> String {
    let words = field_words(key);
    let mut chars = words.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

/// Model fields the editor does not label whose words in a message are not their key with spaces:
/// the words the editor uses for them elsewhere.
const FIELD_WORDS: &[(&str, &str)] = &[
    ("c", "constant c"),
    ("c_per_m", "constant c per metre"),
    ("livingroom_area", "living room area"),
    ("mass_distribution_class", "mass distribution"),
    ("mid_height_air_flow_path", "mid height air flow path"),
    ("orientation360", "orientation"),
    ("restofdwelling_area", "rest of dwelling area"),
    ("sup_air_flw_ctrl", "supply air flow control"),
    ("sup_air_temp_ctrl", "supply air temperature control"),
    ("u_value", "U-value"),
    // Schema keys that do not split into plain words.
    ("A", "coefficient A"),
    ("B", "coefficient B"),
    ("EnergySupply_aux", "auxiliary energy supply"),
    ("SFP", "specific fan power"),
    ("heat_transfer_rate_W_per_K", "heat transfer rate"),
];

/// A model field or Metadata row in a message's words: its entry above, a row's label in
/// running text, else its key split into lower-case words at its underscores and capitals
/// (`ColdWaterSource` reads "cold water source"), as the editor starts a label from the key
/// where it has none. A key never reaches the message.
pub(crate) fn field_words(key: &str) -> String {
    if let Some((_, words)) = EDITOR_WORDS.iter().find(|(k, _)| k == key) {
        return words.clone();
    }
    if let Some((_, words)) = FIELD_WORDS.iter().find(|(k, _)| *k == key) {
        return (*words).to_string();
    }
    match label(key) {
        Ok(label) if !label.starts_with("Part ") && !label.starts_with("SAP ") => {
            label[..1].to_lowercase() + &label[1..]
        }
        Ok(label) => label.to_string(),
        Err(_) => key
            .split('_')
            .flat_map(camel_words)
            .collect::<Vec<_>>()
            .join(" "),
    }
}

/// A stored value (a fuel, a construction type) in a message's words: its underscores as spaces
/// (`mains_gas` reads "mains gas"). The one place a value's words are made; a field's name is
/// [`field_words`].
pub(crate) fn value_words(value: &str) -> String {
    value.replace('_', " ")
}

/// One key segment split at its capitals: a capitalised word goes lower case, an acronym
/// ("HW", "SFP") stays ("ColdWaterSource" reads "cold water source").
fn camel_words(segment: &str) -> Vec<String> {
    let chars: Vec<char> = segment.chars().collect();
    let mut words: Vec<String> = Vec::new();
    let mut word = String::new();
    for (i, &c) in chars.iter().enumerate() {
        let after_small = i > 0 && !chars[i - 1].is_ascii_uppercase();
        let ends_acronym = i > 0
            && chars[i - 1].is_ascii_uppercase()
            && chars.get(i + 1).is_some_and(|n| n.is_ascii_lowercase());
        if c.is_ascii_uppercase() && (after_small || ends_acronym) && !word.is_empty() {
            words.push(std::mem::take(&mut word));
        }
        word.push(c);
    }
    if !word.is_empty() {
        words.push(word);
    }
    words
        .into_iter()
        .map(|w| {
            if w.len() > 1 && w.chars().all(|c| !c.is_ascii_lowercase()) {
                w
            } else {
                w.to_lowercase()
            }
        })
        .collect()
}

/// A model section a message names, in words.
pub(crate) fn section_words(section: &str) -> &'static str {
    match section {
        "SpaceHeatSystem" => "space heating",
        "SpaceCoolSystem" => "space cooling",
        "HeatSourceWet" => "heat source",
        "HotWaterSource" => "hot water source",
        other => unreachable!("no words for section {other}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every Metadata row a message can name has a label, so `E_NO_LABEL` (an app fault) never
    /// reaches the assessor.
    #[test]
    fn every_row_a_message_names_has_a_label() {
        let profiles = [
            crate::ModelProfile::Core,
            crate::ModelProfile::Fhs,
            crate::ModelProfile::Epc,
        ];
        let rows = profiles
            .iter()
            .flat_map(|profile| {
                profile
                    .required_metadata_rows()
                    .iter()
                    .chain(profile.desnz_default_rows())
                    .chain(profile.existing_building_optional_rows())
            })
            .copied()
            .chain(crate::epc_products::SETTING_ROWS)
            .chain(
                crate::epc_mappings::APPLIANCE_PRESENCE
                    .iter()
                    .map(|(_, row, _)| *row),
            );
        let unlabelled: Vec<&str> = rows.filter(|row| label(row).is_err()).collect();
        assert!(unlabelled.is_empty(), "{unlabelled:?}");
        assert!(label("NoSuchRow").is_err_and(|e| e.is_app_fault()));
    }

    /// The `'key': 'label'` entries of the TS object literal `name` in `source`.
    fn ts_entries(source: &str, name: &str) -> Vec<(String, String)> {
        let start = source.find(name).expect(name);
        let body = &source[start..];
        let body = &body[body.find('{').unwrap() + 1..];
        let mut depth = 1;
        let end = body
            .char_indices()
            .find(|(_, c)| {
                match c {
                    '{' => depth += 1,
                    '}' => depth -= 1,
                    _ => {}
                }
                depth == 0
            })
            .unwrap()
            .0;
        let mut out = Vec::new();
        let mut row = String::new();
        // Split on commas and line ends outside quotes: a label can hold a comma ('LPG, bulk').
        let mut quote = None;
        let parts = body[..end].split(|c: char| {
            match (quote, c) {
                (None, '\'' | '"') => quote = Some(c),
                (Some(q), c) if c == q => quote = None,
                _ => {}
            }
            quote.is_none() && (c == ',' || c == '\n')
        });
        for part in parts {
            let Some((key, label)) = part.split_once(':') else {
                continue;
            };
            let unquote = |s: &str| s.trim().trim_matches(['\'', '"']).to_string();
            let key = unquote(key);
            let label = label.trim();
            if let Some(inner) = label.strip_prefix('{') {
                row = key;
                let (inner_key, inner_label) = inner.split_once(':').unwrap();
                out.push((
                    format!("{row}/{}", unquote(inner_key)),
                    unquote(inner_label),
                ));
            } else {
                let label = unquote(label.trim_end_matches('}').trim());
                if label.is_empty() {
                    continue;
                }
                let key = if row.is_empty() {
                    key
                } else {
                    format!("{row}/{key}")
                };
                out.push((key, label));
                if part.contains('}') {
                    row.clear();
                }
            }
        }
        out
    }

    #[test]
    fn labels_match_the_editor() {
        let ts =
            include_str!("../../../packages/geometry-editor/src/lib/globalSettingsValidation.ts");
        let mut editor = ts_entries(ts, "METADATA_INPUT_LABELS: Readonly");
        let mut ours: Vec<(String, String)> = METADATA_INPUTS
            .iter()
            .map(|(k, l)| (k.to_string(), l.to_string()))
            .collect();
        editor.sort();
        ours.sort();
        assert_eq!(ours, editor);
    }

    #[test]
    fn other_inputs_match_the_editor() {
        let ts =
            include_str!("../../../packages/geometry-editor/src/lib/globalSettingsValidation.ts");
        let editor = ts_entries(ts, "UNREAD_ONLY_INPUT_LABELS: Readonly");
        for (row, label) in OTHER_INPUTS {
            assert!(
                editor.contains(&(row.to_string(), label.to_string())),
                "{row}"
            );
        }
    }

    #[test]
    fn every_row_a_profile_asks_for_has_a_label() {
        use crate::ModelProfile;
        for profile in [ModelProfile::Core, ModelProfile::Fhs, ModelProfile::Epc] {
            for row in profile
                .required_metadata_rows()
                .iter()
                .chain(profile.desnz_default_rows())
                .chain(profile.existing_building_optional_rows())
            {
                assert!(label(row).is_ok(), "{profile:?} {row}");
            }
        }
        for row in crate::epc_products::SETTING_ROWS.iter().chain(
            crate::epc_mappings::APPLIANCE_PRESENCE
                .iter()
                .map(|(_, row, _)| row),
        ) {
            assert!(label(row).is_ok(), "{row}");
        }
        assert!(label("NotARow").is_err());
    }

    #[test]
    fn chosen_rows_match_the_editor() {
        let ts =
            include_str!("../../../packages/geometry-editor/src/lib/globalSettingsValidation.ts");
        // The quoted names in the first [...] after each set's declaration.
        let mut editor: Vec<&str> = [
            "const TARGET_INPUT_ROWS",
            "const YES_NO_SETTINGS",
            "const OTHER_LIST_SETTINGS",
        ]
        .iter()
        .flat_map(|decl| {
            let body = &ts[ts.find(decl).expect(decl)..];
            let body = &body[body.find('[').unwrap() + 1..];
            body[..body.find(']').unwrap()]
                .split('\'')
                .skip(1)
                .step_by(2)
        })
        .collect();
        let mut ours: Vec<&str> = CHOSEN_ROWS
            .iter()
            .copied()
            .filter(|row| !row.starts_with("Product_"))
            .collect();
        editor.sort();
        ours.sort();
        assert_eq!(ours, editor);
    }

    #[test]
    fn choices_match_the_editor() {
        let ts =
            include_str!("../../../packages/geometry-editor/src/lib/globalSettingsFormRows.ts");
        let mut editor = ts_entries(ts, "GLOBAL_SETTINGS_CHOICES = {");
        let mut ours: Vec<(String, String)> = CHOICES
            .iter()
            .map(|(row, value, words)| (format!("{row}/{value}"), words.to_string()))
            .collect();
        editor.sort();
        ours.sort();
        assert_eq!(ours, editor);
    }

    #[test]
    fn every_field_the_schemas_require_reads_as_words() {
        assert_eq!(field_words("ColdWaterSource"), "cold water source");
        assert_eq!(field_words("SFP_in_use_factor"), "SFP in use factor");
        let mut keys = std::collections::BTreeSet::new();
        fn required(value: &Value, keys: &mut std::collections::BTreeSet<String>) {
            match value {
                Value::Object(map) => {
                    if let Some(Value::Array(names)) = map.get("required") {
                        keys.extend(names.iter().filter_map(Value::as_str).map(str::to_string));
                    }
                    map.values().for_each(|v| required(v, keys));
                }
                Value::Array(items) => items.iter().for_each(|v| required(v, keys)),
                _ => {}
            }
        }
        for schema in [
            include_str!("../../../data/schemas/hem_epc_orchestrator_input.schema.json"),
            include_str!("../../../data/schemas/input_fhs.schema.json"),
            include_str!("../../../data/schemas/core-input.schema.json"),
        ] {
            required(&serde_json::from_str::<Value>(schema).unwrap(), &mut keys);
        }
        // Not the key itself (unless it is one plain word), no underscore and no capital after a
        // small letter (camel case). An acronym the editor shows ("HIU location") stays.
        let keyish = |key: &str, words: &str| {
            (words == key && key.chars().any(|c| c.is_ascii_uppercase() || c == '_'))
                || words.contains('_')
                || words
                    .as_bytes()
                    .windows(2)
                    .any(|w| w[0].is_ascii_lowercase() && w[1].is_ascii_uppercase())
        };
        let leaks: Vec<_> = keys
            .iter()
            .map(|key| (key, field_words(key)))
            .filter(|(key, words)| keyish(key, words))
            .map(|(key, words)| format!("{key} -> {words}"))
            .collect();
        assert!(leaks.is_empty(), "{leaks:#?}");
    }

    #[test]
    fn a_field_the_editor_labels_reads_as_its_label() {
        // Not its key split into words ("is heat network").
        assert_eq!(field_words("is_heat_network"), "heat network");
        assert_eq!(field_words("u_value"), "U-value");
        // One copy of a label: no entry here for a key the editor labels.
        let copies: Vec<_> = FIELD_WORDS
            .iter()
            .filter(|(key, _)| EDITOR_WORDS.iter().any(|(k, _)| k == key))
            .map(|(key, _)| *key)
            .collect();
        assert!(copies.is_empty(), "{copies:?}");
    }

    /// Every schema field a message can name reads as words: no underscore, no camel-case key and
    /// no abbreviation an assessor would have to decode (the editor's `fieldLabelCensus.test.ts`
    /// holds its labels to the same list). A key that fails gets its label in
    /// `field_labels.json`, which the editor reads too.
    #[test]
    fn every_schema_field_reads_as_words() {
        // One list for the converter and the editor (`fieldLabelCensus.test.ts`).
        let rules: Value =
            serde_json::from_str(include_str!("../tests/message_rules/abbreviations.json"))
                .expect("the abbreviations list");
        let list = |key: &str| -> Vec<String> {
            rules[key]
                .as_array()
                .expect("a list")
                .iter()
                .map(|w| w.as_str().expect("a word").to_lowercase())
                .collect()
        };
        let (abbreviations, terms) = (list("abbreviations"), list("terms"));
        fn keys(node: &Value, out: &mut std::collections::BTreeSet<String>) {
            match node {
                Value::Object(map) => {
                    if let Some(Value::Object(properties)) = map.get("properties") {
                        out.extend(properties.keys().filter(|k| !k.contains(' ')).cloned());
                    }
                    map.values().for_each(|v| keys(v, out));
                }
                Value::Array(items) => items.iter().for_each(|v| keys(v, out)),
                _ => {}
            }
        }
        let mut all = std::collections::BTreeSet::new();
        for schema in [
            include_str!("../../../data/schemas/input_fhs.schema.json"),
            include_str!("../../../data/schemas/hem_epc_orchestrator_input.schema.json"),
        ] {
            keys(&serde_json::from_str(schema).expect("a schema"), &mut all);
        }
        let bad: Vec<String> = all
            .iter()
            .map(|key| (key, field_words(key)))
            .filter(|(_, words)| !terms.contains(&words.to_lowercase()))
            .filter(|(_, words)| {
                words.contains('_')
                    || words
                        .split(|c: char| !c.is_alphanumeric())
                        .any(|w| abbreviations.contains(&w.to_lowercase()))
            })
            .map(|(key, words)| format!("{key} -> {words}"))
            .collect();
        assert!(bad.is_empty(), "{} keys:\n{}", bad.len(), bad.join("\n"));
    }

    #[test]
    fn values_read_as_the_form_shows_them() {
        assert_eq!(
            value_text("Ventilation_terrain_class", &Value::from("OpenField")),
            "Open field"
        );
        assert_eq!(value_text("PartGcompliance", &Value::Bool(false)), "No");
        assert_eq!(value_text("Ventilation_altitude", &Value::from(12)), "12");
    }
}

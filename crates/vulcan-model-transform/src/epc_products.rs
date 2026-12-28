// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! HEM Database products for HEM:EPC full input. The host passes the product CSVs its target
//! pins (`TransformRequest::product_data`, already checked against the target's
//! `productDataSha256`); the converter reads them here and never holds a copy of its own.

use crate::finalization::SchemaOmission;
use crate::{
    json_pointer, DefaultSource, ModelProfile, ProductCandidate, ProductSlot, ProductSource,
    ValidationError,
};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

pub type ProductData = BTreeMap<String, String>;

/// The key under which a child row records the table it came from.
pub const CHILD_TABLE: &str = "_table";

pub(crate) type Row = BTreeMap<String, String>;

/// One `ProductIdentification` row joined to its technology table row and that row's
/// child rows (test data, sub heat networks, a room heater's back boiler).
#[derive(Debug, Clone)]
pub struct Product {
    pub id: u64,
    /// `ProductIdentification.technologyType`, for example "Column Radiator".
    pub technology_type: String,
    /// Brand, model name and qualifier, as an assessor would recognise the product.
    pub label: String,
    /// The technology table (CSV file stem) holding the product's data: its product class.
    /// Empty for a listed product with no data row (four electric room heaters in 1.0.0a10).
    pub table: String,
    pub fields: Row,
    pub children: Vec<Row>,
}

impl Product {
    /// The product in a list of products. Storage heaters share a name, so each states what its rating label does.
    fn list_label(&self) -> String {
        if self.table != "StorageHeater" {
            return self.label.clone();
        }
        let number = |field: &str| crate::builder::parse_finite(self.fields.get(field)?);
        let rounded = |v: f64| (v * 100.0).round() / 100.0;
        match (
            number("storage_capacity"),
            number("pwr_in"),
            number("output_power"),
        ) {
            (Some(store), Some(input), Some(output)) => format!(
                "{}, {} kWh, {} kW in, {} kW out{}",
                self.label,
                rounded(store),
                rounded(input),
                rounded(output),
                number("fan_pwr").map_or(String::new(), |fan| format!(", fan {} W", rounded(fan))),
            ),
            _ => self.label.clone(),
        }
    }

    /// True when the product's own row, or one of its child rows, has `field` equal to `value`.
    pub fn has(&self, field: &str, value: &str) -> bool {
        self.fields.get(field).map(String::as_str) == Some(value)
            || self
                .children
                .iter()
                .any(|row| row.get(field).map(String::as_str) == Some(value))
    }
}

#[derive(Debug, Clone, Default)]
pub struct ProductDatabase {
    pub products: BTreeMap<u64, Product>,
    /// `WeatherCompensationCurve` IDs and their gradients.
    pub weather_curves: BTreeMap<u64, f64>,
}

/// Tables of reference values with no product rows.
const REFERENCE_TABLES: &[&str] = &[
    "BoilerDefaults",
    "HeatPumpSingleValueDefaults",
    "HeatingControlRequirements",
    "HemDatabaseVersion",
    "HotWaterOnlyInUseFactors",
    "MVInUseFactors",
    "Manufacturer",
    "WeatherCompensationCurve",
];

/// The data has no escaped quotes and no line breaks inside a field.
fn split_line(line: &str) -> Vec<String> {
    let mut cells = vec![String::new()];
    let mut quoted = false;
    for c in line.chars() {
        match c {
            '"' => quoted = !quoted,
            ',' if !quoted => cells.push(String::new()),
            _ => cells.last_mut().unwrap().push(c),
        }
    }
    cells
}

pub(crate) fn rows(text: &str) -> Vec<Row> {
    let mut lines = text.lines().filter(|l| !l.trim().is_empty());
    // `WarmAirElectric.csv` prefixes each header with its table name.
    let header: Vec<String> = lines
        .next()
        .map(split_line)
        .unwrap_or_default()
        .into_iter()
        .map(|h| h.rsplit('.').next().unwrap_or_default().to_string())
        .collect();
    lines
        .map(|line| header.iter().cloned().zip(split_line(line)).collect())
        .collect()
}

impl ProductDatabase {
    pub fn parse(files: &ProductData) -> Result<Self, String> {
        let table = |name: &str| {
            files
                .get(&format!("{name}.csv"))
                .map(|text| rows(text))
                .ok_or_else(|| format!("The product data has no {name}.csv."))
        };
        let mut products = BTreeMap::new();
        for row in table("ProductIdentification")? {
            let id = crate::builder::parse_number::<u64>(&row["ID"]).ok_or_else(|| {
                format!(
                    "The product data lists a product ID '{}', which is not a number.",
                    row["ID"]
                )
            })?;
            let label = [&row["brandName"], &row["modelName"], &row["modelQualifier"]]
                .into_iter()
                .filter(|v| !v.is_empty() && !v.eq_ignore_ascii_case("null"))
                .cloned()
                .collect::<Vec<_>>()
                .join(" ");
            if products.contains_key(&id) {
                return Err(format!("The product data lists product {id} twice."));
            }
            products.insert(
                id,
                Product {
                    id,
                    technology_type: row["technologyType"].clone(),
                    label,
                    table: String::new(),
                    fields: Row::new(),
                    children: Vec::new(),
                },
            );
        }
        for (file, text) in files {
            let name = file.trim_end_matches(".csv");
            if name == "ProductIdentification" || REFERENCE_TABLES.contains(&name) {
                continue;
            }
            // A back boiler row extends the room heater product it is fitted to.
            let child =
                name.ends_with("TestData") || ["SubheatNetworks", "BackBoiler"].contains(&name);
            for row in rows(text) {
                let id = row
                    .get("productID")
                    .and_then(|v| crate::builder::parse_number::<u64>(v));
                // A heat network is identified by its own table; ProductIdentification omits it.
                if let (Some(id), "HeatNetworks") = (id, name) {
                    products.entry(id).or_insert_with(|| Product {
                        id,
                        technology_type: "Heat Network".into(),
                        label: row["communityHeatNetworkName"].clone(),
                        table: String::new(),
                        fields: Row::new(),
                        children: Vec::new(),
                    });
                }
                let product = id.and_then(|id| products.get_mut(&id)).ok_or_else(|| {
                    format!(
                        "The product data file {file} names product '{}', which its product list does not hold.",
                        row.get("productID").map_or("", String::as_str)
                    )
                })?;
                if child {
                    let mut row = row;
                    row.insert(CHILD_TABLE.into(), name.to_string());
                    product.children.push(row);
                } else if product.table.is_empty() {
                    product.table = name.to_string();
                    product.fields = row;
                } else {
                    return Err(format!(
                        "HEM Database product {} is in both the {} and {name} tables.",
                        product.id, product.table
                    ));
                }
            }
        }
        let weather_curves = table("WeatherCompensationCurve")?
            .into_iter()
            .map(|row| {
                match (
                    crate::builder::parse_number(&row["ID"]),
                    crate::builder::parse_finite(&row["Gradient"]),
                ) {
                    (Some(id), Some(gradient)) => Ok((id, gradient)),
                    _ => Err(format!(
                        "Weather compensation curve '{}' in the HEM Database has no numeric ID and gradient.",
                        row["ID"]
                    )),
                }
            })
            .collect::<Result<_, String>>()?;
        Ok(Self {
            products,
            weather_curves,
        })
    }

    pub fn in_table<'a>(&'a self, table: &'a str) -> impl Iterator<Item = &'a Product> + 'a {
        self.products.values().filter(move |p| p.table == table)
    }
}

// ---------------------------------------------------------------------------------------------
// Resolver: which product each system that needs one carries.
//
// Order: a product picked on the element (`product_id` in its row's `extra_json`), then a
// model setting (radiators and UFH only), then an automatic rule. An automatic rule exists
// only where DESNZ defines the default or the pinned data holds a single product for the
// type; every other system fails until the user picks. Each rule carries a one-line marking.

/// Model settings: CSV Metadata rows. Never HEM input, never code constants.
pub(crate) const RADIATOR_SETTING: &str = "Product_radiator";
pub(crate) const UFH_SETTING: &str = "Product_ufh";
pub(crate) const RADIATOR_LENGTH_SETTING: &str = "Product_radiator_length";

/// A product setting as the editor's space heating panel names it (`HemEmitterDefaults.tsx`).
pub(crate) fn setting_label(setting: &str) -> String {
    let (_, label) = crate::metadata_labels::PRODUCT_SETTINGS
        .iter()
        .find(|(row, _)| *row == setting)
        .expect("a product setting");
    // In running text, as the editor's `plainLabel` writes it.
    label[..1].to_lowercase() + &label[1..]
}
pub(crate) const SETTING_ROWS: [&str; 3] = [RADIATOR_SETTING, UFH_SETTING, RADIATOR_LENGTH_SETTING];

/// Radiator length descriptors and lengths (m), DESNZ-defined; medium is DESNZ's default
/// descriptor.
const RADIATOR_LENGTHS: [(&str, f64); 3] = [("small", 0.6), ("medium", 0.9), ("large", 1.2)];

#[derive(Debug, Default, Clone)]
pub(crate) struct Settings {
    pub radiator: Option<u64>,
    pub ufh: Option<u64>,
    /// The stated descriptor; None uses DESNZ's default, medium.
    pub radiator_length: Option<&'static str>,
}

impl Settings {
    /// Reads the settings from Metadata values (`value(name)`); a value that is not one is an
    /// error naming the row.
    pub(crate) fn read(
        value: impl Fn(&str) -> Option<Value>,
        errors: &mut Vec<ValidationError>,
    ) -> Self {
        let text = |name: &str| {
            value(name).map(|v| match v {
                Value::String(s) => s.trim().to_string(),
                other => other.to_string(),
            })
        };
        let mut id = |name: &str| {
            let raw = text(name)?;
            let parsed = crate::builder::parse_number::<u64>(&raw);
            if parsed.is_none() {
                errors.push(error(
                    "E_PRODUCT_SETTING",
                    "/Metadata".into(),
                    format!(
                        "The {} is '{raw}'. Enter a HEM Database product ID.",
                        setting_label(name)
                    ),
                ));
            }
            parsed
        };
        let radiator = id(RADIATOR_SETTING);
        let ufh = id(UFH_SETTING);
        let radiator_length = text(RADIATOR_LENGTH_SETTING).and_then(|raw| {
            let found = RADIATOR_LENGTHS
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(&raw));
            if found.is_none() {
                errors.push(error(
                    "E_PRODUCT_SETTING",
                    "/Metadata".into(),
                    format!(
                        "The {} is '{raw}'. Choose small, medium or large.",
                        setting_label(RADIATOR_LENGTH_SETTING)
                    ),
                ));
            }
            found.map(|(name, _)| *name)
        });
        Self {
            radiator,
            ufh,
            radiator_length,
        }
    }
}

impl Settings {
    /// A radiator with no drawn length: DESNZ's length for the model's descriptor (medium
    /// unless the setting states one), times its unit count, and the notice saying so.
    pub(crate) fn radiator_length(&self, row: &str, units: f64) -> (f64, SchemaOmission) {
        let descriptor = self.radiator_length.unwrap_or("medium");
        let length = RADIATOR_LENGTHS
            .iter()
            .find(|(d, _)| *d == descriptor)
            .unwrap()
            .1;
        let source = if self.radiator_length.is_some() {
            "Radiator length when not drawn, on its space heating".to_string()
        } else {
            "the default; set Radiator length when not drawn on its space heating to small, medium or large".to_string()
        };
        let each = if units > 1.0 {
            format!(" per unit, {} m for {units} units", length * units)
        } else {
            String::new()
        };
        let message = format!("Radiator '{row}' is not drawn as a line (or its line is still the one it was added with) and states no length, so it uses {length} m{each}, the length for a {descriptor} radiator ({source}).");
        (
            length * units,
            notice(&json_pointer(&["Wet Emitters", row, "length"]), message),
        )
    }
}

fn error(code: &str, path: String, message: String) -> ValidationError {
    ValidationError {
        row_path: None,
        code: code.into(),
        path,
        message,
        schema_path: None,
        keyword: None,
        setting: None,
        alternatives: Vec::new(),
        fix: None,
    }
}

fn notice(path: &str, message: String) -> SchemaOmission {
    SchemaOmission {
        row_path: None,
        condition: None,
        label: None,
        code: crate::target_mappings::TARGET_INPUT_WARNING.into(),
        path: path.into(),
        message,
    }
}

/// HEM Core's highest emitter temperature for a direct electric heater (°C, its
/// `MAX_TEMPERATURE_TOUCHABLE`).
const HEATER_EMITTER_MAX_C: f64 = 75.0;
/// The room temperature the output is read at (°C): a typical room temperature.
const HEATER_ROOM_C: f64 = 20.0;

/// The notice for a direct electric heater whose rated power is above its product's output
/// (method-note: epc-direct-heater-output). The Orchestrator takes the product's absolute `c`
/// and `n` and does not scale them by the rated power, so the heater gives at most
/// c·(75 − 20)^n kW.
fn heater_output_cap(product: &Product, heater: &Map<String, Value>, who: &str) -> Option<String> {
    let field = |f: &str| {
        product
            .fields
            .get(f)
            .and_then(|v| crate::builder::parse_finite(v))
    };
    let cap = field("c")? * (HEATER_EMITTER_MAX_C - HEATER_ROOM_C).powf(field("n")?);
    let rated = heater.get("rated_power").and_then(Value::as_f64)?;
    (rated > cap).then(|| format!("{who} states {rated} kW. HEM:EPC gives a direct electric heater at most about {cap:.1} kW of heat, so the rest of the heat demand is not met."))
}

// method-note: epc-storage-manual-charge
/// The notice for a storage heater product with manual charge control (the pinned data's standard
/// storage heaters, `StorageHeater.control_type`). The Orchestrator takes the control logic from
/// the product, and the EPC wrapper charges a manual heater to full every night of the year
/// (`preprocessing/controls.py`: a 365-day off-peak schedule at charge level 1, no charge cut), so
/// the home gets the whole charge every day, whatever its heat demand (E144). The live check shows
/// the notice on the heater's product, where the assessor chooses it.
fn storage_charge_notice(product: &Product, who: &str) -> Option<String> {
    product
        .fields
        .get("control_type")
        .is_some_and(|c| c.eq_ignore_ascii_case("manual"))
        .then(|| format!("{who} has manual charge control. HEM:EPC charges a manual storage heater fully every night, in summer too, so the summer temperatures and the electricity use come out high."))
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Rule {
    /// The one product of `table` that has `filter`.
    Auto {
        table: &'static str,
        filter: Option<(&'static str, String)>,
    },
    /// The user picks a product of one of `tables`; `ask` says what. `filter` narrows the
    /// products the message lists; `setting` names the model setting that can pick once.
    Pick {
        tables: &'static [&'static str],
        filter: Option<(&'static str, String)>,
        ask: String,
        setting: Option<&'static str>,
    },
}

const HEAT_PUMP_TABLES: &[&str] = &[
    "AirSourceHeatPump",
    "GroundSourceHeatPump",
    "WaterSourceHeatPump",
    "ExhaustAirMevHeatPump",
    "ExhaustAirMvhrHeatPump",
    "ExhaustAirMixedHeatPump",
    "HybridHeatPump",
    "BoosterHeatPump",
];

/// A technology type in a sentence: "Air Source Heat Pump" is "air source heat pump", and an
/// acronym or a mixed-case word ("MVHR", "DryCore") stays as it is.
fn kind_words(kind: &str) -> String {
    kind.split(' ')
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) if chars.clone().all(char::is_lowercase) => {
                    first.to_lowercase().chain(chars).collect()
                }
                _ => word.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// A rule's filter in words: "sink type air", "WWHRS configuration B". One arm for each filter a
/// rule states (`rule_for`); a new filter field needs its words here.
fn filter_words(field: &str, value: &str) -> String {
    match field {
        // A configuration is a letter (A, B, C), as the WWHRS product names it.
        "systemType" => format!("WWHRS configuration {value}"),
        "sinkType" => format!("sink type {}", value.to_lowercase()),
        "fuel" => format!("fuel {}", crate::metadata_labels::value_words(value)),
        CHILD_TABLE => format!("type {}", crate::metadata_labels::field_words(value)),
        other => unreachable!("no words for product filter field '{other}'"),
    }
}

fn auto(table: &'static str) -> Option<Rule> {
    Some(Rule::Auto {
        table,
        filter: None,
    })
}

fn pick(tables: &'static [&'static str], ask: impl Into<String>) -> Option<Rule> {
    Some(Rule::Pick {
        tables,
        filter: None,
        ask: ask.into(),
        setting: None,
    })
}

/// A system type with no default product: it fails, naming the system, unless picked.
fn no_default(tables: &'static [&'static str], what: &str) -> Option<Rule> {
    pick(
        tables,
        format!("pick the {what} product on the system: there is no default"),
    )
}

fn text<'a>(system: &'a Map<String, Value>, field: &str) -> &'a str {
    system
        .get(field)
        .and_then(Value::as_str)
        .unwrap_or_default()
}

/// The rule for one product slot: `pattern` is the `PRODUCT_SLOTS` path, `kind` the system's
/// discriminator value, `name` its key in the model. None: no rule (a gap the coverage test
/// rejects).
pub(crate) fn rule(
    pattern: &str,
    kind: &str,
    name: &str,
    system: &Map<String, Value>,
    model: &Value,
) -> Option<Rule> {
    match (pattern, kind) {
        // Our interpretation would be needed to tell condensing from non-condensing, so the
        // user picks (an open question). The candidates listed follow the model's own facts.
        // The Orchestrator substitutes a regular, range cooker or combi product into `Boiler`
        // (`HeatSourceWetBoilerProduct.__product_models__`), whatever it heats: only combi boiler
        // hot water narrows the list.
        ("HeatSourceWet/*", "Boiler") => {
            let combi = feeds_combi_hot_water(name, model);
            let fuel = model["EnergySupply"][text(system, "EnergySupply")]["fuel"]
                .as_str()
                .map(|fuel| if fuel.starts_with("LPG") { "LPG_bulk" } else { fuel })
                .unwrap_or_default()
                .to_string();
            // The products listed follow the fuel: with none chosen the list is empty (see
            // `resolve_products`).
            Some(Rule::Pick {
                tables: if combi { &["CombiBoiler"] } else { &["RegularBoiler", "CookerBoiler", "CombiBoiler"] },
                ask: format!("pick the {} product, condensing or non-condensing", if combi { "combi boiler" } else { "combi, regular or range cooker boiler" }),
                filter: Some(("fuel", fuel)),
                setting: None,
            })
        }
        ("HeatSourceWet/*", "BackBoiler") => Some(Rule::Pick {
            tables: &["RoomHeater"],
            filter: Some((CHILD_TABLE, "BackBoiler".into())),
            ask: "pick its room heater with back boiler on the system: there is no default back boiler product".into(),
            setting: None,
        }),
        ("HeatSourceWet/*", "DirectElectricBoiler") => no_default(&["ElectricBoiler"], "electric boiler"),
        ("HeatSourceWet/*", "SolidFuelBoiler") => no_default(&["SolidFuelBoiler"], "solid-fuel boiler"),
        ("HeatSourceWet/*", "PrimaryThermalStore") => no_default(&["PrimaryThermalStore"], "primary thermal store"),
        // Single product for the type (DESNZ also names it).
        ("HeatSourceWet/*", "HIU") => auto("HeatInterfaceUnit"),
        // Single product for each battery type.
        ("HeatSourceWet/*", "HeatBattery") => match text(system, "battery_type") {
            "dry_core" => auto("HeatBatteryDryCore"),
            "pcm" => auto("HeatBatteryPCM"),
            _ => pick(&["HeatBatteryDryCore", "HeatBatteryPCM"], "state the battery type, or pick the heat battery product"),
        },
        ("HeatSourceWet/*", "HeatPump") => heat_pump_rule(system),
        // DESNZ: the assessor identifies the network; there is no default.
        ("HeatSourceWet/*/EnergySupply" | "HeatSourceWet/*/EnergySupply_heat_network", _) => {
            pick(&["HeatNetworks"], "choose its heat network product")
        }
        // Single product for the type.
        (
            "HeatSourceWet/*/HeatSource/*"
            | "HotWaterSource/*"
            | "HotWaterSource/*/HeatSource/*"
            | "PreHeatedWaterSource/preheated tank/HeatSource/*",
            "HeatPump_HWOnly",
        ) => auto("HotWaterOnlyHeatPump"),
        // Single product for the type.
        ("HeatSourceWarmAir/*", "WarmAirCombustion") => auto("WarmAirCombustion"),
        // With no product in the pinned data, refused (`unsupported::probes`).
        ("HeatSourceWarmAir/*", "WarmAirElectric") => no_default(&["WarmAirElectric"], "electric warm-air"),
        ("SpaceHeatSystem/*", "CombustionRoomHeater") => no_default(&["RoomHeater"], "room heater"),
        // DESNZ: the assessor selects; high heat retention or standard is a user choice and
        // capacity rounding would be our interpretation (not yet decided).
        ("SpaceHeatSystem/*", "ElecStorageHeater") => pick(&["StorageHeater"], "pick the storage heater product: high heat retention or standard, and its capacity"),
        // Single product for the type.
        ("SpaceHeatSystem/*", "InstantElecHeater") => auto("DirectElectricHeaters"),
        // DESNZ-defined (the default product) and single product.
        ("SpaceHeatSystem/*/emitters/*", "fancoil") => auto("FanCoils"),
        // DESNZ: radiators are always illustrative and categorised by type and height; the
        // assessor records both, so there is no default.
        ("SpaceHeatSystem/*/emitters/*", "radiator") => Some(Rule::Pick {
            tables: &["ConvectorRadiator"],
            filter: None,
            ask: "pick its type and height on the radiator, or set Radiator for the model on its space heating".into(),
            setting: Some(RADIATOR_SETTING),
        }),
        // DESNZ: the assessor records the system type, floor finish and system name.
        ("SpaceHeatSystem/*/emitters/*", "ufh") => Some(Rule::Pick {
            tables: &["UnderFloorHeating"],
            filter: None,
            ask: "pick its underfloor heating product on the emitter, or set Underfloor heating for the model on its space heating".into(),
            setting: Some(UFH_SETTING),
        }),
        // Single product for each type.
        ("InfiltrationVentilation/MechanicalVentilation/*", _) => match text(system, "vent_type") {
            "Centralised continuous MEV" => auto("CentralisedMev"),
            "Decentralised continuous MEV" => auto("DecentralisedMev"),
            "MVHR" => auto("CentralisedMvhr"),
            _ => pick(&["CentralisedMev", "DecentralisedMev", "CentralisedMvhr", "CentralisedMv"], "state the ventilation type, or pick the product"),
        },
        // Single product for the type.
        ("HotWaterSource/*", "SmartHotWaterTank") => auto("SmartHotWaterTank"),
        // DESNZ: the collector type is a required assessor input; nearest-coefficient matching
        // would be our interpretation (not yet decided).
        ("HotWaterSource/*/HeatSource/*" | "PreHeatedWaterSource/preheated tank/HeatSource/*", "SolarThermalSystem") => {
            pick(&["SolarThermal"], "pick the solar collector type")
        }
        // Single product for the type.
        ("HotWaterSource/*/flue_gas_heat_recovery", _) => auto("FlueGasHeatRecoverySystem"),
        // Single product for each system type (A, B, C), read from the showers it serves.
        // An air pressure shower: the database's air powered shower (one product).
        ("HotWaterDemand/Shower/*", "MixerShower") => auto("AirPoweredShowers"),
        ("WWHRS/*", "WWHRS_Instantaneous") => {
            let letters: std::collections::BTreeSet<&str> = model["HotWaterDemand"]["Shower"]
                .as_object()
                .into_iter()
                .flatten()
                .filter(|(_, shower)| shower["WWHRS"] == name)
                .filter_map(|(_, shower)| shower["WWHRS_configuration"].as_str())
                .collect();
            match letters.into_iter().collect::<Vec<_>>()[..] {
                [letter] => Some(Rule::Auto {
                    table: "InstantaneousWwhrSystem",
                    filter: Some(("systemType", letter.to_string())),
                }),
                _ => pick(&["InstantaneousWwhrSystem"], "choose the waste water heat recovery on each shower, and delete this system"),
            }
        }
        // Single product for the type.
        ("EnergySupply/*/ElectricBattery" | "EnergySupply/*/ElectricBattery/*", _) => auto("ElectricBattery"),
        // With no product in the pinned data, refused (`unsupported::probes`).
        ("Zone/*/BuildingElement/*/has_smart_air_brick", _) => pick(&["SmartAirBrick"], "pick its smart air brick product"),
        // method-note: epc-curtains-blinds
        ("Zone/*/BuildingElement/*/treatment/*", _) => pick(&["WindowShuttersBlinds"], "pick its window treatment product"),
        _ => None,
    }
}

/// Whether the boiler `name` heats combi boiler hot water, which takes only a combi product
/// (`hot_water_takes`). Hot water with no link yet counts for the model's only
/// boiler, the one boiler it can take: the products asked for are the same before and after the link.
fn feeds_combi_hot_water(name: &str, model: &Value) -> bool {
    let heat_sources = &model["HeatSourceWet"];
    let only_boiler = heat_sources
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, source)| source["type"] == "Boiler")
        .count()
        == 1;
    model["HotWaterSource"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, source)| source["type"] == "CombiBoiler")
        .any(|(_, source)| match source["HeatSourceWet"].as_str() {
            Some(link) if heat_sources.get(link).is_some() => link == name,
            _ => only_boiler,
        })
}

fn heat_pump_rule(system: &Map<String, Value>) -> Option<Rule> {
    // DESNZ gives no size rule: matching test data to the nearest size would be our
    // interpretation (a question for DESNZ), so a family of sizes is a pick.
    let size = |table: &'static str, sink: Option<&str>| {
        Some(Rule::Pick {
            tables: std::slice::from_ref(HEAT_PUMP_TABLES.iter().find(|t| **t == table).unwrap()),
            filter: sink.map(|sink| ("sinkType", sink.to_string())),
            ask: "pick the heat-pump size".into(),
            setting: None,
        })
    };
    if system.get("boiler").is_some_and(|b| !b.is_null()) {
        // Single product for the type.
        return auto("HybridHeatPump");
    }
    match (text(system, "source_type"), text(system, "sink_type")) {
        // Single product for each type.
        ("HeatNetwork", _) => auto("BoosterHeatPump"),
        ("ExhaustAirMEV", _) => auto("ExhaustAirMevHeatPump"),
        ("ExhaustAirMVHR", _) => auto("ExhaustAirMvhrHeatPump"),
        ("ExhaustAirMixed", _) => auto("ExhaustAirMixedHeatPump"),
        // Single product for the type (air-to-air).
        ("OutsideAir", "Air") => Some(Rule::Auto {
            table: "AirSourceHeatPump",
            filter: Some(("sinkType", "Air".into())),
        }),
        ("OutsideAir", _) => size("AirSourceHeatPump", Some("Water")),
        ("Ground", _) => size("GroundSourceHeatPump", None),
        ("WaterGround" | "WaterSurface", _) => size("WaterSourceHeatPump", None),
        _ => pick(HEAT_PUMP_TABLES, "state the heat pump's source type"),
    }
}

impl Rule {
    fn tables(&self) -> &[&'static str] {
        match self {
            Rule::Auto { table, .. } => std::slice::from_ref(table),
            Rule::Pick { tables, .. } => tables,
        }
    }

    fn filter(&self) -> Option<&(&'static str, String)> {
        match self {
            Rule::Auto { filter, .. } | Rule::Pick { filter, .. } => filter.as_ref(),
        }
    }

    /// Whether the rule narrows its tables by a fact of the model (a boiler's fuel).
    pub(crate) fn has_filter(&self) -> bool {
        self.filter().is_some()
    }

    /// Names the rule's products: its tables and filter.
    fn key(&self) -> String {
        let tables = self.tables().join("+");
        match self.filter() {
            Some((field, value)) => format!("{tables} {field}={value}"),
            None => tables,
        }
    }

    /// Products of the rule's tables that have its filter.
    pub(crate) fn candidates<'a>(&'a self, db: &'a ProductDatabase) -> Vec<&'a Product> {
        db.products
            .values()
            .filter(|p| self.tables().contains(&p.table.as_str()))
            .filter(|p| self.filter().is_none_or(|(f, v)| p.has(f, v)))
            .collect()
    }
}

/// Fills every product slot of the converted model (see the module order above) and states
/// each radiator's length. Returns one `ProductSlot` per system that needs a product.
pub(crate) fn resolve_products(
    model: &mut Value,
    db: &ProductDatabase,
    settings: &Settings,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
    candidates: &mut BTreeMap<String, Vec<ProductCandidate>>,
) -> Vec<ProductSlot> {
    let snapshot = model.clone();
    let hemie = crate::takes_hemie_form(ModelProfile::Epc, snapshot["IsExistingBuilding"] == true);
    let refused = crate::unsupported::choices(hemie, db);
    let mut slots = Vec::new();
    // Emitters with no product of their own that a model setting would give one, by heating
    // system and setting; and the groups where an emitter picks its own.
    let mut unpicked: BTreeMap<(String, &'static str), Vec<ValidationError>> = BTreeMap::new();
    let mut own_picks = std::collections::BTreeSet::new();
    let mut untested = Vec::new();
    for slot_rule in crate::epc_mappings::PRODUCT_SLOTS {
        let mut found = Vec::new();
        crate::epc_mappings::collect(model, slot_rule.path, Vec::new(), &mut found);
        for (segments, system) in found {
            let Some(object) = system.as_object_mut() else {
                continue;
            };
            let kind = ["type", "wet_emitter_type", "vent_type"]
                .into_iter()
                .map(|f| text(object, f))
                .find(|v| !v.is_empty())
                .unwrap_or_default()
                .to_string();
            if slot_rule
                .requires
                .is_some_and(|(f, values)| !values.contains(&text(object, f)))
                || slot_rule
                    .inline
                    .is_some_and(|(f, values)| values.contains(&text(object, f)))
            {
                continue;
            }
            // An existing building's direct electric boiler takes a product or, with none, its
            // HEMIE descriptors (size category or rated power), which `hemie_systems` requires.
            let optional = hemie && kind == "DirectElectricBoiler";
            // A mixer shower stays inline unless it is an air pressure shower.
            let air_shower = kind == "MixerShower";
            if air_shower && object.get("allow_low_flowrate") != Some(&json!(true)) {
                continue;
            }
            let segments: Vec<&str> = segments.iter().map(String::as_str).collect();
            let path = json_pointer(&segments);
            let name = segments.last().copied().unwrap_or_default();
            let system_type = if kind.is_empty() {
                "system".to_string()
            } else {
                kind.clone()
            };
            let who = if crate::builder::parse_number::<usize>(name).is_some() {
                format!(
                    "This {}",
                    if system_type == "ufh" {
                        "underfloor heating"
                    } else {
                        system_type.as_str()
                    }
                )
            } else if let [_, _, "HeatSource", _] = segments.as_slice() {
                // A cylinder's heater has a key the assessor never sees: named as the cylinder's
                // heater ("'Hot water': its solar thermal"), as its required inputs are.
                crate::epc_mappings::required_input_owner(&segments, &kind, object).0
            } else if slot_rule.path.last() != Some(&"*") {
                // A field's slot (a unit's heat network supply, a supply's battery) is named by
                // what holds it, never by its key.
                let holder = segments[segments.len().saturating_sub(2)];
                if name == "ElectricBattery" {
                    format!(
                        "The battery on {}",
                        crate::metadata_labels::supply_label(holder)
                    )
                } else {
                    format!("'{holder}'")
                }
            } else {
                // The builder names the row the user wrote in place of the model key.
                format!("'{name}'")
            };
            let pattern = slot_rule.path.join("/");
            // A choice the target refuses outright is reported as such (`unsupported::check`).
            if crate::unsupported::refuses_slot(&refused, &pattern, &kind) {
                continue;
            }
            let Some(rule) = rule(&pattern, &kind, name, object, &snapshot) else {
                errors.push(error("E_PRODUCT_REQUIRED", path.clone(), format!("{who} needs a HEM Database product, and Vulcan has no product rule for it. Pick its product on the system.")));
                slots.push(ProductSlot {
                    path,
                    system_type,
                    product_id: None,
                    source: ProductSource::Product,
                    label: None,
                    rule: "no rule".into(),
                    technology_types: vec![],
                    default_source: None,
                    candidates: None,
                    row: None,
                    row_path: None,
                });
                continue;
            };
            let technology_types: Vec<String> = db
                .products
                .values()
                .filter(|p| rule.tables().contains(&p.table.as_str()))
                .map(|p| p.technology_type.clone())
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .collect();
            let setting = match &rule {
                Rule::Pick {
                    setting: Some(setting),
                    ..
                } => {
                    let value = if *setting == RADIATOR_SETTING {
                        settings.radiator
                    } else {
                        settings.ufh
                    };
                    value.map(|id| (id, format!("model setting {setting}")))
                }
                _ => None,
            };
            let model_setting = match &rule {
                Rule::Pick {
                    setting: Some(setting),
                    ..
                } => Some((json_pointer(&segments[..2]), *setting)),
                _ => None,
            };
            if object.get("product_id").is_some() {
                own_picks.extend(model_setting.clone());
            }
            let accepted = rule.candidates(db);
            let default_source = match &rule {
                Rule::Auto { .. } if accepted.len() == 1 => Some(DefaultSource::SingleProduct),
                Rule::Pick { .. }
                    if setting
                        .as_ref()
                        .is_some_and(|(id, _)| accepted.iter().any(|p| p.id == *id)) =>
                {
                    Some(DefaultSource::ModelSetting)
                }
                _ => None,
            };
            // A slot whose own fields change which products are refused (a room heater with a
            // flue duct) lists its products apart, so the picker shows them as it runs them.
            let held = Value::Object(object.clone());
            let stated = crate::unsupported::product_fields_stated(&refused, &held);
            let key = if stated.is_empty() {
                rule.key()
            } else {
                let fields: Vec<&str> = stated.into_iter().collect();
                format!("{} with {}", rule.key(), fields.join(","))
            };
            candidates.entry(key.clone()).or_insert_with(|| {
                accepted
                    .iter()
                    .map(|p| {
                        let radiator = |f: &str| {
                            (p.table == "ConvectorRadiator")
                                .then(|| p.fields.get(f).cloned())
                                .flatten()
                        };
                        ProductCandidate {
                            id: p.id,
                            label: p.list_label(),
                            technology_type: p.technology_type.clone(),
                            radiator_type: radiator("type")
                                .map(|code| crate::radiator_types::type_name(&code)),
                            height: radiator("height"),
                            unsupported: crate::unsupported::refused_product(&refused, p.id, &held),
                        }
                    })
                    .collect()
            });
            let picked = object
                .get("product_id")
                .and_then(Value::as_u64)
                .map(|id| (id, "picked on the element".to_string()))
                .or(setting);
            // A boiler's products follow its fuel. With none for the fuel (none stated, or one
            // no product burns) there is nothing to pick, and a picked product is stale: one
            // message says what to change, whether or not a product was picked.
            let fuel_gap = match rule.filter() {
                Some(("fuel", fuel)) if rule.candidates(db).is_empty() => {
                    Some(if fuel.is_empty() {
                        error(
                            "E_PRODUCT_REQUIRED",
                            format!("{path}/EnergySupply"),
                            format!(
                                "{who} has no energy supply. Choose its energy supply, then pick its boiler product."
                            ),
                        )
                    } else {
                        let product = if rule.tables() == ["CombiBoiler"] {
                            "combi boiler"
                        } else {
                            "boiler"
                        };
                        let burns = snapshot["EnergySupply"][text(object, "EnergySupply")]["fuel"]
                            .as_str()
                            .unwrap_or(fuel);
                        // The boiler type that burns this fuel, where the data has one.
                        let other_type = if fuel == "electricity" {
                            Some(("DirectElectricBoiler", "Direct electric boiler"))
                        } else if SOLID_FUELS.contains(&fuel.as_str()) {
                            Some(("SolidFuelBoiler", "Solid fuel boiler"))
                        } else {
                            None
                        }
                        // A type the target refuses (`unsupported::refusals`) is not offered.
                        .filter(|(kind, _)| {
                            !crate::unsupported::refuses_slot(&refused, "HeatSourceWet/*", kind)
                        });
                        let fix = match other_type {
                            Some((_, label)) => {
                                format!("Choose the type {label}, or choose another energy supply.")
                            }
                            None => "Choose another energy supply.".to_string(),
                        };
                        error(
                            "E_PRODUCT_REQUIRED",
                            path.clone(),
                            format!(
                                "{who}: the pinned HEM Database has no {product} product that burns {}. {fix}",
                                crate::metadata_labels::value_words(burns)
                            ),
                        )
                    })
                }
                _ => None,
            };
            let (product_id, source, label, rule_text) = if let Some(gap) = fuel_gap {
                errors.push(gap);
                (
                    None,
                    ProductSource::Product,
                    None,
                    "no product for the fuel".into(),
                )
            } else if let Some((id, how)) = picked {
                match db.products.get(&id) {
                    Some(product)
                        if rule.tables().contains(&product.table.as_str())
                            && rule.filter().is_none_or(|(f, v)| product.has(f, v)) =>
                    {
                        (
                            Some(id),
                            ProductSource::Product,
                            Some(product.list_label()),
                            how,
                        )
                    }
                    found => {
                        // "an air source heat pump": the product by its name, its kind in words.
                        let a = |words: &str| {
                            if words.starts_with(['a', 'e', 'i', 'o', 'u']) {
                                "an"
                            } else {
                                "a"
                            }
                        };
                        let (named, is) = found.map_or(
                            (id.to_string(), "not in the pinned HEM Database".to_string()),
                            |p| {
                                let need = rule
                                    .filter()
                                    .filter(|_| rule.tables().contains(&p.table.as_str()))
                                    .map(|(f, v)| {
                                        format!(
                                            " without {}, which this system needs",
                                            filter_words(f, v)
                                        )
                                    })
                                    .unwrap_or_else(|| {
                                        if rule.tables() == ["CombiBoiler"] {
                                            ", which combi boiler hot water cannot use".into()
                                        } else {
                                            ", which this system cannot use".into()
                                        }
                                    });
                                let kind = kind_words(&p.technology_type);
                                (
                                    format!("'{}'", p.label),
                                    format!("{} {kind}{need}", a(&kind)),
                                )
                            },
                        );
                        let wanted = technology_types
                            .iter()
                            .map(|t| kind_words(t))
                            .collect::<Vec<_>>()
                            .join(" or ");
                        errors.push(error(
                            "E_PRODUCT_INVALID",
                            path.clone(),
                            format!(
                                "{who}: product {named} ({how}) is {is}. Pick {} {wanted} product.",
                                a(&wanted)
                            ),
                        ));
                        (None, ProductSource::Product, None, how)
                    }
                }
            } else {
                let candidates = rule.candidates(db);
                match (&rule, candidates.as_slice()) {
                    (Rule::Auto { filter, .. }, [product]) => {
                        // The product's technology type, not the table name: the chip shows it.
                        let kind = kind_words(&product.technology_type);
                        let why = match filter {
                            Some((field, value)) => format!(
                                "the only {kind} product with {} in the pinned HEM Database",
                                filter_words(field, value)
                            ),
                            None => format!("the only {kind} product in the pinned HEM Database"),
                        };
                        (
                            Some(product.id),
                            ProductSource::Default,
                            Some(product.list_label()),
                            why,
                        )
                    }
                    // An existing direct electric boiler with no pick takes its HEMIE form.
                    _ if optional => (
                        None,
                        ProductSource::Product,
                        None,
                        "pick its product, or state its size category or rated power".into(),
                    ),
                    // A filter-free rule with no product: the pinned data has none. A filtered
                    // one's empty set follows the model's own facts, so its message says what to
                    // pick or state.
                    (_, []) if !rule.has_filter() => {
                        errors.push(error(
                            "E_PRODUCT_REQUIRED",
                            path.clone(),
                            format!(
                                "{who}: {} Remove the system to run the model.",
                                crate::unsupported::no_product_reason(&pattern, &kind)
                            ),
                        ));
                        (None, ProductSource::Product, None, "no product".into())
                    }
                    (Rule::Auto { table, filter }, found) => {
                        let table_has_products = db.products.values().any(|p| p.table == *table);
                        let message = match (found.len(), filter) {
                            // The model's own fact narrows the products to none: say which, and what to change.
                            (0, Some((field, value))) if table_has_products => {
                                let (fact, fix) = match *field {
                                    "systemType" => (format!("WWHRS configuration {value}"), "Choose another WWHRS configuration for the showers this WWHRS serves."),
                                    "sinkType" => (format!("this sink type ({value})"), "Choose another sink type."),
                                    _ => (format!("{field} {value}"), "Pick the product on the system."),
                                };
                                format!("{who}: the pinned HEM Database has no product for {fact}. {fix}")
                            }
                            (0, _) => format!("{who} needs a HEM Database product, and the HEM Database has none of this type. Change the type on the system, or remove the system."),
                            // No count: the system's picker narrows the list by its own choices (a category), so a
                            // count here would disagree with the list the user sees.
                            (_, _) => format!("{who} needs a HEM Database product, and there is no default. Pick its product on the system."),
                        };
                        errors.push(error("E_PRODUCT_REQUIRED", path.clone(), message));
                        (None, ProductSource::Product, None, "no default".into())
                    }
                    // The system's picker lists the products: the message names none.
                    (Rule::Pick { ask, .. }, _) => {
                        let required = error(
                            "E_PRODUCT_REQUIRED",
                            path.clone(),
                            // The ask is the fix, its own sentence (`shortFix`).
                            format!(
                                "{who} {}. {fix}.",
                                if rule.tables() == ["HeatNetworks"] {
                                    "is on a heat network"
                                } else {
                                    "needs a HEM Database product"
                                },
                                fix = ask[..1].to_uppercase() + &ask[1..]
                            ),
                        );
                        match &model_setting {
                            Some(group) => {
                                unpicked.entry(group.clone()).or_default().push(required)
                            }
                            None => errors.push(required),
                        }
                        (None, ProductSource::Product, None, ask.clone())
                    }
                }
            };
            if let Some(id) = product_id {
                object.insert("product_id".into(), json!(id));
                if let Some(range) =
                    untested_wet_rooms(&db.products[&id], snapshot["NumberOfWetRooms"].as_u64())
                {
                    untested.push((who.clone(), range));
                }
                if kind == "InstantElecHeater" {
                    if let Some(message) = heater_output_cap(&db.products[&id], object, &who) {
                        notices.push(notice(&format!("{path}/rated_power"), message));
                    }
                }
                if kind == "ElecStorageHeater" {
                    if let Some(message) = storage_charge_notice(&db.products[&id], &who) {
                        notices.push(notice(&format!("{path}/product_id"), message));
                    }
                }
                // The air powered shower's product gives its flow rate.
                if air_shower {
                    if let Some(stated) = object.remove("flowrate").filter(Value::is_number) {
                        notices.push(notice(
                            &format!("{path}/flowrate"),
                            format!("{who} is an air pressure shower: the HEM Database's air powered shower gives its flow rate, so its stated {stated} L/min is not used."),
                        ));
                    }
                    object.remove("allow_low_flowrate");
                }
            }
            slots.push(ProductSlot {
                path,
                system_type,
                product_id,
                source,
                label,
                rule: rule_text,
                technology_types,
                default_source,
                candidates: Some(key),
                row: None,
                row_path: None,
            });
        }
    }
    if let Some((_, (least, most))) = untested.first() {
        let units: Vec<&str> = untested.iter().map(|(who, _)| who.as_str()).collect();
        errors.push(error("E_EPC_WET_ROOMS", "/Metadata/NumberOfWetRooms".into(), format!(
            "The number of wet rooms is {}, and {} {} test data for {least} to {most} wet rooms, the kitchen included. Enter the number of wet rooms with the kitchen counted, or choose another ventilation type.",
            snapshot["NumberOfWetRooms"],
            units.join(" and "),
            if units.len() == 1 { "has" } else { "have" },
        )));
    }
    // One setting gives every such emitter its product: when none picks its own, one error on
    // the heating system says so. An emitter that picks its own keeps the others' own errors.
    // The setting is one Metadata row for the whole model, but the errors group by space
    // heating: the form shows the setting on each space heating, and an emitter's own pick
    // speaks only for its own system's emitters. So two space heatings give two errors that
    // name the same setting, and setting it once clears both.
    for ((system, setting), emitters) in unpicked {
        if own_picks.contains(&(system.clone(), setting)) {
            errors.extend(emitters);
            continue;
        }
        let name = system
            .rsplit('/')
            .next()
            .unwrap_or_default()
            .replace("~1", "/")
            .replace("~0", "~");
        // The fields as the space heating's emitter defaults label them (`HemEmitterDefaults.tsx`:
        // a radiator product is picked by its type and height).
        let (noun, fix) = if setting == RADIATOR_SETTING {
            (
                "radiator",
                "Choose the radiator type and height for the model on this space heating, or on each radiator.",
            )
        } else {
            (
                "underfloor heating emitter",
                "Choose the underfloor heating for the model on this space heating, or on each underfloor heating emitter.",
            )
        };
        let these = match emitters.len() {
            1 => format!("its {noun} has"),
            n => format!("its {n} {noun}s have"),
        };
        errors.push(ValidationError {
            setting: Some(setting.into()),
            ..error(
                "E_PRODUCT_REQUIRED",
                system,
                format!("Space heating '{name}': {these} no HEM Database product. {fix}"),
            )
        });
    }
    slots
}

/// The fewest and most wet rooms a central ventilation unit (MEV, MVHR or supply and extract) has
/// test data for, when the dwelling's `count` has none: the Orchestrator's product lookup stops the
/// run there. Its data is by the wet rooms besides the kitchen and the dwelling's count holds the
/// kitchen, so it reads the row for one fewer (HEM Database client `get_mvhr_product`,
/// `get_centralised_mev_product`, `get_centralised_mv_product`). A kitchen alone has no row.
fn untested_wet_rooms(product: &Product, count: Option<u64>) -> Option<(u64, u64)> {
    if !["CentralisedMev", "CentralisedMv", "CentralisedMvhr"].contains(&product.table.as_str()) {
        return None;
    }
    let tested: std::collections::BTreeSet<u64> = product
        .children
        .iter()
        .filter_map(|row| crate::builder::parse_number::<u64>(row.get("configuration")?))
        .map(|besides_kitchen| besides_kitchen + 1)
        .collect();
    if tested.contains(&count?) {
        return None;
    }
    Some((*tested.first()?, *tested.last()?))
}

/// DESNZ-defined: the curve an existing building with no curve takes, by heat source type and
/// its one emitter type. A heat pump's curve 1 gives 29 °C at -2.7 °C outside
/// (method-note: epc-heat-pump-underfloor-curve).
const DEFAULT_WEATHER_CURVES: [(&str, &str, u64); 4] = [
    ("Boiler", "ufh", 2),
    ("Boiler", "radiator", 7),
    ("HeatPump", "ufh", 1),
    ("HeatPump", "radiator", 5),
];

/// The pinned curves, each with the systems it is the default for.
pub(crate) fn weather_curves(db: &ProductDatabase) -> Vec<crate::WeatherCurve> {
    db.weather_curves
        .iter()
        .map(|(id, gradient)| crate::WeatherCurve {
            id: *id,
            gradient: *gradient,
            default_for: DEFAULT_WEATHER_CURVES
                .iter()
                .filter(|(_, _, curve)| curve == id)
                .map(|(source, emitter, _)| crate::WeatherCurveDefault {
                    heat_source_type: source.to_string(),
                    wet_emitter_type: emitter.to_string(),
                })
                .collect(),
        })
        .collect()
}

/// An ecodesign class with weather compensation (II, III, VI, VII) needs its curve: either
/// `weather_comp_a`, `_b`, `_c` with `min_flow_temp`, or a `weather_compensation_curve_id`
/// without `min_flow_temp` (the curve sets it). New build must state one (DESNZ: full
/// information). Existing build with neither takes DESNZ's curve for its heat source and
/// emitters, DESNZ-defined: boiler with UFH 2, boiler with radiators 7, heat pump with UFH 1,
/// heat pump with radiators 5.
pub(crate) fn apply_weather_curves(
    model: &mut Value,
    db: &ProductDatabase,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
) {
    let heat_sources = model["HeatSourceWet"].clone();
    let existing = model["IsExistingBuilding"] == true;
    let Some(systems) = model
        .get_mut("SpaceHeatSystem")
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    for (name, system) in systems {
        if system["type"] != "WetDistribution" {
            continue;
        }
        let source = heat_sources[system["HeatSource"]["name"].as_str().unwrap_or_default()]
            ["type"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        let emitters: std::collections::BTreeSet<String> = system["emitters"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|e| e["wet_emitter_type"].as_str().map(str::to_string))
            .collect();
        let Some(controller) = system
            .get_mut("ecodesign_controller")
            .and_then(Value::as_object_mut)
        else {
            continue;
        };
        let class = controller
            .get("ecodesign_control_class")
            .and_then(Value::as_u64)
            .unwrap_or_default();
        let path = format!("/SpaceHeatSystem/{name}/ecodesign_controller");
        // Classes V to VIII need load compensation coefficients; DESNZ gives no value (a
        // question for DESNZ).
        let load = ["load_comp_a", "load_comp_b", "load_comp_c"];
        if (5..=8).contains(&class) && load.iter().any(|k| !controller.contains_key(*k)) {
            errors.push(error("E_EPC_LOAD_COMPENSATION", path.clone(), format!("'{name}' has ecodesign class {class} (load compensation), which needs Load compensation A, B and C. There is no default. Enter Load compensation A, B and C on '{name}', or choose a class without load compensation.")));
        }
        if !matches!(class, 2 | 3 | 6 | 7) {
            continue;
        }
        let curve_id = controller
            .get("weather_compensation_curve_id")
            .and_then(Value::as_u64);
        let has_min = controller.contains_key("min_flow_temp");
        let comps = ["weather_comp_a", "weather_comp_b", "weather_comp_c"]
            .iter()
            .filter(|k| controller.contains_key(**k))
            .count();
        let required = |why: &str| {
            error("E_WEATHER_CURVE_REQUIRED", path.clone(), format!("'{name}' has ecodesign class {class} (weather compensation), {why} Enter the Weather compensation curve ID on '{name}', or Weather compensation A, B and C and the Lowest flow temperature."))
        };
        match (curve_id, comps, has_min) {
            (Some(_), _, true) | (Some(_), 1.., _) => {
                errors.push(error("E_WEATHER_CURVE_CONFLICT", path.clone(), format!("'{name}' picks weather compensation curve {} and also states the minimum flow temperature or curve coefficients. The curve sets these values. Remove the values, or remove the curve.", curve_id.unwrap_or_default())));
                continue;
            }
            (Some(id), 0, false) => {
                if !db.weather_curves.contains_key(&id) {
                    errors.push(error("E_WEATHER_CURVE_REQUIRED", path.clone(), format!("'{name}' picks weather compensation curve {id}, which the pinned HEM Database does not have. Pick a curve from 1 to {}.", db.weather_curves.len())));
                }
                continue;
            }
            (None, 3, true) => continue,
            (None, 1.., _) => {
                errors.push(required("and states only part of its curve."));
                continue;
            }
            (None, 0, _) if !existing => {
                errors.push(required("and a new-build EPC must state its curve."));
                continue;
            }
            (None, _, _) => {}
        }
        let only = (emitters.len() == 1)
            .then(|| emitters.iter().next())
            .flatten();
        let Some(curve) = DEFAULT_WEATHER_CURVES
            .iter()
            .find(|(s, e, _)| *s == source && Some(*e) == only.map(String::as_str))
            .map(|(_, _, curve)| *curve)
        else {
            errors.push(required("and a default curve exists only for a boiler or heat pump with radiators or with UFH alone."));
            continue;
        };
        let emitter = if only.map(String::as_str) == Some("ufh") {
            "UFH"
        } else {
            "radiators"
        };
        let gradient = db.weather_curves[&curve];
        let replaced = controller
            .remove("min_flow_temp")
            .map(|t| format!(" The curve sets the minimum flow temperature, so the minimum flow temperature you entered ({t} °C) is not used."))
            .unwrap_or_default();
        controller.insert("weather_compensation_curve_id".into(), json!(curve));
        notices.push(notice(&path, format!("'{name}' has ecodesign class {class} (weather compensation) and states no curve, so this existing building uses weather compensation curve {curve} (gradient {gradient}), the default curve for a {} with {emitter}.{replaced}", if source == "Boiler" { "boiler" } else { "heat pump" })));
    }
}

/// The fuels HEM treats as solid (its `FuelCategory::Solid`).
const SOLID_FUELS: [&str; 6] = [
    "wood_logs",
    "wood_pellets",
    "wood_chips",
    "house_coal",
    "anthracite",
    "smokeless_fuel",
];

/// The supply's fuel is what the assessor observed, and the Orchestrator prices, and counts CO2
/// and primary energy, by it (it never reads the product's fuel). A picked product that burns
/// another fuel fails where the pinned data has a product of the supply's fuel to pick instead,
/// or where one fuel is solid and the other is not; otherwise the supply's fuel stands, with a
/// notice. Rules that already list products by the supply's fuel (boilers) are not checked
/// again. A back boiler's supply is on its integrated room heater.
pub(crate) fn check_product_fuels(
    model: &Value,
    db: &ProductDatabase,
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
) {
    let same = |a: &str, b: &str| a == b || a.starts_with("LPG") && b.starts_with("LPG");
    for section in ["HeatSourceWet", "HeatSourceWarmAir", "SpaceHeatSystem"] {
        for (name, system) in model[section].as_object().into_iter().flatten() {
            let Some(object) = system.as_object() else {
                continue;
            };
            let back_boiler = system["type"] == "BackBoiler";
            let holder = if back_boiler {
                &system["integrated_space_heat_system"]
            } else {
                system
            };
            let (Some(burns), Some(has)) = (
                system["product_id"]
                    .as_u64()
                    .and_then(|id| db.products.get(&id))
                    .and_then(|p| p.fields.get("fuel")),
                holder["EnergySupply"]
                    .as_str()
                    .and_then(|supply| model["EnergySupply"][supply]["fuel"].as_str()),
            ) else {
                continue;
            };
            if same(burns, has) {
                continue;
            }
            let pattern = format!("{section}/*");
            let rule = rule(&pattern, text(object, "type"), name, object, model);
            // A rule that lists by fuel owns its products' fuel (`resolve_products`): one message.
            if rule
                .as_ref()
                .and_then(Rule::filter)
                .is_some_and(|(field, _)| *field == "fuel")
            {
                continue;
            }
            let path = json_pointer(&[section, name, "product_id"]);
            // HEM models a solid fuel's appliance differently (a room heater takes its warm-up
            // time and stoking, from its product), so the product's fuel is solid exactly when
            // the supply's is, whatever else the data offers.
            let solid = |fuel: &str| SOLID_FUELS.contains(&fuel);
            if solid(burns) != solid(has) {
                let (fuel, pick) = if solid(has) {
                    ("a solid fuel", "Pick a solid-fuel product")
                } else {
                    (
                        "not a solid fuel",
                        "Pick a product that burns no solid fuel",
                    )
                };
                errors.push(error(
                    "E_EPC_SUPPLY_FUEL",
                    path,
                    format!(
                        "The product of '{name}' burns {}, but its energy supply is {}, {fuel}. {pick}.",
                        crate::metadata_labels::value_words(burns),
                        crate::metadata_labels::value_words(has)
                    ),
                ));
                continue;
            }
            let fuel = crate::metadata_labels::value_words(has);
            let product_fuel = crate::metadata_labels::value_words(burns);
            // A pick with a product of the supply's fuel to pick instead fails.
            if rule.as_ref().is_some_and(|rule| {
                matches!(rule, Rule::Pick { .. })
                    && rule
                        .candidates(db)
                        .iter()
                        .any(|p| p.fields.get("fuel").is_some_and(|f| same(f, has)))
            }) {
                errors.push(error("E_EPC_SUPPLY_FUEL", path, format!("'{name}': its product burns {product_fuel}, but its energy supply is {fuel}. Pick a product that burns {fuel}.")));
                continue;
            }
            // method-note: epc-wood-log-room-heater
            // Otherwise no product burns the supply's fuel (a wood-log stove, DESNZ question
            // E121; house coal in a solid fuel boiler): the supply's fuel stands, and the notice
            // says so.
            notices.push(notice(&path, format!("'{name}': its product burns {product_fuel}, but its energy supply is {fuel}. The HEM Database has no product of this type that burns {fuel}, so HEM:EPC uses this product's data with the prices and carbon factors of {fuel}.")));
        }
    }
}

/// System types that run on electricity only: every heat pump in the HEM Database burns
/// electricity, and an air conditioner, a fan coil's fan, an electric heater and a solar
/// thermal system's pump do too. The editor offers them only the model's electricity supplies
/// (`model_file_words.json`, which AdvancedFieldsEditor.tsx reads too).
fn electric_only(kind: &str) -> bool {
    crate::shared_tables::holds(&crate::shared_tables::MODEL_FILE.electric_only_types, kind)
}

/// The model sections that hold systems with an energy supply, and where in them.
const SUPPLIED_SYSTEMS: [&[&str]; 7] = [
    &["HeatSourceWet", "*"],
    &["HeatSourceWarmAir", "*"],
    &["SpaceHeatSystem", "*"],
    &["SpaceCoolSystem", "*"],
    &["HotWaterSource", "*"],
    &["HotWaterSource", "*", "HeatSource", "*"],
    &["HotWaterDemand", "Shower", "*"],
];

/// The system types whose schema requires an auxiliary energy supply (HEM:EPC:
/// `HeatSourceWetBoilerProduct`, `HeatSourceWetSolidFuelBoilerProduct`,
/// `HeatSourceWarmAirCombustionProduct`); a test checks the list against the schema.
const AUX_SUPPLY_TYPES: [&str; 3] = ["Boiler", "SolidFuelBoiler", "WarmAirCombustion"];

/// The model sections whose every system runs on electricity, whatever its type: a fan and a PV
/// array.
const ELECTRIC_SECTIONS: [&[&str]; 2] = [
    &["InfiltrationVentilation", "MechanicalVentilation", "*"],
    &["OnSiteGeneration", "*"],
];

/// A blank input with exactly one candidate takes it, and the editor shows it with its source
/// (UI_Conventions §2): an electric-only system's energy supply when the model has one
/// electricity supply ("from the only electricity supply"), and a heat pump's source type from its
/// product ("from the product", on a target with products). With two or more candidates the
/// input stays blank, and the schema asks for it. The one owner of these fills: the editor
/// writes none of them.
///
/// `supplies` are the model's electricity supplies before the unused ones go (empty: read the
/// model's own). The one candidate goes back into the model when it was unused.
pub(crate) fn fill_single_candidates(
    model: &mut Value,
    db: Option<&ProductDatabase>,
    supplies: &Map<String, Value>,
    derived: &mut Vec<crate::DerivedDefault>,
) {
    let own: Map<String, Value> = model["EnergySupply"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, supply)| supply["fuel"] == "electricity")
        .map(|(name, supply)| (name.clone(), supply.clone()))
        .collect();
    let supplies = if supplies.is_empty() { &own } else { supplies };
    let electric: Vec<String> = supplies.keys().cloned().collect();
    let mut used_only = false;
    let blank = |system: &Map<String, Value>, field: &str| {
        system
            .get(field)
            .is_none_or(|v| v.is_null() || v.as_str() == Some(""))
    };
    let patterns = SUPPLIED_SYSTEMS
        .iter()
        .map(|p| (*p, false))
        .chain(ELECTRIC_SECTIONS.iter().map(|p| (*p, true)));
    let only = |blank: bool| {
        blank
            .then_some(electric.as_slice())
            .and_then(|supplies| match supplies {
                [only] => Some((json!(only), "from the only electricity supply")),
                _ => None,
            })
    };
    // Every system that takes an auxiliary (electricity) supply: the types whose schema requires
    // one (AUX_SUPPLY_TYPES), a hybrid heat pump's boiler, and a room heater whose product gives
    // auxiliary power fields. One rule fills a blank one from the only electricity supply.
    let mut aux_paths: Vec<Vec<String>> = Vec::new();
    for pattern in SUPPLIED_SYSTEMS {
        let mut found = Vec::new();
        crate::epc_mappings::collect(model, pattern, Vec::new(), &mut found);
        aux_paths.extend(
            found
                .into_iter()
                .filter(|(_, s)| AUX_SUPPLY_TYPES.contains(&s["type"].as_str().unwrap_or_default()))
                .map(|(segments, _)| segments),
        );
    }
    for (name, plant) in model["HeatSourceWet"].as_object().into_iter().flatten() {
        if plant["type"] == "HeatPump" && plant["boiler"].is_object() {
            aux_paths.push(vec!["HeatSourceWet".into(), name.clone(), "boiler".into()]);
        }
    }
    if let Some(db) = db {
        aux_paths.extend(crate::epc_mappings::aux_room_heaters(model, db));
    }
    for segments in aux_paths {
        let at = json_pointer(&segments.iter().map(String::as_str).collect::<Vec<_>>());
        let Some(system) = model.pointer_mut(&at).and_then(Value::as_object_mut) else {
            continue;
        };
        let Some((value, from)) = only(blank(system, "EnergySupply_aux")) else {
            continue;
        };
        used_only = true;
        system.insert("EnergySupply_aux".into(), value.clone());
        derived.push(crate::DerivedDefault {
            path: at,
            field: "EnergySupply_aux".into(),
            value,
            from: Some(from.into()),
            stated: false,
        });
    }
    for (pattern, all_electric) in patterns {
        let mut found = Vec::new();
        crate::epc_mappings::collect(model, pattern, Vec::new(), &mut found);
        for (segments, system) in found {
            let Some(system) = system.as_object_mut() else {
                continue;
            };
            let kind = text(system, "type");
            let supply =
                only((all_electric || electric_only(kind)) && blank(system, "EnergySupply"));
            let source = product_source_type(system, db).map(|s| (json!(s), "from the product"));
            for (field, filled) in [("EnergySupply", supply), ("source_type", source)] {
                let Some((value, from)) = filled else {
                    continue;
                };
                used_only |= field != "source_type";
                system.insert(field.into(), value.clone());
                derived.push(crate::DerivedDefault {
                    path: json_pointer(&segments.iter().map(String::as_str).collect::<Vec<_>>()),
                    field: field.into(),
                    value,
                    from: Some(from.into()),
                    stated: false,
                });
            }
        }
    }
    if let ([only], true) = (electric.as_slice(), used_only) {
        if let Some(all) = model
            .as_object_mut()
            .map(|m| m.entry("EnergySupply").or_insert_with(|| json!({})))
            .and_then(Value::as_object_mut)
        {
            all.entry(only.clone())
                .or_insert_with(|| supplies[only].clone());
        }
    }
}

/// The source type a heat pump that states none takes from its picked product.
fn product_source_type<'a>(
    system: &Map<String, Value>,
    db: Option<&'a ProductDatabase>,
) -> Option<&'a str> {
    if text(system, "type") != "HeatPump" || !text(system, "source_type").is_empty() {
        return None;
    }
    let id = system.get("product_id").and_then(Value::as_u64)?;
    let source = db?.products.get(&id)?.fields.get("sourceType")?;
    Some(source.as_str()).filter(|s| !s.is_empty())
}

/// A heat interface unit on a heat network (`is_heat_network` Yes) and a booster heat pump (source
/// type `HeatNetwork`) take their heat from the network: the supply is the network's object, which
/// names the plant and the network's HEM Database product (picked on the plant,
/// `HeatSourceWet/*/EnergySupply` or `EnergySupply_heat_network`). A heat network does not export,
/// as on HEM:FHS (`build_heat_network_supplies`). A heat pump's distribution temperature is the
/// network product's, as the Orchestrator sets it. A plant that is not on a network does not take a
/// network supply it still holds, so it goes. Each supply the plant holds and does not use is noted,
/// but not on a plant that does not say yet whether it is on a network: that is asked for.
pub(crate) fn heat_network_supplies(
    model: &mut Value,
    db: &ProductDatabase,
    notices: &mut Vec<SchemaOmission>,
) {
    let plants = model
        .get_mut("HeatSourceWet")
        .and_then(Value::as_object_mut);
    for (name, plant) in plants.into_iter().flatten() {
        let Some(plant) = plant.as_object_mut() else {
            continue;
        };
        let (field, on_network) = match text(plant, "type") {
            "HIU" => (
                "EnergySupply",
                plant.get("is_heat_network").and_then(Value::as_bool),
            ),
            "HeatPump" => (
                "EnergySupply_heat_network",
                Some(product_source_type(plant, Some(db)).unwrap_or(text(plant, "source_type")))
                    .filter(|source| !source.is_empty())
                    .map(|source| source == "HeatNetwork"),
            ),
            _ => continue,
        };
        let path = json_pointer(&["HeatSourceWet", name, field]);
        if on_network != Some(true) {
            // Off a network a heat interface unit's named supply is its own; a heat pump's is not.
            let Some(how) = plant.get(field).and_then(|supply| match supply {
                Value::Object(_) => Some("picked"),
                Value::String(name) if field != "EnergySupply" && !name.is_empty() => {
                    Some("entered")
                }
                _ => None,
            }) else {
                continue;
            };
            plant.remove(field);
            if on_network == Some(false) {
                notices.push(notice(&path, format!("'{name}' is not on a heat network, so it does not use the heat network {how} for it.")));
            }
            continue;
        }
        if let Some(supply) = plant
            .get(field)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            notices.push(notice(
                &path,
                format!("'{name}' is on a heat network, so it takes its heat from the network, not from energy supply '{}'.", crate::metadata_labels::supply_label(supply)),
            ));
        }
        let mut supply = plant
            .get(field)
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        supply.entry("name").or_insert(json!(name));
        supply.entry("is_export_capable").or_insert(json!(false));
        let of_network = (supply.get("product_id").and_then(Value::as_u64))
            .and_then(|id| db.products.get(&id))
            .and_then(|p| p.fields.get("tempDistributionHeatNetwork"));
        plant.insert(field.into(), Value::Object(supply));
        let temperature = of_network.and_then(|t| crate::builder::parse_finite(t));
        if let (Some(temperature), "EnergySupply_heat_network") = (temperature, field) {
            plant.insert("temp_distribution_heat_network".into(), json!(temperature));
        }
    }
}

/// The convective fraction each product table gives the system it is substituted into.
const FRAC_CONVECTIVE_FIELDS: [(&str, &str); 5] = [
    ("ConvectorRadiator", "convectiveHeatingRadiation"),
    ("UnderFloorHeating", "convectiveHeatingRadiation"),
    ("FanCoils", "fracConvective"),
    ("StorageHeater", "frac_convective"),
    ("RoomHeater", "frac_convective"),
];

/// The convective fraction the EPC wrapper gives an instant electric heater for each
/// `convective_type` (the assessor picks the type, not the fraction).
const CONVECTIVE_TYPE_FRACTIONS: [(&str, f64); 5] = [
    ("Air heating (convectors, fan coils etc.)", 0.95),
    (
        "Free heating surface (radiators, radiant panels etc.)",
        0.70,
    ),
    (
        "Floor heating, low temperature radiant tube heaters, luminous heaters, wood stoves",
        0.50,
    ),
    (
        "Wall heating, radiant ceiling panels, accumulation stoves",
        0.35,
    ),
    ("Ceiling heating, radiant ceiling electric heating", 0.20),
];

/// The EPC wrapper's fixed convective fraction for a warm-air distribution system, which has
/// no input for it.
const WARM_AIR_DISTRIBUTION_FRACTION: f64 = 0.95;

/// The convective fraction the HEM Database client gives an underfloor heating product that states
/// none, as every one in the pinned data does: the emitter runs at it, whatever its row states.
const UNDERFLOOR_FRACTION: f64 = 0.5;

/// A new build's heated zone states `frac_convective_heating` (the EPC wrapper's zone model
/// requires it). A value on the Zone row wins. Otherwise it is the convective fraction of the
/// zone's main heating system (for a wet distribution, its first emitter in the order of the Wet
/// Emitters rows), as HEMIE and the wrapper take the first system's. The model lists a zone's
/// systems by name, so the main one is the highest in the wrapper's order of room heaters
/// (`ONE_AREA_TYPES`), any other system before them. One note for the zone names the emitter used
/// when its emitters differ, and says when underfloor heating takes `UNDERFLOOR_FRACTION`.
/// method-note: epc-zone-convective-fraction. An existing building's zone is HEMIE Geometry, which
/// takes no such input.
///
/// An emitter's fraction is the one its product gives, else its own authored `frac_convective`,
/// else the wrapper's value for its `convective_type` (instant electric heater) or its type
/// (warm-air distribution).
pub(crate) fn derive_zone_frac_convective(
    model: &mut Value,
    db: &ProductDatabase,
    slots: &[ProductSlot],
    errors: &mut Vec<ValidationError>,
    notices: &mut Vec<SchemaOmission>,
) {
    if crate::takes_hemie_form(ModelProfile::Epc, model["IsExistingBuilding"] == true) {
        return;
    }
    use crate::epc_mappings::KEY_MARK;
    let systems = model["SpaceHeatSystem"].clone();
    let Some(zones) = model.get_mut("Zone").and_then(Value::as_object_mut) else {
        return;
    };
    // (path, name, object) of each emitter, or of the system itself when it has none. An emitter's
    // name here is its index: `name_message` puts in its row's. `KEY_MARK` keeps a zone named "0".
    let emitters = |name: &str| -> Vec<(String, String, Value)> {
        let system = &systems[name];
        if system["type"] == "WetDistribution" {
            system["emitters"]
                .as_array()
                .into_iter()
                .flatten()
                .enumerate()
                .map(|(i, e)| {
                    let i = i.to_string();
                    (
                        json_pointer(&["SpaceHeatSystem", name, "emitters", &i]),
                        i,
                        e.clone(),
                    )
                })
                .collect()
        } else {
            let path = json_pointer(&["SpaceHeatSystem", name]);
            vec![(path, name.to_string(), system.clone())]
        }
    };
    let from_product = |slot: &ProductSlot| -> Option<f64> {
        let product = db.products.get(&slot.product_id?)?;
        let (_, field) = FRAC_CONVECTIVE_FIELDS
            .iter()
            .find(|(table, _)| *table == product.table)?;
        crate::builder::parse_finite(product.fields.get(*field)?)
    };
    let takes_default = |path: &str| {
        slots.iter().any(|slot| {
            slot.path == path
                && from_product(slot).is_none()
                && slot
                    .product_id
                    .and_then(|id| db.products.get(&id))
                    .is_some_and(|product| product.table == "UnderFloorHeating")
        })
    };
    // None: unpicked product (its own error stands); Some(None): no fraction known.
    let fraction = |path: &str, object: &Value| -> Option<Option<f64>> {
        let slot = slots.iter().find(|slot| slot.path == path);
        if slot.is_some_and(|slot| slot.product_id.is_none()) {
            return None;
        }
        Some(
            slot.and_then(from_product)
                .or_else(|| takes_default(path).then_some(UNDERFLOOR_FRACTION))
                .or_else(|| object["frac_convective"].as_f64())
                .or_else(|| {
                    let kind = object["convective_type"].as_str()?;
                    let (_, f) = CONVECTIVE_TYPE_FRACTIONS.iter().find(|(t, _)| *t == kind)?;
                    Some(*f)
                })
                .or_else(|| {
                    (object["type"] == "WarmAirDistribution")
                        .then_some(WARM_AIR_DISTRIBUTION_FRACTION)
                }),
        )
    };
    for (zone, zone_value) in zones {
        let mut names: Vec<String> = match &zone_value["SpaceHeatSystem"] {
            Value::String(name) => vec![name.clone()],
            Value::Array(names) => names
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect(),
            _ => vec![],
        };
        if names.is_empty()
            || zone_value
                .get("frac_convective_heating")
                .is_some_and(|v| !v.is_null())
        {
            continue;
        }
        names.sort_by_key(|name| {
            crate::hemie::ONE_AREA_TYPES
                .iter()
                .position(|kind| systems[name]["type"] == *kind)
        });
        let considered: Vec<_> = names.iter().flat_map(|name| emitters(name)).collect();
        // A main circuit with no emitters is named once, by E059 ("has no emitters").
        let Some((path, name, object)) = emitters(&names[0]).into_iter().next() else {
            continue;
        };
        match fraction(&path, &object) {
            None => {}
            Some(None) => errors.push(error("E_EPC_ZONE_FRAC_CONVECTIVE", format!("{path}/frac_convective"), format!("Zone '{KEY_MARK}{zone}' takes its convective fraction from '{name}', which has none. Enter the Convective fraction of '{name}'."))),
            Some(Some(value)) => {
                zone_value["frac_convective_heating"] = json!(value);
                let differs = |(path, _, object): &(String, String, Value)| {
                    fraction(path, object).flatten().is_some_and(|f| f != value)
                };
                let mut notes = Vec::new();
                if considered.iter().any(differs) {
                    notes.push(format!("The heat emitters of zone '{KEY_MARK}{zone}' have different convective fractions, so Vulcan uses the convective fraction of '{name}' ({value}) for the zone."));
                }
                if considered.iter().any(|(path, _, _)| takes_default(path)) {
                    notes.push(format!("Underfloor heating takes the HEM Database default of {UNDERFLOOR_FRACTION}, because its product gives no convective fraction."));
                }
                if !notes.is_empty() {
                    notices.push(notice(&path, notes.join(" ")));
                }
            }
        }
    }
}

/// A new build's zone with space cooling states `frac_convective_cooling` (the schema requires
/// it then). A value on the Zone row wins; otherwise it is the `frac_convective` every cooling
/// system of the zone states, which the user edits, so it gives no note. Systems that differ, or
/// one with none, leave it required: an error names the zone. An existing building's zone is
/// HEMIE Geometry, which takes no such input.
pub(crate) fn derive_zone_frac_convective_cooling(
    model: &mut Value,
    errors: &mut Vec<ValidationError>,
) {
    if crate::takes_hemie_form(ModelProfile::Epc, model["IsExistingBuilding"] == true) {
        return;
    }
    let systems = model["SpaceCoolSystem"].clone();
    for (zone, zone_value) in model
        .get_mut("Zone")
        .and_then(Value::as_object_mut)
        .into_iter()
        .flatten()
    {
        let names: Vec<&str> = match &zone_value["SpaceCoolSystem"] {
            Value::String(name) => vec![name.as_str()],
            Value::Array(names) => names.iter().filter_map(Value::as_str).collect(),
            _ => vec![],
        };
        if names.is_empty()
            || zone_value
                .get("frac_convective_cooling")
                .is_some_and(|v| !v.is_null())
        {
            continue;
        }
        let found: Vec<Option<f64>> = names
            .iter()
            .map(|name| systems[name]["frac_convective"].as_f64())
            .collect();
        let zone_path = || json_pointer(&["Zone", zone, "frac_convective_cooling"]);
        // A system with no fraction is on that system's field; a meta system, or fractions that
        // differ, are the zone's.
        let (path, message) = match found.iter().position(Option::is_none) {
            // A meta system takes no convective fraction (`SpaceCoolSystemMeta`), and neither
            // HEMIE nor the wrapper derives one from its members: the zone states its own.
            Some(i) if systems[names[i]]["type"] == "meta" => (zone_path(), format!("Zone '{zone}': cooling system '{}' combines other systems, so it has no convective fraction. Enter the zone's convective fraction for cooling.", names[i])),
            Some(i) => (json_pointer(&["SpaceCoolSystem", names[i], "frac_convective"]), format!("Zone '{zone}': cooling system '{}' has no convective fraction, so the zone's fraction cannot be found. Enter its convective fraction.", names[i])),
            None if found.windows(2).all(|w| w[0] == w[1]) => {
                zone_value["frac_convective_cooling"] = json!(found[0]);
                continue;
            }
            None => (zone_path(), format!("Zone '{zone}': its cooling systems have different convective fractions, so the zone's fraction cannot be found. Give all these cooling systems the same convective fraction.")),
        };
        errors.push(error("E_EPC_ZONE_FRAC_CONVECTIVE", path, message));
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[test]
    fn zone_frac_convective_cooling_from_the_cooling_systems() {
        let mut model = json!({
            "SpaceCoolSystem": {
                "ac": {"type": "AirConditioning", "frac_convective": 0.95},
                "ac2": {"type": "AirConditioning", "frac_convective": 0.95},
                "fc": {"type": "HeatPumpFanCoilCooling", "frac_convective": 0.7},
                "meta": {"type": "meta"},
                "bare": {"type": "AirConditioning"}
            },
            "Zone": {
                "a": {"SpaceCoolSystem": "ac"},
                "b": {"SpaceCoolSystem": ["ac", "ac2"]},
                "c": {"SpaceCoolSystem": ["ac", "fc"]},
                "d": {"SpaceCoolSystem": "meta"},
                "e": {"SpaceCoolSystem": "fc", "frac_convective_cooling": 0.5},
                "f": {},
                "g": {"SpaceCoolSystem": "bare"}
            }
        });
        let mut errors = Vec::new();
        derive_zone_frac_convective_cooling(&mut model, &mut errors);
        let zone = |name: &str| model["Zone"][name].get("frac_convective_cooling").cloned();
        assert_eq!(zone("a"), Some(json!(0.95)));
        assert_eq!(zone("b"), Some(json!(0.95)));
        assert_eq!(zone("c"), None);
        assert_eq!(zone("d"), None);
        assert_eq!(zone("e"), Some(json!(0.5)));
        assert_eq!(zone("f"), None);
        let paths: Vec<&str> = errors.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "/Zone/c/frac_convective_cooling",
                "/Zone/d/frac_convective_cooling",
                // A system with no fraction: on its own field.
                "/SpaceCoolSystem/bare/frac_convective"
            ]
        );
        assert!(errors[1]
            .message
            .contains("Enter the zone's convective fraction for cooling"));

        let mut existing = json!({"IsExistingBuilding": true, "SpaceCoolSystem": {"ac": {"frac_convective": 0.95}}, "Zone": {"a": {"SpaceCoolSystem": "ac"}}});
        derive_zone_frac_convective_cooling(&mut existing, &mut errors);
        assert!(existing["Zone"]["a"]
            .get("frac_convective_cooling")
            .is_none());
    }

    /// The product data the HEM:EPC 0.13.2 target pins, as a host would pass it.
    pub(crate) fn pinned() -> ProductData {
        let dir = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../data/hem_database/1.0.0a10"
        );
        std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| {
                let path = entry.unwrap().path();
                (
                    path.file_name().unwrap().to_string_lossy().into_owned(),
                    std::fs::read_to_string(&path).unwrap(),
                )
            })
            .collect()
    }

    #[test]
    fn the_pinned_data_parses_into_445_products_of_36_types() {
        let data = pinned();
        assert_eq!(data.len(), 70);
        let mut db = ProductDatabase::parse(&data).unwrap();
        // Plus the one heat network, which only HeatNetworks.csv lists.
        assert_eq!(db.products.len(), 446);
        assert_eq!(db.products[&210008].table, "HeatNetworks");
        db.products.remove(&210008);
        let types: BTreeSet<&str> = db
            .products
            .values()
            .map(|p| p.technology_type.as_str())
            .collect();
        assert_eq!(types.len(), 36);
        let no_data: Vec<u64> = db
            .products
            .values()
            .filter(|p| p.table.is_empty())
            .map(|p| p.id)
            .collect();
        assert_eq!(no_data, [820691, 820692, 820693, 820694]);
        let hp = &db.products[&693001];
        assert_eq!(
            (hp.table.as_str(), hp.fields["sinkType"].as_str()),
            ("AirSourceHeatPump", "Water")
        );
        assert_eq!(hp.children.len(), 12);
        assert_eq!(db.products[&650060].table, "ConvectorRadiator");
        assert_eq!(db.products[&650060].label, "HEM Default 2-column 200");
        assert!(db.products[&83001].has("systemType", "B"));
        assert_eq!(db.weather_curves.len(), 12);
        assert_eq!(db.weather_curves[&7], 1.8);
    }

    #[test]
    fn a_row_for_an_unlisted_product_is_an_error() {
        let mut data = pinned();
        data.insert("SolarThermal.csv".into(), "ID,productID\n1,1\n".into());
        assert!(ProductDatabase::parse(&data)
            .unwrap_err()
            .contains("names product '1'"));
    }
    fn db() -> ProductDatabase {
        ProductDatabase::parse(&pinned()).unwrap()
    }

    /// The eight storage heaters have two names: the list tells them apart by what a rating label states.
    #[test]
    fn a_list_tells_storage_heaters_apart_by_their_ratings() {
        let db = db();
        let labels: std::collections::BTreeSet<String> = db
            .products
            .values()
            .filter(|p| p.table == "StorageHeater")
            .map(Product::list_label)
            .collect();
        assert_eq!(labels.len(), 8);
        assert!(
            labels
                .contains("HEM Default Storage Heater, 12 kWh, 2.26 kW in, 0.65 kW out, fan 11 W"),
            "{labels:#?}"
        );
    }

    /// Every `PRODUCT_SLOTS` discriminator has a rule; each automatic rule gives exactly one
    /// product of the pinned data, and each pick names tables the data has.
    #[test]
    fn every_slot_has_a_rule_and_each_automatic_rule_one_product() {
        let db = db();
        let data = pinned();
        let shower = |letter: &str| json!({"HotWaterDemand": {"Shower": {"s": {"WWHRS": "w", "WWHRS_configuration": letter}}}});
        let mut checked = 0;
        for slot in crate::epc_mappings::PRODUCT_SLOTS {
            let pattern = slot.path.join("/");
            let kinds: Vec<&str> = match (slot.requires, slot.inline) {
                (Some((_, values)), _) => values.to_vec(),
                // Mechanical ventilation: every schema vent type that needs a product.
                (None, Some(_)) => vec![
                    "Centralised continuous MEV",
                    "Decentralised continuous MEV",
                    "MVHR",
                ],
                (None, None) => vec![""],
            };
            for kind in kinds {
                let mut variants: Vec<(Map<String, Value>, Value)> = vec![(Map::new(), json!({}))];
                match kind {
                    "HeatPump" => {
                        variants.clear();
                        for source in [
                            "Ground",
                            "OutsideAir",
                            "ExhaustAirMEV",
                            "ExhaustAirMVHR",
                            "ExhaustAirMixed",
                            "WaterGround",
                            "WaterSurface",
                            "HeatNetwork",
                        ] {
                            for sink in ["Water", "Air"] {
                                variants.push((
                                    json!({"source_type": source, "sink_type": sink})
                                        .as_object()
                                        .unwrap()
                                        .clone(),
                                    json!({}),
                                ));
                            }
                        }
                        variants.push((
                            json!({"source_type": "OutsideAir", "boiler": {}})
                                .as_object()
                                .unwrap()
                                .clone(),
                            json!({}),
                        ));
                    }
                    "HeatBattery" => {
                        variants = ["dry_core", "pcm"]
                            .map(|t| {
                                (
                                    json!({"battery_type": t}).as_object().unwrap().clone(),
                                    json!({}),
                                )
                            })
                            .to_vec();
                    }
                    "WWHRS_Instantaneous" => {
                        variants = ["A", "B", "C"].map(|l| (Map::new(), shower(l))).to_vec();
                    }
                    _ => {}
                }
                for (mut system, model) in variants {
                    let field = slot.requires.map_or("vent_type", |(f, _)| f);
                    system.insert(field.into(), json!(kind));
                    let rule = rule(&pattern, kind, "w", &system, &model)
                        .unwrap_or_else(|| panic!("no rule for {pattern} {kind}"));
                    for table in rule.tables() {
                        assert!(data.contains_key(&format!("{table}.csv")), "{table}");
                    }
                    if let Rule::Auto { .. } = rule {
                        assert_eq!(rule.candidates(&db).len(), 1, "{pattern} {kind} {system:?}");
                    }
                    checked += 1;
                }
            }
        }
        assert_eq!(checked, 54);
    }

    fn resolve(
        model: &mut Value,
        settings: &Settings,
    ) -> (Vec<ProductSlot>, Vec<ValidationError>, Vec<SchemaOmission>) {
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        let slots = resolve_products(
            model,
            &db(),
            settings,
            &mut errors,
            &mut notices,
            &mut BTreeMap::new(),
        );
        (slots, errors, notices)
    }

    #[test]
    fn a_central_unit_with_no_test_data_for_the_wet_rooms_is_refused_at_their_count() {
        let wet_rooms = |vent_type: &str, count: u64| {
            let mut model = json!({"NumberOfWetRooms": count, "InfiltrationVentilation": {"MechanicalVentilation": {"Unit": {"vent_type": vent_type, "configuration": "in-room, kitchen"}}}});
            let (_, errors, _) = resolve(&mut model, &Settings::default());
            errors
                .into_iter()
                .map(|e| (e.path, e.message))
                .collect::<Vec<_>>()
        };
        for central in ["MVHR", "Centralised continuous MEV"] {
            for count in [0, 1, 12] {
                assert_eq!(
                    wet_rooms(central, count),
                    [("/Metadata/NumberOfWetRooms".to_string(), format!("The number of wet rooms is {count}, and 'Unit' has test data for 2 to 11 wet rooms, the kitchen included. Enter the number of wet rooms with the kitchen counted, or choose another ventilation type."))]
                );
            }
            // The fixes it names: the count with the kitchen, or a unit in each room.
            assert_eq!(wet_rooms(central, 2), []);
            assert_eq!(wet_rooms(central, 11), []);
        }
        assert_eq!(wet_rooms("Decentralised continuous MEV", 1), []);
    }

    #[test]
    fn emitters_a_model_setting_would_fill_fail_once_on_their_heating_system() {
        let rads = |own: Option<u64>| {
            let mut model = json!({"SpaceHeatSystem": {"Heating": {"type": "WetDistribution", "emitters": [
                {"wet_emitter_type": "radiator"}, {"wet_emitter_type": "radiator"}, {"wet_emitter_type": "radiator"}
            ]}}});
            if let Some(id) = own {
                model["SpaceHeatSystem"]["Heating"]["emitters"][0]["product_id"] = json!(id);
            }
            let (_, errors, _) = resolve(&mut model, &Settings::default());
            errors
                .into_iter()
                .map(|e| (e.path, e.message))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            rads(None),
            [("/SpaceHeatSystem/Heating".to_string(), "Space heating 'Heating': its 3 radiators have no HEM Database product. Choose the radiator type and height for the model on this space heating, or on each radiator.".to_string())]
        );
        // One emitter picks its own: each other emitter's own pick is the fault.
        let paths: Vec<String> = rads(Some(650061))
            .into_iter()
            .map(|(path, _)| path)
            .collect();
        assert_eq!(
            paths,
            [
                "/SpaceHeatSystem/Heating/emitters/1",
                "/SpaceHeatSystem/Heating/emitters/2"
            ]
        );
    }

    /// The direct electric heater product's output law caps its heat output below a large rated
    /// power: the field that states it says so; a rated power within the cap gets no notice.
    /// The cap reads the heater's own product row (`heater_output_cap`), but the pinned data has
    /// one direct electric heater product (90000), so no test can pick another.
    #[test]
    fn a_direct_electric_heater_above_its_products_output_is_named_on_its_rated_power() {
        let mut model = json!({"SpaceHeatSystem": {
            "Heater": {"type": "InstantElecHeater", "rated_power": 8.0},
            "Small": {"type": "InstantElecHeater", "rated_power": 2.0}
        }});
        let (_, errors, notices) = resolve(&mut model, &Settings::default());
        assert!(errors.is_empty(), "{errors:?}");
        let found: Vec<(&str, &str)> = notices
            .iter()
            .map(|n| (n.path.as_str(), n.message.as_str()))
            .collect();
        assert_eq!(
            found,
            [(
                "/SpaceHeatSystem/Heater/rated_power",
                "'Heater' states 8 kW. HEM:EPC gives a direct electric heater at most about 2.3 kW of heat, so the rest of the heat demand is not met."
            )]
        );
    }

    /// A storage heater product with manual charge control (the pinned data's standard storage
    /// heaters) says on its product that HEM:EPC charges it in full every night of the year; a
    /// high heat retention heater gets no notice (method-note: epc-storage-manual-charge).
    #[test]
    fn a_manual_charge_storage_heater_is_named_on_its_product() {
        let mut model = json!({"SpaceHeatSystem": {
            "Standard": {"type": "ElecStorageHeater", "product_id": 697105},
            "Retention": {"type": "ElecStorageHeater", "product_id": 697101}
        }});
        let (_, errors, notices) = resolve(&mut model, &Settings::default());
        assert!(errors.is_empty(), "{errors:?}");
        let found: Vec<(&str, &str)> = notices
            .iter()
            .map(|n| (n.path.as_str(), n.message.as_str()))
            .collect();
        assert_eq!(
            found,
            [(
                "/SpaceHeatSystem/Standard/product_id",
                "'Standard' has manual charge control. HEM:EPC charges a manual storage heater fully every night, in summer too, so the summer temperatures and the electricity use come out high."
            )]
        );
    }

    /// A model fact that narrows an automatic rule to no product is named, with what to change.
    #[test]
    fn a_filter_with_no_product_names_the_filter_and_the_fix() {
        let mut model = json!({
            "WWHRS": {"w": {"type": "WWHRS_Instantaneous"}},
            "HotWaterDemand": {"Shower": {"s": {"WWHRS": "w", "WWHRS_configuration": "Z"}}}
        });
        let (_, errors, _) = resolve(&mut model, &Settings::default());
        let messages: Vec<&str> = errors.iter().map(|e| e.message.as_str()).collect();
        assert_eq!(
            messages,
            ["'w': the pinned HEM Database has no product for WWHRS configuration Z. Choose another WWHRS configuration for the showers this WWHRS serves."]
        );
    }

    #[test]
    fn each_rule_picks_its_product_or_asks_for_one() {
        let mut model = json!({
            "EnergySupply": {"mains gas": {"fuel": "mains_gas"}, "mains elec": {"fuel": "electricity", "ElectricBattery": {"type": "stationary", "capacity": 5.0}}},
            "HeatSourceWet": {
                "hiu": {"type": "HIU"},
                "a2a": {"type": "HeatPump", "source_type": "OutsideAir", "sink_type": "Air"},
                "a2w": {"type": "HeatPump", "source_type": "OutsideAir", "sink_type": "Water"},
                "picked": {"type": "HeatPump", "source_type": "OutsideAir", "sink_type": "Water", "product_id": 693002},
                "wrong": {"type": "HeatPump", "source_type": "Ground", "sink_type": "Water", "product_id": 650000},
                "boiler": {"type": "Boiler", "EnergySupply": "mains gas"},
                "network": {"type": "HIU", "EnergySupply": {"name": "heat network"}}
            },
            "HotWaterSource": {"combi": {"type": "CombiBoiler", "HeatSourceWet": "boiler"}},
            "SpaceHeatSystem": {
                "rads": {"type": "WetDistribution", "emitters": [
                    {"wet_emitter_type": "radiator"},
                    {"wet_emitter_type": "radiator", "length": 1.4, "product_id": 650061},
                    {"wet_emitter_type": "ufh"},
                    {"wet_emitter_type": "fancoil"}
                ]},
                "storage": {"type": "ElecStorageHeater"}
            },
            "InfiltrationVentilation": {"MechanicalVentilation": {"cmev": {"vent_type": "Centralised continuous MEV"}}},
            "WWHRS": {"w": {"type": "WWHRS_Instantaneous"}},
            "HotWaterDemand": {"Shower": {"s": {"WWHRS": "w", "WWHRS_configuration": "B"}}}
        });
        let settings = Settings {
            radiator: Some(650060),
            ufh: None,
            radiator_length: None,
        };
        let (slots, errors, notices) = resolve(&mut model, &settings);
        let got: BTreeMap<&str, (Option<u64>, ProductSource)> = slots
            .iter()
            .map(|s| (s.path.as_str(), (s.product_id, s.source)))
            .collect();
        use ProductSource::{Default as D, Product as P};
        assert_eq!(
            got,
            BTreeMap::from([
                ("/EnergySupply/mains elec/ElectricBattery", (Some(70007), D)),
                ("/HeatSourceWet/a2a", (Some(693000), D)),
                ("/HeatSourceWet/a2w", (None, P)),
                ("/HeatSourceWet/boiler", (None, P)),
                ("/HeatSourceWet/hiu", (Some(410000), D)),
                ("/HeatSourceWet/network", (Some(410000), D)),
                ("/HeatSourceWet/network/EnergySupply", (None, P)),
                ("/HeatSourceWet/picked", (Some(693002), P)),
                ("/HeatSourceWet/wrong", (None, P)),
                (
                    "/InfiltrationVentilation/MechanicalVentilation/cmev",
                    (Some(600001), D)
                ),
                ("/SpaceHeatSystem/rads/emitters/0", (Some(650060), P)),
                ("/SpaceHeatSystem/rads/emitters/1", (Some(650061), P)),
                ("/SpaceHeatSystem/rads/emitters/2", (None, P)),
                ("/SpaceHeatSystem/rads/emitters/3", (Some(310000), D)),
                ("/SpaceHeatSystem/storage", (None, P)),
                ("/WWHRS/w", (Some(83001), D)),
            ])
        );
        // A default product's rule names its kind and filter in words, not table or field codes.
        let rule = |path: &str| slots.iter().find(|s| s.path == path).unwrap().rule.as_str();
        assert_eq!(
            rule("/InfiltrationVentilation/MechanicalVentilation/cmev"),
            "the only centralised MEV product in the pinned HEM Database"
        );
        assert_eq!(
            rule("/HeatSourceWet/a2a"),
            "the only air source heat pump product with sink type air in the pinned HEM Database"
        );
        assert_eq!(
            rule("/WWHRS/w"),
            "the only instantaneous WWHRS product with WWHRS configuration B in the pinned HEM Database"
        );
        let error = |path: &str| {
            errors
                .iter()
                .find(|e| e.path == path)
                .map(|e| (e.code.as_str(), e.message.as_str()))
                .unwrap()
        };
        assert_eq!(error("/HeatSourceWet/a2w").0, "E_PRODUCT_REQUIRED");
        assert!(error("/HeatSourceWet/a2w")
            .1
            .ends_with("Pick the heat-pump size."));
        assert!(error("/HeatSourceWet/boiler")
            .1
            .ends_with("combi boiler product, condensing or non-condensing."));
        assert!(error("/HeatSourceWet/network/EnergySupply")
            .1
            .starts_with("'network' is on a heat network. Choose its heat network product."));
        assert_eq!(error("/HeatSourceWet/wrong").0, "E_PRODUCT_INVALID");
        assert!(error("/HeatSourceWet/wrong")
            .1
            .contains("(picked on the element) is a convector radiator, which this system cannot use. Pick a ground source heat pump product."), "{}", error("/HeatSourceWet/wrong").1);
        // No emitter picks its own underfloor heating product: one error on the heating system.
        assert_eq!(
            error("/SpaceHeatSystem/rads").1,
            "Space heating 'rads': its underfloor heating emitter has no HEM Database product. Choose the underfloor heating for the model on this space heating, or on each underfloor heating emitter."
        );
        // It names the model setting that fills it, as a field the host reads.
        let rads = errors
            .iter()
            .find(|e| e.path == "/SpaceHeatSystem/rads")
            .unwrap();
        assert_eq!(rads.setting.as_deref(), Some(UFH_SETTING));
        assert!(errors
            .iter()
            .filter(|e| e.path != "/SpaceHeatSystem/rads")
            .all(|e| e.setting.is_none()));
        assert!(error("/SpaceHeatSystem/storage")
            .1
            .contains("high heat retention or standard"));
        assert_eq!(errors.len(), 6);
        // The model setting picks a radiator; a product on the emitter overrides it.
        assert_eq!(
            slots
                .iter()
                .find(|s| s.path.ends_with("emitters/0"))
                .unwrap()
                .rule,
            "model setting Product_radiator"
        );
        let said = |text: &str| notices.iter().any(|n| n.message.contains(text));
        // A default product shows on its system, and a value it replaces on the kept-values line: neither is a notice.
        assert!(!said("'a2a' (HeatPump) uses HEM Database product 693000"));
        assert!(!said("replaces the authored capacity"));
        assert!(!said("uses HEM Database product 83001"));
        // Defaults are written to the converted model only.
        assert_eq!(model["HeatSourceWet"]["hiu"]["product_id"], 410000);
    }

    /// The boiler products asked for, and the message, with one boiler and this hot water.
    fn boiler_ask(hot_water: Value, picked: Option<u64>) -> (Vec<String>, Vec<String>) {
        let mut boiler = json!({"type": "Boiler", "EnergySupply": "mains gas"});
        if let Some(id) = picked {
            boiler["product_id"] = json!(id);
        }
        let mut model = json!({
            "EnergySupply": {"mains gas": {"fuel": "mains_gas"}},
            "HeatSourceWet": {"Boiler": boiler},
            "HotWaterSource": hot_water
        });
        let (slots, errors, _) = resolve(&mut model, &Settings::default());
        (
            slots[0].technology_types.clone(),
            errors.into_iter().map(|e| e.message).collect(),
        )
    }

    /// A combi can be picked before its hot water is added, and what is asked is the same before
    /// and after the link. 690201 is a gas combi, 690205 a gas regular boiler.
    #[test]
    fn a_boiler_offers_a_combi_until_a_link_rules_the_others_out() {
        let every = ["Combi Boiler", "Cooker boiler", "Regular Boiler"];
        let cylinder = json!({"hw": {"type": "StorageTank", "HeatSource": {"b": {"type": "HeatSourceWet", "name": "Boiler"}}}});
        for hot_water in [json!({}), cylinder] {
            assert_eq!(
                boiler_ask(hot_water.clone(), None),
                (every.map(String::from).to_vec(), vec!["'Boiler' needs a HEM Database product. Pick the combi, regular or range cooker boiler product, condensing or non-condensing.".into()])
            );
            for id in [690201, 690205, 810002] {
                assert!(boiler_ask(hot_water.clone(), Some(id)).1.is_empty(), "{id}");
            }
        }
        for hot_water in [
            json!({"hw": {"type": "CombiBoiler"}}),
            json!({"hw": {"type": "CombiBoiler", "HeatSourceWet": "Boiler"}}),
        ] {
            assert_eq!(
                boiler_ask(hot_water.clone(), None),
                (vec!["Combi Boiler".into()], vec!["'Boiler' needs a HEM Database product. Pick the combi boiler product, condensing or non-condensing.".into()])
            );
            assert!(boiler_ask(hot_water.clone(), Some(690201)).1.is_empty());
            assert_eq!(
                boiler_ask(hot_water, Some(690205)).1,
                ["'Boiler': product 'HEM Default Regular Boiler Condensing Mains Gas' (picked on the element) is a regular boiler, which combi boiler hot water cannot use. Pick a combi boiler product."]
            );
        }
    }

    /// With two boilers, hot water with no link narrows neither: the assessor has not said which.
    #[test]
    fn a_combi_with_no_link_narrows_no_boiler_of_two() {
        let mut model = json!({
            "EnergySupply": {"mains gas": {"fuel": "mains_gas"}},
            "HeatSourceWet": {
                "a": {"type": "Boiler", "EnergySupply": "mains gas"},
                "b": {"type": "Boiler", "EnergySupply": "mains gas"},
                "hp": {"type": "HeatPump", "source_type": "Ground"}
            },
            "HotWaterSource": {"hw": {"type": "CombiBoiler"}}
        });
        let kinds = |model: &mut Value| -> Vec<usize> {
            resolve(model, &Settings::default())
                .0
                .iter()
                .filter(|s| s.system_type == "Boiler")
                .map(|s| s.technology_types.len())
                .collect()
        };
        assert_eq!(kinds(&mut model), [3, 3]);
        model["HotWaterSource"]["hw"]["HeatSourceWet"] = json!("b");
        assert_eq!(kinds(&mut model), [3, 1]);
        // A heat pump beside one boiler cannot heat a combi's hot water, so the boiler is the one.
        model["HotWaterSource"]["hw"]["HeatSourceWet"] = Value::Null;
        model["HeatSourceWet"].as_object_mut().unwrap().remove("a");
        assert_eq!(kinds(&mut model), [1]);
    }

    /// The model's radiator changes nothing here, and a radiator added later still takes it: nothing to tell the assessor.
    #[test]
    fn a_model_radiator_that_no_radiator_needs_gives_no_notice() {
        for emitters in [
            json!([{"wet_emitter_type": "radiator", "length": 1.4, "product_id": 650061}]),
            json!([]),
        ] {
            let mut model = json!({"SpaceHeatSystem": {"rads": {"type": "WetDistribution", "emitters": emitters}}});
            let settings = Settings {
                radiator: Some(650047),
                ufh: Some(640001),
                ..Settings::default()
            };
            let (_, errors, notices) = resolve(&mut model, &settings);
            let said: Vec<&str> = notices.iter().map(|n| n.message.as_str()).collect();
            assert!(errors.is_empty() && said.is_empty(), "{errors:?} {said:?}");
        }
    }

    /// The picker shows a radiator's type in words on this target as on the others: "T22" alone says nothing on site.
    #[test]
    fn a_radiator_choice_names_its_type_in_words() {
        let mut model = json!({
            "SpaceHeatSystem": {"rads": {"type": "WetDistribution", "emitters": [{"wet_emitter_type": "radiator"}]}}
        });
        let mut candidates = BTreeMap::new();
        resolve_products(
            &mut model,
            &db(),
            &Settings::default(),
            &mut Vec::new(),
            &mut Vec::new(),
            &mut candidates,
        );
        let types: BTreeSet<&str> = candidates
            .values()
            .flatten()
            .filter_map(|c| c.radiator_type.as_deref())
            .collect();
        assert!(types.contains("Double panel (T22)"), "{types:?}");
        assert!(
            types
                .iter()
                .all(|t| t.contains(" panel") || t.ends_with(" radiator")),
            "{types:?}"
        );
    }

    #[test]
    fn a_radiator_with_no_length_takes_desnz_length_for_its_descriptor() {
        let (length, notice) = Settings::default().radiator_length("Hall", 1.0);
        assert_eq!(length, 0.9);
        assert!(notice.message.contains(
            "uses 0.9 m, the length for a medium radiator (the default; set Radiator length when not drawn"
        ));
        let large = Settings {
            radiator_length: Some("large"),
            ..Settings::default()
        };
        let (length, notice) = large.radiator_length("Hall", 2.0);
        assert_eq!(length, 2.4);
        assert!(notice.message.contains("1.2 m per unit, 2.4 m for 2 units, the length for a large radiator (Radiator length when not drawn, on its space heating)"));
    }

    #[test]
    fn model_settings_are_read_from_metadata_and_bad_values_named() {
        let mut errors = Vec::new();
        let rows = BTreeMap::from([
            (RADIATOR_SETTING, json!(650060)),
            (UFH_SETTING, json!("x")),
            (RADIATOR_LENGTH_SETTING, json!("Small")),
        ]);
        let settings = Settings::read(|name| rows.get(name).cloned(), &mut errors);
        assert_eq!(
            (settings.radiator, settings.ufh, settings.radiator_length),
            (Some(650060), None, Some("small"))
        );
        assert_eq!(errors.len(), 1);
        assert!(errors[0]
            .message
            .contains("The underfloor heating for the model is 'x'"));
    }

    #[test]
    fn an_existing_building_with_no_curve_takes_desnz_curve_for_source_and_emitters() {
        let wet = |source: &str, emitter: &str, controller: Value| json!({"type": "WetDistribution", "HeatSource": {"name": source}, "emitters": [{"wet_emitter_type": emitter}], "ecodesign_controller": controller});
        let mut model = json!({
            "IsExistingBuilding": true,
            "HeatSourceWet": {"hp": {"type": "HeatPump"}, "b": {"type": "Boiler"}, "hiu": {"type": "HIU"}},
            "SpaceHeatSystem": {
                "hp rads": wet("hp", "radiator", json!({"ecodesign_control_class": 2, "min_flow_temp": 30})),
                "hp ufh": wet("hp", "ufh", json!({"ecodesign_control_class": 3})),
                "b rads": wet("b", "radiator", json!({"ecodesign_control_class": 6, "load_comp_a": 1, "load_comp_b": 1, "load_comp_c": 1})),
                "b ufh": wet("b", "ufh", json!({"ecodesign_control_class": 7})),
                "stated": wet("hp", "radiator", json!({"ecodesign_control_class": 2, "weather_comp_a": 1, "weather_comp_b": 1, "weather_comp_c": 1, "min_flow_temp": 25})),
                "no comp": wet("hp", "radiator", json!({"ecodesign_control_class": 1})),
                "hiu": wet("hiu", "radiator", json!({"ecodesign_control_class": 2}))
            }
        });
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        apply_weather_curves(&mut model, &db(), &mut errors, &mut notices);
        let curve = |name: &str| {
            model["SpaceHeatSystem"][name]["ecodesign_controller"]["weather_compensation_curve_id"]
                .clone()
        };
        assert_eq!(
            [
                curve("hp rads"),
                curve("hp ufh"),
                curve("b rads"),
                curve("b ufh")
            ],
            [json!(5), json!(1), json!(7), json!(2)]
        );
        assert!(curve("stated").is_null() && curve("no comp").is_null() && curve("hiu").is_null());
        assert!(model["SpaceHeatSystem"]["hp rads"]["ecodesign_controller"]
            .get("min_flow_temp")
            .is_none());
        assert!(notices.iter().any(|n| n
            .message
            .contains("this existing building uses weather compensation curve 5 (gradient 1.2)")
            && n.message
                .contains("the minimum flow temperature you entered (30 °C) is not used")));
        assert_eq!(
            errors
                .iter()
                .map(|e| (e.code.as_str(), e.path.as_str()))
                .collect::<Vec<_>>(),
            [
                // Class VII needs load compensation coefficients, which have no default.
                (
                    "E_EPC_LOAD_COMPENSATION",
                    "/SpaceHeatSystem/b ufh/ecodesign_controller"
                ),
                (
                    "E_WEATHER_CURVE_REQUIRED",
                    "/SpaceHeatSystem/hiu/ecodesign_controller"
                )
            ]
        );
    }

    #[test]
    fn a_new_building_states_its_curve_or_fails() {
        let wet = |controller: Value| json!({"type": "WetDistribution", "HeatSource": {"name": "hp"}, "emitters": [{"wet_emitter_type": "radiator"}], "ecodesign_controller": controller});
        let mut model = json!({
            "IsExistingBuilding": false,
            "HeatSourceWet": {"hp": {"type": "HeatPump"}},
            "SpaceHeatSystem": {
                "picked": wet(json!({"ecodesign_control_class": 2, "weather_compensation_curve_id": 4})),
                "stated": wet(json!({"ecodesign_control_class": 2, "weather_comp_a": 1, "weather_comp_b": 1, "weather_comp_c": 1, "min_flow_temp": 25})),
                "none": wet(json!({"ecodesign_control_class": 2})),
                "both": wet(json!({"ecodesign_control_class": 2, "weather_compensation_curve_id": 4, "min_flow_temp": 25})),
                "part": wet(json!({"ecodesign_control_class": 2, "weather_comp_a": 1, "min_flow_temp": 25})),
                "unknown": wet(json!({"ecodesign_control_class": 2, "weather_compensation_curve_id": 99}))
            }
        });
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        apply_weather_curves(&mut model, &db(), &mut errors, &mut notices);
        assert!(notices.is_empty());
        assert_eq!(
            model["SpaceHeatSystem"]["both"]["ecodesign_controller"]["min_flow_temp"],
            25
        );
        let got: Vec<_> = errors
            .iter()
            .map(|e| (e.code.as_str(), e.path.split('/').nth(2).unwrap()))
            .collect();
        let mut got = got;
        got.sort();
        assert_eq!(
            got,
            [
                ("E_WEATHER_CURVE_CONFLICT", "both"),
                ("E_WEATHER_CURVE_REQUIRED", "none"),
                ("E_WEATHER_CURVE_REQUIRED", "part"),
                ("E_WEATHER_CURVE_REQUIRED", "unknown"),
            ]
        );
        assert!(errors[0]
            .message
            .contains("a new-build EPC must state its curve"));
    }

    /// The editor's "Clear" on a curve beside stated coefficients removes the curve: the conflict
    /// it names goes, and the run uses the coefficients.
    #[test]
    fn clearing_the_curve_clears_the_conflict() {
        let model = |controller: Value| {
            json!({
                "IsExistingBuilding": true,
                "HeatSourceWet": {"hp": {"type": "HeatPump"}},
                "SpaceHeatSystem": {"rads": {"type": "WetDistribution", "HeatSource": {"name": "hp"}, "emitters": [{"wet_emitter_type": "radiator"}], "ecodesign_controller": controller}}
            })
        };
        let coefficients = json!({"ecodesign_control_class": 2, "weather_comp_a": 1, "weather_comp_b": 1, "weather_comp_c": 1, "min_flow_temp": 25});
        let mut with_curve = coefficients.clone();
        with_curve["weather_compensation_curve_id"] = json!(4);
        let codes = |controller: Value| {
            let (mut errors, mut notices) = (Vec::new(), Vec::new());
            apply_weather_curves(&mut model(controller), &db(), &mut errors, &mut notices);
            errors.into_iter().map(|e| e.code).collect::<Vec<_>>()
        };
        assert_eq!(codes(with_curve), ["E_WEATHER_CURVE_CONFLICT"]);
        assert_eq!(codes(coefficients), Vec::<String>::new());
    }

    #[test]
    fn a_heated_zone_derives_its_convective_fraction() {
        let slot = |path: &str, id: u64| ProductSlot {
            path: path.into(),
            system_type: "radiator".into(),
            product_id: Some(id),
            source: ProductSource::Product,
            label: None,
            rule: String::new(),
            technology_types: vec![],
            default_source: None,
            candidates: None,
            row: None,
            row_path: None,
        };
        let model = |existing: bool| {
            json!({
                "IsExistingBuilding": existing,
                "SpaceHeatSystem": {
                    "rads": {"type": "WetDistribution", "emitters": [{"wet_emitter_type": "radiator"}, {"wet_emitter_type": "radiator"}]},
                    "mixed": {"type": "WetDistribution", "emitters": [{"wet_emitter_type": "radiator"}, {"wet_emitter_type": "radiator"}]},
                    "inline": {"type": "InstantElecHeater", "frac_convective": 0.95},
                    "none": {"type": "InstantElecHeater"},
                    "bare": {"type": "WetDistribution"}
                },
                "Zone": {"a": {"SpaceHeatSystem": "rads"}, "b": {"SpaceHeatSystem": "mixed"}, "c": {"SpaceHeatSystem": ["inline"]}, "d": {"SpaceHeatSystem": "none"}, "e": {}, "f": {"SpaceHeatSystem": "none", "frac_convective_heating": 0.5}, "g": {"SpaceHeatSystem": "bare"}}
            })
        };
        // 650047 is T22 (0.82); 650000 is T10 (0.44).
        let slots = vec![
            slot("/SpaceHeatSystem/rads/emitters/0", 650047),
            slot("/SpaceHeatSystem/rads/emitters/1", 650047),
            slot("/SpaceHeatSystem/mixed/emitters/0", 650047),
            slot("/SpaceHeatSystem/mixed/emitters/1", 650000),
        ];
        let run = |existing: bool| {
            let mut model = model(existing);
            let (mut errors, mut notices) = (Vec::new(), Vec::new());
            derive_zone_frac_convective(&mut model, &db(), &slots, &mut errors, &mut notices);
            let named = |path: &str, message: &str| (path.to_string(), message.to_string());
            (
                model,
                errors
                    .iter()
                    .map(|e| named(&e.path, &e.message))
                    .collect::<Vec<_>>(),
                notices
                    .iter()
                    .map(|n| named(&n.path, &n.message))
                    .collect::<Vec<_>>(),
            )
        };
        let (new, errors, notices) = run(false);
        assert_eq!(new["Zone"]["a"]["frac_convective_heating"], 0.82);
        // Two panel types: the first radiator's.
        assert_eq!(new["Zone"]["b"]["frac_convective_heating"], 0.82);
        assert_eq!(new["Zone"]["c"]["frac_convective_heating"], 0.95);
        assert_eq!(new["Zone"]["f"]["frac_convective_heating"], 0.5);
        assert!(new["Zone"]["e"].get("frac_convective_heating").is_none());
        // A circuit with no emitters is E059's ("has no emitters"), not a fraction fault.
        assert!(new["Zone"]["g"].get("frac_convective_heating").is_none());
        // Only the zone whose emitters differ has a note.
        assert_eq!(
            notices,
            [(
                "/SpaceHeatSystem/mixed/emitters/0".to_string(),
                "The heat emitters of zone '\u{2}b' have different convective fractions, so Vulcan uses the convective fraction of '0' (0.82) for the zone.".to_string()
            )]
        );
        assert_eq!(
            errors,
            [(
                "/SpaceHeatSystem/none/frac_convective".to_string(),
                "Zone '\u{2}d' takes its convective fraction from 'none', which has none. Enter the Convective fraction of 'none'.".to_string()
            )]
        );
        // Existing build: HEMIE Geometry replaces the zone and takes no fraction.
        let (existing, errors, notices) = run(true);
        assert_eq!(existing, model(true));
        assert!(errors.is_empty() && notices.is_empty());
    }

    /// The zone's fraction is the first emitter's of its main heating, whatever else heats it: each
    /// case is one zone's systems, its fraction, and the emitter that its note names.
    #[test]
    fn a_zone_with_mixed_heating_takes_the_first_emitter_of_its_main_heating() {
        // 650047 is T22 (0.82), 1000000 underfloor heating (blank, 0.5), 310000 a fan coil (1),
        // 697101 a storage heater (0.9), 820601 a gas fire (0.7).
        let wet = |ids: &[Option<u64>]| json!({"type": "WetDistribution", "emitters": ids.iter().map(|id| json!({"product_id": id, "frac_convective": 0.4})).collect::<Vec<_>>()});
        let (radiator, ufh, fan_coil) = (Some(650047), Some(1000000), Some(310000));
        let fire = json!({"type": "CombustionRoomHeater", "product_id": 820601});
        let storage = |id: Option<u64>| json!({"type": "ElecStorageHeater", "product_id": id});
        let mixed = |name: &str, value: &str| {
            format!("The heat emitters of zone '\u{2}z' have different convective fractions, so Vulcan uses the convective fraction of '{name}' ({value}) for the zone.")
        };
        let ufh_note = "Underfloor heating takes the HEM Database default of 0.5, because its product gives no convective fraction.";
        type Note = Option<(&'static str, String)>;
        let cases: [(&str, Value, Value, Note); 9] = [
            (
                "underfloor first",
                json!({"rads": wet(&[ufh, radiator])}),
                json!(0.5),
                Some((
                    "/SpaceHeatSystem/rads/emitters/0",
                    format!("{} {ufh_note}", mixed("0", "0.5")),
                )),
            ),
            (
                "radiator first",
                json!({"rads": wet(&[radiator, ufh])}),
                json!(0.82),
                Some((
                    "/SpaceHeatSystem/rads/emitters/0",
                    format!("{} {ufh_note}", mixed("0", "0.82")),
                )),
            ),
            // A typed fraction reaches nothing: the engine reads the product's.
            (
                "all underfloor",
                json!({"rads": wet(&[ufh, ufh])}),
                json!(0.5),
                Some(("/SpaceHeatSystem/rads/emitters/0", ufh_note.to_string())),
            ),
            (
                "fan coil",
                json!({"rads": wet(&[fan_coil])}),
                json!(1.0),
                None,
            ),
            // 'a fire' comes before 'rads' in the model, but a fire is not the main heating.
            (
                "radiators and a fire",
                json!({"a fire": fire.clone(), "rads": wet(&[radiator])}),
                json!(0.82),
                Some(("/SpaceHeatSystem/rads/emitters/0", mixed("0", "0.82"))),
            ),
            (
                "storage heater and a fire",
                json!({"storage": storage(Some(697101)), "a fire": fire}),
                json!(0.9),
                Some(("/SpaceHeatSystem/storage", mixed("storage", "0.9"))),
            ),
            (
                "storage heater",
                json!({"storage": storage(Some(697101))}),
                json!(0.9),
                None,
            ),
            // A product not picked keeps its own ask: the first one leaves the zone blank.
            (
                "first not picked",
                json!({"rads": wet(&[None, radiator])}),
                Value::Null,
                None,
            ),
            (
                "second not picked",
                json!({"rads": wet(&[radiator, None])}),
                json!(0.82),
                None,
            ),
        ];
        for (case, systems, fraction, named) in cases {
            let slots: Vec<ProductSlot> = systems
                .as_object()
                .unwrap()
                .iter()
                .flat_map(|(name, system)| match system["emitters"].as_array() {
                    Some(emitters) => emitters
                        .iter()
                        .enumerate()
                        .map(|(i, e)| {
                            let path = format!("/SpaceHeatSystem/{name}/emitters/{i}");
                            (path, e["product_id"].as_u64())
                        })
                        .collect(),
                    None => vec![(
                        format!("/SpaceHeatSystem/{name}"),
                        system["product_id"].as_u64(),
                    )],
                })
                .map(|(path, product_id)| ProductSlot {
                    path,
                    system_type: String::new(),
                    product_id,
                    source: ProductSource::Product,
                    label: None,
                    rule: String::new(),
                    technology_types: vec![],
                    default_source: None,
                    candidates: None,
                    row: None,
                    row_path: None,
                })
                .collect();
            let names: Vec<&String> = systems.as_object().unwrap().keys().collect();
            let mut model = json!({"IsExistingBuilding": false, "Zone": {"z": {"SpaceHeatSystem": names}}, "SpaceHeatSystem": systems});
            let (mut errors, mut notices) = (Vec::new(), Vec::new());
            derive_zone_frac_convective(&mut model, &db(), &slots, &mut errors, &mut notices);
            assert!(errors.is_empty(), "{case}: {errors:?}");
            assert_eq!(
                model["Zone"]["z"]["frac_convective_heating"], fraction,
                "{case}"
            );
            let notes: Vec<(&str, String)> = notices
                .iter()
                .map(|n| (n.path.as_str(), n.message.clone()))
                .collect();
            assert_eq!(notes, Vec::from_iter(named), "{case}");
        }
    }

    #[test]
    fn room_heaters_warm_air_and_dry_ufh_derive_the_zone_convective_fraction() {
        let mut model = json!({
            "IsExistingBuilding": false,
            "SpaceHeatSystem": {
                "stove": {"type": "CombustionRoomHeater", "product_id": 820601},
                "panel": {"type": "InstantElecHeater", "convective_type": "Free heating surface (radiators, radiant panels etc.)"},
                "ducted": {"type": "WarmAirDistribution", "HeatSourceWarmAir": "heater"},
                "hp air": {"type": "WarmAir", "frac_convective": 0.9},
                "ufh": {"type": "DryElectricUnderfloorHeating", "frac_convective": 0.3}
            },
            "Zone": {"stove": {"SpaceHeatSystem": "stove"}, "panel": {"SpaceHeatSystem": "panel"}, "ducted": {"SpaceHeatSystem": "ducted"}, "hp air": {"SpaceHeatSystem": "hp air"}, "ufh": {"SpaceHeatSystem": "ufh"}}
        });
        let slots = vec![ProductSlot {
            path: "/SpaceHeatSystem/stove".into(),
            system_type: "CombustionRoomHeater".into(),
            product_id: Some(820601),
            source: ProductSource::Product,
            label: None,
            rule: String::new(),
            technology_types: vec![],
            default_source: None,
            candidates: None,
            row: None,
            row_path: None,
        }];
        let (mut errors, mut notices) = (Vec::new(), Vec::new());
        derive_zone_frac_convective(&mut model, &db(), &slots, &mut errors, &mut notices);
        assert!(errors.is_empty(), "{errors:?}");
        assert!(notices.is_empty(), "{notices:?}");
        let zone = |name: &str| model["Zone"][name]["frac_convective_heating"].clone();
        assert_eq!(zone("stove"), 0.7);
        assert_eq!(zone("panel"), 0.7);
        assert_eq!(zone("ducted"), 0.95);
        assert_eq!(zone("hp air"), 0.9);
        assert_eq!(zone("ufh"), 0.3);
    }

    #[test]
    fn a_pick_must_match_the_rules_subclass_not_only_its_table() {
        let mut model = json!({
            "EnergySupply": {"mains gas": {"fuel": "mains_gas"}},
            "HeatSourceWet": {
                "a2a on water": {"type": "HeatPump", "source_type": "OutsideAir", "sink_type": "Water", "product_id": 693000},
                "oil on gas": {"type": "Boiler", "EnergySupply": "mains gas", "product_id": 690209},
                "gas on gas": {"type": "Boiler", "EnergySupply": "mains gas", "product_id": 690205},
                "no back boiler": {"type": "BackBoiler", "product_id": 820601},
                "back boiler": {"type": "BackBoiler", "product_id": 820602}
            },
            "WWHRS": {"w": {"type": "WWHRS_Instantaneous", "product_id": 83000}},
            "HotWaterDemand": {"Shower": {"s": {"WWHRS": "w", "WWHRS_configuration": "B"}}}
        });
        let (slots, errors, _) = resolve(&mut model, &Settings::default());
        let invalid: Vec<&str> = errors
            .iter()
            .filter(|e| e.code == "E_PRODUCT_INVALID")
            .map(|e| e.path.as_str())
            .collect();
        assert_eq!(
            invalid,
            [
                "/HeatSourceWet/a2a on water",
                "/HeatSourceWet/oil on gas",
                "/HeatSourceWet/no back boiler",
                "/WWHRS/w"
            ]
        );
        assert!(
            errors[0].message.contains("without sink type water"),
            "{}",
            errors[0].message
        );
        let ok = |path: &str| slots.iter().find(|s| s.path == path).unwrap().product_id;
        assert_eq!(ok("/HeatSourceWet/gas on gas"), Some(690205));
        assert_eq!(ok("/HeatSourceWet/back boiler"), Some(820602));
    }

    /// A picked product of another fuel fails where the data has a product of the supply's fuel.
    /// Where none burns it (a wood-log stove, house coal in a solid fuel boiler), the supply's
    /// fuel stands and a notice names both fuels.
    #[test]
    fn a_picked_product_of_another_fuel_fails_or_names_both_fuels() {
        let check = |supply: &str, section: &str, system: Value| {
            let model = json!({
                "EnergySupply": {"s": {"fuel": supply}},
                section: {"Stove": system}
            });
            let (mut errors, mut notices) = (Vec::new(), Vec::new());
            check_product_fuels(&model, &db(), &mut errors, &mut notices);
            let errors: Vec<String> = errors.into_iter().map(|e| e.message).collect();
            let notices: Vec<String> = notices
                .into_iter()
                .map(|n| format!("{} {}", n.path, n.message))
                .collect();
            (errors, notices)
        };
        let stove = |id: u64| json!({"type": "CombustionRoomHeater", "product_id": id, "EnergySupply": "s"});
        let (errors, notices) = check("wood_logs", "SpaceHeatSystem", stove(820631));
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            notices,
            ["/SpaceHeatSystem/Stove/product_id 'Stove': its product burns house coal, but its energy supply is wood logs. The HEM Database has no product of this type that burns wood logs, so HEM:EPC uses this product's data with the prices and carbon factors of wood logs."]
        );
        let (errors, notices) = check("house_coal", "SpaceHeatSystem", stove(820635));
        assert_eq!(
            errors,
            ["'Stove': its product burns wood pellets, but its energy supply is house coal. Pick a product that burns house coal."]
        );
        assert!(notices.is_empty());
        assert_eq!(
            check("house_coal", "SpaceHeatSystem", stove(820631)),
            (vec![], vec![])
        );
        // A smokeless solid fuel boiler on house coal, which no boiler product burns: it runs.
        let boiler = json!({"type": "SolidFuelBoiler", "product_id": 710001, "EnergySupply": "s"});
        let (errors, notices) = check("house_coal", "HeatSourceWet", boiler);
        assert!(errors.is_empty(), "{errors:?}");
        assert!(notices[0].contains("burns smokeless fuel, but its energy supply is house coal"));
    }

    #[test]
    fn duplicate_ids_and_unreadable_curves_are_loader_errors() {
        let mut data = pinned();
        let pi = data["ProductIdentification.csv"].clone();
        let first = pi.lines().nth(1).unwrap().to_string();
        data.insert("ProductIdentification.csv".into(), format!("{pi}\n{first}"));
        assert!(ProductDatabase::parse(&data).unwrap_err().contains("twice"));
        let mut data = pinned();
        data.insert(
            "WeatherCompensationCurve.csv".into(),
            "ID,Gradient\n1,steep\n".into(),
        );
        assert!(ProductDatabase::parse(&data)
            .unwrap_err()
            .contains("Weather compensation curve"));
    }

    /// A blank input with one candidate takes it, with its source; with two candidates it stays
    /// blank for the schema to ask.
    #[test]
    fn a_blank_input_with_one_candidate_takes_it() {
        let run = |supplies: Value| {
            let mut model = json!({
                "EnergySupply": supplies,
                "HeatSourceWet": {"hp": {"type": "HeatPump", "product_id": 693000, "boiler": {"EnergySupply": "mains gas"}},
                    "gas": {"type": "Boiler", "EnergySupply": "mains gas"}, "solid": {"type": "SolidFuelBoiler", "EnergySupply": "mains gas"}},
                "HeatSourceWarmAir": {"wa": {"type": "WarmAirCombustion", "EnergySupply": "mains gas"}},
                // A room heater whose product gives auxiliary power fields.
                "SpaceHeatSystem": {"rh": {"type": "CombustionRoomHeater", "product_id": 820601, "EnergySupply": "mains gas"}},
                "SpaceCoolSystem": {"ac": {"type": "AirConditioning"}},
                "HotWaterSource": {"hw": {"type": "StorageTank", "HeatSource": {"hwo_hp": {"type": "HeatPump_HWOnly"}, "immersion": {"type": "ImmersionHeater"}}}},
                "InfiltrationVentilation": {"MechanicalVentilation": {"MEV": {"vent_type": "Intermittent MEV"}}},
                "OnSiteGeneration": {"PV": {"type": "PhotovoltaicSystem"}}
            });
            let mut derived = Vec::new();
            fill_single_candidates(&mut model, Some(&db()), &Map::new(), &mut derived);
            let got: Vec<(String, String, Value, Option<String>)> = derived
                .into_iter()
                .map(|d| (d.path, d.field, d.value, d.from))
                .collect();
            (model, got)
        };
        let only = || Some("from the only electricity supply".to_string());
        let (model, derived) =
            run(json!({"mains elec": {"fuel": "electricity"}, "mains gas": {"fuel": "mains_gas"}}));
        // Each system that takes an auxiliary supply gets the only electricity supply.
        let aux = |path: &str| {
            (
                path.to_string(),
                "EnergySupply_aux".to_string(),
                json!("mains elec"),
                only(),
            )
        };
        assert_eq!(
            derived,
            vec![
                aux("/HeatSourceWet/gas"),
                aux("/HeatSourceWet/solid"),
                aux("/HeatSourceWarmAir/wa"),
                // A hybrid heat pump's boiler: its auxiliary supply, not its fuel.
                aux("/HeatSourceWet/hp/boiler"),
                aux("/SpaceHeatSystem/rh"),
                (
                    "/HeatSourceWet/hp".into(),
                    "EnergySupply".into(),
                    json!("mains elec"),
                    only()
                ),
                (
                    "/HeatSourceWet/hp".into(),
                    "source_type".into(),
                    json!("OutsideAir"),
                    Some("from the product".into())
                ),
                (
                    "/SpaceCoolSystem/ac".into(),
                    "EnergySupply".into(),
                    json!("mains elec"),
                    only()
                ),
                (
                    "/HotWaterSource/hw/HeatSource/hwo_hp".into(),
                    "EnergySupply".into(),
                    json!("mains elec"),
                    only()
                ),
                (
                    "/HotWaterSource/hw/HeatSource/immersion".into(),
                    "EnergySupply".into(),
                    json!("mains elec"),
                    only()
                ),
                (
                    "/InfiltrationVentilation/MechanicalVentilation/MEV".into(),
                    "EnergySupply".into(),
                    json!("mains elec"),
                    only()
                ),
                (
                    "/OnSiteGeneration/PV".into(),
                    "EnergySupply".into(),
                    json!("mains elec"),
                    only()
                ),
            ]
        );
        assert_eq!(model["SpaceCoolSystem"]["ac"]["EnergySupply"], "mains elec");
        // Two electricity supplies: no supply is filled; the product still gives the source type.
        let (model, derived) =
            run(json!({"mains elec": {"fuel": "electricity"}, "second": {"fuel": "electricity"}}));
        assert_eq!(derived.len(), 1, "{derived:?}");
        assert!(model["SpaceCoolSystem"]["ac"].get("EnergySupply").is_none());
    }

    /// AUX_SUPPLY_TYPES are the types whose HEM:EPC schema requires an auxiliary supply.
    #[test]
    fn the_aux_supply_types_are_the_schemas() {
        let schema: Value = serde_json::from_str(include_str!(
            "../../../data/schemas/hem_epc_orchestrator_input.schema.json"
        ))
        .unwrap();
        let mut required: Vec<&str> = schema["$defs"]
            .as_object()
            .unwrap()
            .values()
            .filter(|d| {
                d["required"]
                    .as_array()
                    .is_some_and(|r| r.iter().any(|f| f == "EnergySupply_aux"))
            })
            .filter_map(|d| d["properties"]["type"]["const"].as_str())
            .collect();
        required.sort_unstable();
        required.dedup();
        let mut ours = AUX_SUPPLY_TYPES.to_vec();
        ours.sort_unstable();
        assert_eq!(required, ours);
    }

    /// A heat interface unit on a heat network takes the network's supply object, whose product
    /// the unit picks; a named supply it still states is not used, and a notice says so.
    #[test]
    fn a_heat_network_unit_takes_the_networks_supply() {
        let mut model = json!({"HeatSourceWet": {
            "on": {"type": "HIU", "is_heat_network": true, "EnergySupply": {"product_id": 210008}},
            "named": {"type": "HIU", "is_heat_network": true, "EnergySupply": "mains gas"},
            "off": {"type": "HIU", "is_heat_network": false, "EnergySupply": "mains gas"},
            "left": {"type": "HIU", "is_heat_network": false, "EnergySupply": {"product_id": 210008}}
        }});
        let mut notices = Vec::new();
        heat_network_supplies(
            &mut model,
            &ProductDatabase::parse(&pinned()).unwrap(),
            &mut notices,
        );
        let units = &model["HeatSourceWet"];
        assert_eq!(
            units["on"]["EnergySupply"],
            json!({"product_id": 210008, "name": "on", "is_export_capable": false})
        );
        assert_eq!(
            units["named"]["EnergySupply"],
            json!({"name": "named", "is_export_capable": false})
        );
        assert_eq!(units["off"]["EnergySupply"], "mains gas");
        // Off a network, a network supply left from Yes goes; the required supply asks for one.
        assert!(units["left"].get("EnergySupply").is_none());
        let messages: Vec<&str> = notices.iter().map(|n| n.message.as_str()).collect();
        assert_eq!(messages, [
            "'named' is on a heat network, so it takes its heat from the network, not from energy supply 'Mains gas'.",
            "'left' is not on a heat network, so it does not use the heat network picked for it.",
        ]);
    }
}

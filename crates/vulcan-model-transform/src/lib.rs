// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Canonical, host-independent Geometry CSV to HEM model transformation.
//!
//! Hosts supply CSV, schema, defaults, selected profile and upstream version
//! metadata as content. This crate performs no workspace lookup and exposes no
//! calculation, batch, SAP/RdSAP, detailed-solver, telemetry or product runtime.

pub mod builder;
pub mod error {
    pub use vulcan_csv_codec::error::*;
}
pub mod parser {
    pub use vulcan_csv_codec::parser::*;
}
mod assembly_u_value;
mod electricity_supply;
use vulcan_engine_facts as engine_facts;
mod epc_mappings;
pub mod epc_products;
mod fabric_preset;
pub mod finalization;
mod ground_u_value;
mod heat_pump_figures;
mod hemie;
mod pv_shading;
pub use pv_shading::{
    southern_sky_blocked, windows_sky_blocked, PvShadingItem, SapPvOvershading,
    SapWindowsOvershading, SAP_ROOF_WINDOW_PITCH_BELOW,
};
mod metadata_labels;
pub mod preflight_diagnostics;
mod radiator_types;
mod schema_validation;
mod shared_tables;
mod shared_walls;
mod target_mappings;
mod template_classes;
pub mod ufh_products;
pub mod unsupported;
pub mod window_open_area;
pub use assembly_u_value::{
    assembly_fabric, AssemblyElement, AssemblyFabric, AssemblyFabricDetail,
};
pub use builder::{add_builtin_energy_supplies, turn_bearings};
pub use fabric_preset::{
    fabric_preset_check, fabric_preset_element, fabric_preset_element_json, fabric_preset_family,
    fabric_preset_family_name, fabric_preset_problem, fabric_presets, FabricPresetProblem,
    BUILT_IN_FABRIC_PRESETS, RENAMED_FABRIC_PRESETS,
};
pub use ground_u_value::ground_floor_u_value;

/// The System defaults that need only a system's type (`epc_mappings::system_field_defaults`),
/// for the editor to show before a check has run: JSON list of `{pattern, type, field, value,
/// unless?}`. `epc`: the HEM:EPC target, whose converter applies its own too.
pub fn system_field_defaults(epc: bool) -> String {
    serde_json::to_string(&epc_mappings::system_field_defaults(epc)).expect("defaults serialise")
}
pub use hemie::{
    fabric_rows_json, ground_floor_json, name_sources as name_hemie_sources,
    room_in_roof_errors_json, rooms_in_roof_json, BuildingPartElements, HemieQuadrant,
    HemieShading,
};
pub use target_mappings::map_target_unobstructed_shading;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelProfile {
    Core,
    Fhs,
    /// HEM:EPC full input (new build), validated against the HEM:EPC Orchestrator input
    /// schema (`data/schemas/hem_epc_orchestrator_input.schema.json`, Orchestrator 0.13.2a0).
    Epc,
}

/// Each question a profile answers. Exhaustive matches only: a new profile must
/// answer every question here before the crate compiles. EPC evidence cites the
/// vendored Orchestrator schema (`$defs/...`) and the EPC wrapper 0.13.2 source.
impl ModelProfile {
    /// Input runs through a wrapper (FHS or EPC), so the request must carry that
    /// wrapper's version. EPC: the Orchestrator runs EPC wrapper 0.13.2.
    pub fn requires_wrapper_version(self) -> bool {
        match self {
            Self::Core => false,
            Self::Fhs | Self::Epc => true,
        }
    }

    /// A ventilation scenario that removes every fan is refused: FHS Part F needs at least one
    /// mechanical vent. FHS only (HEM_EPC Integration Plan Q6): the EPC wrapper runs no Part F
    /// checks, and Core has no wrapper.
    pub fn refuses_scenario_removing_every_fan(self) -> bool {
        match self {
            Self::Core | Self::Epc => false,
            Self::Fhs => true,
        }
    }

    /// A ventilation scenario's MVHR unit must be a HEM Product Database product (it states a
    /// `product_id`). EPC: the Orchestrator schema takes MVHR only as `MVHRProduct` (full input)
    /// or `MVHRSystemProduct` (HEMIE Geometry, where a scenario installs no MVHR: it is modelled
    /// in the editor). FHS and Core take a generic unit.
    pub fn requires_mvhr_product(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// The smallest floor area (m²) the target's schema takes. FHS: 5 (`input_fhs.schema.json`).
    /// EPC full input and Core take any area above 0.
    pub(crate) fn smallest_floor_m2(self) -> Option<f64> {
        match self {
            Self::Fhs => Some(5.0),
            Self::Core | Self::Epc => None,
        }
    }

    /// Merged JSON must also parse as the HEM engine's own `Input` (E049).
    /// EPC: the input is wrapper input for Core 2.0, not the pinned engine's `Input`.
    pub(crate) fn parses_as_core_engine_input(self) -> bool {
        match self {
            Self::Core => true,
            Self::Fhs | Self::Epc => false,
        }
    }

    /// CSV zones are consolidated into the first. FHS: the input schema allows one zone.
    /// EPC: true, but nothing is ever merged: several zones are rejected before consolidation
    /// (`rejects_several_zones`), so with its one zone this only sends every wet emitter to
    /// that zone, as for FHS.
    pub(crate) fn consolidates_to_single_zone(self) -> bool {
        match self {
            Self::Core => false,
            Self::Fhs | Self::Epc => true,
        }
    }

    /// Several CSV zones are an error naming them, never merged. EPC: `Zone` is a map, but a
    /// model with more than one heated zone needs `ZoneProcessingOrder` (EPC wrapper
    /// `models/input.py`), which has no Vulcan source yet.
    pub(crate) fn rejects_several_zones(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// Zones carry `livingroom_area` + `restofdwelling_area` and no `area`, `height`
    /// or `temp_setpnt_init`. EPC: `$defs/Zone` requires both areas and has no `area`.
    pub(crate) fn zone_uses_living_and_rest_areas(self) -> bool {
        match self {
            Self::Core => false,
            Self::Fhs | Self::Epc => true,
        }
    }

    /// A zone with no living room area (none entered, no living room labelled) is one error asking
    /// for it, before the schema's failure of the zone as a whole. FHS keeps its own checks. Its code,
    /// E_EPC_SPACE_LABELS, keeps its name for telemetry: it means "no living room area".
    pub(crate) fn asks_for_living_room_area(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// A transparent element with no positive `area` gets width × height as its area.
    /// EPC: `$defs/BuildingElementTransparent` has no `area`.
    pub(crate) fn derives_transparent_area_from_dimensions(self) -> bool {
        match self {
            Self::Core => true,
            Self::Fhs | Self::Epc => false,
        }
    }

    /// `orientation360` of a building element or a PV array must be a whole number: the a7 and a9
    /// FHS schemas type it `"integer"` (the FHS wrapper validates its input against the schema).
    /// Every `pitch` is `"type": "number"`, so it is sent as it is. The engine takes any angle,
    /// and Core and EPC type every `orientation360` `"number"`.
    /// method-note: fhs-whole-degree-orientation
    pub(crate) fn requires_integer_orientation(self) -> bool {
        match self {
            Self::Core | Self::Epc => false,
            Self::Fhs => true,
        }
    }

    /// A building element's or PV array's `orientation360` as this target takes it: the nearest
    /// whole degree on FHS (`requires_integer_orientation`), else as given. The one rule, for the
    /// converter (`builder.rs` `orientation_for_target`) and a turned scenario
    /// (hem-target-core `target_scenario.rs`).
    pub fn orientation360_for_target(self, angle: f64) -> Value {
        if self.requires_integer_orientation() {
            Value::from(angle.round() as i64)
        } else {
            Value::from(angle)
        }
    }

    /// The model's zones come only from the drawing, never from the defaults template's demo zone.
    pub(crate) fn requires_authored_zones(self) -> bool {
        match self {
            Self::Core => false,
            Self::Fhs | Self::Epc => true,
        }
    }

    /// Hot-water source and wet heat plant come only from authored `Systems` rows,
    /// never from defaults-template entries, so a link to a missing heat source is reported,
    /// never moved (`relink_core_template_heat_source` is Core's only). EPC: every
    /// system needs a HEM Database product, which a template entry cannot carry.
    pub(crate) fn requires_authored_heating_systems(self) -> bool {
        match self {
            Self::Core => false,
            Self::Fhs | Self::Epc => true,
        }
    }

    /// Output takes the wrapper family's shared field shapes: `metadata.hem_core_version`,
    /// the cold-water source chosen in CSV Metadata, the enum `test_pressure`, and
    /// wrapper cleanup of Core-only root keys, building elements and energy supplies.
    /// EPC: `$defs/Metadata`, `$defs/TestPressure`, no root `SimulationTime`/`InternalGains`/`Control`.
    pub(crate) fn uses_wrapper_field_shapes(self) -> bool {
        match self {
            Self::Core => false,
            Self::Fhs | Self::Epc => true,
        }
    }

    /// Root `ColdWaterSource` is an object keyed by the source name (`{"mains water": {}}`).
    /// EPC differs: `$defs/ColdWaterSource` is the bare string enum.
    pub(crate) fn keys_cold_water_source_by_name(self) -> bool {
        match self {
            Self::Core | Self::Fhs => true,
            Self::Epc => false,
        }
    }

    /// A hot water source that states no cold water source takes the model's, as one that states
    /// it does (`apply_wrapper_cold_water_source`): every FHS and EPC hot water source type
    /// requires one, and the editor asks for it once, in the model's settings.
    pub(crate) fn fills_hot_water_cold_water_source(self) -> bool {
        match self {
            Self::Core => false,
            Self::Fhs | Self::Epc => true,
        }
    }

    /// Every wet heat source states `is_heat_network`: true for a heat interface unit (it takes its
    /// heat from the network), and false unless authored otherwise.
    /// EPC differs: only its HIU and DirectFeed definitions declare it, and require it, so it
    /// is authored on those systems and never inserted.
    pub(crate) fn wet_heat_sources_state_is_heat_network(self) -> bool {
        match self {
            Self::Core | Self::Epc => false,
            Self::Fhs => true,
        }
    }

    /// `InfiltrationVentilation.cross_vent_possible` is kept. FHS removes it; EPC differs:
    /// its InfiltrationVentilation requires it.
    pub(crate) fn keeps_cross_vent_possible(self) -> bool {
        match self {
            Self::Core | Self::Epc => true,
            Self::Fhs => false,
        }
    }

    /// Root booleans whose absent Metadata row means `false` (the Geometry CSV contract).
    /// EPC differs: it has neither FHS field, and its own root booleans
    /// (`IsExistingBuilding`, `HasElectricitySmartMeter`) come from Metadata or the
    /// target's defaults, never from a code constant.
    pub(crate) fn implicit_false_root_booleans(self) -> &'static [&'static str] {
        match self {
            Self::Core | Self::Epc => &[],
            Self::Fhs => &[
                "KitchenExtractorHoodExternal",
                "PartO_active_cooling_required",
            ],
        }
    }

    /// `General.build_type` is the built form (`detached`, `semi_detached_end_terrace`,
    /// `mid_terrace`, ...), derived from party walls unless Metadata states a schema value.
    /// EPC differs: `$defs/BuildType` replaces the FHS `house`/`flat`.
    pub(crate) fn derives_build_type_from_party_walls(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// A PV system lists its arrays in `panels[]`; inverter fields stay on the system.
    /// EPC differs: `$defs/PhotovoltaicSystemWithPanels`.
    pub(crate) fn lists_pv_panels(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// Opaque elements state `solar_absorption_coeff`, not `colour`. EPC differs:
    /// `$defs/BuildingElementOpaque` requires the coefficient and has no `colour`.
    pub(crate) fn uses_solar_absorption_coeff(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// Element keys the conversion reads into other inputs, so the HEM element does not carry them
    /// and no omission names them: the existing-building conversion's own keys
    /// (`hemie::ELEMENT_ONLY_KEYS`), and on EPC the colour, which gives the solar absorption
    /// coefficient (and the existing-building construction's colour). A ventilation row's are
    /// `hemie::VENT_ROW_KEYS`.
    pub(crate) fn consumes_element_key(self, key: &str) -> bool {
        crate::hemie::ELEMENT_ONLY_KEYS.contains(&key)
            || (key == "colour" && self.uses_solar_absorption_coeff())
    }

    /// Appliances are presence flags (`has_dryer`, `has_dishwasher`,
    /// `has_separate_fridge_or_freezer`) plus `Oven` and `Hobs` with an energy supply.
    /// EPC differs: `$defs/Appliances`, `$defs/CookingAppliance`.
    pub(crate) fn states_appliance_presence(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// A cylinder's wet coil states `primary_flow_rate` and `heat_transfer_rate_W_per_K`,
    /// and its thermostat sits in `tank_controls`. EPC differs:
    /// `$defs/epc_wrapper__models__hot_water__TankHeatSourceWetServiceWaterRegular`, `$defs/TankControl`.
    pub(crate) fn states_cylinder_coil_and_tank_controls(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// Global Settings states mains electricity's export to the grid, its export limit and what
    /// takes surplus electricity first (`electricity_supply.rs`). EPC differs: its supply inputs
    /// wait on DESNZ (E68), and the editor lists the rows under the target as values it does not read.
    pub(crate) fn states_electricity_supply_rows(self) -> bool {
        match self {
            Self::Core | Self::Epc => false,
            Self::Fhs => true,
        }
    }

    /// A heat network supply is the object of the factors the network declares, which the
    /// converter builds (`build_heat_network_supplies`): the FHS wrapper reads it
    /// (`create_custom_energy_supply_factors`, future_homes_standard.rs). EPC differs: the
    /// assessor identifies the network's HEM Database product, which gives its factors. Core
    /// differs: its `EnergySupply_heat_network` names a model supply.
    pub(crate) fn takes_heat_network_factors(self) -> bool {
        match self {
            Self::Core | Self::Epc => false,
            Self::Fhs => true,
        }
    }

    /// Systems reference HEM Database products (`product_id`), resolved from
    /// `TransformRequest::product_data` (`epc_products`). EPC differs: 46 schema definitions require
    /// `product_id`; the Orchestrator substitutes each product record before the wrapper runs.
    pub(crate) fn references_products(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// Metadata rows the model must state: an absent row is an error, never the template's
    /// value, which is the HEM demo dwelling's (principle 3; `template_classes.json`). FHS asks for
    /// every design fact its template holds. EPC differs: DESNZ marks more inputs required.
    pub(crate) fn required_metadata_rows(self) -> &'static [&'static str] {
        match self {
            Self::Core => &["AirPermeability_test_result"],
            Self::Fhs => &[
                "PartGcompliance",
                "NumberOfBedrooms",
                "NumberOfWetRooms",
                "HeatingControlType",
                "General_build_type",
                "General_storeys_in_dwelling",
                "Ventilation_altitude",
                "Ventilation_shield_class",
                "Ventilation_terrain_class",
                "Ventilation_noise_nuisance",
                "AirPermeability_test_pressure",
                "AirPermeability_test_result",
            ],
            Self::Epc => &[
                "PartGcompliance",
                "HasElectricitySmartMeter",
                "NumberOfBedrooms",
                "NumberOfWetRooms",
                "HeatingControlType",
                "IsExistingBuilding",
                "General_storeys_in_dwelling",
                "ColdWaterSource",
                "Ventilation_cross_vent_possible",
                "Ventilation_altitude",
                "Ventilation_shield_class",
                "Ventilation_terrain_class",
                "AirPermeability_test_pressure",
                "AirPermeability_test_result",
                "AirPermeability_ventilation_zone_height",
            ],
        }
    }

    /// Metadata rows whose absent value is DESNZ's default, never the template's: the template
    /// value is removed, a new build takes DESNZ's value with a notice
    /// (`epc_mappings::apply_desnz_defaults`), and HEMIE applies its own on an existing
    /// building. EPC differs: noise nuisance defaults to No.
    pub(crate) fn desnz_default_rows(self) -> &'static [&'static str] {
        match self {
            Self::Core | Self::Fhs => &[],
            Self::Epc => &["Ventilation_noise_nuisance"],
        }
    }

    /// The terrain class an absent `Ventilation_terrain_class` row means on Core: Suburban.
    /// It replaces the template's value before any row merges, so a Systems or Metadata row
    /// still wins and the Metadata warning lists it as the value used. FHS and EPC differ: the
    /// row is required (`required_metadata_rows`).
    pub(crate) fn default_terrain_class(self) -> Option<&'static str> {
        match self {
            Self::Core => Some("Suburban"),
            Self::Fhs | Self::Epc => None,
        }
    }

    /// Required rows an existing building may leave out, DESNZ-defined: HEMIE counts the storeys,
    /// with no air test it estimates the leakage, and shield class follows the terrain class. An absent row removes
    /// the template's value, so only a stated value reaches HEMIE.
    pub(crate) fn existing_building_optional_rows(self) -> &'static [&'static str] {
        match self {
            Self::Core | Self::Fhs => &[],
            Self::Epc => &[
                "General_storeys_in_dwelling",
                "Ventilation_shield_class",
                "AirPermeability_test_pressure",
                "AirPermeability_test_result",
                "AirPermeability_ventilation_zone_height",
            ],
        }
    }

    /// A zone row may state `frac_convective_heating`. EPC differs: the wrapper's zone model
    /// requires it for a heated zone.
    pub(crate) fn states_zone_convective_fraction(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// A supply takes two or more batteries, by name. EPC: `ElectricBattery` is one product or a map
    /// of them. FHS and Core take one battery on each supply.
    pub(crate) fn takes_batteries_by_name(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// A battery keeps an authored `grid_charging_possible`. Core and EPC require it on a battery.
    /// FHS differs: its schema lacks the field, so the converter strips it and reports it.
    pub(crate) fn keeps_battery_grid_charging(self) -> bool {
        match self {
            Self::Fhs => false,
            Self::Core | Self::Epc => true,
        }
    }

    /// Every missing element field is named by `epc_mappings::check_element_fields`, so no other
    /// check names one again. EPC only: its schema gives no default for these fields.
    pub(crate) fn checks_element_fields(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// A party wall states `party_wall_lining_type` exactly when its cavity type takes one.
    /// EPC differs: HEM Core 2.0.0a4 `BuildingElementPartyWall.validate_party_wall_lining_type`
    /// (pydantic) rejects a lining type on any other cavity, which the JSON schema allows.
    pub(crate) fn checks_party_wall_lining(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// Systems the converter cannot express fail naming each one, and references between
    /// systems must name an entry that exists. EPC differs: its full input has system types
    /// (unconditioned zones, warm-air heaters, flues, heat-pump cooling) whose references the
    /// JSON schema cannot check. `HeatSourceWarmAir` and
    /// `ZoneUnconditioned` Systems rows and the `Positive input ventilation` vent type route
    /// only here: Vulcan converts them for no other schema.
    pub(crate) fn checks_system_catalogue(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// A derived heated-basement U-value is the whole basement: the floor and its walls below
    /// ground weighted by area (`ground_u_value`), and the walls drawn below ground go to HEM from
    /// ground level up (`builder.rs` `cut_basement_walls_at_ground`). EPC differs: the weighting is
    /// DESNZ-defined for HEM:EPC; FHS and Core take the basement floor's U alone.
    pub(crate) fn weights_basement_walls_into_floor_u(self) -> bool {
        match self {
            Self::Core | Self::Fhs => false,
            Self::Epc => true,
        }
    }

    /// The family of fabric presets the profile takes (`FabricPreset` Metadata row). EPC: a
    /// preset for HEM:EPC new build; an existing building takes none (`fabric_preset::read`).
    pub(crate) fn fabric_preset_family(self) -> &'static str {
        match self {
            Self::Core | Self::Fhs => "fhs",
            Self::Epc => "epc",
        }
    }
}

/// Explicit converter contract; release labels never select translation rules implicitly.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConversionProfile {
    #[default]
    CurrentRustFhs,
    PythonFhsA9,
    DividedOpeningHalfPartitionV1,
    PhysicalOpeningFullPartitionV1,
    #[serde(rename = "physical_opening_full_partition_party_wall_u_v1")]
    PhysicalOpeningFullPartitionPartyWallUV1,
    /// HEM:EPC full input as the Orchestrator 0.13.2a0 schema defines it.
    EpcFullInputV1,
}

/// Input meaning, independent of the implementation language and release label.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ElementInputConvention {
    DividedOpeningHalfPartition,
    PhysicalOpeningFullPartition,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct InputContract {
    pub elements: ElementInputConvention,
    pub party_wall_requires_whole_u: bool,
    pub requires_main_hot_water_source: bool,
    /// The wrapper reads the main hot water source by the fixed name `hw cylinder` after the
    /// run, so a single source the user named otherwise takes that name in the model.
    pub names_main_hot_water_source: bool,
    pub requires_detailed_thermal_bridges: bool,
    /// The zone's `ThermalBridging` takes a number (the simplified total) as well as bridge rows:
    /// the a7 FHS schema (`type: ["object","number"]`) and HEM:EPC (`anyOf` number); not a9 (object
    /// only) or a8 (its wrapper needs rows, `E_A8_THERMAL_BRIDGING`).
    pub takes_thermal_bridging_total: bool,
    pub uses_exact_empty_shading_sectors: bool,
    /// Pinned Python core meters fan-coil power through the wet system's own `EnergySupply` and
    /// crashes when it is absent.
    pub fan_coil_needs_energy_supply: bool,
    /// Pinned Python core reads an extract fan's exhaust position only from the flat fields.
    pub fan_reads_flat_exhaust_position: bool,
    /// Rust a7's schema rejects Appliances that name neither Fridge nor Fridge-Freezer.
    pub schema_needs_named_cold_appliance: bool,
    /// The a7 FHS schema requires a radiator circuit's own `thermal_mass` even when every
    /// radiator states its own; a9 and HEM:EPC require it only for a radiator that states none.
    pub radiator_circuit_needs_thermal_mass: bool,
    /// The HEM:FHS 1.0.0a9 wrapper requires an HIU's `building_level_distribution_losses` in a flat
    /// and refuses them in a house (`apply_defaults`, future_homes_standard.rs at f2c2425f); its
    /// schemas (Vulcan's and ECaaS's) do not say so. The a7 schema requires them on every HIU.
    pub hiu_losses_follow_build_type: bool,
    /// What the wrapper reads an areal heat capacity class as, and where it takes a number;
    /// `None` where no pinned wrapper source was checked.
    pub areal_heat_capacity: Option<ArealHeatCapacityInput>,
}

/// The areal heat capacity classes, lightest first (`fabric_values.json`, which the editor reads too).
pub fn areal_heat_capacity_classes() -> &'static [String; 5] {
    &shared_tables::FABRIC.areal_heat_capacity.classes
}
/// J/(m²·K) per class, EN ISO 52016-1 Table B.14: HEM:FHS 1.0.0a7 (`fabric_values.json`).
pub fn surface_areal_heat_capacity() -> &'static [f64; 5] {
    &shared_tables::FABRIC.areal_heat_capacity.surface
}
/// J/(m²·K) per class over the full depth of the element: HEM:FHS 1.0.0a9 and HEM:EPC 0.13.2
/// (`fabric_values.json`).
pub fn full_depth_areal_heat_capacity() -> &'static [f64; 5] {
    &shared_tables::FABRIC.areal_heat_capacity.full_depth
}
/// The element types whose a9 schema takes a number in place of a class.
pub const AREAL_HEAT_CAPACITY_NUMBER_PARTITIONS: [&str; 2] = [
    "BuildingElementAdjacentConditionedSpace",
    "BuildingElementAdjacentUnconditionedSpace_Simple",
];

/// Where a wrapper takes a number in J/(m²·K) in place of a class.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArealHeatCapacityNumbers {
    NoElement,
    Partitions,
    AllElements,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ArealHeatCapacityInput {
    pub classes: &'static [f64; 5],
    pub numbers: ArealHeatCapacityNumbers,
}

impl ArealHeatCapacityInput {
    pub fn takes_number(&self, element_type: &str) -> bool {
        match self.numbers {
            ArealHeatCapacityNumbers::NoElement => false,
            ArealHeatCapacityNumbers::Partitions => {
                AREAL_HEAT_CAPACITY_NUMBER_PARTITIONS.contains(&element_type)
            }
            ArealHeatCapacityNumbers::AllElements => true,
        }
    }
    /// The class whose value is nearest; on a tie, the lighter one.
    pub fn nearest_class(&self, j_per_m2k: f64) -> &'static str {
        let mut best = 0;
        for (i, value) in self.classes.iter().enumerate() {
            if (j_per_m2k - value).abs() < (j_per_m2k - self.classes[best]).abs() - 1e-3 {
                best = i;
            }
        }
        areal_heat_capacity_classes()[best].as_str()
    }
}

impl ConversionProfile {
    /// The pinned wrapper's areal heat capacity input; `None` where no pinned wrapper source was
    /// checked.
    pub fn areal_heat_capacity_input(self) -> Option<ArealHeatCapacityInput> {
        use ArealHeatCapacityNumbers::*;
        let (classes, numbers) = match self {
            Self::CurrentRustFhs | Self::DividedOpeningHalfPartitionV1 => {
                (surface_areal_heat_capacity(), NoElement)
            }
            Self::PythonFhsA9 | Self::PhysicalOpeningFullPartitionPartyWallUV1 => {
                (full_depth_areal_heat_capacity(), Partitions)
            }
            Self::EpcFullInputV1 => (full_depth_areal_heat_capacity(), AllElements),
            Self::PhysicalOpeningFullPartitionV1 => return None,
        };
        Some(ArealHeatCapacityInput { classes, numbers })
    }

    /// Compatibility boundary for published preparation artifacts. New profiles
    /// describe the same contracts without tying them to a language or release.
    pub(crate) fn input_contract(self) -> InputContract {
        let (physical_openings, whole_u, detailed_bridges) = match self {
            Self::CurrentRustFhs | Self::DividedOpeningHalfPartitionV1 => (false, false, false),
            Self::PhysicalOpeningFullPartitionV1 => (true, false, true),
            Self::PythonFhsA9 | Self::PhysicalOpeningFullPartitionPartyWallUV1 => {
                (true, true, false)
            }
            // `window_part_list` is required and party walls take only
            // `thermal_resistance_construction` (no `u_value_whole_wall`).
            Self::EpcFullInputV1 => (true, false, false),
        };
        InputContract {
            elements: if physical_openings {
                ElementInputConvention::PhysicalOpeningFullPartition
            } else {
                ElementInputConvention::DividedOpeningHalfPartition
            },
            party_wall_requires_whole_u: whole_u,
            // FHS notional indexes the `hw cylinder` key. The EPC wrapper's schema takes any key,
            // but its results read `hw cylinder` (epc_wrapper project_lookups.py
            // `_is_water_heating` at 0.13.2), so the EPC model names its source that.
            requires_main_hot_water_source: physical_openings
                && !matches!(self, Self::EpcFullInputV1),
            names_main_hot_water_source: matches!(self, Self::EpcFullInputV1),
            requires_detailed_thermal_bridges: detailed_bridges,
            takes_thermal_bridging_total: matches!(
                self,
                Self::CurrentRustFhs | Self::DividedOpeningHalfPartitionV1 | Self::EpcFullInputV1
            ),
            uses_exact_empty_shading_sectors: physical_openings,
            fan_coil_needs_energy_supply: physical_openings,
            fan_reads_flat_exhaust_position: physical_openings,
            schema_needs_named_cold_appliance: !physical_openings,
            radiator_circuit_needs_thermal_mass: !physical_openings,
            hiu_losses_follow_build_type: matches!(self, Self::PythonFhsA9),
            areal_heat_capacity: self.areal_heat_capacity_input(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VersionMetadata {
    pub hem_core_version: String,
    /// Version of the wrapper the input runs through (FHS or EPC).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrapper_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransformRequest {
    pub csv: String,
    pub schema_json: String,
    pub defaults_json: String,
    pub profile: ModelProfile,
    #[serde(default)]
    pub conversion_profile: ConversionProfile,
    pub version_metadata: VersionMetadata,
    /// The HEM Database product CSVs the target pins, keyed by file name (for example
    /// `ProductIdentification.csv`). The host passes its target's verified bytes; a profile
    /// that references products fails without them. Ignored by every other profile.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub product_data: epc_products::ProductData,
}

/// Where a slot's product came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProductSource {
    /// Picked by the user: on the element, or by a model setting.
    Product,
    /// Chosen by a rule on this conversion; never stored on the element.
    Default,
}

/// What a slot falls back to without the element's own pick.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DefaultSource {
    /// The only product of its kind in the pinned data.
    SingleProduct,
    /// A valid model setting (Metadata row).
    ModelSetting,
}

/// A product a slot accepts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProductCandidate {
    pub id: u64,
    /// Brand, model name and qualifier.
    pub label: String,
    pub technology_type: String,
    /// A radiator's type and height (mm).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radiator_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<String>,
    /// Why the target cannot run this product, where it cannot (`unsupported`): the picker
    /// lists it disabled, with this reason.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unsupported: Option<String>,
}

/// A system that needs a HEM Database product, as the converted model holds it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProductSlot {
    /// Model path of the system object in the converted model.
    pub path: String,
    /// The system's own type (`type`, `wet_emitter_type` or `vent_type`).
    pub system_type: String,
    /// The product the slot carries, if any. None means the model is invalid.
    pub product_id: Option<u64>,
    pub source: ProductSource,
    /// The product's brand, model name and qualifier.
    pub label: Option<String>,
    /// How the product was chosen, or what the user must pick.
    pub rule: String,
    /// The HEM Database technology types this slot accepts.
    pub technology_types: Vec<String>,
    /// What the slot falls back to when the element's own pick is removed, if anything.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_source: Option<DefaultSource>,
    /// Key in [`TransformOutput::product_candidates`] of every product the slot accepts, for a
    /// picker; slots with the same rule share one list. None when the slot has no rule.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub candidates: Option<String>,
    /// Name of the Geometry CSV row the system comes from, where one does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row: Option<String>,
    /// Model path of that row's own object: the slot's object sits at `path` below it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_path: Option<String>,
}

/// A value the converter derives for an input the model leaves blank (DESNZ-defined), for the
/// editor to show as the field's placeholder.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DerivedDefault {
    /// Model path of the system, as [`ProductSlot::path`] names it.
    pub path: String,
    pub field: String,
    pub value: Value,
    /// Where the value comes from, when the editor's tag names it ("living room": a heating
    /// system's floor area); none for a default the field's own help explains.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// The field states its own value: the default is for the editor's reset chip only, and the
    /// run record leaves it out.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stated: bool,
}

/// A weather compensation curve of the pinned HEM Database, for a curve picker.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeatherCurve {
    /// The `weather_compensation_curve_id` a controller states.
    pub id: u64,
    pub gradient: f64,
    /// The heat source and emitter types an existing building with no curve takes it for.
    pub default_for: Vec<WeatherCurveDefault>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeatherCurveDefault {
    pub heat_source_type: String,
    pub wet_emitter_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransformOutput {
    pub model: Value,
    pub validation: ValidationResult,
    pub schema_omissions: Vec<finalization::SchemaOmission>,
    pub version_metadata: VersionMetadata,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub product_slots: Vec<ProductSlot>,
    /// The products each product rule accepts, keyed as [`ProductSlot::candidates`] names them.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub product_candidates: std::collections::BTreeMap<String, Vec<ProductCandidate>>,
    /// An existing building's distant shading as converted, for the editor.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hemie_shading: Option<HemieShading>,
    /// Each solar panel array's close shading from the drawing, by array name, as the converter
    /// works it out (`pv_shading`): each item with its source and whether it is Off. The model
    /// sends the items that are not Off, except for an existing building on HEM:EPC, which
    /// takes none.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub pv_shading: std::collections::BTreeMap<String, Vec<PvShadingItem>>,
    /// Each Context Shading part as sent: the object's name, its whole-degree arc and its distance,
    /// after any join (`ContextShadingJoinParts`), for the editor's link pills. Never part of the model.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub context_shading: Vec<SentShadingPart>,
    /// On a HEM:EPC new home whose sky HEM:EPC stops on (E_SKY_SUM), the joins among the objects
    /// the editor previews (`_nearby_added` in a row's extra_json) that make the sky fit with
    /// every other object as drawn (`builder::nearby_sky_joins`). Empty when no such joins exist.
    /// Never part of the model.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shading_joins: Vec<ShadingJoin>,
    /// An existing building's parts, each with its elements (element paths), for the editor's
    /// "Select this part". Given once the parts are found, even when the conversion then fails.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub building_parts: Vec<BuildingPartElements>,
    /// An existing building's converted nodes (JSON pointer) to the element or Metadata row each
    /// comes from, and a renamed hot water source to the user's name for it, for naming them in a
    /// run failure. Never part of the model.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub provenance: std::collections::BTreeMap<String, String>,
    /// Each element the converter joins into another (a bay's ground floor into the floor it
    /// extends), as `/Zone/{zone}/BuildingElement/{name}` of the element as drawn, to the same of
    /// the element it is part of, for the editor to read its values there. Never part of the model.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub joined_elements: std::collections::BTreeMap<String, String>,
    /// Each opaque element the converter leaves out because its openings cover it (a fully glazed
    /// conservatory roof slope, a curtain wall), as `/Zone/{zone}/BuildingElement/{name}` of the
    /// element as drawn: it is all openings, with no opaque fabric; and each bay roof piece over a
    /// cold loft (`builder::loft_run_on_notice`). Never part of the model.
    #[serde(default, skip_serializing_if = "std::collections::BTreeSet::is_empty")]
    pub omitted_elements: std::collections::BTreeSet<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub derived_defaults: Vec<DerivedDefault>,
    /// The pinned HEM Database's weather compensation curves, on a target that references products.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub weather_curves: Vec<WeatherCurve>,
    /// HEM:EPC dwelling inputs the pinned Orchestrator accepts but its schema hides, which the
    /// host adds to the job input after validation (`hemie::hidden_dwelling_inputs`,
    /// method-note: epc-dwelling-dimensions). Only those the model does not state
    /// (`unstated_hidden_inputs`), so the host adds them as they are.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden_inputs: Option<Value>,
}

/// One Context Shading part as the converter sends it (`TransformOutput::context_shading`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SentShadingPart {
    pub name: String,
    /// Whole degrees, as `start360` and `end360` of the segment it shades.
    pub from: u32,
    pub to: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub distance: Option<f64>,
}

/// One object made from previewed Context Shading objects (`TransformOutput::shading_joins`), as
/// the editor adds it: as tall as the tallest, at the nearest distance, over the arc that covers
/// them all.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShadingJoin {
    /// The objects it is made of, in join order: the joined object takes the first name.
    pub names: Vec<String>,
    /// Whole degrees clockwise from north: 0 to 360 is the whole circle.
    pub from: u32,
    pub to: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub distance: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
}

impl TransformOutput {
    /// The job input the app runs: the model with its hidden dwelling inputs added, a section's
    /// fields merged into the model's section (`withHiddenEpcInputs` in the host does the same).
    pub fn job_input(&self) -> Value {
        let mut model = self.model.clone();
        let hidden = self.hidden_inputs.as_ref().and_then(Value::as_object);
        for (key, value) in hidden.into_iter().flatten() {
            match (model.get_mut(key), value) {
                (Some(Value::Object(own)), Value::Object(fields)) => own.extend(fields.clone()),
                _ => model[key] = value.clone(),
            }
        }
        model
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct ValidationError {
    pub code: String,
    pub path: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keyword: Option<String>,
    /// The model setting (a Metadata row) that resolves the error, where one does: a space
    /// heating's `E_PRODUCT_REQUIRED` names `Product_radiator` or `Product_ufh`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub setting: Option<String>,
    /// The fields of which the model must state exactly one, where the error is about such a
    /// choice: HEM:EPC's error on an element with neither its U-value nor its thermal
    /// resistance names both. A converter error never carries a schema `keyword`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alternatives: Vec<String>,
    /// The one action that resolves the error, where the editor can offer it as a button: the
    /// part editor offers it beside the error on a bay's or conservatory's member.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fix: Option<IssueFix>,
    /// The path of the CSV row the error is on, where `path` names an object that row built (a wet
    /// emitter, a drawn pipe, a PV array): `/Wet Emitters/<row>`. The editor shows the error on
    /// that row; everything else reads `path`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_path: Option<String>,
}

/// The one action that resolves a converter error (`ValidationError::fix`).
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum IssueFix {
    /// Draw the part's members again from its saved parameters, on its host wall.
    PlaceAgain,
    /// Delete the opening the error is on, or the openings drawn by hand on the wall it is on.
    Delete,
    /// Make the part's members ordinary elements.
    Detach,
    /// Link the model's only candidate (a heat source, a space heating): the editor offers it while
    /// the model has exactly one.
    Link,
    /// Fit the roof the element is a plane of again to its walls.
    Refit,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct ValidationResult {
    pub errors: Vec<ValidationError>,
    pub is_valid: bool,
}

#[derive(thiserror::Error, Debug)]
pub enum TransformError {
    // Each message is a full sentence for the user, so it carries no outer frame.
    #[error("{0}")]
    InvalidRequest(String),
    /// A refusal of the input (a scenario file the model cannot take) in Vulcan's own words, for the person to act on:
    /// a host shows it as it is (`plain` on the wire). Library or parser text never goes here.
    #[error("{0}")]
    Refusal(String),
    #[error("CSV parsing failed: {0}")]
    Csv(String),
    #[error("JSON building failed: {0}")]
    Build(builder::BuildError),
    #[error("Schema/defaults error: {0}")]
    Schema(String),
}

pub use builder::is_root_setting;

/// The Global Settings label of the model input at `pointer`, if a Global Settings row sets it.
pub fn setting_label(pointer: &str) -> Option<&'static str> {
    metadata_labels::METADATA_INPUTS
        .iter()
        .find(|(row, _)| builder::metadata_row_pointer(row) == pointer)
        .map(|(_, label)| *label)
}

/// Clone a merged product model for validation by the unchanged HEM/FHS contracts.
pub fn clone_for_hem_validation(model: &Value) -> Value {
    let mut validation_model = model.clone();
    if let Some(general) = validation_model
        .get_mut("General")
        .and_then(Value::as_object_mut)
    {
        general.remove("built_form");
    }
    validation_model
}

/// Merge caller-supplied Geometry CSV and defaults into a HEM model, then
/// validate the HEM/FHS projection against the caller-supplied schema.
pub fn transform_geometry_csv(
    request: TransformRequest,
) -> Result<TransformOutput, TransformError> {
    transform_changed_geometry_csv(request, &Value::Null, 0.0, &|_| {})
}

/// [`transform_geometry_csv`] of the model as a Scenario changes it. The conversion works values out
/// from what the model states (a circuit's temperature difference from its heat source, a combi's
/// daily hot water use from the bedrooms), so a change goes in before it, not over its result:
/// `settings` is the part of the model that Global Settings rows set, typed into those rows,
/// `turn` is the degrees the compass turns it by, and `change` edits the stated model before its
/// defaults.
pub fn transform_changed_geometry_csv(
    request: TransformRequest,
    settings: &Value,
    turn: f64,
    change: &dyn Fn(&mut Value),
) -> Result<TransformOutput, TransformError> {
    validate_request(&request)?;

    let mut parser = parser::CSVParser::new();
    let mut csv_data = parser
        .parse_csv(&request.csv)
        .map_err(|error| TransformError::Csv(error.to_string()))?;
    builder::type_settings(&mut csv_data, settings);
    if turn != 0.0 {
        builder::turn_model(&mut csv_data, turn);
    }

    let mut builder = builder::JSONBuilder::from_json_inputs(
        &request.schema_json,
        &request.defaults_json,
        request.profile,
        &request.version_metadata,
    )
    .map_err(|error| TransformError::Schema(error.to_string()))?;
    builder.set_conversion_profile(request.conversion_profile);
    if request.profile.references_products() {
        if request.product_data.is_empty() {
            return Err(TransformError::InvalidRequest("This target references HEM Database products, but the request has no product data. Prepare the model through its pinned target.".into()));
        }
        builder.set_product_database(
            epc_products::ProductDatabase::parse(&request.product_data)
                .map_err(TransformError::InvalidRequest)?,
        );
    }
    let mut model = builder
        .build_json_with(&csv_data, change)
        .map_err(|mut error| {
            // A fatal error names systems by their rows too (E054's circuit).
            error.message = builder.name_message("", &error.message);
            for inner in &mut error.validation_errors {
                inner.message = builder.name_message(&inner.path, &inner.message);
                if inner.row_path.is_none() {
                    inner.row_path = builder.csv_row_path(&inner.path);
                }
            }
            TransformError::Build(error)
        })?;
    let mut schema_omissions = builder.take_schema_omissions();
    let mut hidden_inputs = None;
    let mut pipe_errors = Vec::new();
    if request.profile.references_products() {
        hidden_inputs = hemie::hidden_dwelling_inputs(&model, &csv_data, &mut schema_omissions);
        epc_mappings::derive_primary_pipework(
            &mut model,
            &csv_data,
            &mut schema_omissions,
            &mut pipe_errors,
        );
    }
    let schema: Value = serde_json::from_str(&request.schema_json)
        .map_err(|error| TransformError::Schema(error.to_string()))?;
    let mut errors = builder.take_non_fatal_errors();
    errors.extend(pipe_errors);
    let finalized = finalize_explained(&model, &schema, request.profile, &errors, schema_omissions)
        .map_err(TransformError::Schema)?;
    let mut schema_omissions = finalized.omissions;
    for notice in &mut schema_omissions {
        name_authored_element_omission(
            notice,
            &csv_data,
            &finalized.model,
            &builder,
            request.profile,
        );
        notice.message = without_float_noise(&notice.message);
    }
    let model = finalized.model;
    let validation_model = clone_for_hem_validation(&model);
    let mut schema_errors = finalized.validation.errors;
    builder.name_csv_rows(&mut schema_errors);
    hemie::name_sources(&builder.provenance(), &mut schema_errors);
    errors.extend(schema_errors);
    // A build-up refused (E074) is named once: its layers give the values the element then lacks.
    let refused: Vec<String> = errors
        .iter()
        .filter(|e| e.code == "E074")
        .map(|e| e.path.clone())
        .collect();
    errors.retain(|e| {
        // A value that is wrong has its own path; one that is missing has its element's.
        let missing =
            (e.message.strip_prefix('"')).and_then(|m| m.strip_suffix("\" is a required property"));
        !refused.iter().any(|path| {
            (e.path.strip_prefix(path.as_str()))
                .and_then(|rest| {
                    rest.strip_prefix('/')
                        .or(missing.filter(|_| rest.is_empty()))
                })
                .is_some_and(assembly_u_value::of_build_up)
        })
    });
    no_hot_water_source(&model, request.profile, &mut errors);
    errors.extend(validate_target_input(
        &model,
        request.conversion_profile,
        &request.version_metadata,
    ));
    for error in &mut errors {
        error.message = builder.name_message(&error.path, &error.message);
    }
    for notice in &mut schema_omissions {
        notice.message = builder.name_message(&notice.path, &notice.message);
    }
    // An error, warning or left-out field on an object a CSV row built shows on that row, unless
    // the error names its own row (an MVHR terminal's, on its fan's position).
    for error in &mut errors {
        if error.row_path.is_none() {
            error.row_path = builder.csv_row_path(&error.path);
        }
    }
    for notice in &mut schema_omissions {
        notice.row_path = builder.csv_row_path(&notice.path);
    }
    let validation = ValidationResult {
        is_valid: errors.is_empty(),
        errors,
    };

    enforce_pure_hem_input(&builder, &validation_model, &validation, request.profile)?;
    // After every check, so diagnostics, slots and derived values keep the user's name.
    let mut model = model;
    let mut provenance = builder.take_provenance();
    if let Some(authored) = target_mappings::map_main_hot_water_source_name(
        &mut model,
        request.conversion_profile.input_contract(),
    ) {
        // A run failure inside the renamed source names the user's own.
        provenance.insert(
            json_pointer(&["HotWaterSource", target_mappings::MAIN_HOT_WATER_SOURCE]),
            json_pointer(&["HotWaterSource", &authored]),
        );
    }

    let mut output = TransformOutput {
        model,
        validation,
        schema_omissions,
        version_metadata: request.version_metadata,
        product_slots: builder.take_product_slots(),
        product_candidates: builder.take_product_candidates(),
        hemie_shading: builder.take_hemie_shading(),
        pv_shading: builder.take_pv_shading(),
        context_shading: builder.take_context_shading(),
        shading_joins: builder.take_shading_joins(),
        building_parts: builder.take_building_parts(),
        provenance,
        joined_elements: builder.take_joined_elements(),
        omitted_elements: builder.take_omitted_elements(),
        derived_defaults: builder.take_derived_defaults(),
        weather_curves: builder.weather_curves(),
        hidden_inputs,
    };
    output.hidden_inputs = unstated_hidden_inputs(&output.model, output.hidden_inputs.take());
    Ok(output)
}

/// Drops each hidden input the model states (inside an object such as General, field by field),
/// so a value the model or DESNZ supplies wins. Run again after anything that changes the model,
/// such as a scenario's snippets.
pub fn unstated_hidden_inputs(model: &Value, hidden: Option<Value>) -> Option<Value> {
    let Some(Value::Object(hidden)) = hidden else {
        return None;
    };
    let mut kept = serde_json::Map::new();
    for (key, value) in hidden {
        match (model.get(&key), value) {
            (None, value) => {
                kept.insert(key, value);
            }
            (Some(Value::Object(own)), Value::Object(fields)) => {
                let fields: serde_json::Map<_, _> = fields
                    .into_iter()
                    .filter(|(field, _)| !own.contains_key(field))
                    .collect();
                if !fields.is_empty() {
                    kept.insert(key, Value::Object(fields));
                }
            }
            _ => {}
        }
    }
    (!kept.is_empty()).then_some(Value::Object(kept))
}

/// The editor's floor type labels (`model_file_words.json`, which geometry-editor `groundFloor.ts`
/// reads too), by floor type.
pub(crate) fn ground_floor_type_labels() -> &'static [(String, String)] {
    &shared_tables::MODEL_FILE.ground_floor_type_labels
}

/// The editor's labels of the ground floor fields (`FIELD_LABELS` in geometry-editor
/// `schemaDescriptionOverrides.ts`).
const GROUND_FIELD_LABELS: [(&str, &str); 11] = [
    ("thickness_walls", "Wall thickness"),
    ("edge_insulation", "Edge insulation"),
    ("height_upper_surface", "Upper surface height"),
    ("shield_fact_location", "Wind shielding"),
    ("area_per_perimeter_vent", "Vent area per perimeter"),
    (
        "thermal_resist_insul",
        "Void base insulation thermal resistance",
    ),
    ("thermal_transm_walls", "Wall thermal transmittance"),
    ("depth_basement_floor", "Basement floor depth"),
    (
        "thermal_resist_walls_base",
        "Basement wall thermal resistance",
    ),
    ("height_basement_walls", "Basement wall height above ground"),
    (
        "thermal_transm_envi_base",
        "Floor above basement thermal transmittance",
    ),
];

fn label<'a>(labels: &[(&str, &'a str)], key: &'a str) -> &'a str {
    labels
        .iter()
        .find(|(k, _)| *k == key)
        .map_or(key, |(_, label)| label)
}

/// A projection omission of a value the user entered on an element becomes a target warning that
/// names the element, the field and the fix, so the editor shows it before the run. A value counts
/// as entered when the element's row has it as a filled cell or an `extra_json` key. Only drops
/// with a known reason are named: the projection also strips editor-only keys (`geometry_face`,
/// `hemie_bundle`, ...), which stay plain omissions and are named in the run note when entered.
fn name_authored_element_omission(
    notice: &mut finalization::SchemaOmission,
    csv: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    model: &Value,
    builder: &builder::JSONBuilder,
    profile: ModelProfile,
) {
    let segments: Vec<String> = notice
        .path
        .split('/')
        .skip(1)
        .map(|s| s.replace("~1", "/").replace("~0", "~"))
        .collect();
    if notice.code != "TARGET_FIELD_OMITTED" {
        return;
    }
    if segments.first().map(String::as_str) != Some("Zone") {
        name_authored_system_omission(notice, csv, model, profile, &segments);
        return;
    }
    let [root, zone, building_element, element, field] = segments.as_slice() else {
        return;
    };
    if root != "Zone" || building_element != "BuildingElement" {
        return;
    }
    let cell = stated_cell;
    let Some(row) = [
        "Exposed Elements",
        "Window Elements",
        "Ground Elements",
        "Non-Exposed Elements",
    ]
    .iter()
    .filter_map(|section| csv.get(*section))
    .flatten()
    .find(|row| row.get("Name").and_then(Value::as_str) == Some(element.as_str()))
    .filter(|row| cell(row, field).is_some()) else {
        return;
    };
    let built = &model["Zone"][zone]["BuildingElement"][element];
    let mut code = target_mappings::TARGET_INPUT_WARNING;
    let message = if field == "solar_absorption_coeff" && profile == ModelProfile::Fhs {
        // The FHS wrapper's opaque elements take `colour`; Core takes the coefficient, EPC both.
        let outcome = match cell(row, "colour") {
            Some(colour) => format!(" and uses the colour, {colour}."),
            None => ". Set the colour.".into(),
        };
        format!("this HEM version takes the colour, not the solar absorption coefficient, so the run leaves the coefficient out{outcome}")
    } else if let (Some("BuildingElementGround"), Some(floor_type)) =
        (built["type"].as_str(), built["floor_type"].as_str())
    {
        if !builder.a_floor_type_takes(field) {
            return;
        }
        // The panel hides the field, so its kept-values line lists the value, with Clear.
        code = target_mappings::TARGET_UNUSED_INPUT;
        format!(
            "{} is not used by the floor type {}, so the run leaves it out. Remove the value, or change the floor type.",
            label(&GROUND_FIELD_LABELS, field),
            ground_floor_type_labels()
                .iter()
                .find(|(k, _)| k == floor_type)
                .map_or(floor_type, |(_, label)| label.as_str())
        )
    } else {
        return;
    };
    notice.code = code.into();
    notice.message = format!("Element '{element}': {message}");
}

fn row_name(row: &BTreeMap<String, Value>) -> Option<&str> {
    row.get("Name").and_then(Value::as_str)
}

/// The value a row states for `key`: a filled cell, else its `extra_json` key.
fn stated_cell(row: &BTreeMap<String, Value>, key: &str) -> Option<String> {
    row.get(key)
        .filter(|v| !v.is_null() && *v != "")
        .or_else(|| row.get("extra_json")?.get(key))
        .map(|v| v.as_str().map_or_else(|| v.to_string(), str::to_owned))
}

/// A projection omission of a value a Systems row or an On-Site Generation row states becomes a
/// target warning on that system or PV array. The builder strips editor-only keys from these
/// rows, so any stated key the target drops is one this HEM version does not use. A value the
/// converter adds itself (a template field, a drawn pipe's `floor_id`) is not stated by the row
/// and stays a plain omission.
fn name_authored_system_omission(
    notice: &mut finalization::SchemaOmission,
    csv: &BTreeMap<String, Vec<BTreeMap<String, Value>>>,
    model: &Value,
    profile: ModelProfile,
    segments: &[String],
) {
    let Some(field) = segments.last() else {
        return;
    };
    if is_wrapper_set_cylinder_temperature(segments)
        || is_warm_air_design_temperature_drop(model, segments)
    {
        notice.code = target_mappings::TARGET_METHOD_FIELD_OMITTED.into();
        return;
    }
    let subject = match segments {
        // `merge_onsite_generation`: the row's `extra_json` keys (its columns are the drawing's),
        // under its Name, or under "Default PV" for a row named after the template entry.
        [root, entry, field] if root == "OnSiteGeneration" => csv
            .get("On-Site Generation")
            .into_iter()
            .flatten()
            .find(|row| {
                row_name(row).is_some_and(|name| {
                    name == entry || (entry == "Default PV" && name == "OnSiteGeneration")
                }) && row
                    .get("extra_json")
                    .and_then(|extra| extra.get(field.as_str()))
                    .is_some()
            })
            .and_then(row_name)
            .map(|name| format!("PV array '{name}'")),
        _ => csv
            .get("Systems")
            .and_then(|rows| {
                rows.iter()
                    .find(|row| systems_row_states(rows, row, profile, &notice.path, segments))
            })
            .and_then(row_name)
            .map(|name| format!("System '{name}'")),
    };
    let Some(subject) = subject else {
        return;
    };
    // The row's element editor lists the value with the others the target does not use, with Clear.
    notice.code = target_mappings::TARGET_UNUSED_INPUT.into();
    notice.message = format!(
        "{subject}: this HEM version does not use {}, so the run leaves it out. Remove the value.",
        crate::metadata_labels::field_words(field)
    );
}

/// A hot water cylinder's `init_temp`, which only a target whose schema has no cylinder `init_temp`
/// drops (HEM:FHS a9, HEM:EPC; the core profile and a7 take it, so it reaches their engines): their
/// wrappers set every cylinder's starting temperature themselves (hem_fhs_upstream
/// future_homes_standard.rs `HW_SETPOINT_MAX`), so the dropped value is a method convention, not a
/// choice. The one owner of that rule: the omission takes `TARGET_METHOD_FIELD_OMITTED`, which the
/// editor and the batch run note (targetPreparation.ts `authoredOmissionWarning`) do not name.
fn is_wrapper_set_cylinder_temperature(segments: &[String]) -> bool {
    matches!(segments, [root, _, field] if root == "HotWaterSource" && field == "init_temp")
}

/// A warm air system's `temp_diff_emit_dsgn`. The a7 wrapper schema requires it and no engine reads it; the a9
/// schema carries a patch that forbids it (`FHS_A9_SCHEMA_PATCH`). The
/// warm air preset states it for a7, so a9 leaves it out as a method convention, never a warning that asks
/// the assessor to clear a value they did not type. Another system type that drops it is still named.
fn is_warm_air_design_temperature_drop(model: &Value, segments: &[String]) -> bool {
    matches!(segments, [root, entry, field] if root == "SpaceHeatSystem" && field == "temp_diff_emit_dsgn"
        && model["SpaceHeatSystem"][entry.as_str()]["type"] == "WarmAir")
}

/// Whether a Systems row's `extra_json` states the model value at `path`, routed as
/// `merge_systems` routes the row. A wrapped cell (`{"HeatSourceWet": {"hp": {...}}}`) holds the
/// model's own path under the sections its route builds; a flat cell holds one entry's fields,
/// built under the row's Name (a battery: `battery_path`).
fn systems_row_states(
    rows: &[BTreeMap<String, Value>],
    row: &BTreeMap<String, Value>,
    profile: ModelProfile,
    path: &str,
    segments: &[String],
) -> bool {
    let (Some(cell), Some(name)) = (
        row.get("extra_json").filter(|cell| cell.is_object()),
        row.get("Name").and_then(Value::as_str),
    ) else {
        return false;
    };
    let route = ["Type", "system_type", "subcategory"]
        .into_iter()
        .find_map(|key| row.get(key)?.as_str());
    let subcategory = row.get("subcategory").and_then(Value::as_str);
    // The sections a wrapped cell builds, and the entry a flat cell builds.
    let (sections, flat): (Vec<&str>, Option<Vec<&str>>) = match (route, subcategory) {
        (Some("ElectricBattery"), _) => {
            return path
                .strip_prefix(&builder::battery_path(rows, row, profile))
                .is_some_and(|field| field.starts_with('/') && cell.pointer(field).is_some())
        }
        (Some("SpaceHeatSystem"), _) => {
            (vec!["SpaceHeatSystem"], Some(vec!["SpaceHeatSystem", name]))
        }
        (Some("WetDistribution"), _) => (vec![], Some(vec!["SpaceHeatSystem", name])),
        (Some("System"), Some("HeatSourceWet")) => (
            vec!["HeatSourceWet", "HotWaterSource"],
            Some(vec!["HeatSourceWet", name]),
        ),
        (Some("System"), Some(section @ ("HotWaterSource" | "SpaceCoolSystem"))) => {
            (vec![section], Some(vec![section, name]))
        }
        (
            Some("System"),
            Some(
                section @ ("InfiltrationVentilation"
                | "HotWaterDemand"
                | "SpaceHeatSystem"
                | "WWHRS"
                | "PreHeatedWaterSource"
                | "HeatSourceWarmAir"
                | "ZoneUnconditioned"),
            ),
        ) => (vec![section], None),
        _ => return false,
    };
    if sections
        .first()
        .is_some_and(|section| cell[*section].is_object())
    {
        return sections.contains(&segments[0].as_str()) && cell.pointer(path).is_some();
    }
    let Some(entry) = flat else {
        return false;
    };
    let rest: Vec<&str> = segments
        .iter()
        .skip(entry.len())
        .map(String::as_str)
        .collect();
    !rest.is_empty()
        && segments.iter().zip(&entry).all(|(a, b)| a == b)
        && cell.pointer(&json_pointer(&rest)).is_some()
}

/// A note's numbers as a person reads them: a sum of drawn areas prints as 226.51, not
/// 226.51000000000005. Only a number with more than six decimals changes (to six, without
/// trailing zeros); no note states one on purpose.
fn without_float_noise(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(|c: char| c.is_ascii_digit()) {
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        let int = rest
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(rest.len());
        let frac = rest[int..]
            .strip_prefix('.')
            .map(|f| f.find(|c: char| !c.is_ascii_digit()).unwrap_or(f.len()))
            .unwrap_or(0);
        let token = &rest[..int + if frac > 0 { frac + 1 } else { 0 }];
        match builder::parse_finite(token) {
            Some(value) if frac > 6 => {
                let fixed = format!("{value:.6}");
                out.push_str(fixed.trim_end_matches('0').trim_end_matches('.'));
            }
            _ => out.push_str(token),
        }
        rest = &rest[token.len()..];
    }
    out.push_str(rest);
    out
}

/// The error for a model with no hot water source (`model_file_words.json`): the editor's To add
/// row gives the same words (`detectMissingElements.ts`). It names no form: each target takes
/// several (a cylinder, a combi boiler, a heat interface unit, a heat battery, a smart hot water
/// tank, a point of use heater).
fn hot_water_source_message() -> &'static str {
    &shared_tables::MODEL_FILE.hot_water_source_message
}

/// A profile that takes only authored heating systems drops the template's hot water source, and
/// every target schema requires one: a model with none gets one error,
/// `hot_water_source_message`, in place of the schema's message for the missing key.
fn no_hot_water_source(model: &Value, profile: ModelProfile, errors: &mut Vec<ValidationError>) {
    // A source that is present in any form keeps its own errors (an empty map is
    // `E_FHS_HOT_WATER_SOURCE`'s, `validate_target_input`).
    if !profile.requires_authored_heating_systems() || model.get("HotWaterSource").is_some() {
        return;
    }
    // Only the schema's own "required" error for this key: any other error stays.
    errors.retain(|e| {
        !(e.keyword.as_deref() == Some("required") && e.message.starts_with("\"HotWaterSource\""))
    });
    errors.push(ValidationError {
        row_path: None,
        code: "E_HOT_WATER_SOURCE".into(),
        path: "/HotWaterSource".into(),
        message: hot_water_source_message().into(),
        schema_path: None,
        keyword: None,
        setting: None,
        alternatives: Vec::new(),
        fix: None,
    });
}

/// Source-verified wrapper readiness beyond a release's JSON schema. Diagnose
/// missing main hot-water sources and a8 scalar bridges without inventing facts
/// or silently renaming authored systems.
pub fn validate_target_input(
    model: &Value,
    profile: ConversionProfile,
    version: &VersionMetadata,
) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    let contract = profile.input_contract();
    let hem = format!("HEM {}", version.hem_core_version);
    if contract.requires_main_hot_water_source
        && model
            .get("HotWaterSource")
            .and_then(Value::as_object)
            .is_some_and(|sources| !sources.contains_key("hw cylinder"))
    {
        // Both FHS schemas declare only this main-source key (including
        // PointOfUse). Notional edit_storagetank indexes it unconditionally;
        // an empty schema-valid object is not a usable hot-water source.
        errors.push(ValidationError { row_path: None,
            code: "E_FHS_HOT_WATER_SOURCE".into(),
            path: "/HotWaterSource/hw cylinder".into(),
            message: "This HEM version reads only the main hot water source, and this model has none. Add a hot water system in Systems. Vulcan does not rename a hot water source given in other model data.".into(),
            schema_path: None, keyword: None, setting: None, alternatives: Vec::new(), fix: None,
        });
    }
    if contract.names_main_hot_water_source {
        let sources = model.get("HotWaterSource").and_then(Value::as_object);
        if let Some(sources) = sources.filter(|sources| sources.len() > 1) {
            // The wrapper classifies water heating by its one main source alone.
            let names = sources
                .keys()
                .map(|name| format!("\"{name}\""))
                .collect::<Vec<_>>()
                .join(", ");
            for name in sources.keys() {
                errors.push(ValidationError { row_path: None,
                    code: "E_EPC_HOT_WATER_SOURCES".into(),
                    path: json_pointer(&["HotWaterSource", name]),
                    message: format!("HEM:EPC takes one hot water system, and this model has {}: {names}. Keep one and remove the others.", sources.len()),
                    schema_path: None, keyword: None, setting: None, alternatives: Vec::new(), fix: None,
                });
            }
        }
    }
    // A zone with an empty `ThermalBridging` gets no junction heat loss, and no wrapper says so:
    // both FHS schemas take `{}` (no `minProperties`), and nothing in the EPC wrapper 0.13.2
    // (`models/zone.py`) fills an empty map. Wrapper input only (a Core model states no wrapper
    // version). An EPC existing building's HEMIE zone takes its age-band y-value instead. A bridge
    // with a ψ or length of 0 counts as stated: an assessed ψ of 0 is possible.
    let hemie_zone =
        profile == ConversionProfile::EpcFullInputV1 && model["IsExistingBuilding"] == true;
    if version.wrapper_version.is_some() && !hemie_zone {
        let fix = if contract.takes_thermal_bridging_total {
            "Add a thermal bridge at each junction. For early design, set Simplified thermal bridging on the zone to Yes."
        } else {
            "Add a thermal bridge at each junction."
        };
        for (name, zone) in model
            .get("Zone")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            if zone
                .get("ThermalBridging")
                .and_then(Value::as_object)
                .is_some_and(serde_json::Map::is_empty)
            {
                errors.push(ValidationError { row_path: None,
                    code: "E_ZONE_THERMAL_BRIDGING".into(),
                    path: json_pointer(&["Zone", name, "ThermalBridging"]),
                    message: format!("Zone '{name}' has no thermal bridges, so the calculation adds no heat loss at the junctions. {fix}"),
                    schema_path: None, keyword: None, setting: None, alternatives: Vec::new(), fix: None,
                });
            }
        }
    }
    if contract.requires_detailed_thermal_bridges {
        if let Some(zones) = model.get("Zone").and_then(Value::as_object) {
            for (name, zone) in zones {
                if zone.get("ThermalBridging").is_some_and(Value::is_number) {
                    errors.push(ValidationError { row_path: None,
                        code: "E_A8_THERMAL_BRIDGING".into(),
                        path: json_pointer(&["Zone", name, "ThermalBridging"]),
                        message: format!("{hem} needs each thermal bridge, not one total. Enter each thermal bridge of the zone."),
                        schema_path: None, keyword: None, setting: None, alternatives: Vec::new(), fix: None,
                    });
                }
            }
        }
    }
    errors
}

/// A flat or a maisonette: the build types with a dwelling above or below, which may have a party
/// ceiling in place of a roof. Any other stated build type is a house.
pub(crate) fn is_flat_or_maisonette(build_type: &str) -> bool {
    matches!(build_type, "flat" | "maisonette")
}

/// The one owner of which form a model's sections take (DESNZ-defined): on HEM:EPC an existing
/// building (`existing_building`, its `IsExistingBuilding` fact) gives Geometry, Shading and
/// InfiltrationVentilation in their HEMIE form, HEMIE Geometry forcing HEMIE
/// InfiltrationVentilation (`hemie.rs`), and each system in its HEMIE form where the schema has
/// one (`hemie_systems.rs`). Every other model takes the full forms.
pub(crate) fn takes_hemie_form(profile: ModelProfile, existing_building: bool) -> bool {
    match profile {
        ModelProfile::Core | ModelProfile::Fhs => false,
        ModelProfile::Epc => existing_building,
    }
}

/// Whether the field at `field` is a booster heat pump's distribution temperature, which the
/// network product asked for at `supply` gives.
pub(crate) fn network_product_gives(supply: &str, field: &str) -> bool {
    let pump = supply.strip_suffix("/EnergySupply_heat_network");
    pump.is_some() && pump == field.strip_suffix("/temp_distribution_heat_network")
}

/// The converter error's place in the model: a required Metadata row is about the model input it
/// sets (`builder::metadata_row_pointer`).
fn explained_at(error: &ValidationError) -> String {
    match error.path.strip_prefix("/Metadata/") {
        Some(row) if error.code == "E_REQUIRED_INPUT" => builder::metadata_row_pointer(row),
        _ => error.path.clone(),
    }
}

/// The model checked against its target schema, with the schema errors a converter error already
/// names left out: one message per fault. A converter error at or inside a value keeps the
/// schema's set of forms there as one error, which it stands for, rather than the field errors
/// of one form. Every caller that finalizes a converted model (the conversion, a scenario's
/// merge) goes through it. `earlier` holds the notices made before finalization (the builder's,
/// HEMIE's evidence); they come first in the returned omissions.
pub fn finalize_explained(
    candidate: &Value,
    schema: &Value,
    profile: ModelProfile,
    converter: &[ValidationError],
    earlier: Vec<finalization::SchemaOmission>,
) -> Result<finalization::FinalizedModel, String> {
    let explaining: Vec<String> = converter
        .iter()
        .filter(|error| explains_schema_errors(&error.code))
        .map(explained_at)
        .collect();
    let explained = |path: &str| {
        explaining
            .iter()
            .any(|at| at == path || at.starts_with(&format!("{path}/")))
    };
    let mut finalized = finalization::finalize_model_explained(candidate, schema, &explained)?;
    let model = &finalized.model;
    finalized
        .validation
        .errors
        .retain(|schema_error| !repeats_converter_error(schema_error, converter, model, profile));
    finalized.validation.is_valid = finalized.validation.errors.is_empty();
    // A failed existing-building conversion leaves the full-input zone in place: what its
    // projection drops (a window's opening type) is not a value HEM:EPC does not use, and its
    // evidence notices are not the converted model's. Other notices (a default base height) hold.
    let mut omissions = earlier;
    omissions.append(&mut finalized.omissions);
    omissions.retain(|notice| {
        !(matches!(
            notice.code.as_str(),
            "TARGET_FIELD_OMITTED" | target_mappings::TARGET_EVIDENCE
        ) && is_unused_full_input(model, profile, &notice.path))
    });
    finalized.omissions = omissions;
    Ok(finalized)
}

// An EPC mapping error (`E_EPC_*`) explains a value it left out on purpose; the schema's
// "required" error for the same field, or the `anyOf` failure around it, would only repeat it. Other converter errors keep
// their schema errors, so FHS and Core validation is unchanged.
fn repeats_converter_error(
    schema_error: &ValidationError,
    converter: &[ValidationError],
    model: &Value,
    profile: ModelProfile,
) -> bool {
    let missing = (schema_error.keyword.as_deref() == Some("required"))
        .then(|| schema_error.message.split('"').nth(1))
        .flatten()
        .map(|field| json_pointer_child(&schema_error.path, field));
    // A missing field is judged at its own path: a failed conversion takes out the drawn shading
    // segments it would replace (`hemie::drop_drawn_segments`).
    if is_unused_full_input(model, profile, &schema_error.path)
        || is_unused_full_input(
            model,
            profile,
            missing.as_deref().unwrap_or(&schema_error.path),
        )
    {
        return true;
    }
    // A value matching none of its forms fails as a whole; an EPC error on it or inside it
    // already names the field.
    let alternatives = matches!(schema_error.keyword.as_deref(), Some("anyOf" | "oneOf"));
    let inside = |error: &ValidationError| {
        let path = explained_at(error);
        alternatives
            && (path == schema_error.path || path.starts_with(&format!("{}/", schema_error.path)))
    };
    // An unpicked product leaves its object's `product_id` out on purpose; its message may sit
    // on the field to choose first (a boiler's energy supply).
    let unpicked_product = |error: &ValidationError| {
        error.code == "E_PRODUCT_REQUIRED"
            && (error.path == schema_error.path
                || error.path.starts_with(&format!("{}/", schema_error.path)))
            && missing.as_deref()
                == Some(json_pointer_child(&schema_error.path, "product_id").as_str())
    };
    // A converter error that names the fault (`explains_schema_errors`).
    converter.iter().any(|error| {
        explains_schema_errors(&error.code)
            && (Some(explained_at(error)) == missing
                // A missing object (General) whose field the converter names.
                || missing.as_ref().is_some_and(|object| explained_at(error).starts_with(&format!("{object}/")))
                || inside(error)
                || unpicked_product(error))
            // A fan with no exhaust position is named once, on the fan: the schema's missing
            // position field, or the fan matching none of its forms, repeats it. Its other
            // faults (an SFP below 0) still show.
            || (error.code == "E_FAN_EXHAUST_POSITION"
                && schema_error.path == error.path
                && (alternatives
                    || missing.as_deref().is_some_and(|field| {
                        ["orientation360", "pitch", "mid_height_air_flow_path"]
                            .iter()
                            .any(|key| field == json_pointer_child(&error.path, key))
                    })))
            // A booster heat pump with no usable network product: the product gives its temperature.
            || missing.as_deref().is_some_and(|field| network_product_gives(&error.path, field))
            // A heat source with no type is asked for it once: its other inputs follow the type.
            || (error.code == "E_HEAT_SOURCE_TYPE"
                && error
                    .path
                    .strip_suffix("/type")
                    .is_some_and(|plant| schema_error.path == plant || schema_error.path.starts_with(&format!("{plant}/"))))
            // A circuit with no emitters is named once, on the circuit (E059).
            || (error.code == "E059"
                && missing.as_deref() == Some(json_pointer_child(&error.path, "emitters").as_str()))
            // A fan coil's test table HEM cannot read is named once, on its table.
            || (error.code == "E062"
                && (Some(&error.path) == missing.as_ref()
                    || schema_error.path == error.path
                    || schema_error.path.starts_with(&format!("{}/", error.path))))
            // A blank heat network factor is named once, at its field: the schema's errors on
            // the supply (`EnergySupply_heat_network`, or `EnergySupply`) only repeat it.
            || (error.code == crate::builder::HEAT_NETWORK_FACTOR
                && error.path.rsplit_once("/factor/").is_some_and(|(supply, _)| {
                    missing.as_ref().is_some_and(|field| field == supply)
                        || schema_error.path == supply
                        || schema_error.path.starts_with(&format!("{supply}/"))
                }))
            // A zone the FHS merge lacks a volume or rest of dwelling area for is named on its own
            // row: the merged (first) zone's missing field only repeats it.
            || (error.code == crate::builder::MERGED_ZONE_INPUT
                && missing.as_deref().is_some_and(|field| {
                    // `/Zone/<zone>/<field>`: a zone name's own "/" is escaped.
                    field.starts_with("/Zone/")
                        && field.split('/').count() == 4
                        && field.rsplit('/').next() == error.path.rsplit('/').next()
                }))
            // A ground floor with neither its U-value nor its construction resistance is named
            // once, at its U-value (`name_missing_fabric`): a schema that requires the resistance
            // repeats it.
            || (error.code == "E_REQUIRED_INPUT"
                && error.path.strip_suffix("/u_value").is_some_and(|element| {
                    missing.as_deref()
                        == Some(json_pointer_child(element, "thermal_resistance_floor_construction").as_str())
                }))
            // A ground floor's U-value that its exposed perimeter stops is named once, at the perimeter.
            || (error.code == "E055"
                && error.path.strip_suffix("/perimeter").is_some_and(|element| {
                    *missing.as_ref().unwrap_or(&schema_error.path) == json_pointer_child(element, "u_value")
                }))
            // A drawn primary pipe's or MVHR duct's size and insulation are named once, on its
            // row (`builder.rs` `insulation_facts`, `duct_facts`): the schema's "required" error for
            // the same field on a pipe or duct repeats it. An unknown thickness also stands for the
            // conductivity and the reflective surface, which follow from it.
            || (error.code == "E_REQUIRED_INPUT"
                && service_line_rows(&schema_error.path).is_some_and(|rows| error.path.starts_with(rows))
                && missing.as_deref().and_then(|m| m.rsplit('/').next()).is_some_and(|field| {
                    let asked = error.path.rsplit('/').next().unwrap_or_default();
                    field == asked
                        || (asked == "insulation_thickness_mm"
                            && ["insulation_thermal_conductivity", "surface_reflectivity", "reflective"].contains(&field))
                }))
            // A zone without a floor area is named once, with its fix.
            || (error.code == "E_ZONE_FLOOR_AREA"
                && (Some(&error.path) == missing.as_ref()
                    || (error.path == schema_error.path
                        && schema_error.keyword.as_deref() == Some("exclusiveMinimum"))))
    })
}

/// The CSV section whose rows ask for a model pipe's or duct's size and insulation, when `path` is
/// one primary pipe (`/HotWaterSource/<cylinder>/primary_pipework/<i>`) or one MVHR duct
/// (`/InfiltrationVentilation/MechanicalVentilation/<unit>/ductwork/<i>`).
fn service_line_rows(path: &str) -> Option<&'static str> {
    let is_index = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let parts: Vec<&str> = path.split('/').skip(1).collect();
    match parts.as_slice() {
        ["HotWaterSource", _, "primary_pipework", i] if is_index(i) => Some("/Water Pipework/"),
        ["InfiltrationVentilation", "MechanicalVentilation", _, "ductwork", i] if is_index(i) => {
            Some("/Ventilation Systems/")
        }
        _ => None,
    }
}

/// Converter errors that say why the schema check fails at or inside their path, so the schema's
/// own error there would only repeat them: an EPC mapping error (`E_EPC_*`), a required input the
/// model does not state (`E_REQUIRED_INPUT`, every target's), an unpicked product, a blank outlet input, a fan's terminal or field (E040), the heat source wet emitters
/// lack (E044), an unusable cell (E055), a missing heat source link and a wall with no base height (`E_NO_BASE_HEIGHT`).
fn explains_schema_errors(code: &str) -> bool {
    code.starts_with("E_EPC_")
        || [
            "E_REQUIRED_INPUT",
            "E_PRODUCT_REQUIRED",
            "E_HOT_WATER_OUTLET_INPUT",
            "E040",
            "E044",
            "E055",
            "E_NO_BASE_HEIGHT",
            "E_HOT_WATER_HEAT_SOURCE",
            "E_HOT_WATER_NO_HEAT_SOURCE",
            "E_TANK_NOT_HEATED",
            "E_SPACE_HEAT_HEAT_SOURCE",
            "E_SPACE_HEAT_NO_HEAT_SOURCE",
        ]
        .contains(&code)
}

/// A failed existing-building conversion leaves the full-input zone and ventilation in place,
/// and takes out the drawn shading segments HEMIE's quadrants would replace; their schema errors
/// are about inputs that are not used, so the conversion errors stand alone. A converted zone
/// keeps its schema errors.
fn is_unused_full_input(model: &Value, profile: ModelProfile, path: &str) -> bool {
    takes_hemie_form(profile, model["IsExistingBuilding"] == true)
        && model["Zone"]["model_type"] != "hemie"
        && [
            "/Zone",
            "/InfiltrationVentilation",
            "/ExternalConditions/shading_segments",
        ]
        .iter()
        .any(|root| path == *root || path.starts_with(&format!("{root}/")))
}

#[cfg(test)]
mod no_hot_water_source_tests {
    use super::*;
    use serde_json::json;

    fn error(path: &str, message: &str) -> ValidationError {
        ValidationError {
            row_path: None,
            code: "E046".into(),
            path: path.into(),
            message: message.into(),
            schema_path: None,
            // As the schema validator reports a missing key.
            keyword: message
                .ends_with("is a required property")
                .then(|| "required".into()),
            setting: None,
            alternatives: Vec::new(),
            fix: None,
        }
    }

    fn run(model: Value, errors: Vec<ValidationError>) -> Vec<(String, String)> {
        let mut errors = errors;
        no_hot_water_source(&model, ModelProfile::Epc, &mut errors);
        errors.into_iter().map(|e| (e.code, e.message)).collect()
    }

    #[test]
    fn an_absent_source_is_named_once_and_a_present_one_keeps_its_errors() {
        let required = error("", "\"HotWaterSource\" is a required property");
        let other = error("/Zone", "\"Zone\" is a required property");
        assert_eq!(
            run(json!({}), vec![required.clone(), other.clone()]),
            [
                ("E046".to_string(), other.message.clone()),
                (
                    "E_HOT_WATER_SOURCE".to_string(),
                    hot_water_source_message().to_string()
                )
            ]
        );
        // A null source keeps its type error, and gets no second message.
        let null_type = error("/HotWaterSource", "None is not of type 'object'");
        assert_eq!(
            run(json!({"HotWaterSource": null}), vec![null_type.clone()]),
            [("E046".to_string(), null_type.message)]
        );
    }
}

#[cfg(test)]
mod unused_full_input_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_hidden_input_the_model_states_is_not_given() {
        let hidden = json!({"building_length": 9.2, "building_width": 6.1, "General": {"storeys_in_dwelling": 2}});
        let model = json!({"building_length": 12, "General": {"build_type": "flat"}});
        assert_eq!(
            unstated_hidden_inputs(&model, Some(hidden.clone())),
            Some(json!({"building_width": 6.1, "General": {"storeys_in_dwelling": 2}}))
        );
        let stated = json!({"building_length": 12, "building_width": 5, "General": {"storeys_in_dwelling": 1}});
        assert_eq!(unstated_hidden_inputs(&stated, Some(hidden)), None);
    }

    #[test]
    fn a_note_prints_numbers_without_float_noise() {
        assert_eq!(
            without_float_noise(
                "The envelope area 215.65000000000003 m², at 0.30000000000000004 and 2.0000001."
            ),
            "The envelope area 215.65 m², at 0.3 and 2."
        );
        let kept = "Version 2.0.0a4, 1.234567 m, 40.0°, 'Window 1 1', 10 m².";
        assert_eq!(without_float_noise(kept), kept);
    }

    #[test]
    fn only_an_unconverted_existing_building_hides_zone_and_ventilation_errors() {
        let unconverted = json!({"IsExistingBuilding": true, "Zone": {"Zone 1": {}}});
        let converted = json!({"IsExistingBuilding": true, "Zone": {"model_type": "hemie"}});
        let new_build = json!({"IsExistingBuilding": false, "Zone": {"Zone 1": {}}});
        let epc = ModelProfile::Epc;
        assert!(is_unused_full_input(&unconverted, epc, "/Zone/Zone 1/area"));
        assert!(is_unused_full_input(
            &unconverted,
            epc,
            "/InfiltrationVentilation"
        ));
        assert!(!is_unused_full_input(
            &unconverted,
            epc,
            "/HeatSourceWet/hp"
        ));
        assert!(!is_unused_full_input(&unconverted, epc, "/ZoneX"));
        assert!(!is_unused_full_input(&converted, epc, "/Zone/storeys"));
        assert!(!is_unused_full_input(&new_build, epc, "/Zone/Zone 1/area"));
        // `takes_hemie_form`: only HEM:EPC converts an existing building.
        for profile in [ModelProfile::Core, ModelProfile::Fhs] {
            assert!(!is_unused_full_input(
                &unconverted,
                profile,
                "/Zone/Zone 1/area"
            ));
        }
    }
}

#[cfg(test)]
mod pure_hem_input_gate_tests {
    use super::*;
    use serde_json::json;

    fn schema_error(path: &str, keyword: &str) -> ValidationError {
        ValidationError {
            row_path: None,
            code: "E046".into(),
            path: path.into(),
            message: keyword.into(),
            schema_path: None,
            keyword: Some(keyword.into()),
            setting: None,
            alternatives: Vec::new(),
            fix: None,
        }
    }

    fn gate(json: &Value, errors: Vec<ValidationError>) -> Option<String> {
        let version = VersionMetadata {
            hem_core_version: "test".into(),
            wrapper_version: None,
        };
        let builder = builder::JSONBuilder::from_json_inputs(
            r#"{"properties": {"Zone": {}}}"#,
            "{}",
            ModelProfile::Core,
            &version,
        )
        .expect("builder");
        let validation = ValidationResult {
            is_valid: errors.is_empty(),
            errors,
        };
        // The builder's profile only loads the stub schema; Fhs here skips E049 so it cannot mask E047/E048.
        match enforce_pure_hem_input(&builder, json, &validation, ModelProfile::Fhs) {
            Ok(()) => None,
            Err(TransformError::Build(error)) => Some(error.code),
            Err(other) => panic!("{other}"),
        }
    }

    /// A key the schema does not know stops the conversion (E047, E048), unless a concrete
    /// schema error at or inside its path already explains it.
    #[test]
    fn a_key_not_in_the_schema_stops_the_conversion() {
        let zone = json!({"Zone": {}});
        let unknown = || schema_error("/Zone/Z", "additionalProperties");
        assert_eq!(gate(&zone, vec![unknown()]).as_deref(), Some("E047"));
        for explained_at in ["/Zone/Z", "/Zone/Z/area"] {
            assert_eq!(
                gate(&zone, vec![unknown(), schema_error(explained_at, "type")]),
                None
            );
        }
        assert_eq!(
            gate(&zone, vec![unknown(), schema_error("/Zone/Y", "type")]).as_deref(),
            Some("E047")
        );
        assert_eq!(
            gate(&json!({"Zone": {}, "UiOnly": 1}), vec![]).as_deref(),
            Some("E048")
        );
        assert_eq!(gate(&zone, vec![]), None);
    }
}

pub(crate) fn json_pointer_child(path: &str, key: &str) -> String {
    format!("{path}{}", json_pointer(&[key]))
}

/// RFC 6901 pointer from raw segments (names may contain '/' or '~').
pub(crate) fn json_pointer(segments: &[&str]) -> String {
    segments
        .iter()
        .map(|segment| format!("/{}", segment.replace('~', "~0").replace('/', "~1")))
        .collect()
}

fn validate_request(request: &TransformRequest) -> Result<(), TransformError> {
    if (request.profile == ModelProfile::Epc)
        != (request.conversion_profile == ConversionProfile::EpcFullInputV1)
    {
        return Err(TransformError::InvalidRequest(
            "The EPC model profile and the EPC full-input conversion profile are used together."
                .into(),
        ));
    }
    if request.conversion_profile.input_contract().elements
        == ElementInputConvention::PhysicalOpeningFullPartition
        && !request.profile.requires_wrapper_version()
    {
        return Err(TransformError::InvalidRequest(
            "Physical-opening/full-partition conversion requires a wrapper profile (FHS or EPC)."
                .into(),
        ));
    }
    let required_python_version = match request.conversion_profile {
        ConversionProfile::PythonFhsA9 => Some("1.0.0a9"),
        ConversionProfile::CurrentRustFhs
        | ConversionProfile::DividedOpeningHalfPartitionV1
        | ConversionProfile::PhysicalOpeningFullPartitionV1
        | ConversionProfile::PhysicalOpeningFullPartitionPartyWallUV1
        | ConversionProfile::EpcFullInputV1 => None,
    };
    if let Some(version) = required_python_version {
        if request.version_metadata.hem_core_version != version
            || request.version_metadata.wrapper_version.as_deref() != Some(version)
        {
            return Err(TransformError::InvalidRequest(format!("The selected Python conversion profile requires matching core and wrapper {version} metadata.")));
        }
    }
    let mut missing = Vec::new();
    if request.csv.trim().is_empty() {
        missing.push("CSV");
    }
    if request.schema_json.trim().is_empty() {
        missing.push("schema JSON");
    }
    if request.defaults_json.trim().is_empty() {
        missing.push("defaults JSON");
    }
    if request.version_metadata.hem_core_version.trim().is_empty() {
        missing.push("HEM core version");
    }
    if request.profile.requires_wrapper_version()
        && request
            .version_metadata
            .wrapper_version
            .as_deref()
            .map(str::trim)
            .is_none_or(str::is_empty)
    {
        missing.push("wrapper version");
    }
    if missing.is_empty() {
        Ok(())
    } else {
        Err(TransformError::InvalidRequest(format!(
            "The transform request has no {}.",
            missing.join(", ")
        )))
    }
}

fn enforce_pure_hem_input(
    builder: &builder::JSONBuilder,
    json: &Value,
    validation: &ValidationResult,
    profile: ModelProfile,
) -> Result<(), TransformError> {
    let unknown_property_errors: Vec<ValidationError> = validation
        .errors
        .iter()
        .filter(|error| {
            matches!(
                error.keyword.as_deref(),
                Some("unevaluatedProperties") | Some("additionalProperties")
            )
        })
        .filter(|error| {
            // Only a concrete schema error explains an unknown property; converter
            // errors (no keyword) must not soften the pure-HEM-input gate.
            !validation.errors.iter().any(|other| {
                other.keyword.is_some()
                    && !matches!(
                        other.keyword.as_deref(),
                        Some("unevaluatedProperties") | Some("additionalProperties")
                    )
                    && (other.path == error.path
                        || other.path.starts_with(&format!("{}/", error.path)))
            })
        })
        .cloned()
        .collect();
    if !unknown_property_errors.is_empty() {
        let details: Vec<String> = unknown_property_errors
            .iter()
            .map(|error| format!("{}: {}", error.path, error.message))
            .collect();
        return Err(TransformError::Build(
            builder::BuildError::with_validation_errors(
                "E047",
                &format!(
                    "Merged JSON contains keys not in the HEM schema — {}. The dwelling model JSON must contain only HEM inputs; UI-only data belongs in the geometry CSV.",
                    details.join("; ")
                ),
                unknown_property_errors,
            ),
        ));
    }

    let allowed_root = builder.schema_root_property_names();
    if !allowed_root.is_empty() {
        if let Some(object) = json.as_object() {
            let unknown_root: BTreeSet<&String> = object
                .keys()
                .filter(|key| !allowed_root.contains(*key))
                .collect();
            if !unknown_root.is_empty() {
                let keys: Vec<String> = unknown_root.iter().map(|key| (*key).clone()).collect();
                return Err(TransformError::Build(builder::BuildError::new(
                    "E048",
                    &format!(
                        "Merged JSON contains top-level keys not in the HEM schema: {}. The dwelling model JSON must contain only HEM inputs.",
                        keys.join(", ")
                    ),
                )));
            }
        }
    }

    if profile.parses_as_core_engine_input() {
        if let Err(error) = serde_json::from_value::<hem_upstream::input::Input>(json.clone()) {
            let message = error.to_string();
            if message.contains("unknown field") {
                return Err(TransformError::Build(builder::BuildError::new(
                    "E049",
                    &format!("Merged JSON rejected by the HEM engine input parser: {message}"),
                )));
            }
        }
    }

    Ok(())
}

#[cfg(test)]
#[macro_export]
macro_rules! include_fhs_upstream_schema_json {
    () => {
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../data/schemas/input_fhs.schema.json"
        ))
    };
}

#[cfg(test)]
pub(crate) mod schema_paths {
    pub const CORE_UPSTREAM_SCHEMA_REL_PATH: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../data/schemas/core-input.schema.json"
    );
    pub const FHS_UPSTREAM_SCHEMA_REL_PATH: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../data/schemas/input_fhs.schema.json"
    );
}

#[cfg(test)]
mod warm_air_design_drop_tests {
    use super::is_warm_air_design_temperature_drop;
    use serde_json::json;

    fn path(entry: &str) -> Vec<String> {
        ["SpaceHeatSystem", entry, "temp_diff_emit_dsgn"]
            .map(String::from)
            .to_vec()
    }

    /// Only a warm air system's drop is a method convention; on any other type it stays a named warning.
    #[test]
    fn only_a_warm_air_system_drop_is_a_method_convention() {
        let model = json!({"SpaceHeatSystem": {
            "air": {"type": "WarmAir"},
            "heater": {"type": "InstantElecHeater"},
        }});
        assert!(is_warm_air_design_temperature_drop(&model, &path("air")));
        assert!(!is_warm_air_design_temperature_drop(
            &model,
            &path("heater")
        ));
        assert!(!is_warm_air_design_temperature_drop(
            &model,
            &path("missing")
        ));
    }
}

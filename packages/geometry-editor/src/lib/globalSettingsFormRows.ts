// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { HEMIE_DOUBLE_GLAZING_PERIOD, HEMIE_HEAT_LOSS_CORRIDOR, HEMIE_NATION, HEMIE_OPEN_FIREPLACES } from "./hemieFabric";

/** The HEM:EPC form's appliance rows. */
export const APPLIANCE_ROWS = ["Appliances_has_dryer", "Appliances_has_dishwasher", "Appliances_has_separate_fridge_or_freezer"] as const;

/**
 * The model rows each Global Settings form asks, by Metadata row (a HEMIE row by its own key; `Postcode` is the
 * property's). On one target, the other form's rows that hold a value this target does not read are listed under the
 * target, with Clear (`KeptValuesLine`). A test holds each list to the keys its form
 * (`GlobalSettingsModal`) renders.
 */
export const FHS_FORM_ROWS: readonly string[] = ["Postcode", HEMIE_NATION, "General_build_type", "General_built_form",
  "General_storeys_in_dwelling", "General_storey_of_dwelling", "General_storeys_in_building", "PartO_active_cooling_required",
  "NumberOfBedrooms", "NumberOfWetRooms", "NumberOfHabitableRooms", "NumberOfHotTappedRooms", "NumberOfUtilityRooms", "NumberOfBathrooms",
  "NumberOfSanitaryAccommodations", "GroundFloorArea", "BuildingLength", "BuildingWidth", "HeatingControlType", "ColdWaterSource",
  "PartGcompliance", "KitchenExtractorHoodExternal", "ElectricitySupply_is_export_capable", "ElectricitySupply_power_limit_export",
  "ElectricitySupply_priority", "AirPermeability_test_pressure", "AirPermeability_test_result",
  "AirPermeability_ventilation_zone_height", "Ventilation_ventilation_zone_base_height", "Ventilation_shield_class",
  "Ventilation_terrain_class", "Ventilation_altitude", "Ventilation_noise_nuisance"];
/** The HEM:EPC form's rows: its own groups, and the host's distant shading in the Site group. */
export const EPC_FORM_ROWS: readonly string[] = ["IsExistingBuilding", "Postcode", HEMIE_NATION, "General_build_type",
  "General_storeys_in_dwelling", "General_storey_of_dwelling", "General_storeys_in_building", HEMIE_HEAT_LOSS_CORRIDOR,
  "NumberOfBedrooms", "NumberOfWetRooms", "NumberOfHabitableRooms", "NumberOfHotTappedRooms", "HeatingControlType", "ColdWaterSource", "HasElectricitySmartMeter",
  "PartGcompliance", "ElectricitySmartMeterGUID", ...APPLIANCE_ROWS, "AirPermeability_test_pressure", HEMIE_OPEN_FIREPLACES,
  HEMIE_DOUBLE_GLAZING_PERIOD, "AirPermeability_test_result", "AirPermeability_env_area",
  "Ventilation_terrain_class", "Ventilation_altitude", "Ventilation_cross_vent_possible", "Ventilation_shield_class",
  "HEMIE_distant_shading", "AirPermeability_ventilation_zone_height", "Ventilation_ventilation_zone_base_height"];

/**
 * The Global Settings choices that both forms offer, by stored value, with the words the forms show. A test holds each
 * list to every pinned target's schema (`targetFieldEnum`), so a target that adds or drops a value fails it. The
 * converter's copy (`CHOICES` in crates/vulcan-model-transform/src/metadata_labels.rs) words its messages; a test there
 * holds the two equal.
 */
export const GLOBAL_SETTINGS_CHOICES = {
  HeatingControlType: { SeparateTempControl: 'Separate temperature control', SeparateTimeAndTempControl: 'Separate time and temperature control' },
  ColdWaterSource: { 'mains water': 'Mains water', 'header tank': 'Header tank' },
  Ventilation_shield_class: { Open: 'Open', Normal: 'Normal', Shielded: 'Shielded' },
  Ventilation_terrain_class: { OpenWater: 'Open water', OpenField: 'Open field', Suburban: 'Suburban', Urban: 'Urban' },
} as const;

/** A Global Settings choice's options for a list or a segmented control. */
export const choiceOptions = <K extends keyof typeof GLOBAL_SETTINGS_CHOICES>(key: K) =>
  Object.entries(GLOBAL_SETTINGS_CHOICES[key]).map(([value, label]) => ({ value: value as keyof (typeof GLOBAL_SETTINGS_CHOICES)[K] & string, label: label as string }));

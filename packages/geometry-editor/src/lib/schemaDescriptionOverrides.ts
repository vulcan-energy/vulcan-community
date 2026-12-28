// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import fieldLabels from '../../../../crates/vulcan-model-transform/src/field_labels.json';
import { OPENING_ANGLE_HELP } from './openingAngles';

/**
 * HEM guidance tooltip overrides (Option A + UI-only fields), and — since R4.6b-3 —
 * the FIELD LABEL CONTENT RULE that decides what an Advanced Fields row is called.
 *
 * We treat the active browser schema (core or FHS) as the source of truth.
 * However:
 * - Some schema nodes have missing/empty descriptions (we can't edit upstream engine trees).
 * - Some fields are UI/CSV-only and are intentionally *not* in the schema.
 *
 * This file is the **single location** for HEM/FHS guidance-aligned tooltip descriptions
 * (DESNZ-defined input summaries).
 *
 * Policy:
 * - If schema provides a non-empty description: **use schema**
 * - Else if an override exists here: **use HEM guidance override**
 * - Else fall back to showing schema metadata only (type/enum/constraints)
 *
 * The label rule lives at the BOTTOM of this file (`resolveFieldLabelContent`), for the
 * same reason the descriptions live here: a field's display text is override-able data
 * plus one resolution policy, and splitting the two across modules is what produced the
 * per-field label patches R4.6b spent three slices retiring. `HardcodedFieldInfo` grew a
 * `label` field rather than a second parallel map.
 */

export type TooltipDescriptionSource = 'schema' | 'hem_guidance';

type FieldUnitSemantic = 'fraction' | 'unitless';

export interface HardcodedFieldInfo {
  /**
   * OPTIONAL since R4.6b-3 only so that a `label`-only entry can exist. Every
   * description-bearing entry below is unchanged, and an entry with no description
   * still reports no metadata match (`getFieldMetadata`), so it can never turn into
   * an empty tooltip.
   */
  description?: string;
  type?: string;
  /**
   * The form asks for the field from a list where its schema does not say so (no schema loaded, or an object or a name
   * the form picks from a list): its blank field says "Choose the …" (`missingFieldKindOf`, `missingFieldKindFor`).
   */
  choice?: true;
  units?: string;
  /** Explicit meaning for numeric values whose schema has no useful physical unit. */
  unitSemantic?: FieldUnitSemantic;
  /** The schema's own description or unit is wrong for what HEM reads; this override replaces both. */
  correctsSchema?: boolean;
  /** UI-only numeric model field included in completeness diagnostics. */
  modelAuthoring?: boolean;
  /**
   * R4.6b-3: the row's label, when neither the schema `title` nor the key can produce
   * it. Read by `resolveFieldLabelContent` (bottom of this file) and by NOTHING else —
   * in particular `getFieldMetadata` still requires a description/unit to report a
   * match, so a label-only entry adds no tooltip.
   *
   * Reserve it for keys where the rule cannot win by construction, not for taste:
   * abbreviated keys whose expansion is not in the key (`sup_air_flw_ctrl`), and keys
   * embedding a standard number that start-casing splits (`test_data_EN14825` ->
   * "Test Data EN 14825"). Anything else belongs in the rule.
   */
  label?: string;
  /**
   * Required on an entry whose key names no element kind (`depth`, `*:depth`, `core:*:depth`, `label:Depth`): the
   * kinds whose field of that name it was written for, or `'any'` when its words hold for that field on every element.
   * The lookup gives the entry to no other kind, so a window shading's Depth text never reaches a floor's Depth
   * (`helpKinds.test.ts` holds every such entry to it).
   */
  kinds?: readonly string[] | 'any';
}

const WINDOW_SHADING_DISTANCE = 'Distance from the edge of the glass, not the frame, to the near edge of the shading (unit: m). For an overhang, measure up from the top of the glass. For a side fin, measure across from the side of the glass. For an obstacle, measure out from the glass.';
const DUCT_LENGTH = 'Length of the ventilation ductwork (unit: m).';
/** The circuit controller's class: its field, and the controller a blank circuit asks for by it. */
const ECODESIGN_CLASS_LABEL = 'Ecodesign control class';

/** Every building element kind. */
const FABRIC_KINDS = ['BuildingElementOpaque', 'BuildingElementTransparent', 'BuildingElementGround',
  'BuildingElementAdjacentConditionedSpace', 'BuildingElementAdjacentUnconditionedSpace_Simple', 'BuildingElementPartyWall'] as const;
/** The building elements drawn as a rectangle on a wall line: walls, doors and windows. */
const WALL_KINDS = ['BuildingElementOpaque', 'BuildingElementTransparent', 'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple', 'BuildingElementPartyWall'] as const;
/** The walls to another space, which the party wall form edits. */
const ADJACENT_KINDS = ['BuildingElementAdjacentConditionedSpace', 'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall'] as const;

export interface FieldMetadataContext {
  mode?: 'core' | 'fhs';
  propertyKey: string;
  elementType?: string;
  subtype?: string;
  opaqueFabricVariant?: string;
  label?: string;
}

export interface FieldMetadataMatch {
  info: HardcodedFieldInfo;
  key: string;
}
export const WINDOW_SECURITY_RISK_HELPER =
  'A window is a security risk if you cannot leave it open at night. Vulcan sets Yes for a window on the ground floor of the building or below it, and No for a window above it. Set Yes for a window that is easy to reach.' as const;

/** An insulated external or sheltered wall. */
const RETROFIT_INSULATION_HELP: HardcodedFieldInfo = {
  description: 'Choose Yes if insulation was added after the wall was built: in the cavity, or on the inside or outside face. Choose No for insulation put in when the wall was built: the age band allows for it. Yes adds 50 mm of mineral wool to the wall of its age band. For another thickness, choose Layers in the wall\'s panel and type its thickness, or choose U-value and enter it.',
};

/**
 * Single registry of tooltip overrides (schema-backed + UI-only).
 *
 * Keying (supported by lookup helpers below):
 * - **Preferred**: `${elementType}:${paramId}` (explicit element-scoped override), or with the subtype,
 *   `${elementType}:${subtype}:${paramId}`
 * - **Shared**: `${paramId}`, `*:${paramId}` or `label:${fieldLabel}`, with `kinds` naming the element kinds it was
 *   written for. Use it only when the words hold for each kind it names.
 */
export const TOOLTIP_OVERRIDES: Record<string, HardcodedFieldInfo> = {
  // CSV structural fields (explicitly excluded from JSON merge - see builder.rs line 420)
  // These are used to organize/identify elements but not stored as element properties
  'name': {
    kinds: 'any',
    description: 'The name of this element. Other elements use it to refer to this one, for example a window to its wall.',
    type: 'string',
  },
  'label:Name': {
    kinds: 'any',
    description: 'The name of this element. Other elements use it to refer to this one.',
    type: 'string',
  },
  'label:Type': {
    kinds: 'any',
    description: 'The kind of element, for example wall, window or floor.',
    type: 'string',
  },
  'label:Zone': {
    kinds: 'any',
    description: 'The zone this element belongs to.',
    type: 'string',
  },
  'position_xyz': {
    kinds: 'any',
    description: 'The position of this element in the drawing.',
    type: 'string',
  },
  // CSV relationship fields (intentionally ignored for schema compliance during CSV→JSON merge)
  'parent_element': {
    kinds: [...FABRIC_KINDS, 'MechanicalVentilation', 'Vents'],
    description: 'The element this one is in, for example the wall that a window or door is in.',
    type: 'string',
  },
  // "On" (WindowWallLink.tsx): the host a window takes its orientation and pitch from (`hostFacing`); Detach keeps them.
  'BuildingElementTransparent:parent_element': {
    description: 'The wall or roof this window is in. The window takes its orientation and pitch from it, and Detach keeps them as its own.',
    type: 'string',
  },
  'mvhr_unit': {
    kinds: ['MechanicalVentilationDuctwork', 'MechanicalVentilationTerminal'],
    description: 'Assigns this duct or terminal to the MVHR unit used in the exported model.',
    type: 'string',
  },
  'MechanicalVentilationTerminal:host_element': {
    description: 'External wall or window that sets this terminal’s position, pitch, and orientation.',
    type: 'string',
  },
  // Element-specific variant for Vents
  'Vents:parent_element': {
    // `isVentParentElement` (geometryStoreCore.ts): any wall, roof or window.
    description: 'The wall, roof or window this air vent is in. The air vent takes its orientation and pitch from it.',
    type: 'string',
  },
  // The Directions table's words for a face's two ends (ContextShadingDirections.tsx).
  'ContextShading:start_angle': { label: 'From' },
  'ContextShading:end_angle': { label: 'To' },
  'ContextShading:parent_element': {
    label: 'Shading centre',
    description: 'Where every External shading object\'s directions and distances are measured from: the centre of the lowest storey, or the centre of one floor that you choose. A blank value keeps the directions and distances the row states.',
    type: 'string',
  },
  'linked_wall': {
    kinds: ['BuildingElementTransparent'],
    description: 'The wall this window is in. The window takes its pitch and orientation from the wall.',
    type: 'string',
  },
  // CSV control fields (affect processing but not merged into schema)
  // `add_simplified_thermal_bridging` (vulcan-model-transform builder.rs) replaces the zone's thermal bridges with 0.2 × its external area.
  'simplified_thermal_bridging': {
    kinds: ['Global', 'Zone'],
    description: 'Choose Yes to set the heat lost at all junctions to 0.2 W/m²·K times the area of the external elements, not counting party walls. Choose No to use the thermal bridges that you add.',
    type: 'boolean',
  },
  // The zone's living room and rest of dwelling areas: HEM heats the two to different temperatures (FHS `livingroom_area`).
  'Zone:_vulcan_ui_treated_floor_split': {
    description: 'The living room and the rest of the home are heated to different temperatures, so the run needs the area of each. Vulcan takes the living room area from the space labels, or you enter it.',
    type: 'string',
  },
  // CSV reference fields (used for lookups but not merged directly)
  // Note: appliancekey becomes the key in the Appliances map in the schema, not a property
  'appliancekey': {
    kinds: ['Appliance'],
    description: 'Appliance type identifier (e.g., "Fridge", "Dishwasher", "Oven").',
    type: 'string',
  },
  'appliance_key': {
    kinds: ['Appliance'],
    description: 'Appliance type identifier (e.g., "Fridge", "Dishwasher", "Oven").',
    type: 'string',
  },
  // Schema fields that lack descriptions - provide Vulcan descriptions
  // Only a linear thermal bridge has a junction type; choosing one enters its default (AdvancedFieldsEditor.tsx).
  'junction_type': {
    kinds: ['ThermalBridgeLinear'],
    description: 'The code for where the two parts meet, for example E3 for a sill or E16 for a corner. When you choose it, Vulcan enters the default linear thermal transmittance for that code.',
    type: 'string',
  },
  // On-site generation (PV) specific clarifications
  'shading': {
    kinds: ['OnSiteGeneration'],
    description: 'List of shading geometry objects (overhangs, side fins, obstacles) that model obstructions affecting the PV array.',
    type: 'array',
  },
  'heat_transfer_rate_W_per_K': {
    kinds: ['System'],
    label: 'Heat Transfer Rate',
    description: 'Heat transfer rate of the cylinder coil (unit: W/K).',
    type: 'number',
    units: 'W/K',
  },
  '*:no_thermostatic_control': {
    kinds: ['System'],
    label: 'No thermostat',
    description: 'Yes if this system has no thermostatic control.',
    type: 'boolean',
  },
  'nominal_eer': {
    kinds: ['System'],
    label: 'Nominal EER',
    description: 'Nominal energy efficiency ratio of the heat pump in cooling mode.',
    type: 'number',
  },
  // A heat network's supply on HEM:FHS (`heatNetworkFactors.ts`), keyed as HEM names the factors.
  'Emissions Factor kgCO2e/kWh': {
    kinds: ['System'],
    label: 'Heat network CO₂ emission factor',
    description: 'The CO₂ emission factor that the heat network declares, for each kWh of heat it delivers. There is no default.',
    type: 'number',
    units: 'kgCO₂e/kWh',
  },
  'Emissions Factor kgCO2e/kWh including out-of-scope emissions': {
    kinds: ['System'],
    label: 'Heat network CO₂ emission factor including out-of-scope emissions',
    description: 'The CO₂ emission factor that the heat network declares, with its out-of-scope emissions, for each kWh of heat it delivers. There is no default.',
    type: 'number',
    units: 'kgCO₂e/kWh',
  },
  'Primary Energy Factor kWh/kWh delivered': {
    kinds: ['System'],
    label: 'Heat network primary energy factor',
    description: 'The primary energy factor that the heat network declares, for each kWh of heat it delivers. There is no default.',
    type: 'number',
    units: 'kWh/kWh',
  },
  'temp_distribution_heat_network': {
    kinds: ['System'],
    description: 'Distribution temperature of the heat network the heat pump draws heat from (unit: °C). Only for a heat pump on a heat network.',
    type: 'number',
    units: '°C',
  },
  // Unconditioned zone (HEM:EPC): plain labels for the ISO 52016-1 coefficients.
  'coeff_ventilation_unconditioned_zone': {
    kinds: ['System'],
    description: 'How much the zone’s air leakage adds to its heat loss to outside. 0 is none. Blank: HEM uses 0.5 (BS EN ISO 52016-1 Table B.5).',
    type: 'number',
  },
  'coeff_temp_limit_unconditioned_zone': {
    kinds: ['System'],
    description: 'Caps the zone temperature between the dwelling and outdoor air temperatures. 1 caps it at the warmer of the two; above 1 lets a sunspace get warmer. Blank: 1.',
    type: 'number',
  },
  'factor_adjustment_unconditioned_zone': {
    label: 'Adjustment factor',
    type: 'number',
  },
  'heat_transfer_coeff_unconditioned_zone_total': {
    kinds: ['System'],
    type: 'number',
    units: 'W/K',
  },
  // Wet distribution flow rates are litres per minute: HEM divides design, minimum and maximum flow by 60 (emitters).
  'design_flow_rate': {
    kinds: ['System'],
    label: 'Design flow rate',
    description: 'Design flow rate of the heating circuit, in litres per minute (L/min). For a value in L/s, multiply by 60: 0.06 L/s is 3.6 L/min.',
    type: 'number',
    units: 'L/min',
    // The schema text says l/s, but HEM divides this value by 60 (heating_systems/emitters.py).
    correctsSchema: true,
  },
  // A smart hot water tank's pump: its key names the unit, which the label leaves out.
  'power_pump_kW': {
    kinds: ['System'],
    description: 'Electrical power of the smart hot water tank pump.',
    type: 'number',
    units: 'kW',
  },
  // Keys whose unit the label leaves out, and which no schema text gives a unit.
  'max_shift_hrs': {
    kinds: ['Appliance'],
    description: 'Longest time the appliance use can move.',
    type: 'number',
    units: 'h',
  },
  'fan_power_W': {
    kinds: ['WetEmitter', 'System'],
    description: 'Fan powers for which the fan coil test gives heat output.',
    type: 'number',
    units: 'W',
  },
  'inlet_diameter_mm': {
    kinds: ['System'],
    description: "Internal diameter of the heat battery heat exchanger's inlet tube.",
    type: 'number',
    units: 'mm',
  },
  'flow_rate_l_per_min': {
    kinds: ['System'],
    description: 'Flow rate through the heat battery.',
    type: 'number',
    units: 'L/min',
  },
  'flow_rate_charging_l_per_min': {
    kinds: ['System'],
    description: 'Flow rate through the heat battery while the heat source charges it.',
    type: 'number',
    units: 'L/min',
  },
  'power_electrical_input_kW': {
    kinds: ['System'],
    description: 'Electrical power input of the fan.',
    type: 'number',
    units: 'kW',
  },
  'power_heating_circ_pump': {
    kinds: ['System'],
    description: 'The electricity that the pump for the heating circuit uses when it runs (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  'power_source_circ_pump': {
    kinds: ['System'],
    description: 'The electricity that the pump on the source side, for example a ground loop, uses when it runs (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  'max_flow_rate_pump_l_per_min': {
    kinds: ['System'],
    description: 'Maximum flow rate of the smart hot water tank pump.',
    type: 'number',
    units: 'L/min',
  },
  'min_flow_rate': {
    kinds: ['System'],
    label: 'Minimum flow rate',
    description: 'Minimum flow rate of the heating circuit, in litres per minute (L/min). For a value in L/s, multiply by 60.',
    type: 'number',
    units: 'L/min',
    correctsSchema: true,
  },
  'max_flow_rate': {
    kinds: ['System'],
    label: 'Maximum flow rate',
    description: 'Maximum flow rate of the heating circuit, in litres per minute (L/min). For a value in L/s, multiply by 60.',
    type: 'number',
    units: 'L/min',
    correctsSchema: true,
  },
  'DispatchMode': {
    kinds: ['System'],
    description: 'How the circuit shares the load between its heat sources. Needed when it has more than one. Alternate: the sources are called in priority order and each takes the load that is left. Parallel: the load is split between the sources in proportion to their capacity.',
    type: 'string',
    // The schema text names the HeatSource key; this one is in plain words.
    correctsSchema: true,
  },
  'inverter_peak_power_dc': {
    kinds: ['OnSiteGeneration'],
    description: 'Peak electrical DC power input to the inverter, in kilowatts (kW). This represents the maximum DC power the PV array can deliver into the inverter under standard test conditions.',
    type: 'number',
    units: 'kW',
  },
  'inverter_peak_power_ac': {
    kinds: ['OnSiteGeneration'],
    description: 'Peak electrical AC power output from the inverter, in kilowatts (kW). This represents the maximum AC power the inverter can supply to the dwelling or grid.',
    type: 'number',
    units: 'kW',
  },
  'inverter_is_inside': {
    kinds: ['OnSiteGeneration'],
    label: 'Inverter inside the thermal envelope',
    description: 'Whether the inverter is considered to be located inside the thermal envelope of the dwelling. This affects where inverter losses are counted (internal gains vs external losses).',
    type: 'boolean',
  },
  'ventilation_strategy': {
    kinds: ['OnSiteGeneration'],
    description: 'How freely air moves behind the panels: moving air cools them, and they give more electricity. Panels set into the roof covering are unventilated. Panels on rails above a roof are moderately ventilated. Panels with a large gap or a fan behind them are strongly or forced ventilated. Panels on an open frame on the ground have a free rear surface.',
    type: 'string',
  },
  'inverter_type': {
    kinds: ['OnSiteGeneration'],
    description: 'Type of inverter used for this PV system. For example, a string inverter (single unit serving a whole string of panels) or an optimised/optimiser-based inverter (module-level power electronics that can improve performance under partial shading).',
    type: 'string',
  },
  'EnergySupply': {
    kinds: 'any',
    description: 'The energy supply that this takes its energy from. It sets the fuel, the emissions and the price.',
    type: 'string',
  },
  // WindowShading - CSV-only field
  'linked_window': {
    kinds: ['WindowShading'],
    description: 'The window that this overhang, side fin, reveal or obstacle shades.',
    type: 'string',
  },
  // WetEmitter
  'subcategory': {
    kinds: 'any',
    description: 'Element subcategory type. Determines which fields are required and how the element is calculated.',
    type: 'string',
  },
  'WetEmitter:subcategory': {
    description:
      'Type of heat emitter (wet): radiator, underfloor heating, or fan coil. It sets the inputs that the emitter needs.',
    type: 'string',
  },
  'HotWaterDemand:subcategory': {
    description: 'The kind of outlet. A mixer shower takes hot water from the hot water system. An instant electric shower heats its own cold water.',
    type: 'string',
  },
  'HotWaterDemand:WWHRS_configuration': {
    label: 'Waste water heat recovery',
    description: 'Where the waste water heat recovery system sends the heat it takes from the shower drain: to the shower and the water heater (System A), to the shower only (System B), or to the water heater only (System C).',
    type: 'string',
  },
  'HotWaterDemand:WWHRS': {
    label: 'Waste water heat recovery system',
    description: 'The waste water heat recovery system in Systems that serves this shower. Its row in Systems holds its test data.',
    type: 'string',
  },
  'HotWaterDemand:allow_low_flowrate': {
    description: 'Whether this mixer shower is an air pressure shower. Air pressure showers can be used at a lower flow rate by mixing air into the water stream.',
    type: 'boolean',
  },
  'area': {
    kinds: [...FABRIC_KINDS],
    description: 'Surface area of the building element (unit: m²).',
    type: 'number',
    units: 'm²',
  },
  'BuildingElementTransparent:area': {
    description: 'Surface area of the window (unit: m²). Calculated as width × height.',
    type: 'number',
    units: 'm²',
  },
  'BuildingElementOpaque:area': {
    description: 'Net area of the opaque building element (unit: m²), excluding any windows, doors, or other openings.',
    type: 'number',
    units: 'm²',
  },
  'BuildingElementGround:area': {
    description: 'Area of the ground floor element within this zone (unit: m²).',
    type: 'number',
    units: 'm²',
  },
  'BuildingElementAdjacentConditionedSpace:area': {
    description: 'Area of the building element adjacent to a conditioned space (unit: m²).',
    type: 'number',
    units: 'm²',
  },
  'BuildingElementAdjacentUnconditionedSpace_Simple:area': {
    description: 'Area of the building element adjacent to an unconditioned space (unit: m²).',
    type: 'number',
    units: 'm²',
  },
  'BuildingElementPartyWall:area': {
    description: 'Area of the party wall element (unit: m²).',
    type: 'number',
    units: 'm²',
  },
  'WetEmitter:area': {
    description:
      'Underfloor heating: gross heated floor area (m²) for this UFH entry. UFH uses total area rather than the same “number of elements” convention as radiators and fan coils.',
    type: 'number',
    units: 'm²',
  },
  // FHS wet emitter item fields — `input_fhs` omits descriptions on `emitters[]` items; copy below follows the DESNZ-defined emitter inputs.
  'WetEmitter:length': {
    description:
      'The length of one radiator, in metres. A blank radiator takes the length of the line drawn. Vulcan multiplies it by the number of units. Model a towel radiator as a single panel (T10), with the length that gives its heated area.',
    type: 'number',
    units: 'm',
  },
  // HEM:EPC states each radiator's own length.
  'core:WetEmitter:length': {
    description: 'Length of the radiator (unit: m).',
    type: 'number',
    units: 'm',
  },
  'WetEmitter:n': {
    label: 'Exponent n',
    description:
      'Radiator exponent n: output = c × (mean water temperature − room temperature)^n, from the radiator\'s BS EN 442 test data. A blank radiator takes its type\'s. Number of units, not n, counts radiators.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  // A party wall's fabric inputs, as its form names them: the rule's "U Value Whole Wall" says neither which side nor which part.
  'BuildingElementPartyWall:u_value': {
    label: 'Half-construction U-value',
    description: 'The U-value of half the wall: from the room surface to the cavity, or to the middle of the wall if it is solid, or filled and sealed (unit: W/m²·K).',
    type: 'number',
    units: 'W/m²·K',
  },
  'BuildingElementPartyWall:u_value_whole_wall': { label: 'Whole-wall U-value' },
  // An existing building's wall type (HEM:EPC fabric, keyed by its construction type): it has no system-built type
  // (method-note: epc-system-built-wall). The address estimate enters such a wall the same way. HEM:EPC builds the wall
  // from the type's default layers, with no input for a measured thickness or dry lining (method-note: epc-wall-thickness-lining).
  'wall_construction_type': {
    kinds: ['BuildingElementOpaque', 'BuildingElementAdjacentUnconditionedSpace_Simple'],
    description: 'The main material of the wall, under any render, cladding or lining. HEM:EPC has no type for a system-built wall: choose Limestone and enter the wall\'s U-value. HEM:EPC uses the default layers of the type: to use a measured wall thickness or dry lining, choose Layers and enter each layer you know.',
  },
  // HEM:EPC has no thickness for either wall (`hemie/models/wall.py`): "Yes" is a fixed layer.
  'BuildingElementOpaque:external_wall:retrofit_insulation': RETROFIT_INSULATION_HELP,
  'BuildingElementAdjacentUnconditionedSpace_Simple:sheltered_wall:retrofit_insulation': RETROFIT_INSULATION_HELP,
  // The other descriptions an existing building's fabric takes. Glazing gap: RdSAP Conventions 3.12b; window age: 3.12a; secondary glazing: 2.16.
  'age_band': {
    kinds: [...FABRIC_KINDS],
    description: 'The period when this part of the home was built, not when it was repaired or insulated. Give an extension its own age band on its walls, roofs and floors. HEM:EPC takes default insulation and U-values from it. For a barn or other unheated building made into a home, use the conversion date.',
  },
  'BuildingElementTransparent:age_band': {
    description: 'The period when the glazing was fitted. Look for a date on the spacer bar between the panes, or on the installer\'s certificate. HEM:EPC takes the U-value from it.',
  },
  'BuildingElementOpaque:insulation_location': {
    description: 'Insulation at the joists lies flat above the ceiling, and insulation at the rafters follows the slope of the roof. Choose Not known if you cannot see it.',
  },
  'BuildingElementOpaque:flat_roof:insulation_location': {
    description: 'A cold roof has its insulation between the joists, above the ceiling. A warm roof has it on top of the roof deck, under the waterproof layer. Choose Not known if you cannot see it.',
  },
  'BuildingElementOpaque:mini_flat_roof:insulation_location': {
    description: 'A cold roof has its insulation between the joists, above the ceiling. A warm roof has it on top of the roof deck, under the waterproof layer. Choose Not known if you cannot see it.',
  },
  'insulation_thickness': {
    kinds: ['BuildingElementOpaque', 'BuildingElementGround', 'BuildingElementAdjacentUnconditionedSpace_Simple'],
    description: 'Measure the insulation only, not the boards or the timber (unit: mm). Enter 0 if there is none.',
    units: 'mm',
  },
  'BuildingElementOpaque:thatched_roof:insulation_thickness': {
    description: 'The insulation added to the roof (unit: mm). Do not count the thatch.',
    units: 'mm',
  },
  'adjacent_space_type': {
    kinds: ['BuildingElementAdjacentUnconditionedSpace_Simple'],
    description: 'HEM:EPC reduces the heat loss to this unheated space: the most for a stairwell and the least for a garage.',
  },
  'BuildingElementTransparent:glazing_type': {
    description: 'Count the panes of glass. Choose a secondary type for single glazing that has a second window fitted on its room side: low emissivity if that glass has a heat-reflecting coating, else normal.',
  },
  'BuildingElementTransparent:glazing_gap': {
    description: 'The width of the spacer bar between the panes (unit: mm). For secondary glazing, measure between the two windows. Choose the nearest value. If you cannot measure it, choose 6 for a narrow gap or 16 for a wide gap.',
    units: 'mm',
  },

  // HEM reads it as the layers before the cavity, and adds the cavity's own resistance from the cavity type.
  'BuildingElementPartyWall:thermal_resistance_construction': {
    label: 'Construction resistance',
    description: 'Thermal resistance of the layers from the room to the cavity (unit: m²·K/W). For a solid wall or a filled and sealed cavity, measure to the middle of the wall. HEM adds the resistance of the cavity. The cavity type gives it, or you type it for a defined resistance.',
    type: 'number',
    units: 'm²·K/W',
  },
  'WetEmitter:c': {
    label: 'Constant c',
    description:
      'Radiator output constant c, in kW/K^n: output (kW) = c × (mean water temperature − room temperature)^n, for one radiator. HEM accepts at most 2. Easier: leave it blank and enter Output at ΔT50 (W); Vulcan works out c = output ÷ 1000 ÷ 50^n. A 1,500 W radiator with n of 1.34 has c of about 0.008.',
    type: 'number',
    units: 'kW/K^n',
  },
  heat_output_dt50: {
    kinds: ['WetEmitter'],
    description: 'Rated heat output of one radiator at ΔT50 (mean water 50 K above the room), in W, from the catalogue. Vulcan works out the output constant c from it and n. A blank field takes the radiator type\'s output over its length. A value typed in c is used instead.',
    type: 'number',
    units: 'W',
  },
  'WetEmitter:c_per_m': {
    label: 'Constant c per metre',
    description:
      'Radiator output constant c for each metre of its length, in kW/K^n. A blank radiator takes its type\'s.',
    type: 'number',
    units: 'kW/K^n/m',
  },
  'WetEmitter:thermal_mass': {
    label: 'Thermal mass',
    description:
      'Thermal mass of one radiator, in kWh/K. A blank radiator takes its type\'s thermal mass per metre times its length.',
    type: 'number',
    units: 'kWh/K',
  },
  'WetEmitter:thermal_mass_per_m': {
    label: 'Thermal mass per metre',
    description:
      'Radiator thermal mass for each metre of its length, in kWh/K/m. A blank radiator takes its type\'s.',
    type: 'number',
    units: 'kWh/K/m',
  },
  'WetEmitter:frac_convective': {
    label: 'Convective fraction',
    description:
      'Convective fraction: the part of the emitter\'s heat given to the room air (0–1); 1 means fully convective. A blank radiator takes its type\'s. Underfloor heating and fan coils need a value: enter it from the manufacturer\'s data. The HEM Database underfloor heating products do not give one.',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'WetEmitter:equivalent_specific_thermal_mass': {
    description:
      'Underfloor heating: the thermal mass of the heated floor per m² of floor (kJ/m²K), from the UFH manufacturer\'s data. Leave it blank to use the value of the product you pick on the emitter. HEM adds it to the circuit\'s thermal mass.',
    type: 'number',
    units: 'kJ/m²K',
  },
  'WetEmitter:system_performance_factor': {
    description:
      'Underfloor heating: heat output per m² of floor for each kelvin of mean water temperature above the room (W/m²K), from the UFH manufacturer\'s data. HEM works out the output as this × floor area × the temperature difference. Leave it blank to use the value of the product you pick on the emitter.',
    type: 'number',
    units: 'W/m²K',
  },
  'WetEmitter:emitter_floor_area': {
    description:
      'Underfloor heating: gross heated floor area (m²) for this emitter object. The batch build maps the main Area field here; edit in Advanced only for an intentional override.',
    type: 'number',
    units: 'm²',
  },
  'WetEmitter:n_units': {
    description:
      'Number of fan coils of this specification in the dwelling. Enter it as Number of units on the emitter.',
    type: 'integer',
    unitSemantic: 'unitless',
  },
  'WetEmitter:fancoil_test_data': {
    description: "The test results from the manufacturer of the fan coil. For each temperature difference between the water and the room air, enter the heat output at each fan speed. Then enter the power of the fan at each speed.",
    type: 'object',
  },
  'WetEmitter:fancoil:temperature_diff': {
    description: 'Fan-coil test temperature difference between water and room air (unit: K).',
    type: 'number',
    units: 'K',
  },
  'WetEmitter:unit_number': {
    description:
      'Number of radiators or fan coils with this specification in the dwelling. Leave it blank for one radiator. A fan coil needs a number. Underfloor heating uses its floor area instead.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'design_flow_temp': {
    kinds: ['System'],
    description: "The temperature of the water that leaves the heat source for the emitters in the coldest weather (unit: °C). With weather or load compensation, HEM can lower it.",
    type: 'number',
    units: 'deg C',
  },
  // A circuit with no controller: the form asks for it by its class, a list (`systemAdvancedUischema` shows the
  // controller's fields without a heading), so a blank one names the class.
  'ecodesign_controller': {
    kinds: ['System'],
    label: ECODESIGN_CLASS_LABEL,
    choice: true,
  },
  'ecodesign_control_class': {
    kinds: ['System'],
    label: ECODESIGN_CLASS_LABEL,
    description:
      'Choose the control that the home has. Classes II, III, VI and VII use weather compensation: the water is cooler on a milder day.',
    type: 'integer',
    unitSemantic: 'unitless',
  },
  'min_flow_temp': {
    kinds: ['System'],
    description:
      'Weather-compensation minimum flow temperature (deg C). For Ecodesign classes II, III, VI, and VII, this is the lower flow-temperature end used when the outdoor temperature is at or above the maximum outdoor temperature. It is not a room setpoint or radiator surface temperature.',
    type: 'number',
    units: 'deg C',
  },
  'min_outdoor_temp': {
    kinds: ['System'],
    description:
      'Outdoor-temperature lower endpoint for the weather-compensation curve (deg C). At or below this outdoor temperature, the wet distribution flow temperature is capped at the design flow temperature.',
    type: 'number',
    units: 'deg C',
  },
  'max_outdoor_temp': {
    kinds: ['System'],
    description:
      'Outdoor-temperature upper endpoint for the weather-compensation curve (deg C). At or above this outdoor temperature, the wet distribution flow temperature is capped at the minimum flow temperature.',
    type: 'number',
    units: 'deg C',
  },
  'temp_flow_limit_upper': {
    kinds: ['System'],
    description:
      'Heat source upper flow-temperature operating limit (deg C). This is a plant limit, separate from the weather compensation curve of the wet distribution (its design and minimum flow temperatures).',
    type: 'number',
    units: 'deg C',
  },
  // A space heating system's heat source: the form's Heat source list (ElementCreator `heat_source_wet`).
  'HeatSource': {
    kinds: ['System'],
    label: 'Heat source',
    choice: true,
  },
  // The space heating system an emitter belongs to; the list ends with Create space heating (ElementCreator.tsx).
  'WetEmitter:space_heat_system': {
    description: 'The space heating system that this heat emitter is part of. Choose Create space heating to add one.',
    type: 'string',
    choice: true,
  },
  'System:system_category': {
    description: 'The kind of system, for example Heat source, Space heating or Hot water. It sets the presets and the values that this system takes.',
    type: 'string',
    choice: true,
  },
  'System:system_preset': {
    description: 'A sample system to start from. Vulcan fills in the values of this system from it, and you can change them after. If your product is not in the list, choose the nearest sample and enter the figures of your product.',
    type: 'string',
    choice: true,
  },
  // A heating system's service area on an existing building (converter `hemie_systems.rs` `service_areas`).
  'heated_floor_area': {
    kinds: ['System'],
    label: 'Floor area it heats',
    // The blank-value rules are in the method note (`epc-service-areas`), which help links to (`helpRegistry.ts`).
    description: 'The floor area that this heating system heats, when the dwelling has more than one heating system.',
    type: 'number',
    units: 'm²',
  },
  // Nested System advanced fields use the enclosing System/subtype context.
  // These entries intentionally mirror the same wet-emitter semantics above.
  'System:SpaceHeatSystem:c': {
    description: 'Emitter characteristic constant used by the overall-c radiator branch.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'System:SpaceHeatSystem:c_per_m': {
    description: 'Emitter characteristic constant per metre of radiator length.',
    type: 'number',
    units: '1/m',
  },
  'System:SpaceHeatSystem:n': {
    description: 'Exponent in the radiator characteristic equation.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'System:SpaceHeatSystem:frac_convective': {
    description: 'Fraction of emitter heat delivered by convection (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:SpaceHeatSystem:n_units': {
    description: 'Number of emitter or heater units represented by this entry.',
    type: 'integer',
    unitSemantic: 'unitless',
  },
  'System:SpaceHeatSystem:bypass_fraction_recirculated': {
    description: 'Fraction of return water recirculated into the flow (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:SpaceHeatSystem:state_of_charge_init': {
    description: 'Initial state of charge of the heat store (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:HotWaterSource:efficiency': {
    description: 'Dimensionless efficiency or performance ratio for the selected heat-source branch.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'System:HotWaterSource:first_order_hlc': {
    description: 'First-order solar collector heat-loss coefficient (unit: W/m²·K).',
    type: 'number',
    units: 'W/m²·K',
  },
  'System:HotWaterSource:second_order_hlc': {
    description: 'Second-order solar collector heat-loss coefficient (unit: W/m²·K²).',
    type: 'number',
    units: 'W/m²·K²',
  },
  // Shown only when the model has a pre-heated water source (cylinderWaterFrom).
  'System:HotWaterSource:ColdWaterSource': {
    description: 'Vulcan feeds the cylinder from the model\'s only pre-heated water source. To feed it from the cold water source in Global values, remove the pre-heated water source.',
    type: 'string',
    choice: true,
  },
  'System:HotWaterSource:heater_position': {
    description: 'Vertical heater position as a fraction of tank height (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:HotWaterSource:thermostat_position': {
    description: 'Vertical thermostat position as a fraction of tank height (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:HotWaterSource:in_use_factor_mismatch': {
    description: 'Dimensionless in-use multiplier applied to heat-pump efficiency.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'System:HotWaterSource:incidence_angle_modifier': {
    description: 'Solar collector hemispherical incidence-angle modifier (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:HotWaterSource:modules': {
    description: 'Number of solar collector modules installed.',
    type: 'integer',
    unitSemantic: 'unitless',
  },
  'System:HotWaterSource:peak_collector_efficiency': {
    description: 'Peak solar collector efficiency (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:PreHeatedWaterSource:power': {
    description: 'The rated power of the immersion heater (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  'System:PreHeatedWaterSource:length': {
    description: 'The length of the pipe (unit: m).',
    type: 'number',
    units: 'm',
  },
  'System:SpaceHeatSystem:rated_power': {
    description: 'The rated power output of the electric heater (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  'System:HotWaterSource:power': {
    description: 'Rated power for the selected hot-water heat-source branch (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  // Performance units follow the Core HEM schema where FHS omits the annotations.
  'System:HotWaterSource:power_max': {
    description: 'The most heat that the heat pump gives to the hot water (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  // Display labels and units for the product-less system forms (the schema's own titles are engine words).
  'System:HotWaterSource:volume': { description: 'Volume of the tank (unit: litres)', type: 'number', units: 'litres' },
  'System:HotWaterSource:daily_losses': { description: 'Heat the full tank loses in 24 hours (unit: kWh/24h)', type: 'number', units: 'kWh/24h' },
  'System:HotWaterSource:primary_flow_rate': { description: 'Flow rate through the coil (unit: L/min)', type: 'number', units: 'L/min' },
  'System:HotWaterSource:temp_flow_limit_upper': { description: 'Highest flow temperature the heat source supplies (unit: deg C)', type: 'number', units: 'deg C' },
  'System:SpaceHeatSystem:temp_flow_limit_upper': { description: 'Highest flow temperature the heat source supplies (unit: deg C)', type: 'number', units: 'deg C' },
  'System:SpaceHeatSystem:temp_diff_emit_dsgn': { description: 'Design temperature difference between emitter flow and return (unit: K)', type: 'number', units: 'K', correctsSchema: true },
  'System:HeatSourceWet:electricity_circ_pump': { description: 'Electrical power of the circulation pump (unit: kW)', type: 'number', units: 'kW' },
  'System:HeatSourceWet:electricity_standby': { description: 'Electrical power in standby mode (unit: kW)', type: 'number', units: 'kW' },
  // The engine reads these in the unit given here (its `input.rs`, and the sums that use them).
  'System:HeatSourceWet:power_crankcase_heater': { description: 'Electrical power of the crankcase heater (unit: kW)', type: 'number', units: 'kW' },
  'System:HeatSourceWet:power_heating_warm_air_fan': { description: 'Electrical power of the warm air fan (unit: kW)', type: 'number', units: 'kW' },
  'System:HeatSourceWet:power_max_backup': { description: 'The most heat that the backup heater gives (unit: kW)', type: 'number', units: 'kW' },
  'System:HeatSourceWet:power_off': { description: 'Electrical power when the heat pump is off (unit: kW)', type: 'number', units: 'kW' },
  'System:HeatSourceWet:power_standby': { description: 'Electrical power in standby mode (unit: kW)', type: 'number', units: 'kW' },
  'System:HeatSourceWet:electricity_full_load': { description: 'Electrical power at full load (unit: kW)', type: 'number', units: 'kW' },
  'System:HeatSourceWet:electricity_part_load': { description: 'Electrical power at part load (unit: kW)', type: 'number', units: 'kW' },
  'System:HeatSourceWet:rated_charge_power': { description: 'Power that charges the heat battery (unit: kW)', type: 'number', units: 'kW' },
  'System:HeatSourceWet:max_rated_losses': { description: 'The most heat that the heat battery loses (unit: kW)', type: 'number', units: 'kW' },
  'System:HeatSourceWet:power_max': { description: 'The most heat that the heat interface unit gives (unit: kW)', type: 'number', units: 'kW' },
  'System:HeatSourceWet:HIU_daily_loss': { description: 'Heat the heat interface unit loses in a day (unit: kWh/day)', type: 'number', units: 'kWh/day' },
  'System:HeatSourceWet:daily_losses': { description: 'Heat the buffer tank loses in a day (unit: kWh/day)', type: 'number', units: 'kWh/day' },
  'System:HotWaterSource:power_pump': { description: 'Electrical power of the collector pump (unit: kW)', type: 'number', units: 'kW' },
  'System:HotWaterSource:power_pump_control': { description: 'Electrical power of the control of the collector pump (unit: kW)', type: 'number', units: 'kW' },
  'System:SpaceHeatSystem:pwr_in': { description: 'Electrical power that charges the storage heater (unit: kW)', type: 'number', units: 'kW' },
  'System:SpaceHeatSystem:rated_power_instant': { description: 'Heat output of the backup heater in the storage heater (unit: kW)', type: 'number', units: 'kW' },
  'System:SpaceHeatSystem:storage_capacity': { description: 'Heat the storage heater holds when it is full (unit: kWh)', type: 'number', units: 'kWh' },
  'System:SpaceHeatSystem:fan_pwr': { description: 'Electrical power of the fan (unit: W)', type: 'number', units: 'W' },
  'System:PreHeatedWaterSource:daily_losses': { description: 'Heat the full tank loses in 24 hours (unit: kWh/24h)', type: 'number', units: 'kWh/24h' },
  'System:PreHeatedWaterSource:power_max': { description: 'The most heat that the heat pump gives (unit: kW)', type: 'number', units: 'kW' },
  'System:PreHeatedWaterSource:daily_losses_declared': { description: 'Standing heat loss (unit: kWh/day)', type: 'number', units: 'kWh/day' },
  'System:PreHeatedWaterSource:power_pump': { description: 'Electrical power of the collector pump (unit: kW)', type: 'number', units: 'kW' },
  'System:PreHeatedWaterSource:power_pump_control': { description: 'Electrical power of the control of the collector pump (unit: kW)', type: 'number', units: 'kW' },
  'System:HeatSourceWet:pump_power_at_flow_rate': { description: 'Electrical power of the pump between the buffer tank and the emitters (unit: kW)', type: 'number', units: 'kW' },
  'solar_absorption_coeff': { label: 'Solar absorption coefficient' },
  'mass_distribution_class': { label: 'Mass distribution' },
  'electricity_standby': { label: 'Standby power' },
  'primary_flow_rate': { label: 'Primary flow rate' },
  'daily_losses': { label: 'Standing heat loss' },
  'bypass_fraction_recirculated': { label: 'Return water recirculated' },
  // Heating circuit: plain sentence-case words, no abbreviations.
  'thermal_mass': { label: 'Thermal mass' },
  'variable_flow': { label: 'Variable flow' },
  'product_id': { label: 'Product ID' },
  // A heat source's second supply: the electricity its pumps and fans use.
  'EnergySupply_aux': { label: 'Auxiliary energy supply', kinds: ['System'], description: 'The electricity supply that the pumps, fans and controls take their power from.' },
  // Hot water cylinder size and heat loss, as their "Size from" and "Heat loss from" methods name them.
  'tank_volume_category': { label: 'Volume category' },
  'external_diameter': { label: 'External diameter' },
  'external_height': { label: 'External height' },
  'energy_efficiency_class': { label: 'Energy label' },
  'installation_year': { label: 'Install year' },
  'dispatch_mode': { label: 'Dispatch mode' },
  'weather_compensation_curve_id': { label: 'Weather compensation curve ID' },
  'System:HotWaterSource:tank_volume_declared': {
    description: "Tank volume stored in the database (unit: litres)",
    type: 'number',
    units: 'litres',
  },
  'System:HotWaterSource:heat_exchanger_surface_area': { description: 'Surface area of the heat exchanger coil (unit: m²)', type: 'number', units: 'm²' },
  'System:SpaceHeatSystem:thermal_mass': {
    description: "Thermal mass of the circuit that is not in its radiators, for example a buffer tank (unit: kWh/K). HEM adds the thermal mass of each radiator to it.",
    type: 'number',
    units: 'kWh/K',
  },
  'System:HotWaterSource:daily_losses_declared': {
    description: "Standing heat loss (unit: kWh/day)",
    type: 'number',
    units: 'kWh/day',
  },
  'System:HotWaterSource:heat_exchanger_surface_area_declared': {
    description: "Surface area of heat exchanger stored in the database (unit: m2)",
    type: 'number',
    units: 'm2',
  },
  'System:HotWaterSource:energy_input_measured': {
    description: "Electrical input energy measured in EN 16147 test over 24 hrs (unit: kWh)",
    type: 'number',
    units: 'kWh',
  },
  'System:HotWaterSource:hw_tapping_prof_daily_total': {
    description: "Daily energy requirement for tapping profile used for test (unit: kWh/day)",
    type: 'number',
    units: 'kWh/day',
  },
  'System:HotWaterSource:hw_vessel_loss_daily': {
    description: "Daily hot water vessel heat loss for a 45 K temperature difference between vessel and surroundings, tested in accordance with BS 1566 or EN 12897 or any equivalent standard. Vessel must be same as that used during EN 16147 test (unit: kWh/day)",
    type: 'number',
    units: 'kWh/day',
  },
  'System:HotWaterSource:power_standby': {
    description: "Standby power measured in EN 16147 test (unit: kW)",
    type: 'number',
    units: 'kW',
  },
  'System:HeatSourceWet:air_flow_rate': {
    description: "Air flow rate through the heat pump for the test condition (unit: m³/h)",
    type: 'number',
    units: 'm³/h',
  },
  'System:HeatSourceWet:design_flow_temp': {
    description: "Design flow temperature for the heating system (unit: Celsius)",
    type: 'number',
    units: 'Celsius',
  },
  'System:HeatSourceWet:temp_outlet': {
    description: "Heat pump outlet temperature for the test condition (unit: Celsius)",
    type: 'number',
    units: 'Celsius',
  },
  'System:HeatSourceWet:temp_source': {
    description: "Heat pump source temperature for the test condition (unit: Celsius)",
    type: 'number',
    units: 'Celsius',
  },
  'System:HeatSourceWet:temp_test': {
    description: "Ambient air temperature for the test condition (unit: Celsius)",
    type: 'number',
    units: 'Celsius',
  },
  'System:HotWaterSource:cop_dhw': {
    description: 'Domestic-hot-water coefficient of performance measured during the test.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'System:HotWaterSource:tilt': {
    description: 'Solar thermal collector tilt from horizontal (unit: degrees).',
    type: 'number',
    units: 'degrees',
  },
  'System:HotWaterSource:rejected_factor_3': {
    description: 'The combi boiler\'s rejected energy factor F3, from its hot water test (EN 13203-2). Copy it from the product data.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'System:HotWaterSource:rejected_energy_1': {
    description: 'The combi boiler\'s rejected energy proportion r1, from its hot water test (EN 13203-2). Copy it from the product data.',
    type: 'number',
    unitSemantic: 'unitless',
    // The schema says kWh, but the engine multiplies r1 by the test energy in kWh: r1 has no unit.
    correctsSchema: true,
  },
  'System:HotWaterSource:storage_loss_factor_1': {
    description: 'The combi boiler\'s storage loss factor F1, from its hot water test (EN 13203-2). Copy it from the product data.',
    type: 'number',
    units: 'kWh/day',
  },
  'System:HotWaterSource:storage_loss_factor_2': {
    description: 'The combi boiler\'s storage loss factor F2, from its hot water test (EN 13203-2). Copy it from the product data.',
    type: 'number',
    units: 'kWh/day',
  },
  // R4.6b-3 (DECISION 2, as CORRECTED by measurement): these two rows used to show a
  // tooltip belonging to a DIFFERENT parameter — `Distribution` showed
  // HeatSourceWetHeatPump.temp_distribution_heat_network's heat-network temperature
  // text, `Bath` showed NumberOfBathrooms' description down to its "Type: integer" line.
  // R4.6b-1's informed lookup removed both, correctly. These are NEW descriptions
  // written for the parameters that actually exist, from their own schema shapes; no
  // sentence of the old text survives, deliberately. Neither is mode-scoped, for two
  // different reasons: `Distribution` is a CORE-ONLY key (FHS's HotWaterDemand declares
  // Shower/Bath/Other and nothing else), so there is no second profile to disagree with;
  // `Bath` exists on both and means the same thing, so the copy is written to be true of
  // both — Core's `$defs/Bath` requires `flowrate` alongside `size` and `ColdWaterSource`
  // where FHS requires only the latter two, and the sentence covers that superset even
  // though Core reads its own schema description today and never shows this one.
  'System:HotWaterDemand:Distribution': {
    description: 'Hot-water distribution pipework carrying water from the hot water source to the outlets. Each pipe run is described by its internal diameter, length and location, either as one list for the dwelling or as a list per hot water source.',
    type: 'object',
  },
  'System:HotWaterDemand:Shower': {
    description: 'The showers in the dwelling, keyed by name. Each entry gives the shower type, its flow rate or rated power, and the cold water source that feeds it.',
    type: 'object',
  },
  'System:HotWaterDemand:Other': {
    description: 'The other hot water outlets in the dwelling, such as taps, keyed by name. Each entry gives its flow rate and the cold water source that feeds it.',
    type: 'object',
  },
  'System:HotWaterDemand:Bath': {
    description: 'The baths in the dwelling, keyed by name. Each entry gives the volume the bath holds, its flow rate, and the cold water source that fills it.',
    type: 'object',
  },
  'System:HeatSourceWet:A': {
    description: 'Dimensionless heat-battery characteristic parameter A.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'System:HeatSourceWet:B': {
    description: 'Dimensionless heat-battery characteristic parameter B.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'System:HeatSourceWet:repeat': {
    description: 'Number of times a schedule entry repeats.',
    type: 'integer',
    unitSemantic: 'unitless',
  },
  'System:HeatSourceWet:cost_schedule_start_day': {
    description: 'Day index on which the hybrid cost series begins.',
    type: 'integer',
    units: 'day',
  },
  'System:HeatSourceWet:cost_schedule_time_series_step': {
    description: 'Time interval between hybrid cost-series values (unit: h).',
    type: 'number',
    units: 'h',
  },
  'System:HeatSourceWet:efficiency_full_load': {
    description: 'Boiler net efficiency at full load.',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:HeatSourceWet:efficiency_part_load': {
    description: 'Boiler net efficiency at part load; test values may exceed one.',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:HeatSourceWet:modulation_load': {
    description: 'Boiler modulation load ratio (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:HeatSourceWet:min_modulation_rate_20': {
    description: 'The lowest output that the heat pump turns down to, as a share of its full output (0–1), with the water at 20 °C.',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:HeatSourceWet:min_modulation_rate_35': {
    description: 'The lowest output that the heat pump turns down to, as a share of its full output (0–1), with the water at 35 °C.',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:HeatSourceWet:min_modulation_rate_55': {
    description: 'The lowest output that the heat pump turns down to, as a share of its full output (0–1), with the water at 55 °C.',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:HeatSourceWet:pwr_in': {
    description: 'Heat-battery charging power (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  'System:HeatSourceWet:rated_power': {
    description: 'The rated power output of the boiler (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  'System:HeatSourceWet:rated_power_instant': {
    description: 'Rated instantaneous heat output (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  'System:HeatSourceWet:heat_storage_capacity': {
    description: 'The heat that the battery holds when it is fully charged (unit: kWh).',
    type: 'number',
    units: 'kWh',
  },
  'System:HeatSourceWet:fan_pwr': {
    description: 'Fan electrical power (unit: W).',
    type: 'number',
    units: 'W',
  },
  'System:HeatSourceWet:number_of_units': {
    description: 'Number of heat-battery units represented by this entry.',
    type: 'integer',
    unitSemantic: 'unitless',
  },
  'System:HeatSourceWet:state_of_charge_init': {
    description: 'Initial heat-battery state of charge (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:HeatSourceWet:capacity': {
    description: 'Heat-pump output capacity at the test condition (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  'System:HeatSourceWet:cop': {
    description: 'Coefficient of performance at the heat-pump test condition.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'System:HeatSourceWet:eahp_mixed_ext_air_ratio': {
    description: 'External-air portion of mixed air for an exhaust-air heat pump (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  // Fields whose schema text names code fields, in the words of the form. `helpText.test.ts` holds that none shows one.
  'Control_open': {
    kinds: ['BuildingElementTransparent'],
    description: 'The time control that sets when the blinds or curtains are open.',
  },
  'Control_closing_irrad': {
    kinds: ['BuildingElementTransparent'],
    description: 'The control that gives the sunlight above which the blinds or curtains close (unit: W/m²).',
  },
  'Control_opening_irrad': {
    kinds: ['BuildingElementTransparent'],
    description: 'The control that gives the sunlight below which the blinds or curtains open (unit: W/m²).',
  },
  'System:HeatSourceWet:MechanicalVentilation': {
    description: 'The ventilation unit that an exhaust air heat pump takes its air from.',
  },
  'System:HotWaterSource:Controlmin': {
    description: 'The control that sets the lowest temperature of the stored water. The heater starts when the water is colder.',
  },
  'System:HotWaterSource:Controlmax': {
    description: 'The control that sets the highest temperature of the stored water. The heater stops when the water reaches it.',
  },
  'System:HeatSourceWet:flue_type': {
    description: 'How the boiler takes its air and lets out its gases. Room sealed: the air comes from outside. Open flue or chimney: the air comes from the room, so choose the passive duct that is the flue and enter the fuel flow factor. HEM takes no flueless boiler.',
  },
  'core:System:HeatSourceWet:PassiveDuct': {
    description: 'The passive or hybrid duct that is the flue of this appliance. An open-flue appliance needs one. Leave it blank for a room-sealed appliance.',
  },
  'System:HeatSourceWet:ColdWaterSource': {
    description: 'The cold water supply that feeds the hot water part of this unit.',
  },
  'System:HeatSourceWet:schedule_unit': {
    description: 'The unit of the two charging limits: a share of the full charge (0–1) or a temperature (°C).',
  },
  'System:HeatSourceWet:control_lower': {
    description: 'The control that sets when charging starts: the lowest charge or temperature, in the unit you choose for the limits.',
  },
  'System:HeatSourceWet:control_upper': {
    description: 'The control that sets when charging stops: the highest charge or temperature, in the unit you choose for the limits.',
  },
  'System:SpaceHeatSystem:SpaceHeatSystem': {
    description: 'One of the heating systems that this group holds.',
  },
  'System:SpaceCoolSystem:SpaceCoolSystem': {
    description: 'One of the cooling systems that this group holds.',
  },
  'core:System:SpaceHeatSystem:length': {
    description: 'The measured length of the duct (unit: m). Leave it blank: HEM works it out from the number of supply grilles.',
  },
  'core:System:SpaceHeatSystem:product_id': {
    description: 'The controller in the HEM Database. Leave it blank to choose the class of the control yourself.',
  },
  'core:System:SpaceHeatSystem:weather_compensation_curve_id': {
    description: 'The weather compensation curve in the HEM Database. Leave it blank to enter the curve yourself.',
  },
  'System:SpaceCoolSystem:fancoil_test_data': {
    description: 'The fan coil test results from the manufacturer: the cooling output for each fan speed and each difference between the room air and the chilled water.',
  },
  // On HEM:EPC only: HEM:FHS needs an air test and a shelter, and its form has no blank for them.
  'core:System:InfiltrationVentilation:shield_class': {
    description: 'How sheltered the home is from the wind. A new build needs it. An existing building can leave it blank to take it from the terrain: Open in open field or by open water, Normal in a suburb and Shielded in a town.',
  },
  'core:System:InfiltrationVentilation:base_storey_of_dwelling': {
    description: 'The number of storeys above ground that are below the home: 0 for a house or a ground floor flat, 2 for a flat on the second floor and -1 for a basement flat. Leave it blank when you enter the height of the lowest floor.',
  },
  'core:System:InfiltrationVentilation:ventilation_zone_base_height': {
    description: 'The height of the lowest finished floor above the ground (unit: m). Enter it for a new-build flat above the ground floor.',
  },
  'core:System:InfiltrationVentilation:test_pressure': {
    description: 'The pressure of the air test. An existing building with no air test leaves it blank.',
  },
  'core:System:InfiltrationVentilation:test_result': {
    description: 'The air leakage that the air test measured (unit: m³/h.m²). An existing building with no air test leaves it blank.',
  },
  'core:System:InfiltrationVentilation:infiltration_properties': {
    description: 'The facts that HEM estimates the air leakage from, when the home has no air test.',
  },
  'core:System:InfiltrationVentilation:double_glazing_installation_period': {
    description: 'When the double glazing was installed. A home with double glazing needs it.',
  },
  'core:System:InfiltrationVentilation:flat_floor_level': {
    description: 'Where the flat is in its building. Leave it blank for a house.',
  },
  'core:System:InfiltrationVentilation:heat_loss_corridor': {
    description: 'The corridor beside the flat, if there is one, and whether it is heated. Leave it blank for a house.',
  },
  'core:System:InfiltrationVentilation:infiltration_build_type': {
    description: 'The kind of home. A semi-detached house and an end-terrace house are one kind.',
  },
  'core:System:InfiltrationVentilation:lowest_floor_adjacent_space': {
    description: 'What is under the lowest floor of the home: the ground, another home or another space.',
  },
  'core:System:InfiltrationVentilation:main_roof_type': {
    description: 'The roof type that covers the largest area.',
  },
  'core:System:InfiltrationVentilation:roof_insulation': {
    description: 'How much of the roof is insulated. Choose Not applicable when another home is directly above.',
  },
  'core:System:InfiltrationVentilation:area_cross_section': {
    description: 'The area of the opening through the duct (unit: m²). Leave it blank when you choose a type of duct: HEM takes the area from it.',
  },
  'core:System:InfiltrationVentilation:passive_duct_type': {
    description: 'The type of duct. HEM takes the area of the duct from it. Leave it blank when you enter the area.',
  },
  'core:System:InfiltrationVentilation:length': {
    description: 'The length of the duct (unit: m). Leave it blank to take it from the number of storeys that the duct goes through.',
  },
  'core:System:InfiltrationVentilation:duct_speed_ref': {
    description: 'The air speed in the duct when its pressure drop was measured (unit: m/s).',
  },
  'core:System:InfiltrationVentilation:cowl_height': {
    description: 'How high the cowl is above the roof. Choose it when you do not know the measured height.',
  },
  'core:System:InfiltrationVentilation:height_above_roof': {
    description: 'The height of the cowl above the top of the roof (unit: m). Leave it blank when you choose a cowl height.',
  },
  'core:System:InfiltrationVentilation:pressure_factor_table_values': {
    description: 'The pressure factors of the cowl from its test (BS EN 13141-5), for each fan ratio, wind speed and duct speed.',
  },
  'HotWaterDemand:ColdWaterSource': {
    description: 'The cold water supply that this bath, shower or tap uses.',
  },
  'core:HotWaterDemand:HotWaterSource': {
    description: 'The hot water system that feeds this outlet. Leave it blank when the home has only one.',
  },
  'System:PreHeatedWaterSource:ColdWaterSource': {
    description: 'The cold water supply that feeds this tank.',
  },
  'System:PreHeatedWaterSource:Controlmin': {
    description: 'The control that sets the lowest temperature of the stored water. The heater starts when the water is colder.',
  },
  'System:PreHeatedWaterSource:Controlmax': {
    description: 'The control that sets the highest temperature of the stored water. The heater stops when the water reaches it.',
  },
  'System:PreHeatedWaterSource:thermostat_position': {
    description: 'The height of the thermostat in the tank, as a share of the tank height: 0 is the bottom. Enter less than 1.',
  },
  'System:SpaceHeatSystem:Zone': {
    description: 'The zone that this system heats.',
  },
  'System:HeatSourceWet:is_heat_network': {
    description: 'Choose Yes if this unit takes its heat from a heat network. Choose No if it takes its energy from another supply.',
  },
  'fhs:System:HeatSourceWet:is_heat_network': {
    description: 'Choose Yes if this heat source is a heat network. Choose No for a heat pump that takes its heat from a heat network.',
  },
  'System:HeatSourceWet:EnergySupply_heat_network': {
    description: 'The heat network that this heat pump takes its heat from.',
  },
  'System:HeatSourceWet:ControlCharge': {
    description: 'The control that sets when the heat battery charges.',
  },
  'System:HeatSourceWet:building_level_distribution_losses': {
    description: 'The heat that the shared pipes of an apartment block lose before they reach the home. It is for a flat or a maisonette only.',
    type: 'number',
    units: 'W',
  },
  'System:HotWaterSource:HeatSourceWet': {
    description: 'The heat source that heats this hot water.',
  },
  'System:HotWaterSource:EnergySupply_pump': {
    description: 'The electricity supply that the pump of the tank takes its power from.',
  },
  'System:SpaceHeatSystem:HeatSourceWarmAir': {
    description: 'The warm air heat source that feeds this system.',
  },
  'System:SpaceHeatSystem:PassiveDuct': {
    description: 'The passive or hybrid duct that is the flue of this heater. An open-flue heater needs one. Leave it blank for a room-sealed heater.',
  },
  'System:SpaceHeatSystem:Control': {
    description: 'The control that sets the times and the temperatures of this heating.',
  },
  'System:SpaceHeatSystem:ControlCharger': {
    description: 'The control that sets when the storage heater charges.',
  },
  'System:SpaceCoolSystem:Control': {
    description: 'The control that sets the times and the temperatures of this cooling.',
  },
  'System:SpaceCoolSystem:specific_fan_power': {
    description: 'The power that the fan in the ducts uses to move the cooled air. Do not include the fan in the indoor unit. Enter it together with the air flow rate.',
  },
  'System:SpaceCoolSystem:volumetric_air_flow_rate': {
    description: 'The cooled air that the fan in the ducts moves. Enter it together with the specific fan power.',
  },
  'System:SpaceCoolSystem:cooling_capacity_category': {
    description: 'The size of the cooling system. HEM takes the cooling capacity from it when you enter no capacity.',
  },
  'System:WWHRS:ColdWaterSource': {
    description: 'The cold water supply that the unit warms.',
  },
  'BuildingElementGround:vents_open_during_airtightness_test': {
    description: 'Choose Yes if the air vents under the floor were open during the airtightness test.',
  },
  'System:WWHRS:system_b_efficiencies': {
    description: 'The measured efficiencies of the unit in System B. Leave them blank to take them from the System A efficiencies and the efficiency factor of System B.',
  },
  'System:WWHRS:system_b_efficiency_factor': {
    description: 'The number that turns the System A efficiencies into those of System B. The default is 0.81. HEM uses it when System B has no efficiencies of its own.',
  },
  'System:WWHRS:system_b_utilisation_factor': {
    description: 'The utilisation factor of the unit in System B. Enter it when a shower uses the unit in System B.',
  },
  'System:WWHRS:system_c_efficiencies': {
    description: 'The measured efficiencies of the unit in System C. Leave them blank to take them from the System A efficiencies and the efficiency factor of System C.',
  },
  'System:WWHRS:system_c_efficiency_factor': {
    description: 'The number that turns the System A efficiencies into those of System C. The default is 0.88. HEM uses it when System C has no efficiencies of its own.',
    // The HEM:FHS schema text says 0.87: the engine uses 0.88 (input.rs `default_system_c_efficiency_factor`; DESNZ question E139).
    correctsSchema: true,
  },
  'System:WWHRS:system_c_utilisation_factor': {
    description: 'The utilisation factor of the unit in System C. Enter it when a shower uses the unit in System C.',
  },
  'System:SpaceCoolSystem:cooling_capacity': {
    description: 'The most cooling that the system gives (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  'System:SpaceCoolSystem:efficiency': {
    description: 'Seasonal energy-efficiency ratio for the cooling system.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'System:SpaceCoolSystem:frac_convective': {
    description: 'Fraction of cooling delivered convectively (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'System:SpaceCoolSystem:advanced_start': {
    description: 'How long before the cooling period the system may start (unit: h).',
    type: 'number',
    units: 'h',
  },
  'System:SpaceCoolSystem:temp_setback': {
    description: 'Cooling setback temperature (unit: °C).',
    type: 'number',
    units: '°C',
  },
  'BuildingElementAdjacentUnconditionedSpace_Simple:thermal_resistance_unconditioned_space': {
    description: 'Effective thermal resistance of the adjacent unconditioned space (unit: m²·K/W).',
    type: 'number',
    units: 'm²·K/W',
  },
  'BuildingElementGround:Slab_edge_insulation:width': {
    description: 'How far the edge insulation reaches in from the edge of the slab (unit: m).',
    type: 'number',
    units: 'm',
  },
  'BuildingElementGround:Slab_edge_insulation:depth': {
    description: 'How far the edge insulation goes down from the top of the slab (unit: m).',
    type: 'number',
    units: 'm',
  },
  'BuildingElementGround:Slab_edge_insulation:edge_thermal_resistance': {
    description: 'Thermal resistance of the floor-edge insulation (unit: m²·K/W).',
    type: 'number',
    units: 'm²·K/W',
  },
  // An existing building's PV form. The HEM:EPC schema's own words name `panel_count`, so these replace them.
  'OnSiteGeneration:mounting_type': {
    description: 'How the panels are fixed: on rails above the roof, built into the roof, or on the ground. HEM:EPC uses it to find how well air moves behind the panels.',
    type: 'string',
    choice: true,
    correctsSchema: true,
  },
  // `hemie_systems.rs`: a panel count replaces the drawn height and width.
  'OnSiteGeneration:panel_count': {
    description: 'The number of panels in the array. Leave it blank to size the array from its drawn area. A number replaces the drawn width and height.',
    type: 'number',
    correctsSchema: true,
  },
  'OnSiteGeneration:area': {
    description: 'Surface area of the photovoltaic (PV) array (unit: m²).',
    type: 'number',
    units: 'm²',
  },
  'unit_number': {
    kinds: ['WetEmitter'],
    description: 'Number of radiators or fan coils of this size.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'wet_emitter_subcategory': {
    kinds: ['WetEmitter'],
    description:
      'Wet heat emitter category: radiator, underfloor heating, or fan coil.',
    type: 'string',
  },
  'wet_emitter_area': {
    kinds: ['WetEmitter'],
    description:
      'UFH gross heated floor area (m²) for this entry (UFH uses total area; radiator/fancoil use element counts).',
    type: 'number',
    units: 'm²',
  },
  'wet_emitter_unit_number': {
    kinds: ['WetEmitter'],
    description:
      'Radiator/fancoil count for this specification. Distinct from radiator catalogue exponent n.',
    type: 'number',
  },
  // MechanicalVentilationDuctwork - CSV reference field
  'parent_mechanical_ventilation_system': {
    kinds: ['MechanicalVentilationDuctwork'],
    description: 'The name of the mechanical ventilation system this ductwork belongs to.',
    type: 'string',
  },
  // HotWaterDemand
  'size': {
    kinds: ['HotWaterDemand'],
    description: 'The volume of water that the bath holds (unit: litre).',
    type: 'number',
    units: 'L',
  },
  'flowrate': {
    kinds: ['HotWaterDemand'],
    description: 'The flow rate of the tap or shower (unit: litre/minute).',
    type: 'number',
    units: 'L/min',
  },
  'rated_power': {
    kinds: ['HotWaterDemand'],
    description: 'The rated electrical power of the shower (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  // Element-specific variants for clarity
  'hot_water_demand_subcategory': {
    kinds: ['HotWaterDemand'],
    description: 'The kind of outlet. A mixer shower takes hot water from the hot water system. An instant electric shower heats its own cold water.',
    type: 'string',
  },
  'hot_water_demand_size': {
    kinds: ['HotWaterDemand'],
    description: 'Volume held by bath (unit: litre). Required when the type is Bath.',
    type: 'number',
    units: 'L',
  },
  'hot_water_demand_flowrate': {
    kinds: ['HotWaterDemand'],
    description: 'The flow rate of the tap or shower (unit: litre/minute).',
    type: 'number',
    units: 'L/min',
  },
  'hot_water_demand_rated_power': {
    kinds: ['HotWaterDemand'],
    description: 'Shower\'s rated electrical power (unit: kW). Required when the type is Instant electric shower.',
    type: 'number',
    units: 'kW',
  },
  // ContextShading
  'shading_type': {
    kinds: ['WindowShading'],
    description: 'What shades the window. An overhang projects above it. A side fin stands at its right or left, looking out from inside. A reveal is the depth the window is set back in the wall. An obstacle stands in front of it.',
    type: 'string',
  },
  'WindowShading:shading_type': {
    description: 'Left and right are as you look out of the window from inside. For a Reveal, give one Depth and one Distance: HEM makes an overhang and two side fins from them.',
    type: 'string',
  },
  'ContextShading:shading_type': {
    description: 'Type of external shading object: "obstacle" (nearby building or structure) or "overhang" (horizontal projection).',
    type: 'string',
  },
  'start_angle': {
    kinds: ['ContextShading'],
    description: 'The direction of one end of a face of the object, seen from the shading centre, clockwise from north (unit: degrees). Vulcan works it out from the drawing, with one row for each face or part of a face.',
    type: 'number',
    units: 'degrees',
  },
  'end_angle': {
    kinds: ['ContextShading'],
    description: 'The direction of the other end of a face of the object, seen from the shading centre, clockwise from north (unit: degrees). Vulcan works it out from the drawing, with one row for each face or part of a face.',
    type: 'number',
    units: 'degrees',
  },
  'distance': {
    kinds: ['ContextShading'],
    description: 'Distance measurement. For a shading object: the distance at right angles from the dwelling\'s nearest wall to the middle of the object\'s nearest face (unit: m). Vulcan derives it from the drawing.',
    type: 'number',
    units: 'm',
  },
  // A window's own shading: HEM takes the gap from the glass's edge (an overhang's from its top, a fin's from its side).
  // A window's own list of shading objects.
  'BuildingElementTransparent:distance': {
    description: WINDOW_SHADING_DISTANCE,
    type: 'number',
    units: 'm',
  },
  // A PV array's list of shading objects: HEM reads them as it reads a window's (pv.rs, `WindowShadingObject`).
  'OnSiteGeneration:depth': {
    description: 'How far the shading sticks out from the face of the PV panels (unit: m). Measure it at right angles to the panels, for an overhang or a side fin.',
    type: 'number',
    units: 'm',
  },
  'OnSiteGeneration:distance': {
    description: 'Distance from the edge of the PV array to the near edge of the shading (unit: m).',
    type: 'number',
    units: 'm',
  },
  'WindowShading:distance': {
    description: WINDOW_SHADING_DISTANCE,
    type: 'number',
    units: 'm',
  },
  'WindowShading:height': {
    description: 'Height of the top of the obstacle above the ground, not above a balcony floor (unit: m).',
    type: 'number',
    units: 'm',
  },
  'parts': {
    kinds: ['ContextShading'],
    description: 'One direction range and distance for each face of the object seen from the dwelling\'s centre, clockwise. Vulcan derives them from the drawing; each face is its own shading object in HEM. Start Angle, End Angle and Distance hold the whole object: its first start, its last end and its nearest distance.',
    type: 'string',
  },
  'height': {
    kinds: [...WALL_KINDS],
    description: 'The size of the element from its base to its top (unit: m).',
    type: 'number',
    units: 'm',
  },
  'BuildingElementTransparent:height': {
    description: 'The full height of the hole in the wall or roof that the window fills, frame included (unit: m).',
    type: 'number',
    units: 'm',
  },
  'BuildingElementOpaque:height': {
    description: 'Height of the opaque building element (unit: m).',
    type: 'number',
    units: 'm',
  },
  'ContextShading:height': {
    description: 'Height above the ground of the top of an obstacle, or of the underside of an overhang (unit: m). Measure from the lowest point where the ground meets the dwelling.',
    type: 'number',
    units: 'm',
  },
  'context_shading_type': {
    kinds: ['ContextShading'],
    description: 'Type of external shading object: "obstacle" (nearby building or structure) or "overhang" (horizontal projection).',
    type: 'string',
  },
  'context_shading_distance': {
    kinds: ['ContextShading'],
    description: 'Distance at right angles from the dwelling\'s nearest wall to the middle of the object\'s nearest face (unit: m). Vulcan derives it from the drawing.',
    type: 'number',
    units: 'm',
  },
  'context_shading_height': {
    kinds: ['ContextShading'],
    description: 'Height above the ground of the top of an obstacle, or of the underside of an overhang (unit: m).',
    type: 'number',
    units: 'm',
  },
  // Vents
  'mid_height_air_flow_path': {
    kinds: ['Vents', 'System'],
    description: 'Mid-height of air flow path relative to the ventilation zone (unit: m, range: 1-60).',
    type: 'number',
    units: 'm',
  },
  'Vents:mid_height_air_flow_path': {
    description: 'Mid-height of the air vent\'s air flow path above ground (unit: m), as for the window it sits in. Vulcan gives HEM this height less the ventilation zone base height; HEM takes 1-60 m.',
    type: 'number',
    units: 'm',
  },
  'MechanicalVentilation:mid_height_air_flow_path': {
    description: 'The height of the middle of the air terminal, measured up from the ventilation zone base (unit: m).',
    type: 'number',
    units: 'm',
  },
  'BuildingElementTransparent:mid_height_air_flow_path': {
    description: 'The height of the middle of this part of the window above the bottom of the window (unit: m).',
    type: 'number',
    units: 'm',
    correctsSchema: true,
  },
  'MechanicalVentilationDuctwork:parent_element': {
    description: 'The MVHR unit that this duct connects to.',
    type: 'string',
  },
  // E040 (vulcan-model-transform builder.rs): an MVHR unit takes one intake and one exhaust terminal.
  'MechanicalVentilationTerminal:terminal_type': {
    description: 'Intake if outside air comes in here, or Exhaust if stale air goes out here. Each MVHR unit takes one of each.',
    type: 'string',
    choice: true,
  },
  'MechanicalVentilationTerminal:parent_element': {
    description: 'The MVHR unit that this terminal connects to.',
    type: 'string',
  },
  'MechanicalVentilationTerminal:mid_height_air_flow_path': {
    description: 'Mid-height of the MVHR terminal air flow path above ground: the terminal point’s 3D z height (unit: m). Vulcan gives HEM this height less the ventilation zone base height; HEM takes 1-60 m.',
    type: 'number',
    units: 'm',
  },
  'area_cm2': {
    kinds: ['Vents', 'System'],
    description: 'Equivalent free area of the air vent opening (unit: cm², range: 1-999999). Based on BS EN 16798-7, section 6.4.3.6.',
    type: 'number',
    units: 'cm²',
  },
  'Vents:area_cm2': {
    description: 'Equivalent free area of the air vent opening (unit: cm², range: 1-999999).',
    type: 'number',
    units: 'cm²',
  },
  'orientation360': {
    kinds: [...FABRIC_KINDS, 'Vents', 'MechanicalVentilation', 'MechanicalVentilationTerminal', 'System'],
    label: 'Orientation',
    description: 'Orientation angle of the inclined surface, expressed as the geographical azimuth angle of the horizontal projection of the inclined surface normal (unit: degrees, range: 0-360, where 0°=North, 90°=East, 180°=South, 270°=West).',
    type: 'number',
    units: 'degrees',
  },
  'pitch': {
    kinds: [...FABRIC_KINDS, 'Vents', 'MechanicalVentilation', 'MechanicalVentilationTerminal', 'System'],
    description: 'Tilt angle of the surface from horizontal (unit: degrees, range: 0-180, where 0°=external surface facing up, 90°=vertical, 180°=external surface facing down).',
    type: 'number',
    units: 'degrees',
  },
  'Vents:orientation360': {
    description: 'Orientation of the air vent (unit: degrees, range: 0-360, where 0°=North, 90°=East, 180°=South, 270°=West).',
    type: 'number',
    units: 'degrees',
  },
  'OnSiteGeneration:orientation360': {
    description: 'Orientation of the photovoltaic (PV) array surface relative to north (unit: degrees, range: 0-360, where 0°=North, 90°=East, 180°=South, 270°=West).',
    type: 'number',
    units: 'degrees',
  },
  'Vents:pitch': {
    description: 'Pitch (tilt angle) of the air vent surface (unit: degrees, range: 0-180, where 0°=horizontal, 90°=vertical, 180°=horizontal inverted).',
    type: 'number',
    units: 'degrees',
  },
  'OnSiteGeneration:pitch': {
    description: 'Tilt angle of the PV panel from horizontal, measured upwards facing (unit: degrees, range: 0-90, where 0°=horizontal, 90°=vertical).',
    type: 'number',
    units: 'degrees',
  },
  'base_height': {
    kinds: [...WALL_KINDS],
    description: 'Base height of the building element above ground level (unit: m). This is the distance from the ground to the lowest edge of the element.',
    type: 'number',
    units: 'm',
  },
  '*:_base_height': {
    kinds: 'any',
    description: 'The height of the base of this element above the model ground (unit: m). Vulcan uses it to place the element in the drawing.',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'BuildingElementOpaque:unheated_pitched_roof_ceiling_elevation': {
    description: 'Ceiling or heat-loss-boundary elevation for an unheated pitched roof (unit: m).',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'ThermalBridgeLinear:tb_z0': {
    description: 'The height of the start of the thermal bridge above the model ground (unit: m).',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'ThermalBridgeLinear:tb_z1': {
    description: 'The height of the end of the thermal bridge above the model ground (unit: m).',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'MechanicalVentilationDuctwork:service_line_z0': {
    description: 'The height of the start of the duct above the model ground (unit: m).',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'MechanicalVentilationDuctwork:service_line_z1': {
    description: 'The height of the end of the duct above the model ground (unit: m).',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'WaterPipework:service_line_z0': {
    description: 'The height of the start of the pipe above the model ground (unit: m).',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'WaterPipework:service_line_z1': {
    description: 'The height of the end of the pipe above the model ground (unit: m).',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'OnSiteGeneration:base_height': {
    description: 'Base height of the photovoltaic (PV) array above ground level (unit: m). This is the height of the bottom edge of the PV panel array.',
    type: 'number',
    units: 'm',
  },
  'width': {
    kinds: [...WALL_KINDS],
    description: 'The size of the element along its base (unit: m).',
    type: 'number',
    units: 'm',
  },
  'OnSiteGeneration:height': {
    description: 'Height of the photovoltaic (PV) array (unit: m). This is the dimension of the PV panel array up its slope.',
    type: 'number',
    units: 'm',
  },
  'OnSiteGeneration:width': {
    description: 'Width of the photovoltaic (PV) array (unit: m).',
    type: 'number',
    units: 'm',
  },
  'BuildingElementOpaque:width': {
    description: 'Width of the opaque building element (unit: m).',
    type: 'number',
    units: 'm',
  },
  'BuildingElementTransparent:width': {
    description: 'The width of the hole in the wall or roof that the window fills, frame included (unit: m).',
    type: 'number',
    units: 'm',
  },
  'BuildingElementAdjacentConditionedSpace:width': {
    description: 'Width of the building element adjacent to a conditioned space (unit: m).',
    type: 'number',
    units: 'm',
  },
  'BuildingElementAdjacentUnconditionedSpace_Simple:width': {
    description: 'Width of the building element adjacent to an unconditioned space (unit: m).',
    type: 'number',
    units: 'm',
  },
  'BuildingElementPartyWall:width': {
    description: 'Width of the party wall element (unit: m).',
    type: 'number',
    units: 'm',
  },
  'vents_orientation360': {
    kinds: ['Vents'],
    description: 'The orientation of the air vent (unit: degrees, range: 0-360, where 0°=North, 90°=East, 180°=South, 270°=West).',
    type: 'number',
    units: 'degrees',
  },
  'vents_pitch': {
    kinds: ['Vents'],
    description: 'The pitch (tilt angle) of the air vent surface (unit: degrees, range: 0-180, where 0°=horizontal, 90°=vertical, 180°=horizontal inverted).',
    type: 'number',
    units: 'degrees',
  },
  // MechanicalVentilation
  'ventilation_type': {
    kinds: ['MechanicalVentilation', 'System'],
    description: 'Ventilation system type: "Intermittent MEV", "Centralised continuous MEV", "Decentralised continuous MEV", or "MVHR" (balanced with heat recovery).',
    type: 'string',
  },
  'vent_type': {
    kinds: ['MechanicalVentilation', 'System'],
    description: 'Ventilation system type: "Intermittent MEV", "Centralised continuous MEV", "Decentralised continuous MEV", or "MVHR" (balanced with heat recovery).',
    type: 'string',
  },
  'MechanicalVentilation:Control': {
    description: "The timer that sets when an intermittent extract fan runs. HEM uses it for that type of ventilation only.",
    type: 'string',
  },
  'MechanicalVentilation:EnergySupply': {
    description: 'The energy supply that the fans take their electricity from. It sets the emissions and the price.',
    type: 'string',
  },
  'SFP': {
    kinds: ['MechanicalVentilation', 'System'],
    description: 'Specific fan power (unit: W/l/s). Power consumption of the fan per unit of airflow. Assumed to include in-use factors unless the SFP in-use factor is also given.',
    type: 'number',
    units: 'W/l/s',
  },
  'SFP_in_use_factor': {
    kinds: ['MechanicalVentilation', 'System'],
    label: 'SFP In-Use Factor',
    description: 'Adjustment applied to the entered SFP to account for in-use effects such as ducting. Typical values are 1–2.5. Leave at 1 when the SFP value already includes the in-use factor.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'design_outdoor_air_flow_rate': {
    kinds: ['MechanicalVentilation', 'System'],
    description: 'Design outdoor air flow rate (unit: m³/hour). Required airflow rate for the mechanical ventilation system to meet ventilation requirements.',
    type: 'number',
    units: 'm³/hour',
  },
  'design_zone_cooling_covered_by_mech_vent': {
    kinds: ['MechanicalVentilation', 'System'],
    description: 'Design cooling load covered by the mechanical ventilation system for the served zone. Use 0 if the ventilation system does not provide space cooling.',
    type: 'number',
    units: 'kW',
  },
  'design_zone_heating_covered_by_mech_vent': {
    kinds: ['MechanicalVentilation', 'System'],
    description: 'Design heating load covered by the mechanical ventilation system for the served zone. Use 0 if the ventilation system does not provide space heating.',
    type: 'number',
    units: 'kW',
  },
  'ductwork': {
    kinds: ['MechanicalVentilation', 'System'],
    description: 'List of ductwork elements installed in this mechanical ventilation system. Each ductwork element defines the physical characteristics (length, diameter, insulation) of supply or extract ducts, used to calculate heat losses and pressure drops.',
    type: 'array',
  },
  'mvhr_eff': {
    kinds: ['MechanicalVentilation', 'System'],
    description: 'MVHR (Mechanical Ventilation with Heat Recovery) efficiency (unit: dimensionless, range: 0-1). The fraction of heat recovered from exhaust air and transferred to supply air. Only applicable for MVHR systems.',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'mvhr_location': {
    kinds: ['MechanicalVentilation', 'System'],
    label: 'MVHR Location',
    description: 'Where the MVHR unit is. A unit in an unheated loft or garage is outside the thermal envelope, so its supply and extract ducts lose heat.',
    type: 'string',
  },
  // R4.6b-3: both keys abbreviate words that are not in the key at all, so neither the
  // schema title (the pydantic class names `SupplyAirFlowRateControlType` /
  // `SupplyAirTemperatureControlType`) nor start-casing ("Sup Air Flw Ctrl") can produce
  // a readable label. The expansion is taken from each field's own description below.
  'sup_air_flw_ctrl': {
    kinds: ['MechanicalVentilation', 'System'],
    label: 'Supply Air Flow Rate Control',
    description: 'Supply air flow rate control type: "ODA" (Outdoor Air - flow rate based on outdoor air requirements).',
    type: 'string',
  },
  'sup_air_temp_ctrl': {
    kinds: ['MechanicalVentilation', 'System'],
    label: 'Supply Air Temperature Control',
    description: 'How the supply air temperature is controlled: constant temperature, no temperature control, or load compensation (the temperature follows the heating or cooling demand).',
    type: 'string',
  },
  // R4.6b-3, the standard-number class: start-casing splits the digits off the standard
  // it belongs to ("Test Data EN 14825"), and the schema title ("Test Data En14825") has
  // lost the acronym. Any future key embedding a standard number needs the same entry.
  'test_data_EN14825': {
    label: 'Test Data EN14825',
  },
  'measured_air_flow_rate': {
    kinds: ['MechanicalVentilation', 'System'],
    description: 'Measured air flow rate (unit: litres per second, optional). Actual measured airflow used with measured fan power to derive SFP.',
    type: 'number',
    units: 'l/s',
  },
  'measured_fan_power': {
    kinds: ['MechanicalVentilation', 'System'],
    description: 'Measured fan power (unit: W, optional). Actual measured fan power consumption for validation or calibration instead of calculated fan power based on SFP.',
    type: 'number',
    units: 'W',
  },
  // OnSiteGeneration
  'peak_power': {
    kinds: ['OnSiteGeneration'],
    description: 'Peak power of the photovoltaic system (unit: kWp). Electrical power output at 1 kW/m² solar irradiance and 25°C.',
    type: 'number',
    units: 'kWp',
  },
  'onsite_generation_peak_power': {
    kinds: ['OnSiteGeneration'],
    description: 'Peak power of the photovoltaic system (unit: kWp). Electrical power output at 1 kW/m² solar irradiance and 25°C.',
    type: 'number',
    units: 'kWp',
  },
  // ElectricBattery
  'charge_discharge_efficiency_round_trip': {
    kinds: ['ElectricBattery', 'System'],
    description: 'Round trip efficiency of the battery system (range: 0-1). Fraction of energy recovered after a full charge-discharge cycle. Example: 0.9 means 90% of stored energy can be retrieved.',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'label:charge/discharge_efficiency': {
    kinds: ['ElectricBattery', 'System'],
    description: 'Round trip efficiency of the battery system (range: 0-1). Fraction of energy recovered after a full charge-discharge cycle. Example: 0.9 means 90% of stored energy can be retrieved.',
    type: 'number',
  },
  // BuildingElementOpaque
  'is_unheated_pitched_roof': {
    kinds: ['BuildingElementOpaque'],
    description: 'Whether this is an unheated pitched roof (boolean). When true, the internal pitch is set to 0° (horizontal) for heat transfer calculations, regardless of the external pitch.',
    type: 'boolean',
  },
  'is_external_door': {
    kinds: ['BuildingElementOpaque'],
    description: 'A door takes its kind from its wall: an external door in an outside wall, a party or sheltered door in a party wall or a wall to an unheated space. A door more than 60% glazed is a window: draw it as one.',
    type: 'boolean',
  },
  // BuildingElementTransparent
  'free_area_height': {
    kinds: ['BuildingElementTransparent'],
    description: 'Height of the part that opens, less the height that its own frame covers (unit: m). For a window that opens at an angle, the height of the gap when it is fully open. A window that does not open needs none: set Part that opens to Fixed.',
    type: 'number',
    units: 'm',
  },
  'mid_height': {
    kinds: ['BuildingElementTransparent'],
    description: "Height from the ground, not from the floor, to the middle of the part that opens (unit: m). Do not count the frame. When it is blank, Vulcan takes it from the drawing.",
    type: 'number',
    units: 'm',
  },
  'max_window_open_area': {
    kinds: ['BuildingElementTransparent'],
    description: 'The equivalent area of the part that opens, at its Opens to angle (unit: m²). Vulcan reads it from Approved Document O Tables D1 to D9, which give no value for Sliding or Tilt and turn: for those, or to use a value from the DfE discharge coefficient calculator or a BS EN 13141-1 test, type it.',
    type: 'number',
    units: 'm²',
  },
  // Help for editor fields that no stored key holds: the wall Shape rows (WallShapeRows.tsx) and "Thermal values from"
  // (ThermalMethodControl.tsx, `lib/thermalMethod.ts`).
  '_vulcan_ui_shape': {
    kinds: WALL_KINDS,
    description: 'The outline of this element, seen from the front. Open it to make the top or bottom edge slope or step.',
    type: 'string',
  },
  '_vulcan_ui_shape_top': {
    kinds: WALL_KINDS,
    description: 'The top edge of the element. Flat gives one height. Under roof follows the roof above it. Custom takes a height at each point that you add.',
    type: 'string',
    choice: true,
  },
  '_vulcan_ui_shape_bottom': {
    kinds: WALL_KINDS,
    description: 'The bottom edge of the element. Flat keeps it level with the base. On roof follows a roof below it. Custom takes a height at each point that you add.',
    type: 'string',
    choice: true,
  },
  // `thermalEntrySwitchPatch` clears the old method's values, `switchClears` names them on each choice's hint, and the
  // layers go aside (`ASSEMBLY_SET_ASIDE_KEY`).
  '_vulcan_ui_thermal_method': {
    kinds: ['BuildingElementOpaque', 'BuildingElementGround', 'BuildingElementAdjacentUnconditionedSpace_Simple', 'BuildingElementPartyWall'],
    description: 'Choose where the U-value comes from: the age band, a U-value or R-value that you enter, or the layers. Only the fields for your choice show. A change clears the values that only the old choice uses, and the hint on each choice names them. The layers stay with the element, and Layers brings them back.',
    type: 'string',
    choice: true,
  },
  'BuildingElementTransparent:_vulcan_ui_thermal_method': {
    description: 'Choose where the U-value and g-value come from: the glazing description, or values that you enter. A change clears the values that only the old choice uses.',
    type: 'string',
    choice: true,
  },
  // A horizontal element to a heated space: another home's (a party floor or ceiling), or this home's.
  'BuildingElementAdjacentConditionedSpace:_vulcan_ui_party_element': {
    description: 'Choose Yes if this element is between this home and another home, for example a flat above or below. Choose No if both sides are in this home.',
    type: 'boolean',
  },
  // A window's opening, and each part's: the keys are `WINDOW_OPENING_PART_KEY` (windowOpenings.ts), `OPENING_STYLE_KEY`,
  // `OPENING_ANGLE_KEY` and `WIDTH_FRACTION_KEY` (windowOpenArea.ts).
  '_vulcan_ui_opening_part': {
    kinds: ['BuildingElementTransparent'],
    label: 'Part that opens',
    // `opening_mid_height` (vulcan-model-transform window_open_area.rs) reads the part; Fixed writes no part that opens.
    description: 'Where the opening is in the window: Whole, Top or Bottom. Choose Fixed if no part opens. Vulcan finds the mid height of the opening from it.',
    type: 'string',
    choice: true,
  },
  '_vulcan_overheating_opening_style': {
    kinds: ['BuildingElementTransparent'],
    label: 'How it opens',
    description: 'How the part opens. Approved Document O has tables for side hung, top hung, bottom hung, centre pivot (on a horizontal pivot) and sash windows.',
    type: 'string',
    choice: true,
  },
  '_vulcan_overheating_opening_angle': {
    kinds: ['BuildingElementTransparent'],
    label: 'Opens to',
    description: 'The widest angle the part opens to.',
    type: 'number',
    units: '°',
  },
  '_vulcan_width_fraction': {
    kinds: ['BuildingElementTransparent'],
    label: 'Part width',
    description: 'The width of this part that opens, as a share of the window width.',
    type: 'number',
  },
  'BuildingElementTransparent:base_height': {
    description: 'The height of the lowest edge of the window above the ground (unit: m). For a window in a wall, you enter it as Sill, its height above the foot of the wall, on any floor, and Vulcan saves the height above the ground.',
    type: 'number',
    units: 'm',
  },
  'BuildingElementTransparent:frame_area_fraction': {
    description: 'A number from 0 to 1: the part of the whole window (the hole in the wall) that is frame, not glass: 1 − total glazed area ÷ whole window area, counting openable and fixed glass. 0.25 means one quarter is frame.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  // BuildingElementGround
  'floor_type': {
    kinds: ['BuildingElementGround'],
    description: 'Type of ground floor construction. It sets the inputs that the floor needs.',
    type: 'string',
    choice: true,
  },
  // ThermalBridgeLinear
  'length': {
    kinds: ['ThermalBridgeLinear'],
    description: 'For a lintel or sill, the width of the opening. For each jamb, the height of the opening. For other junctions, the length of the line where the two parts meet.',
    type: 'number',
    units: 'm',
  },
  // A ventilation system's own duct list.
  'MechanicalVentilation:length': {
    description: DUCT_LENGTH,
    type: 'number',
    units: 'm',
  },
  'MechanicalVentilationDuctwork:length': {
    description: DUCT_LENGTH,
    type: 'number',
    units: 'm',
  },
  'linear_thermal_transmittance': {
    kinds: ['ThermalBridgeLinear'],
    description: 'The extra heat lost through each metre of the junction, on top of the heat lost through the elements that meet there. The junction loses this value times its length.',
    type: 'number',
    units: 'W/m·K',
  },
  // ThermalBridgePoint
  'heat_transfer_coeff': {
    kinds: ['ThermalBridgePoint'],
    description: 'Heat transfer coefficient of the point thermal bridge (unit: W/K). Additional heat loss through a point thermal bridge (e.g., bolt or bracket) beyond building elements alone.',
    type: 'number',
    units: 'W/K',
  },
  // WindowShading
  'transparency': {
    kinds: ['WindowShading', 'BuildingElementTransparent', 'OnSiteGeneration'],
    description: 'How much light the shading lets through, from 0 (solid) to 1 (clear).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'depth': {
    kinds: ['WindowShading'],
    description: 'How far the shading sticks out from the face of the glass (unit: m). Measure it at right angles to the glass, for an overhang, a side fin or a reveal.',
    type: 'number',
    units: 'm',
  },
  // Lighting
  'efficacy': {
    kinds: ['Lighting'],
    description: 'Luminous efficacy of the lighting system (unit: lm/W). Light output (lumens) per unit of electrical power (watts). Typical values: 50-150 lm/W for LED lighting.',
    type: 'number',
    units: 'lm/W',
  },
  'count': {
    kinds: ['Lighting'],
    description: 'Number of light bulbs or fixtures in the zone.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'power': {
    kinds: ['Lighting'],
    description: 'Electrical power per light bulb or fixture (unit: W).',
    type: 'number',
    units: 'W',
  },
  // MechanicalVentilationDuctwork
  'duct_type': {
    kinds: ['MechanicalVentilationDuctwork', 'MechanicalVentilation', 'System'],
    description: 'Type of MVHR ductwork: supply and extract are the room-side air paths; intake and exhaust are the external air paths.',
    type: 'string',
  },
  'cross_section_shape': {
    kinds: ['MechanicalVentilationDuctwork', 'MechanicalVentilation', 'System'],
    description: 'Cross-section shape of the ductwork: "circular" or "rectangular" (square). Determines how dimensions are specified (diameter for circular, perimeter for rectangular).',
    type: 'string',
  },
  'duct_perimeter_mm': {
    kinds: ['MechanicalVentilationDuctwork', 'MechanicalVentilation', 'System'],
    description: 'Cross-sectional perimeter length of rectangular ductwork (unit: mm). Required for rectangular ducts, not used for circular ducts.',
    type: 'number',
    units: 'mm',
  },
  'external_diameter_mm': {
    kinds: ['MechanicalVentilationDuctwork', 'MechanicalVentilation', 'WaterPipework', 'System'],
    description: 'The size over the outside of the pipe or duct, without its insulation (unit: mm).',
    type: 'number',
    units: 'mm',
  },
  'MechanicalVentilationDuctwork:external_diameter_mm': {
    description: 'External diameter of circular ductwork (unit: mm).',
    type: 'number',
    units: 'mm',
  },
  'WaterPipework:length': {
    description: 'The length of the pipe (unit: m).',
    type: 'number',
    units: 'm',
  },
  'WaterPipework:external_diameter_mm': {
    description: 'External diameter of the pipework (unit: mm).',
    type: 'number',
    units: 'mm',
  },
  'internal_diameter_mm': {
    kinds: ['MechanicalVentilationDuctwork', 'MechanicalVentilation', 'WaterPipework', 'System'],
    description: 'The size of the inside of the pipe or duct (unit: mm).',
    type: 'number',
    units: 'mm',
  },
  'MechanicalVentilationDuctwork:internal_diameter_mm': {
    description: 'Internal diameter of circular ductwork (unit: mm).',
    type: 'number',
    units: 'mm',
  },
  'WaterPipework:internal_diameter_mm': {
    description: 'Internal diameter of the pipework (unit: mm).',
    type: 'number',
    units: 'mm',
  },
  'insulation_thermal_conductivity': {
    kinds: ['MechanicalVentilationDuctwork', 'MechanicalVentilation', 'WaterPipework', 'System'],
    description: 'How easily heat goes through the insulation of the pipe or duct. A lower number loses less heat (unit: W/m·K).',
    type: 'number',
    units: 'W/m·K',
  },
  'MechanicalVentilationDuctwork:insulation_thermal_conductivity': {
    description: 'Thermal conductivity of the ductwork insulation (unit: W/m·K).',
    type: 'number',
    units: 'W/m·K',
  },
  'WaterPipework:insulation_thermal_conductivity': {
    description: 'Thermal conductivity of the pipework insulation (unit: W/m·K).',
    type: 'number',
    units: 'W/m·K',
  },
  'insulation_thickness_mm': {
    kinds: ['MechanicalVentilationDuctwork', 'MechanicalVentilation', 'WaterPipework', 'System'],
    description: 'The thickness of the insulation around the pipe or duct (unit: mm).',
    type: 'number',
    units: 'mm',
  },
  'MechanicalVentilationDuctwork:insulation_thickness_mm': {
    description: 'Thickness of the ductwork insulation (unit: mm).',
    type: 'number',
    units: 'mm',
  },
  'WaterPipework:insulation_thickness_mm': {
    description: 'Thickness of the pipework insulation (unit: mm).',
    type: 'number',
    units: 'mm',
  },
  'reflective': {
    kinds: ['MechanicalVentilationDuctwork', 'MechanicalVentilation', 'System'],
    description: 'Whether the ductwork surface is reflective (boolean).',
    type: 'boolean',
  },
  // Decentralised extract fans state the room they serve; plant states whether it is inside the heated space.
  'MechanicalVentilation:location': {
    description: 'The room the extract fan serves: kitchen, other wet rooms or other.',
    type: 'string',
  },
  'System:location': {
    description: 'Where the unit is: "internal" (inside the heated space) or "external" (outside it).',
    type: 'string',
  },
  // WaterPipework
  'location': {
    kinds: ['WaterPipework', 'HotWaterDemand'],
    description: 'Location of the water pipework: "internal" (within heated space) or "external" (outside heated space). Internal pipework contributes to internal gains, external has heat losses.',
    type: 'string',
  },
  'pipe_contents': {
    kinds: ['WaterPipework', 'System'],
    description: 'What the pipe carries. Choose glycol for a circuit that holds antifreeze, for example between a heat pump outside and the home.',
    type: 'string',
  },
  'WaterPipeContentsType': {
    kinds: ['WaterPipework'],
    description: 'What the pipe carries. Choose glycol for a circuit that holds antifreeze, for example between a heat pump outside and the home.',
    type: 'string',
  },
  'surface_reflectivity': {
    kinds: ['WaterPipework', 'System'],
    label: 'Reflective pipe surface',
    description: 'Choose Yes if the outside surface of the pipe is reflective, for example foil-faced insulation. A reflective surface loses less heat by radiation.',
    type: 'boolean',
  },
  'high_loss_environment': {
    label: 'High heat loss location',
  },
  'areal_heat_capacity': { label: 'Heat capacity per area' },
  'pipework_type': {
    kinds: ['WaterPipework'],
    description: 'Pipework classification: "primary" (main supply pipework) or "distribution" (distribution pipework).',
    type: 'string',
  },
  // ElectricBattery
  'capacity': {
    kinds: ['ElectricBattery', 'System'],
    description: 'Energy storage capacity of the battery system (unit: kWh).',
    type: 'number',
    units: 'kWh',
  },
  'battery_location': {
    kinds: ['ElectricBattery', 'System'],
    description: 'Location of the battery system: "inside" (within heated space) or "outside" (outside heated space). Internal batteries contribute to internal gains.',
    type: 'string',
  },
  'grid_charging_possible': {
    kinds: ['ElectricBattery', 'System'],
    description: 'Whether the battery can be charged from the electrical grid (boolean). When true, the battery can import electricity from the grid in addition to on-site generation (e.g., PV).',
    type: 'boolean',
  },
  // BuildingElementAdjacent
  'BuildingElementAdjacentConditionedSpace:u_value': {
    description: 'Thermal transmittance (U-value) of the element (unit: W/m²·K). The space on its other side is heated, so HEM takes no heat loss through it.',
    type: 'number',
    units: 'W/m²·K',
  },
  'BuildingElementAdjacentUnconditionedSpace_Simple:u_value': {
    description: 'Thermal transmittance (U-value) of the building element adjacent to an unconditioned space (unit: W/m²·K).',
    type: 'number',
    units: 'W/m²·K',
  },
  'BuildingElementOpaque:u_value': {
    description: 'Thermal transmittance (U-value) of the opaque building element (unit: W/m²·K).',
    type: 'number',
    units: 'W/m²·K',
  },
  'BuildingElementTransparent:u_value': {
    description: 'Thermal transmittance (U-value) of the transparent building element (unit: W/m²·K).',
    type: 'number',
    units: 'W/m²·K',
  },
  'BuildingElementGround:u_value': {
    description: 'Steady-state thermal transmittance of the ground floor in accordance with BS EN ISO 13370, including internal surface resistance and the effect of the ground (unit: W/m²·K).',
    type: 'number',
    units: 'W/m²·K',
  },
  'core:*:areal_heat_capacity': {
    kinds: [...FABRIC_KINDS],
    description: 'Effective areal heat capacity of the construction (unit: J/m²·K).',
    type: 'number',
    units: 'J/m²·K',
  },
  '*:areal_heat_capacity': {
    kinds: [...FABRIC_KINDS],
    description: 'This is the effective areal heat capacity of the construction: the sum of the heat capacities of all construction layers. In HEM:FHS it is classified into five bands from Very light to Very heavy. It is not the same as kappa, which only reflects the thermal mass directly active at the internal surface.',
    type: 'string',
  },
  'BuildingElementOpaque:solar_absorption_coeff': {
    description: 'Fraction of incident solar radiation absorbed at the external surface (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  '*:mass_distribution_class': {
    kinds: [...FABRIC_KINDS],
    description: 'This describes where the main thermal mass sits relative to the insulation or thermal resistance through the build-up. As a rule of thumb: external insulation means mass concentrated at the internal side; internal insulation means mass concentrated at the external side; insulation between two heavy layers means mass divided over internal and external side; uninsulated or negligible-mass constructions are usually equally distributed; and insulation on both sides of a heavy core means mass concentrated inside.',
    type: 'string',
  },
  'BuildingElementOpaque:colour': {
    description: 'This is the external surface colour band used to represent solar absorption. Choose the band that best matches the visible outside finish: light for pale finishes, intermediate for typical red brick / grey tile / aged bitumen, and dark for black or very dark finishes. This field is only needed for opaque elements exposed to the external environment.',
    type: 'string',
  },
  'party_wall_cavity_type': {
    kinds: [...ADJACENT_KINDS],
    description: 'How the party wall cavity is built: solid, or unfilled or filled, and sealed at the top and at the edges or not. An unfilled, sealed cavity still loses some heat; for a defined resistance, you type the cavity resistance.',
    type: 'string',
  },
  'party_wall_lining_type': {
    kinds: [...ADJACENT_KINDS],
    description: 'How the party wall is lined on the room side: wet plaster or dry lined. Only an unfilled cavity, or a filled cavity that is not sealed, needs a lining.',
    type: 'string',
  },
  'thermal_resistance_cavity': {
    kinds: [...ADJACENT_KINDS],
    description: 'Thermal resistance assigned to the party wall cavity (unit: m²·K/W).',
    type: 'number',
    units: 'm²·K/W',
  },
  'thermal_resistance_construction': {
    kinds: [...FABRIC_KINDS],
    label: 'R-value',
    description: 'Thermal resistance of the construction, surface to surface (unit: m²·K/W). HEM adds the surface resistances to give the U-value.',
    type: 'number',
    units: 'm²·K/W',
  },
  // BuildingElementGround
  'total_area': {
    kinds: ['BuildingElementGround'],
    description: 'Area of the whole ground floor on this storey (unit: m²). Vulcan adds the areas of all the floor parts on the storey, in every zone. If you type a total area on one part, Vulcan uses it for every part on the storey.',
    type: 'number',
    units: 'm²',
  },
  'perimeter': {
    kinds: ['BuildingElementGround'],
    description: 'Vulcan works it out from the drawing: the length of the floor edge along walls to outside, or to a space that is not heated, for example a garage (unit: m). Do not count a party wall or a wall to a heated space. If you type the value, type only the edges of this floor part. Vulcan adds the values of all the floor parts on the storey and uses the total.',
    type: 'number',
    units: 'm',
  },
  'thickness_walls': {
    kinds: ['BuildingElementGround'],
    description: 'Vulcan uses the thickness of the walls round the floor to work out the heat loss through the ground, and fills it from the wall assemblies on this storey.',
    type: 'number',
    units: 'm',
  },
  'thermal_resistance_floor_construction': {
    kinds: ['BuildingElementGround'],
    description: 'The thermal resistance of all the layers of the floor, without its surfaces and the ground (unit: m²·K/W).',
    type: 'number',
    units: 'm²·K/W',
  },
  'psi_wall_floor_junc': {
    kinds: ['BuildingElementGround'],
    description: 'Linear thermal transmittance (psi-value) at the wall-floor junction (unit: W/m·K). HEM requires it. It is separate from the ground floor U-value.',
    type: 'number',
    units: 'W/m·K',
  },
  'height_upper_surface': {
    kinds: ['BuildingElementGround'],
    description: 'Height of the upper surface of the ground floor element above ground level (unit: m).',
    type: 'number',
    units: 'm',
  },
  'shield_fact_location': {
    kinds: ['BuildingElementGround'],
    description: 'How sheltered the site is from wind: Sheltered, Average or Exposed. It applies only to a suspended floor.',
    type: 'string',
  },
  // Historical misspelling retained as a defensive alias for older UI lookups.
  'sheifl_fact_location': {
    kinds: ['BuildingElementGround'],
    description: 'How sheltered the site is from wind: Sheltered, Average or Exposed. It applies only to a suspended floor.',
    type: 'string',
  },
  'area_per_perimeter_vent': {
    kinds: ['BuildingElementGround'],
    description: 'Area of ventilation openings per unit perimeter run for a suspended floor void (m²/m).',
    type: 'number',
    units: 'm²/m',
  },
  'thermal_resist_insul': {
    kinds: ['BuildingElementGround'],
    description: 'Thermal resistance of insulation on the base of a suspended-floor underfloor void, excluding surface resistances (unit: m²·K/W).',
    type: 'number',
    units: 'm²·K/W',
  },
  'thermal_resist_walls_base': {
    kinds: ['BuildingElementGround'],
    description: 'Thermal resistance of basement walls below ground, excluding surface resistances (unit: m²·K/W). Required by HEM for basement floor types; Vulcan also uses it in the floor calculation of the U-value of an unheated basement, and of a heated basement on HEM:EPC.',
    type: 'number',
    units: 'm²·K/W',
  },
  'thermal_transm_walls': {
    kinds: ['BuildingElementGround'],
    description: 'Thermal transmittance of walls used by ground-floor variants that need adjacent-wall heat transfer (unit: W/m²·K). For suspended floors this is the underfloor void wall U-value; for unheated basements it is the above-ground basement wall U-value.',
    type: 'number',
    units: 'W/m²·K',
  },
  'BuildingElementGround:thermal_transm_walls': {
    description: 'Thermal transmittance of walls used by ground-floor variants that need adjacent-wall heat transfer (unit: W/m²·K). For suspended floors this is the underfloor void wall U-value; for unheated basements it is the above-ground basement wall U-value. The heated-basement U-value does not use it.',
    type: 'number',
    units: 'W/m²·K',
  },
  'thermal_transm_envi_base': {
    kinds: ['BuildingElementGround'],
    description: 'Thermal transmittance of the floor between the heated space and an unheated basement, including surface resistances and calculated in accordance with ISO 6946 (unit: W/m²·K).',
    type: 'number',
    units: 'W/m²·K',
  },
  'height_basement_walls': {
    kinds: ['BuildingElementGround'],
    description: 'Height of unheated basement walls above ground level (unit: m).',
    type: 'number',
    units: 'm',
  },
  'BuildingElementGround:depth_basement_floor': {
    description: 'Depth of the basement floor below ground level (unit: m).',
    type: 'number',
    units: 'm',
  },
  'edge_insulation': {
    kinds: ['BuildingElementGround'],
    description: 'Edge insulation details for slab-on-ground floors. Vulcan’s steady U-value helper treats this as an equivalent edge correction and, when multiple entries exist, uses the entry with the largest effective improvement rather than summing entries.',
    type: 'array',
  },
  // ElectricBattery - missing fields
  'battery_age': {
    kinds: ['ElectricBattery', 'System'],
    description: 'Age of the battery system (years).',
    type: 'number',
    units: 'years',
  },
  'maximum_charge_rate_one_way_trip': {
    kinds: ['ElectricBattery', 'System'],
    description: 'Maximum charge rate of the battery (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  'maximum_discharge_rate_one_way_trip': {
    kinds: ['ElectricBattery', 'System'],
    description: 'Maximum discharge rate of the battery (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  'minimum_charge_rate_one_way_trip': {
    kinds: ['ElectricBattery', 'System'],
    description: 'Minimum charge rate of the battery (unit: kW).',
    type: 'number',
    units: 'kW',
  },
  // OnSiteGeneration - missing fields
  'photovoltaic_ventilation_strategy': {
    kinds: ['OnSiteGeneration'],
    description: 'Ventilation strategy for the photovoltaic system inverter. Affects internal gains if the inverter is located inside the building.',
    type: 'string',
  },
  // An existing home's glazing section: its opening type, and how far each part opens (HEMIE's three categories).
  'BuildingElementTransparent:window_sections': {
    label: 'Opening type',
    description: 'Choose the drawing that shows the part that opens. '
      + 'A casement beside a fixed pane is two glazing sections: “Hinged, full height” and “Does not open”. '
      + 'So is a patio door with one sliding panel: “Glass door, slides or folds fully open” and “Does not open”. '
      + 'For a double sash, choose “Sash, bottom half slides up”: only half can be open. '
      + 'For tilt and turn, choose “Hinged, full height”. '
      + 'For a centre pivot, choose “Hinged, top half and bottom half”.',
    type: 'string',
  },
  'BuildingElementTransparent:opening_angle': {
    label: 'Opening angle',
    description: OPENING_ANGLE_HELP,
    type: 'string',
  },
  'BuildingElementTransparent:treatment': {
    description:
      'Blinds or curtains on this window. When modelled as closed, they add extra thermal resistance (ΔR) and reduce solar gains.',
    type: 'array',
  },
  'BuildingElementTransparent:g_value': {
    description: 'A number from 0 to 1: the share of the sun\'s heat that passes through the glass.',
    type: 'number',
    unitSemantic: 'unitless',
  },
  'BuildingElementTransparent:trans_red': {
    description: 'Solar transmittance reduction factor for the window treatment (0–1).',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'BuildingElementTransparent:delta_r': {
    description: 'Additional thermal resistance from the closed window treatment (unit: m²·K/W).',
    type: 'number',
    units: 'm²·K/W',
  },
  'BuildingElementTransparent:Control_WindowOpenable': {
    description: 'Name of the control that sets when this window can be opened. The model uses it to decide when the window lets air in.',
    type: 'string',
  },
  'BuildingElementTransparent:controls': {
    description:
      'How the blind or curtain is moved: manual, manual motorised, auto motorised, or combined light, blind and HVAC. A manual type opens as soon as the sunlight falls below the opening level. An automatic type also waits for the opening delay.',
    type: 'string',
  },
  'System:HeatSourceWet:cost_schedule_hybrid': {
    description:
      'Fuel cost for the boiler and for the heat pump of a hybrid system. The model uses the heat pump only when it costs less than the boiler for the same heat.',
    type: 'object',
  },
  'System:HeatSourceWet:test_letter': {
    description: 'Letter of the EN 14825 test condition that these test results are for: A, B, C, D or F.',
    type: 'string',
  },
  'System:HotWaterSource:L': {
    description:
      'Heat pump hot water test result for the large load profile (EN 16147). Optional. Without it, the model uses the medium result (M) for every daily hot water use.',
    type: 'object',
  },
  'System:SpaceHeatSystem:air_flow_type': {
    description:
      'How the storage heater releases heat: fan-assisted or damper-only. A fan-assisted heater uses its fan power while it delivers heat.',
    type: 'string',
  },
  'label:Blinds / curtains': {
    kinds: ['BuildingElementTransparent'],
    description:
      'Blinds or curtains for this glazing element. Controls solar transmittance reduction and extra thermal resistance when the treatment is closed. Choose a preset or enter the values.',
    type: 'array',
  },
  'treatment': {
    kinds: ['BuildingElementTransparent'],
    description:
      'The blinds and curtains on the window.',
    type: 'string',
  },
  'window_parts_list': {
    kinds: ['BuildingElementTransparent'],
    description: 'List of window parts or components. Used for detailed window specification.',
    type: 'string',
  },
  'BuildingElementTransparent:security_risk': {
    description: WINDOW_SECURITY_RISK_HELPER,
    type: 'boolean',
  },
  // A distant shading side's stated band and roof shading on an existing building (the host's side details).
  'Global:_vulcan_ui_distant_shading_band': {
    description:
      'How much of the sky the buildings, trees and hills on this side hide, from the horizon to straight up, seen from the lowest storey. A row of two-storey houses 20 m away hides about a quarter of the sky: choose Light. Give a band for every side, including a side with a party wall.',
    type: 'string',
    choice: true,
  },
  'Global:_vulcan_ui_distant_shading_roof': {
    description: 'Choose Yes if an object on this side shades the roof.',
    type: 'boolean',
  },
  // Dwelling / compliance root (`GeometryBuilder` merge): schema often omits descriptions — keep copy short.
  // The FHS run takes the cold water feed temperatures for a header tank or for mains water (create_cold_water_feed_temps).
  'Global:ColdWaterSource': {
    description: 'Choose Mains water or Header tank for the cold water that feeds the hot water system. HEM uses a higher cold water temperature for a header tank.',
    type: 'string',
    choice: true,
  },
  'Global:BuildingLength': {
    description: 'Longest internal footprint dimension (m) for characteristic dwelling size inputs.',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'Global:BuildingWidth': {
    description: 'Shorter internal footprint dimension (m); pairs with building length.',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'Global:GroundFloorArea': {
    description: 'Ground-floor area used by the compliance inputs (unit: m²).',
    type: 'number',
    units: 'm²',
    modelAuthoring: true,
  },
  'Global:NumberOfHabitableRooms': {
    description: 'Count each living room, dining room, kitchen-diner, bedroom and study. Do not count a room used only as a kitchen, a utility room, a bathroom or a WC, or a hall, stairs or landing.',
    correctsSchema: true,
    type: 'integer',
    unitSemantic: 'unitless',
    modelAuthoring: true,
  },
  'Global:NumberOfHotTappedRooms': {
    description: 'Count each room with a tap, bath or shower that the hot water system feeds. Do not count a room that has only an electric shower or its own water heater.',
    correctsSchema: true,
    type: 'integer',
    unitSemantic: 'unitless',
    modelAuthoring: true,
  },
  'Global:NumberOfUtilityRooms': {
    description: 'Count each wet room that is not a kitchen, a bathroom or a WC.',
    type: 'integer',
    unitSemantic: 'unitless',
    modelAuthoring: true,
  },
  'Global:NumberOfBathrooms': {
    description: 'Count each room with a bath or a shower.',
    type: 'integer',
    unitSemantic: 'unitless',
    modelAuthoring: true,
  },
  'Global:NumberOfSanitaryAccommodations': {
    description: 'Count each room with a toilet and no bath or shower.',
    type: 'integer',
    unitSemantic: 'unitless',
    modelAuthoring: true,
  },
  'Global:KitchenExtractorHoodExternal': {
    description: 'Yes: the kitchen cooker hood extracts to outside. Add each kitchen fan once: as this hood, or as an intermittent extract fan.',
    type: 'boolean',
  },
  'Global:ElectricitySupply_is_export_capable': {
    description: 'Yes: surplus electricity from the PV or the battery goes to the grid. No: the dwelling cannot send electricity to the grid. The default is Yes.',
    type: 'boolean',
  },
  'Global:ElectricitySupply_power_limit_export': {
    description: 'The most power the dwelling can send to the grid, often a limit that the network operator sets. HEM stops the PV and the battery from exporting more. Leave it blank for no limit.',
    type: 'number',
    units: 'kW',
  },
  'Global:ElectricitySupply_priority': {
    description: 'Surplus PV electricity goes first to the battery or to the PV diverter on the cylinder. The other one takes what is left. The default is the battery.',
    type: 'string',
  },
  'Global:General_build_type': {
    description: 'The kind of dwelling. Vulcan suggests one from the drawing: change it if it is wrong.',
    type: 'string',
  },
  'Global:General_built_form': {
    description: 'The built form, as SAP 10.2 names it. The drawing does not show whether a home is semi-detached, end-terrace or mid-terrace, so choose it here.',
    type: 'integer',
    unitSemantic: 'unitless',
    modelAuthoring: true,
  },
  'Global:General_storeys_in_dwelling': {
    description: 'Count the storeys in this dwelling. Vulcan suggests the number from the floors you draw.',
    type: 'integer',
    unitSemantic: 'unitless',
    modelAuthoring: true,
  },
  'Global:General_storey_of_dwelling': {
    description: 'For a flat, the lowest storey of the building that the dwelling is on.',
    type: 'integer',
    unitSemantic: 'unitless',
    modelAuthoring: true,
  },
  'Global:General_storeys_in_building': {
    description: 'For a flat, the number of storeys in the building that contain dwellings.',
    type: 'integer',
    unitSemantic: 'unitless',
    modelAuthoring: true,
  },
  // Global Settings' air test and site rows, on every target that shows them.
  'Global:AirPermeability_test_pressure': {
    description: 'The air test report names the method. A fan in the doorway (blower door) is the standard test, at 50 Pa. A tank that releases air is the Pulse test, at 4 Pa.',
  },
  'Global:AirPermeability_env_area': {
    description: 'The envelope area in the air test report (unit: m²). Leave it blank with a test result, and Vulcan adds up the walls, floors and ceilings around the home, including those next to another home.',
    units: 'm²',
  },
  // HEM:EPC's air leakage estimate with no air test (`hemie/models/infiltration_properties.py` `infiltration_properties_from_geometry`).
  'Global:HEMIE_double_glazing_installation_period': {
    description: 'Choose when most of the double glazing, by area, was fitted. Look for a date on the spacer bar between the panes, or on the installer\'s certificate. With no air test, HEM:EPC uses it to estimate the air leakage.',
  },
  'Global:HEMIE_heat_loss_corridor': {
    description: 'For an enclosed corridor, choose Heated corridor if it has fixed heaters, else Unheated corridor. Choose No corridor if the front door opens outdoors, also onto an open walkway. With no air test, HEM:EPC uses it to estimate the air leakage. With a heated corridor, draw the front door only to state shading by side.',
  },
  'Global:Ventilation_shield_class': {
    description: 'Normal suits most suburban streets. Choose Open on open land or by water, and Shielded in a dense town.',
  },
  'Global:Ventilation_terrain_class': {
    description: 'The wider area around the home, not only the houses next to it. It sets how fast the wind is when it reaches the home.',
  },
  'Global:Ventilation_cross_vent_possible': {
    description: 'Choose Yes if windows or doors on two or more sides open, and air can move between them through the rooms.',
  },
  'Global:Ventilation_noise_nuisance': {
    description: 'Choose Yes if noise outside stops people from opening the windows at night. HEM then keeps the windows closed while people sleep.',
  },
  'Global:AirPermeability_test_result': {
    description: 'Measured envelope air-flow rate per unit envelope area.',
    type: 'number',
    units: 'm³/(h·m²)',
    modelAuthoring: true,
  },
  'Global:AirPermeability_ventilation_zone_height': {
    description: 'The height from the lowest finished floor to the highest ceiling of the dwelling (unit: m). When it is blank, Vulcan takes it from the drawing.',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'Global:Ventilation_altitude': {
    description: 'Site altitude above sea level (unit: m).',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'Global:Ventilation_ventilation_zone_base_height': {
    description: 'The height of the lowest finished floor above the ground (unit: m). The ground is the lowest point where the ground meets the dwelling.',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'Zone:floorArea': {
    description: 'Zone floor area used for model authoring (unit: m²).',
    type: 'number',
    units: 'm²',
    modelAuthoring: true,
  },
  'Zone:height': {
    description: 'Mean height of the zone: its volume over its floor area (unit: m).',
    type: 'number',
    units: 'm',
    modelAuthoring: true,
  },
  'Zone:volume': {
    description: 'Zone volume derived from floor area and mean height (unit: m³).',
    type: 'number',
    units: 'm³',
    modelAuthoring: true,
  },
  PartO_active_cooling_required: {
    kinds: ['Global'],
    description:
      'Part O overheating: when applicable, the dwelling is assessed including active (mechanical) cooling where required.',
    type: 'boolean',
  },
  'Global:NumberOfBedrooms': {
    description: 'Count each room with a fixed bed.',
    type: 'integer',
    unitSemantic: 'unitless',
    modelAuthoring: true,
  },
  'Global:NumberOfWetRooms': {
    description: 'Count each room that makes the air damp: each kitchen, utility room, bathroom, shower room and WC.',
    correctsSchema: true,
    type: 'integer',
    unitSemantic: 'unitless',
    modelAuthoring: true,
  },
  HeatingControlType: {
    kinds: ['Global'],
    description:
      'Choose Separate temperature control if one time programme serves the whole home, for example a programmer, a room thermostat and radiator valves. Choose Separate time and temperature control only if the living area has its own time programme, for example two heating zones or programmable radiator valves.',
    type: 'string',
  },
  PartGcompliance: {
    kinds: ['Global'],
    description: 'Choose Yes if the water use of the dwelling meets Part G. HEM then uses less hot water at the taps.',
    type: 'boolean',
  },
  // The conservatory part panel (UI-only: the editor draws its walls, glazing and roof from these).
  // Its eaves height is also the converter's default when blank, shown in the EPC report.
  eavesHeight: {
    kinds: ['Conservatory'],
    description: 'Height from the conservatory floor to its eaves. If you leave it blank, the height of the wall it adjoins is used.',
    type: 'number',
    units: 'm',
  },
  'Conservatory:dwarfWallHeight': {
    description: 'Height of the solid wall below the glazing, on every wall. To change one wall\'s glazing, edit that wall\'s glazing.',
    type: 'number',
    units: 'm',
  },
  'Conservatory:roof': {
    description: 'The roof over the conservatory.',
    type: 'string',
  },
  'Conservatory:roofGlazingFraction': {
    description: 'Part of each roof slope that is glazed, above 0 and up to 1. 1 is a fully glazed roof.',
    type: 'number',
    unitSemantic: 'fraction',
  },
  'Conservatory:glazingOpens': {
    description: 'How much of each glazed wall and roof opens. One choice for the whole conservatory. Choose the drawing whose filled part is the part that opens.',
    type: 'string',
  },
  // The bay part panel (UI-only: the editor draws its walls, windows and floor from these).
  'Bay:openingWidth': {
    description: 'Width of the opening in the wall the bay projects from.',
    type: 'number',
    units: 'm',
  },
  'Bay:depth': {
    description: 'How far the bay projects from the wall.',
    type: 'number',
    units: 'm',
  },
  'Bay:frontWidth': {
    description: 'Width of the front facet. If you leave it blank, the front is as wide as the opening (a box bay).',
    type: 'number',
    units: 'm',
  },
  'Bay:facets': {
    description: 'Number of straight facets the curved front of a bow bay is drawn with: 3, 5, 7 or 9. The middle facet is the front.',
    type: 'number',
  },
  'Bay:wallHeight': {
    description: 'Height of the bay walls. If you leave it blank, the height of the wall it projects from is used.',
    type: 'number',
    units: 'm',
  },
  'Bay:roof': {
    description: 'The roof over the bay. A bay with a bay above it has no roof.',
    type: 'string',
  },
  'Bay:windowWidth': {
    description: 'Width of the window in each facet. If you leave it blank, the window stops 0.15 m from each end of its facet and follows the facet. Enter 0 for no window.',
    type: 'number',
    units: 'm',
  },
  'Bay:windowHeight': {
    description: 'Height of the window in each facet. If you leave it blank, it is 1.5 m, or less on a low bay.',
    type: 'number',
    units: 'm',
  },
  'Bay:sides': {
    description: 'One window size for both sides. If the side windows differ in size, Vulcan enters one window of their mean area. If only one side has a window, Vulcan enters half its area in each side. Each gives a notice on the run.',
    type: 'number',
    units: 'm',
  },
  'Bay:windowsOpen': {
    description: 'How the bay windows open. One choice for every bay window. There is no default. To give one window a different choice, select that window.',
    type: 'string',
  },
  'Bay:sillHeight': {
    description: 'Height of the window sills above the bay floor. If you leave it blank, each window is centred on the bay height.',
    type: 'number',
    units: 'm',
  },
  // The part panels (roof, dormer): UI-only; each tooltip is the description of one panel field.
  'Conservatory:notEntered': {
    description: "The EPC enters only a heated conservatory that is open to the dwelling. This one is separated or unheated, or has no type saved (Not stated). The part of the wall behind an unheated one is entered as a Sheltered wall. To enter the conservatory itself, choose Set as heated and open.",
    type: 'string',
  },
  'Conservatory:unheatedSpaceType': {
    description: "The kind of space the unheated conservatory is entered as: a corridor, garage, roof void or stairwell. The part of the wall behind it is entered as a Sheltered wall that borders this space.",
    type: 'string',
  },
  'Conservatory:parts': {
    description: "The walls, floor, roof and glazing of this conservatory.",
    type: 'string',
  },
  'Bay:parts': {
    description: "The walls, floor, roof and windows of this bay.",
    type: 'string',
  },
  'Roof:parts': {
    description: "The slopes and glazing of this roof.",
    type: 'string',
  },
  'Roof:shape': {
    description: "The shape of the roof. It sets the type of every edge. To give one edge a different type, select the edge on the plan.",
    type: 'string',
  },
  'Roof:pitch': {
    description: "Choose Steep (55°), Average (45°) or Moderate (35°), or type an angle in degrees. If you leave it blank, Vulcan uses Average (45°).",
    type: 'string',
  },
  'Roof:bayPitch': {
    description: "Choose Steep (55°), Average (45°) or Moderate (35°), or type an angle in degrees. If you leave it blank, Vulcan uses 45°.",
    type: 'string',
  },
  'Roof:conservatoryPitch': {
    description: "Choose Steep (55°), Average (45°) or Moderate (35°), or type an angle in degrees. If you leave it blank, Vulcan uses 20°.",
    type: 'string',
  },
  'Roof:breakHeight': {
    description: "Height above the eaves where the lower slope ends and the upper slope starts.",
    type: 'number',
    units: 'm',
  },
  'Roof:upperPitch': {
    description: "Angle of the slopes above the break. The Pitch field sets the slopes below it.",
    type: 'number',
    units: '°',
  },
  'Roof:halfHipHeight': {
    description: "Height above the eaves where the half-hip slope starts.",
    type: 'number',
    units: 'm',
  },
  'Roof:use': {
    description: "Loft: the roof space is unheated. You give the loft insulation in Global Settings › Fabric. Room in roof: the roof space has a heated room, which you measure. Vaulted ceiling: the slopes are the ceiling, so the insulation is in the slopes.",
    type: 'string',
  },
  'Roof:roomWalls': {
    description: "Common: the room is as wide as the roof, so its walls are the walls below it. Set in: the room is narrower than the roof, so its walls stand in from the walls below it.",
    type: 'string',
  },
  'Roof:roomWidth': {
    description: "Width of the room across the ridge, between its set-in walls. It must be at most the full width of the roof, and more than the flat ceiling width.",
    type: 'number',
    units: 'm',
  },
  'Roof:kneeWallHeight': {
    description: "Height of the knee wall, from the room floor to the top of the wall where the slope starts.",
    type: 'number',
    units: 'm',
  },
  'Roof:maxCeilingHeight': {
    description: "Height of the room at its highest point, above the room floor. It must be more than the knee wall height.",
    type: 'number',
    units: 'm',
  },
  'Roof:ceilingWidth': {
    description: "Width of the flat part of the ceiling. If you leave it blank, the ceiling has no flat part.",
    type: 'number',
    units: 'm',
  },
  'Roof:fullWidth': {
    description: "Width of the main part of the roof (or of the wing in Room over) across the ridge, between the inside faces of the storey walls. Vulcan measures it from the outline.",
    type: 'number',
    units: 'm',
  },
  'Roof:length': {
    description: "Length of the room along the ridge. If you leave it blank, the room is as long as the main part of the roof, or as the wing in Room over, which Vulcan measures from the outline. A shorter room has loft beyond it: Room position sets where it is. Measure the length on the same wall lines as the plan.",
    type: 'number',
    units: 'm',
  },
  'Roof:roomPosition': {
    description: "The place of the room along the ridge, when the room is shorter than the roof. Choose a gable when the room stands against that gable: the gable is the end wall of the room, and a wall to the loft is at the other end. In the middle, a wall to the loft is at each end. When you first give a shorter length, Vulcan puts the room against the party gable if the roof has one party gable. If not, it puts the room in the middle.",
    type: 'string',
  },
  'Roof:roomWing': {
    description: "The part of the roof that has the room under it. Choose Whole roof, one wing, or one end of a wing, such as Main wing, west end. The rest of the roof is loft, and a wall closes the room where it meets the loft.",
    type: 'string',
  },
  'Roof:roomPitch': {
    description: "Angle of the slope from the top of the knee wall to the edge of the flat ceiling. Vulcan works it out from the room measurements and draws the room slopes at this angle.",
    type: 'number',
    units: '°',
  },
  'Roof:gables': {
    description: "The ends of the room. Party: a gable on a party wall. External: a gable or half-hip on an outside wall. Hip end: a sloping end. Wall to the loft: the end of a room that is shorter than the roof, or that ends where its wing meets the rest of the roof.",
    type: 'string',
  },
  'Dormer:on': {
    description: "The sloping roof element that the dormer is cut into. The list shows only elements with a pitch above 0° and below 89.5°.",
    type: 'string',
  },
  'Dormer:shape': {
    description: "The roof shape of the dormer. On an existing building, a hip dormer is entered as a dual dormer.",
    type: 'string',
  },
  'Dormer:width': {
    description: "Width of the dormer from one side wall to the other, measured level.",
    type: 'number',
    units: 'm',
  },
  'Dormer:frontHeight': {
    description: "Height of the front wall, from its base on the roof slope to the front edge of the dormer roof.",
    type: 'number',
    units: 'm',
  },
  'Dormer:roofPitch': {
    description: "Angle of the dormer roof. On a dual or hip dormer, it is the angle of the sloping sides.",
    type: 'number',
    units: '°',
  },
  'Dormer:windowWidth': {
    description: "Width of the window in the front wall. Vulcan keeps a gap between the window and each side of the dormer.",
    type: 'number',
    units: 'm',
  },
  'Dormer:windowHeight': {
    description: "Height of the window in the front wall. Vulcan keeps the window below the dormer roof.",
    type: 'number',
    units: 'm',
  },
  'Dormer:sillHeight': {
    description: "Height of the window sill above the base of the front wall.",
    type: 'number',
    units: 'm',
  },
  'Dormer:frameFraction': {
    description: "Share of the window area taken by the frame, as a number from 0 to 1.",
    type: 'number',
    unitSemantic: 'fraction',
  },
  'Dormer:frontWindow': {
    description: "Whether the dormer has a window in its front wall. An existing building's EPC needs one.",
    type: 'string',
  },
  'Dormer:sideWindows': {
    description: "Whether the dormer has a window in each side wall.",
    type: 'string',
  },
  'Dormer:roof': {
    description: "The dormer roof: its shape, its angle if it slopes, and whether the space below it is heated. Select Edit to change them.",
    type: 'string',
  },
  'Dormer:roofSpace': {
    description: "Whether the dormer roof is over heated space, or is an unheated pitched roof.",
    type: 'string',
  },
  'Dormer:parts': {
    description: "The front wall, side walls, roof and window of this dormer. Select one to change its fabric.",
    type: 'string',
  },
};

function cleanDesc(s: string | undefined): string | null {
  if (!s) return null;
  const trimmed = s.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function pushUnique(target: string[], value: string | undefined): void {
  if (value && !target.includes(value)) target.push(value);
}

/**
 * Resolve tooltip/unit metadata against a concrete field context.
 *
 * The long-form keys are intentionally optional: existing element-scoped and
 * legacy keys remain canonical data, while conditional fields can opt into
 * mode/subtype/fabric specificity without creating a second registry.
 */
export function getFieldMetadata(context: FieldMetadataContext): FieldMetadataMatch | null {
  const {
    mode,
    propertyKey,
    elementType,
    subtype,
    opaqueFabricVariant,
    label,
  } = context;
  const keys: string[] = [];

  if (mode && elementType && subtype && opaqueFabricVariant) {
    pushUnique(keys, `${mode}:${elementType}:${subtype}:${opaqueFabricVariant}:${propertyKey}`);
  }
  if (mode && elementType && subtype) {
    pushUnique(keys, `${mode}:${elementType}:${subtype}:${propertyKey}`);
  }
  if (mode && elementType && opaqueFabricVariant) {
    pushUnique(keys, `${mode}:${elementType}:${opaqueFabricVariant}:${propertyKey}`);
  }
  if (elementType && subtype && opaqueFabricVariant) {
    pushUnique(keys, `${elementType}:${subtype}:${opaqueFabricVariant}:${propertyKey}`);
  }
  if (elementType && subtype) {
    pushUnique(keys, `${elementType}:${subtype}:${propertyKey}`);
  }
  if (elementType && opaqueFabricVariant) {
    pushUnique(keys, `${elementType}:${opaqueFabricVariant}:${propertyKey}`);
  }
  if (mode && elementType) pushUnique(keys, `${mode}:${elementType}:${propertyKey}`);
  if (elementType) pushUnique(keys, `${elementType}:${propertyKey}`);
  const scoped = keys.length;
  if (mode) pushUnique(keys, `${mode}:*:${propertyKey}`);
  pushUnique(keys, `*:${propertyKey}`);
  pushUnique(keys, propertyKey);
  if (label) pushUnique(keys, `label:${label}`);

  for (const [index, key] of keys.entries()) {
    const info = TOOLTIP_OVERRIDES[key];
    if (!info || !(cleanDesc(info.description) || info.units || info.unitSemantic)) continue;
    if (index < scoped || (elementType !== undefined && sharedWith(info, elementType))) return { info, key };
    // A lookup with no kind (a report's unit for a bare key) takes a shared entry's unit, never its text.
    if (elementType === undefined && (info.units || info.unitSemantic)) return { info: { ...info, description: undefined }, key };
  }
  return null;
}

/** Whether a shared entry (a key with no kind in it) holds for a field of this element kind. */
function sharedWith(info: HardcodedFieldInfo, elementType: string): boolean {
  return info.kinds === 'any' || (info.kinds?.includes(elementType) ?? false);
}

/**
 * Lookup helper for UI/tooling code that previously used `HARDCODED_FIELD_INFO`: `getFieldMetadata` for a field name.
 */
export function getHardcodedFieldInfo(fieldName: string, elementType?: string): HardcodedFieldInfo | null {
  return getFieldMetadata({
    propertyKey: fieldName,
    elementType,
    label: fieldName,
  })?.info ?? null;
}

/**
 * Schema overlay lookup used by `findParameterInSchema`.
 * Intentionally param-based only (no `label:` keys).
 */
export function getVulcanDescriptionOverride(elementType: string | undefined, paramId: string): string | null {
  const scoped = elementType ? TOOLTIP_OVERRIDES[`${elementType}:${paramId}`] : undefined;
  const scopedDesc = cleanDesc(scoped?.description);
  if (scopedDesc) return scopedDesc;
  for (const k of [`*:${paramId}`, paramId]) {
    const hit = TOOLTIP_OVERRIDES[k];
    const desc = cleanDesc(hit?.description);
    if (hit && desc && elementType !== undefined && sharedWith(hit, elementType)) return desc;
  }
  return null;
}

/* ───────────────────────────────────────────────────────────────────────────────
 * R4.6b-3 — THE FIELD LABEL CONTENT RULE
 * ─────────────────────────────────────────────────────────────────────────────── */

/**
 * Local start-case helper for schema keys with no `title`, e.g. `battery_age` ->
 * `Battery Age`, `EnergySupply` -> `Energy Supply`.
 *
 * R4.6b-3 MOVE NOTE: this lived in `../components/DirectAdvancedFields` (which still
 * re-exports it for the parent repo's `SimplifiedFabricEditor`) until the label rule
 * below acquired a second, third and fourth caller. Logic byte-for-byte; only its home
 * changed, and it moved TO the rule rather than the rule moving to it, because deriving
 * a label from a key is step 3 of the rule, not a component concern.
 *
 * R4.3 FINDING (generalizing past ElectricBattery surfaced this): the R4.2 spike's
 * original version only split on `_`, since every ElectricBattery key was snake_case.
 * OnSiteGeneration FHS's `EnergySupply` (a PascalCase key with no schema `title`)
 * broke that: on the retired JsonForms path, JsonForms' own `addLabel`/label-derivation
 * for a Control with no explicit uischema `label` fell back to `title` if present, else
 * lodash `startCase(scopeSegment)` (see node_modules/@jsonforms/core), which DOES split
 * camelCase/PascalCase boundaries -- rendered "Energy Supply"; the R4.2-era version
 * here rendered "EnergySupply" verbatim. This is now fixed by splitting at
 * lowercase->uppercase and acronym-run->titlecase boundaries too, matching lodash
 * `startCase`'s `words()` closely enough for the ASCII identifier-style keys HEM
 * schemas use (ordinary snake_case, PascalCase, camelCase, and digit runs) --
 * `words()`'s full Unicode-script handling is out of scope, nothing in these schemas
 * needs it.
 *
 * R4.5: also used by web's `SimplifiedFabricEditor` (parent repo), which dropped its
 * local `labelize` for it. NOT a zero-delta swap, and saying otherwise is what let the
 * claim stand unchallenged: `labelize` split only on `_` and lowercase->uppercase, never
 * on digit runs, so `orientation360` went from "Orientation360" to "Orientation 360".
 * The change is deliberate and better: it matches lodash `startCase`, which is what
 * @jsonforms/core's own label derivation used on the retired path, so it REMOVES an
 * inconsistency between the two editors. The merged parent commit says the same and
 * pins `orientation360` in its own characterization test.
 */
export function startCaseKey(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-zA-Z])/g, '$1 $2')
    .split(/[_\-\s]+/)
    .filter((word) => word.length > 0);
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

/**
 * Canonical spellings, applied WORD BY WORD (step 3).
 *
 * Audited against both published schemas rather than wished for. Entries that change a
 * live row today: MVHR (`mvhr_location`), ACH (`ach_max/min_static_calcs`), HP
 * (`min_temp_diff_flow_return_for_hp_to_operate`, `cost_schedule_hp`), DC/AC
 * (`inverter_peak_power_dc/ac`), and SFP (the KEPT title "Sfp In Use Factor"). Entries that change nothing today and are kept so
 * the spelling cannot drift when a new key arrives: DHW (`separate_DHW_tests` already
 * start-cases correctly) and CoP. CoP earns its place from the other direction — Core's
 * `HeatPumpTestDatum.cop` is titled "CoP", which step 2 KEEPS (measured, and pinned in
 * `__tests__/fieldPresentation.test.ts`); this entry is what stops a titleless `cop`
 * anywhere else from rendering "Cop" beside it.
 *
 * Candidates deliberately NOT here because they match nothing in either schema: WWHRS,
 * HIU, PV, UFH, MEV, PIV, SAP, EPC, CO2. A dictionary entry that fires nowhere is a
 * claim about a schema we do not have.
 *
 * "Changes nothing today" has TWO causes and they decay differently. DHW's is stable —
 * no key it would rewrite renders differently from how it already reads. CoP's is not:
 * FHS carries titleless `cop` and `cop_dhw` keys that this entry WOULD move, and they
 * are quiet only because they sit inside `test_data_EN14825` array items and `test_data`
 * patternProperties, which neither walk enumerates. The day one of those becomes a row,
 * this entry starts doing work — which is the argument for it being here now rather than
 * being discovered missing later.
 *
 * `hp -> HP` IS SAFE ONLY BECAUSE PLANT KEYS NEVER REACH THIS RULE. `hp` is also a live
 * user plant key (Core renders its whole plant as one blob row labelled "Hp"), and
 * `buildSystemAdvancedUischema` labels those rows itself — off the merge-map annotation
 * `PLANT_KEYS_ARE_USER_NAMES` (`./systemAdvancedSchemaExpand`) — precisely so that a
 * user's own CSV name is never re-spelled by a schema-text rule. If plant keys are ever
 * routed through here, this entry must go, and so must `ac`/`dc`, which are just as
 * plausible as names for a cooling plant.
 */
const LABEL_WORD_SPELLINGS: ReadonlyMap<string, string> = new Map([
  ['mvhr', 'MVHR'],
  ['ach', 'ACH'],
  ['hp', 'HP'],
  ['dc', 'DC'],
  ['ac', 'AC'],
  ['sfp', 'SFP'],
  ['dhw', 'DHW'],
  ['cop', 'CoP'],
  // HEM keys that run words together (livingroom_area, restofdwelling_area).
  ['livingroom', 'Living Room'],
  ['restofdwelling', 'Rest Of Dwelling'],
]);

/**
 * Whole-label hyphenations (step 3, after the word pass).
 *
 * Two entries, both the same case: a one-letter physics symbol bound to its noun, which
 * word-level spelling cannot express. Core already titles `u_value` "U-Value"; FHS
 * titles neither, so before this rule the same field read "U-Value" on one profile and
 * "U Value" on the other.
 */
const LABEL_HYPHENATIONS: ReadonlyMap<string, string> = new Map([
  ['u value', 'U-Value'],
  ['g value', 'g-value'],
]);

/**
 * Trailing unit tokens dropped from a KEY-DERIVED label (step 1) — `External Diameter
 * Mm` -> `External Diameter`.
 *
 * `mm` alone, because `mm` is the only suffix every affected row was checked against.
 * The check is not a formality: dropping a unit from a label that has no other unit on
 * screen is information loss, so `stripKeyDerivedUnitSuffix` REQUIRES the row to carry
 * the same unit in its metadata before it strips anything. A FIELD_LABELS entry that
 * drops a unit from its key (`inlet_diameter_mm`, `max_shift_hrs`) carries its own
 * `units` entry for the same reason. Add a token here only alongside that evidence.
 *
 * Admissible titles never reach this step: a curated title carries its own spelling, and
 * every `_mm` title in Core is already written without the suffix.
 */
const LABEL_UNIT_SUFFIX_TOKENS: ReadonlySet<string> = new Set(['mm']);

/** Letters and digits only, case-folded — the comparison basis for step 2. */
function labelLetters(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Is this title a pydantic TYPE NAME rather than field copy?
 *
 * HEM's schemas title every `$def` with its generating class, and a `$ref`'d enum
 * property inherits it: `cross_section_shape` renders "DuctShape",
 * `shield_class` renders "VentilationShieldClass", `pipe_contents` renders
 * "PipeworkContents". These name the TYPE, not the field — the qualifier in front is the
 * type namespace (a `VentilationShieldClass` inside `System:InfiltrationVentilation`),
 * which is why dropping it is a correction and not a loss of context.
 *
 * The test is deliberately narrow: ONE alphanumeric token that start-cases into two or
 * more words of two or more letters each. "CoP" (words "Co"/"P") and "SFP" (one word)
 * therefore stay, which is the point — a short curated title is not a class name.
 */
function isTypeNameTitle(title: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(title)) return false;
  const words = startCaseKey(title).split(' ');
  return words.length >= 2 && words.every((word) => word.length >= 2);
}

/**
 * Does this title run together words the KEY keeps apart, gaining nothing by it?
 *
 * Only ever asked of a title whose letters are the key's letters, so the two word lists
 * cover the same characters and can be walked in step. A title word that swallows two or
 * more key words has lost a boundary; it is worth keeping ANYWAY if it carries an
 * internal capital, because that is information start-casing cannot invent:
 *
 *   "Coldwatersource"  vs "Cold Water Source"  -> boundary lost, nothing gained -> reject
 *   "Control Ventadjustmax" vs "Control Vent Adjust Max"                        -> reject
 *   "Sfp In Use Factor" vs "SFP In Use Factor" -> same boundaries               -> keep
 *   "First Order HLC"  vs "First Order Hlc"    -> same boundaries               -> keep
 *   "Heat Storage kJ Per K ..." vs "... K J Per K ..." -> "kJ" is informative   -> keep
 *
 * The two keeps are not hypothetical: `first_order_hlc` and the heat-battery
 * `heat_storage_kJ_per_K_*` keys render whenever a solar collector or heat battery is in
 * the model, and a letters-only test would degrade both.
 */
function titleRunsKeyWordsTogether(title: string, keyDerived: string): boolean {
  const titleWords = title.split(/\s+/).filter((word) => word.length > 0);
  const derivedWords = keyDerived.split(' ').filter((word) => word.length > 0);
  let next = 0;
  for (const titleWord of titleWords) {
    const target = labelLetters(titleWord);
    let covered = '';
    let consumed = 0;
    while (next < derivedWords.length && covered.length < target.length) {
      covered += labelLetters(derivedWords[next] ?? '');
      next += 1;
      consumed += 1;
    }
    // Misalignment means the two are not the same words differently spaced after all;
    // leave such a title alone rather than guess at it.
    if (covered !== target) return false;
    if (consumed >= 2 && !/[A-Z]/.test(titleWord.slice(1))) return true;
  }
  return false;
}

/**
 * Step 2 — is this schema `title` curated copy, or the schema talking to itself?
 *
 * A title with letters the key does not have is somebody's writing and is KEPT
 * ("ACH Maximum Static Calcs", "MVHR Efficiency", "Blinds / curtains"). The two
 * rejections are both cases where the title says LESS than the key: a pydantic class
 * name, and a title that has run the key's own words together.
 */
function titleIsAdmissible(propertyKey: string, title: string): boolean {
  if (isTypeNameTitle(title)) return false;
  if (labelLetters(title) !== labelLetters(propertyKey)) return true;
  return !titleRunsKeyWordsTogether(title, startCaseKey(propertyKey));
}

/**
 * Step 1, and only for key-derived labels. See `LABEL_UNIT_SUFFIX_TOKENS`.
 *
 * The evidence check goes through `getFieldMetadata`, the SAME ladder the unit adornment
 * resolves through (`resolveFieldPresentation` reads `overrideMetadata.info.units`), not
 * through a direct index of the bare key. The two agree on every `_mm` key today, so this
 * is inert — but they agree by coincidence: the ladder also carries element-scoped
 * entries (`external_diameter_mm_MechanicalVentilationDuctwork`,
 * `..._WaterPipework`), and an element-scoped entry that existed only there, or that
 * named a different unit, would have had this gate strip a suffix the row then never
 * showed. A gate must judge the same thing the render does, or it is not a gate.
 */
function stripKeyDerivedUnitSuffix(label: string, propertyKey: string, elementType?: string): string {
  const words = label.split(' ');
  const last = words[words.length - 1]?.toLowerCase() ?? '';
  if (words.length < 2 || !LABEL_UNIT_SUFFIX_TOKENS.has(last)) return label;
  const units = getFieldMetadata({ propertyKey, elementType })?.info.units;
  if (units?.trim().toLowerCase() !== last) return label;
  return words.slice(0, -1).join(' ');
}

/** Step 3 — canonical spellings, then the whole-label hyphenations. */
function applyLabelSpellings(label: string): string {
  const spelled = label
    .split(' ')
    .map((word) => LABEL_WORD_SPELLINGS.get(word.toLowerCase()) ?? word)
    .join(' ');
  return LABEL_HYPHENATIONS.get(spelled.toLowerCase()) ?? spelled;
}

/**
 * Labels for fields whose key or title reads badly start-cased, in sentence case, so every row
 * reads alike. The one map of field labels: the Advanced rows, the existing-building construction
 * fields (`hemieFieldLabel`) and the preset fields (`presetFieldLabel`) all read it through
 * `resolveFieldLabelContent`. Kept apart from TOOLTIP_OVERRIDES so a label never changes which
 * entry supplies a description. The table is `field_labels.json`, so the converter's messages name
 * fields in the same words (`field_words`, metadata_labels.rs). Some labels follow a form's own
 * words: the Shower form asks "Air pressure shower?", the outlet form says "Flow rate", a combi
 * boiler's hot water test values are named as its product data names them (EN 13203-2). A key that
 * shortens words or ends in a unit has an entry (the census test finds them in every target's schema).
 */
const FIELD_LABELS: Readonly<Record<string, string>> = fieldLabels;

/** Step 0 of the override ladder: an explicit `label` for this key. */
function labelOverrideFor(propertyKey: string, elementType?: string): string | undefined {
  if (FIELD_LABELS[propertyKey]) return FIELD_LABELS[propertyKey];
  const info = (elementType ? TOOLTIP_OVERRIDES[`${elementType}:${propertyKey}`] : undefined)?.label
    ? TOOLTIP_OVERRIDES[`${elementType}:${propertyKey}`]
    : TOOLTIP_OVERRIDES[propertyKey] ?? TOOLTIP_OVERRIDES[`*:${propertyKey}`];
  const label = info?.label?.trim();
  return label && label.length > 0 ? label : undefined;
}

/**
 * THE LABEL CONTENT RULE — what one Advanced Fields row is called (R4.6b-3).
 *
 * PREFIXES ARE NOT LABELS, AND DO NOT COME HERE. A System row's text is a structural
 * breadcrumb followed by a field label, and only the second half is this rule's
 * business:
 *  - a PREFIX is a plant key the user typed into their CSV ("hw cylinder",
 *    "Kitchen/Diner rads"), kept RAW, or a nested-object path part, START-CASED from its
 *    key. A prefix NEVER takes the node's schema `title`, even when it has one: Core's
 *    `InfiltrationVentilation.Leaks` resolves to a `$def` titled "VentilationLeaks" and
 *    the row still reads `Leaks · Env Area`. That is deliberate — a breadcrumb names the
 *    place in the user's document, and the user's document is keyed by keys.
 *  - a LEAF is the field's own label, and it is title-first, subject to step 2 below.
 * `leafControlLabel` (`./systemAdvancedUischema`) composes the two and calls this on the
 * tail only; the flat walk's `labelForProperty` (`../components/DirectAdvancedFields`)
 * calls it on the whole label, there being no prefix.
 *
 * THE STEPS, in order:
 *  0. an explicit `label` override wins outright (three keys; see `HardcodedFieldInfo`).
 *  1. a key-derived label drops a trailing unit token it can prove is shown elsewhere.
 *  2. a schema `title` is used only if ADMISSIBLE (`titleIsAdmissible`); otherwise the
 *     label is derived from the key, which is the more informative of the two.
 *  3. canonical spellings apply to BOTH outcomes — the kept title as well as the derived
 *     label, which is what makes "Sfp In Use Factor" read "SFP In Use Factor" without
 *     having to reject a perfectly well-spaced title to get there.
 *
 * OUT OF SCOPE, deliberately: user plant keys (see `LABEL_WORD_SPELLINGS`), and every
 * hand-authored label in the editor's own field groups — those are written by us, not
 * derived from a schema, and there is nothing for a rule to resolve.
 *
 * A key that shortens a word (temp, ctrl, eff, hlc) gets a FIELD_LABELS entry: a census test in
 * the parent app walks every property of the a9, a7 and HEM:EPC schemas and fails
 * on one without.
 */
export function resolveFieldLabelContent(
  propertyKey: string,
  title?: unknown,
  /**
   * Step 0 reads it for an element-scoped override label (`WetEmitter:c`), and step 1 to ask
   * the unit-metadata ladder the same question the adornment asks. Optional because the System walk has no element type to give — its
   * rows fall to the ladder's bare-key arm, which is where every `_mm` unit is recorded
   * anyway.
   */
  elementType?: string,
): string {
  const override = labelOverrideFor(propertyKey, elementType);
  if (override) return override;
  const trimmed = typeof title === 'string' ? title.trim() : '';
  if (trimmed && titleIsAdmissible(propertyKey, trimmed)) {
    return applyLabelSpellings(trimmed);
  }
  return applyLabelSpellings(
    stripKeyDerivedUnitSuffix(startCaseKey(propertyKey), propertyKey, elementType),
  );
}

/** A field label in running text: capitalised words go lower case; acronyms (PV, FHS) stay. */
export const plainLabel = (label: string) => label.replace(/\b([A-Z])([a-z]+)\b/g, (_, first: string, rest: string) => first.toLowerCase() + rest);
/** How a missing field is asked for: a value to enter, yes or no, or one from a list. */
export type MissingFieldKind = 'value' | 'yesNo' | 'choice';

/**
 * A missing field's kind from its schema node (a boolean, an enum). Without one (no schema loaded), the field table
 * says so: a `boolean` override in any scope (`security_risk` is `BuildingElementTransparent:security_risk`) is yes or
 * no, and `choice` a list. Callers find the node with `missingFieldKindFor` (`schemaCache.ts`).
 */
export const missingFieldKindOf = (key: string | undefined, fieldSchema: unknown): MissingFieldKind => {
  const property = fieldSchema as { type?: unknown; enum?: unknown; anyOf?: Array<{ type?: unknown; enum?: unknown }> } | undefined;
  if (property?.type === 'boolean' || property?.anyOf?.some((branch) => branch.type === 'boolean')) return 'yesNo';
  if (Array.isArray(property?.enum) || property?.anyOf?.some((branch) => Array.isArray(branch.enum))) return 'choice';
  if (!key) return 'value';
  if (fieldSchema === undefined && Object.entries(TOOLTIP_OVERRIDES)
    .some(([name, info]) => (name === key || name.endsWith(`:${key}`)) && info.type === 'boolean')) return 'yesNo';
  return TOOLTIP_OVERRIDES[key]?.choice ? 'choice' : 'value';
};

/** A missing field's ask, split into its lead ("Enter the", "Choose the", "Choose Yes or No for") and its plain label. */
export const missingFieldAsk = (label: string, kind: MissingFieldKind = 'value'): { lead: 'Enter the' | 'Choose the' | 'Choose Yes or No for'; label: string } =>
  kind === 'yesNo' ? { lead: 'Choose Yes or No for', label: plainLabel(label.replace(/^Is /, '')) }
    : { lead: kind === 'choice' ? 'Choose the' : 'Enter the', label: plainLabel(label) };

/**
 * What a missing field's message says, from its label: "Leakage When Stopped" -> "Enter the leakage when stopped";
 * a yes/no field ("Is Unheated Pitched Roof") -> "Choose Yes or No for unheated pitched roof"; a list ("Floor Type")
 * -> "Choose the floor type". Capitalised words go lower case; acronyms (PV, FHS) stay. The editor's checks and the
 * live target check's items both word it here.
 */
export const enterFieldMessage = (label: string, kind: MissingFieldKind = 'value'): string => {
  const ask = missingFieldAsk(label, kind);
  return `${ask.lead} ${ask.label}`;
};

/** A roof slope with no answer for its loft: which slope, and what Yes and No mean. The converter's own words (`unanswered_roof_slope`), shorter. */
export const unansweredSlopeMessage = (slope: string): string =>
  `Set Unheated pitched roof to Yes if a cold loft is under slope '${slope}', or to No if a heated space is.`;

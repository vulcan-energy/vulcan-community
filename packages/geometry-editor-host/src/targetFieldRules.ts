// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { UNREAD_VENTILATION_LOADS, type TargetRules } from './schemaPort';

const BANDED_FABRIC_TYPES = ['BuildingElementOpaque', 'BuildingElementTransparent', 'BuildingElementGround',
  'BuildingElementPartyWall', 'BuildingElementAdjacentConditionedSpace', 'BuildingElementAdjacentUnconditionedSpace_Simple'];
// A ground floor's `thermal_resistance_floor_construction` is read (`hemie.rs` `floor`), so it is not here: the
// existing-building fabric fields show it beside the insulation thickness (`HemieElementFabric`), and Advanced
// leaves it to them (`HEMIE_GROUND_FIELDS`, ElementCreator). No other type has the field.
const BANDED_UNREAD_FIELDS = ['psi_wall_floor_junc'];
// `hemie_parts.rs ground_floor` reads only the basement depth, height and air volume: HEMIE derives
// every other ground-floor input from the construction. `hemie.rs` (`ground_total`, `floor`) gives every floor the dwelling's
// whole drawn ground area as its total area, and HEMIE takes the perimeter from the floorplan.
// Of these, Vulcan writes the area and perimeter from the drawing, the wall thickness and transmittance from the walls,
// and a suspended floor's upper surface height and vent area as defaults (`fillSuspendedFloorDefaults`).
const BANDED_DERIVED_GROUND_FIELDS = ['total_area', 'perimeter', 'thickness_walls', 'thermal_transm_walls', 'area_per_perimeter_vent', 'height_upper_surface'];
const BANDED_UNREAD_GROUND_FIELDS = [
  ...BANDED_DERIVED_GROUND_FIELDS,
  ...BANDED_UNREAD_FIELDS,
  'thermal_resist_insul', 'has_smart_air_brick', 'vents_open_during_airtightness_test', 'thermal_resist_walls_base', 'thermal_transm_envi_base',
];
// A vent's and an MVHR unit's height and facing follow the drawing; a window's opening heights and parts follow the window.
const DRAWN_VENT_FIELDS = ['mid_height_air_flow_path', 'orientation360', 'pitch'];
const DRAWN_MVHR_FIELDS = ['position_intake', 'position_exhaust', ...DRAWN_VENT_FIELDS];
const DERIVED_WINDOW_FIELDS = ['window_part_list', 'free_area_height', 'mid_height', 'max_window_open_area'];

/**
 * The element fields that a target's converter fills or does not read: the one list for the app and the command line.
 * `constructionBands`: an existing building on HEM:EPC, whose fabric is its age band and constructions.
 */
export function targetFieldRules(profile: string, constructionBands: boolean): Pick<TargetRules, 'optionalFields'> & Partial<Pick<TargetRules, 'hiddenFields' | 'derivedFields'>> {
  return {
    // The live check owns which inputs the run needs; these are the editor's own field checks that leave
    // an unstated value to the converter: the window frame area fraction (`WINDOW_FRAME_AREA_FRACTION` on
    // FHS, the frame material's value on an existing building) and an existing building's party wall
    // cavity type (from the age band, with a notice).
    optionalFields: {
      ...(profile !== 'epc' || constructionBands ? { BuildingElementTransparent: ['frame_area_fraction'] } : {}),
      ...(constructionBands ? { BuildingElementPartyWall: ['party_wall_cavity_type'] } : {}),
    },
    ...(profile === 'epc' ? {
      // Fields the target does not read from the element, which no form or advanced field shows: a
      // product slot (`product_id`) and a PV system's `panels` (the row is its panel) are the converter's.
      hiddenFields: {
        OnSiteGeneration: ['panels'],
        ElectricBattery: ['product_id'],
        // An existing building places each vent in its host element: `vent_position` is read, the
        // drawn flow-path position is not. A new build reads the reverse.
        MechanicalVentilation: ['product_id', ...UNREAD_VENTILATION_LOADS, ...(constructionBands ? DRAWN_MVHR_FIELDS : ['vent_position'])],
        // The product gives an emitter these: the engine reads no typed one (underfloor heating's blank fraction is 0.5).
        WetEmitter: ['product_id', 'frac_convective', 'equivalent_specific_thermal_mass', 'system_performance_factor'],
        // A heating system's floor area: only an existing building's service areas read it (`hemie_systems.rs` `service_areas`).
        ...(constructionBands ? {} : { System: ['heated_floor_area'] }),
        // A shower states where its waste water heat recovery sends the heat; the converter adds the WWHRS
        // for it (`epc_mappings::map_shower_wwhrs`), so the WWHRS system a shower names on HEM:FHS is not read.
        HotWaterDemand: ['WWHRS'],
        // The existing-building converter reads none of them: HEMIE derives them from the construction.
        ...(constructionBands ? {
          ...Object.fromEntries(BANDED_FABRIC_TYPES.map((type) => [type, BANDED_UNREAD_FIELDS])),
          BuildingElementGround: BANDED_UNREAD_GROUND_FIELDS,
          // A passive vent: `hemie.rs` takes its area and its host (the window it is in, or the wall
          // under its point), not its own height or facing.
          Vents: DRAWN_VENT_FIELDS,
          // Sheltered wall: HEMIE takes the unheated space type, not its resistance.
          BuildingElementAdjacentUnconditionedSpace_Simple: [...BANDED_UNREAD_FIELDS, 'thermal_resistance_unconditioned_space'],
          // The window treatment is an FHS shape. `hemie.rs` `window` takes the openings from
          // `window_sections`, not the window's own parts or opening heights and area.
          BuildingElementTransparent: [...BANDED_UNREAD_FIELDS, 'treatment', ...DERIVED_WINDOW_FIELDS],
        } : {}),
      },
      // Of the hidden fields, those Vulcan writes: the product pickers' and the converter's, and the drawn ones.
      derivedFields: {
        OnSiteGeneration: ['panels'],
        ElectricBattery: ['product_id'],
        MechanicalVentilation: ['product_id', ...UNREAD_VENTILATION_LOADS, ...(constructionBands ? DRAWN_MVHR_FIELDS : [])],
        WetEmitter: ['product_id'],
        ...(constructionBands ? {
          BuildingElementGround: BANDED_DERIVED_GROUND_FIELDS,
          Vents: DRAWN_VENT_FIELDS,
          BuildingElementTransparent: DERIVED_WINDOW_FIELDS,
        } : {}),
      },
    } : {}),
  };
}

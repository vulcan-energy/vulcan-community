// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Enriched field target definitions for batch input changes.
 *
 * Each target maps a user-facing label to:
 *  - The CSV field name (either a direct column or an extra_json key)
 *  - Which CSV sections it applies to
 *  - An optional type filter (e.g. only BuildingElementOpaque rows)
 *  - Schema-derived metadata: units, value type, constraints, description
 *
 * Aligned with FHS `input_fhs.schema.json` and the Geometry CSV contract
 * (not every legacy / SAP field name is batch-editable here).
 */

import { resolveFieldLabelContent } from '../lib/schemaDescriptionOverrides';

export type JsonValueKind = 'number' | 'string' | 'boolean';

export interface FieldTarget {
  id: string;
  /** Human-readable label shown in the dropdown */
  label: string;
  /** The property name in the CSV / extra_json (or the Metadata key when isMetadata is true) */
  field: string;
  /** Which CSV sections to search */
  sections: readonly string[];
  /** Optional: only match rows whose Type value matches (any entry, for arrays) */
  typeFilter?: string | readonly string[];
  /**
   * Serialization for extra_json writes. Derived from valueType when absent
   * (number → number, everything else → string); set explicitly for
   * boolean-in-JSON fields like security_risk.
   */
  jsonValueKind?: JsonValueKind;
  /** Grouping category for the dropdown */
  category: string;
  /** Display units (from schema description) */
  units?: string;
  /** Short description / tooltip */
  description?: string;
  /** Expected value type */
  valueType: 'number' | 'string' | 'enum';
  /** Validation constraints from the schema */
  constraints?: {
    min?: number;
    max?: number;
    enumValues?: string[];
  };
  /**
   * True when this field lives in the Metadata section (key-value format).
   * Metadata fields use extractMetadataValue / applyMetadataEdit instead of
   * the tabular section parser.
   */
  isMetadata?: boolean;
}

// ── Enums: FHS schema + `geometry_csv_contract` metadata (keep in sync with HEM) ──

export const MASS_DISTRIBUTION_CLASS_ENUM = [
  'I: Mass concentrated at internal side',
  'E: Mass concentrated at external side',
  'IE: Mass divided over internal and external side',
  'D: Mass equally distributed',
  'M: Mass concentrated inside',
] as const;

export const AREAL_HEAT_CAPACITY_ENUM = [
  'Very light',
  'Light',
  'Medium',
  'Heavy',
  'Very heavy',
] as const;

const AIR_PERMEABILITY_TEST_PRESSURE_ENUM = ['Standard', 'Pulse test only'] as const;

const VENTILATION_TERRAIN_CLASS_ENUM = [
  'OpenWater',
  'OpenField',
  'Suburban',
  'Urban',
] as const;

const VENTILATION_SHIELD_CLASS_ENUM = ['Open', 'Normal', 'Shielded'] as const;

const HEATING_CONTROL_TYPE_ENUM = [
  'SeparateTempControl',
  'SeparateTimeAndTempControl',
] as const;

/** FHS `BuildingElementOpaque.colour` — external absorbance band (not numeric `solar_absorption_coeff`). */
const OPAQUE_SURFACE_COLOUR_ENUM = ['Light', 'Intermediate', 'Dark'] as const;

// ── Field targets ──

export const FIELD_TARGETS: readonly FieldTarget[] = [
  // ── Airtightness & Thermal Bridging (Metadata key-value fields) ──
  {
    id: 'air_permeability_test_result',
    label: resolveFieldLabelContent('AirPermeability_test_result'),
    field: 'AirPermeability_test_result',
    sections: ['Metadata'],
    category: 'Airtightness & bridging',
    units: 'm\u00b3/h\u00b7m\u00b2',
    description: 'Air permeability at test pressure (typically 50 Pa)',
    valueType: 'number',
    constraints: { min: 0 },
    isMetadata: true,
  },
  {
    id: 'air_permeability_test_pressure',
    label: resolveFieldLabelContent('AirPermeability_test_pressure'),
    field: 'AirPermeability_test_pressure',
    sections: ['Metadata'],
    category: 'Airtightness & bridging',
    description: 'The pressure of the air permeability test',
    valueType: 'enum',
    constraints: { enumValues: [...AIR_PERMEABILITY_TEST_PRESSURE_ENUM] },
    isMetadata: true,
  },
  {
    id: 'ventilation_terrain_class',
    label: resolveFieldLabelContent('Ventilation_terrain_class'),
    field: 'Ventilation_terrain_class',
    sections: ['Metadata'],
    category: 'Airtightness & bridging',
    description: 'How exposed the site is to wind',
    valueType: 'enum',
    constraints: { enumValues: [...VENTILATION_TERRAIN_CLASS_ENUM] },
    isMetadata: true,
  },
  {
    id: 'ventilation_shield_class',
    label: resolveFieldLabelContent('Ventilation_shield_class'),
    field: 'Ventilation_shield_class',
    sections: ['Metadata'],
    category: 'Airtightness & bridging',
    description: 'How much nearby objects shelter the building from wind',
    valueType: 'enum',
    constraints: { enumValues: [...VENTILATION_SHIELD_CLASS_ENUM] },
    isMetadata: true,
  },
  {
    id: 'ventilation_zone_base_height',
    label: 'Ventilation zone base height',
    field: 'Ventilation_ventilation_zone_base_height',
    sections: ['Metadata'],
    category: 'Airtightness & bridging',
    units: 'm',
    description: 'Base height of the ventilation zone relative to external ground',
    valueType: 'number',
    constraints: { min: -150, max: 750 },
    isMetadata: true,
  },
  {
    id: 'heating_control_type',
    label: resolveFieldLabelContent('HeatingControlType'),
    field: 'HeatingControlType',
    sections: ['Metadata'],
    category: 'Heating & controls',
    description: 'The type of time and temperature control',
    valueType: 'enum',
    constraints: { enumValues: [...HEATING_CONTROL_TYPE_ENUM] },
    isMetadata: true,
  },

  // ── Walls / Roofs / Doors (Opaque) ──
  {
    id: 'u_value_opaque',
    label: resolveFieldLabelContent('u_value'),
    field: 'u_value',
    sections: ['Exposed Elements'],
    typeFilter: 'BuildingElementOpaque',
    category: 'Opaque fabric',
    units: 'W/m\u00b2K',
    description: 'Thermal transmittance of opaque building elements',
    valueType: 'number',
  },
  {
    id: 'thermal_resistance_opaque',
    label: resolveFieldLabelContent('thermal_resistance_construction'),
    field: 'thermal_resistance_construction',
    sections: ['Exposed Elements'],
    typeFilter: 'BuildingElementOpaque',
    category: 'Opaque fabric',
    units: 'm\u00b2K/W',
    description: 'Thermal resistance of the construction of opaque elements',
    valueType: 'number',
  },
  {
    id: 'surface_colour_opaque',
    label: resolveFieldLabelContent('colour'),
    field: 'colour',
    sections: ['Exposed Elements'],
    typeFilter: 'BuildingElementOpaque',
    category: 'Opaque fabric',
    description:
      'Light, intermediate or dark: how much sun the outside surface absorbs',
    valueType: 'enum',
    constraints: { enumValues: [...OPAQUE_SURFACE_COLOUR_ENUM] },
  },
  {
    id: 'areal_heat_capacity_opaque',
    label: resolveFieldLabelContent('areal_heat_capacity'),
    field: 'areal_heat_capacity',
    sections: ['Exposed Elements'],
    typeFilter: 'BuildingElementOpaque',
    category: 'Opaque fabric',
    description: 'Heat capacity band of external opaque elements',
    valueType: 'enum',
    constraints: { enumValues: [...AREAL_HEAT_CAPACITY_ENUM] },
  },
  {
    id: 'mass_distribution_class_opaque',
    label: resolveFieldLabelContent('mass_distribution_class'),
    field: 'mass_distribution_class',
    sections: ['Exposed Elements'],
    typeFilter: 'BuildingElementOpaque',
    category: 'Opaque fabric',
    description: 'Where the mass sits in external opaque elements',
    valueType: 'enum',
    constraints: { enumValues: [...MASS_DISTRIBUTION_CLASS_ENUM] },
  },

  // ── Windows / Transparent ──
  {
    id: 'u_value_window',
    label: resolveFieldLabelContent('u_value'),
    field: 'u_value',
    sections: ['Window Elements'],
    typeFilter: 'BuildingElementTransparent',
    category: 'Windows',
    units: 'W/m\u00b2K',
    description: 'U-value of windows and glazed doors',
    valueType: 'number',
  },
  {
    id: 'g_value',
    label: resolveFieldLabelContent('g_value'),
    field: 'g_value',
    sections: ['Window Elements'],
    typeFilter: 'BuildingElementTransparent',
    category: 'Windows',
    description: 'Total solar transmittance of the glazing',
    valueType: 'number',
    constraints: { min: 0, max: 1 },
  },
  {
    id: 'frame_area_fraction',
    label: resolveFieldLabelContent('frame_area_fraction'),
    field: 'frame_area_fraction',
    sections: ['Window Elements'],
    typeFilter: 'BuildingElementTransparent',
    category: 'Windows',
    description: 'Ratio of projected frame area to overall projected area of the glazed element',
    valueType: 'number',
    constraints: { min: 0, max: 1 },
  },
  {
    id: 'free_area_height',
    label: resolveFieldLabelContent('free_area_height'),
    field: 'free_area_height',
    sections: ['Window Elements'],
    typeFilter: 'BuildingElementTransparent',
    category: 'Windows',
    units: 'm',
    description: 'Height of the openable area',
    valueType: 'number',
    constraints: { min: 0, max: 100 },
  },
  {
    id: 'max_window_open_area',
    label: 'Open area',
    field: 'max_window_open_area',
    sections: ['Window Elements'],
    typeFilter: 'BuildingElementTransparent',
    category: 'Windows',
    units: 'm',
    description: 'Largest area of the window that opens',
    valueType: 'number',
    constraints: { min: 0, max: 100 },
  },
  {
    id: 'window_security_risk',
    label: resolveFieldLabelContent('security_risk'),
    field: 'security_risk',
    sections: ['Window Elements'],
    typeFilter: 'BuildingElementTransparent',
    category: 'Windows',
    description: 'Yes or No: an open window is a security risk',
    valueType: 'enum',
    constraints: { enumValues: ['TRUE', 'FALSE'] },
    jsonValueKind: 'boolean',
  },

  // ── Ground Elements ──
  {
    id: 'u_value_ground',
    label: resolveFieldLabelContent('u_value'),
    field: 'u_value',
    sections: ['Ground Elements'],
    typeFilter: 'BuildingElementGround',
    category: 'Ground',
    units: 'W/m\u00b2K',
    description: 'U-value of ground floors',
    valueType: 'number',
  },
  {
    id: 'thermal_resistance_floor_ground',
    label: resolveFieldLabelContent('thermal_resistance_floor_construction'),
    field: 'thermal_resistance_floor_construction',
    sections: ['Ground Elements'],
    typeFilter: 'BuildingElementGround',
    category: 'Ground',
    units: 'm\u00b2K/W',
    description: 'Thermal resistance of the ground floor construction',
    valueType: 'number',
  },
  {
    id: 'psi_wall_floor_junc',
    label: resolveFieldLabelContent('psi_wall_floor_junc'),
    field: 'psi_wall_floor_junc',
    sections: ['Ground Elements'],
    category: 'Ground',
    units: 'W/mK',
    description: 'Linear thermal transmittance of wall-floor junction',
    valueType: 'number',
  },
  {
    id: 'height_upper_surface',
    label: resolveFieldLabelContent('height_upper_surface'),
    field: 'height_upper_surface',
    sections: ['Ground Elements'],
    category: 'Ground',
    units: 'm',
    description: 'Height of upper surface above external ground level',
    valueType: 'number',
  },
  {
    id: 'thermal_resist_insul_ground',
    label: resolveFieldLabelContent('thermal_resist_insul'),
    field: 'thermal_resist_insul',
    sections: ['Ground Elements'],
    category: 'Ground',
    units: 'm\u00b2K/W',
    description: 'Thermal resistance of edge or underfloor insulation',
    valueType: 'number',
  },
  {
    id: 'areal_heat_capacity_ground',
    label: resolveFieldLabelContent('areal_heat_capacity'),
    field: 'areal_heat_capacity',
    sections: ['Ground Elements'],
    typeFilter: 'BuildingElementGround',
    category: 'Ground',
    description: 'Heat capacity band of ground floors',
    valueType: 'enum',
    constraints: { enumValues: [...AREAL_HEAT_CAPACITY_ENUM] },
  },
  {
    id: 'mass_distribution_class_ground',
    label: resolveFieldLabelContent('mass_distribution_class'),
    field: 'mass_distribution_class',
    sections: ['Ground Elements'],
    typeFilter: 'BuildingElementGround',
    category: 'Ground',
    description: 'Where the mass sits in ground floors',
    valueType: 'enum',
    constraints: { enumValues: [...MASS_DISTRIBUTION_CLASS_ENUM] },
  },

  // ── Non-Exposed Elements (see `Non-Exposed Elements` + Type column in CSV) ──
  {
    id: 'u_value_adjacent_conditioned',
    label: resolveFieldLabelContent('u_value'),
    field: 'u_value',
    sections: ['Non-Exposed Elements'],
    typeFilter: 'BuildingElementAdjacentConditionedSpace',
    category: 'Non-exposed',
    units: 'W/m\u00b2K',
    description: 'U-value of elements next to a heated space',
    valueType: 'number',
  },
  {
    id: 'u_value_adjacent_unconditioned',
    label: resolveFieldLabelContent('u_value'),
    field: 'u_value',
    sections: ['Non-Exposed Elements'],
    typeFilter: 'BuildingElementAdjacentUnconditionedSpace_Simple',
    category: 'Non-exposed',
    units: 'W/m\u00b2K',
    description: 'U-value of elements next to an unheated space',
    valueType: 'number',
  },
  {
    id: 'u_value_party_wall',
    label: resolveFieldLabelContent('u_value'),
    field: 'u_value',
    sections: ['Non-Exposed Elements'],
    typeFilter: 'BuildingElementPartyWall',
    category: 'Non-exposed',
    units: 'W/m\u00b2K',
    description: 'U-value of party walls',
    valueType: 'number',
  },
  {
    id: 'areal_heat_party_wall',
    label: resolveFieldLabelContent('areal_heat_capacity'),
    field: 'areal_heat_capacity',
    sections: ['Non-Exposed Elements'],
    typeFilter: 'BuildingElementPartyWall',
    category: 'Non-exposed',
    description: 'Heat capacity band of party walls',
    valueType: 'enum',
    constraints: { enumValues: [...AREAL_HEAT_CAPACITY_ENUM] },
  },
  {
    id: 'mass_distribution_party_wall',
    label: resolveFieldLabelContent('mass_distribution_class'),
    field: 'mass_distribution_class',
    sections: ['Non-Exposed Elements'],
    typeFilter: 'BuildingElementPartyWall',
    category: 'Non-exposed',
    description: 'Where the mass sits in party walls',
    valueType: 'enum',
    constraints: { enumValues: [...MASS_DISTRIBUTION_CLASS_ENUM] },
  },
  {
    id: 'thermal_resistance_nonexposed',
    label: resolveFieldLabelContent('thermal_resistance_construction'),
    field: 'thermal_resistance_construction',
    sections: ['Non-Exposed Elements'],
    category: 'Non-exposed',
    units: 'm\u00b2K/W',
    description:
      'Thermal resistance of the construction of party walls and elements next to other spaces',
    valueType: 'number',
  },
  {
    id: 'areal_heat_capacity_adjacent_unconditioned',
    label: resolveFieldLabelContent('areal_heat_capacity'),
    field: 'areal_heat_capacity',
    sections: ['Non-Exposed Elements'],
    typeFilter: 'BuildingElementAdjacentUnconditionedSpace_Simple',
    category: 'Non-exposed',
    description: 'Heat capacity band of elements next to unheated spaces',
    valueType: 'enum',
    constraints: { enumValues: [...AREAL_HEAT_CAPACITY_ENUM] },
  },
  {
    id: 'mass_distribution_class_adjacent_unconditioned',
    label: resolveFieldLabelContent('mass_distribution_class'),
    field: 'mass_distribution_class',
    sections: ['Non-Exposed Elements'],
    typeFilter: 'BuildingElementAdjacentUnconditionedSpace_Simple',
    category: 'Non-exposed',
    description: 'Where the mass sits in elements next to unheated spaces',
    valueType: 'enum',
    constraints: { enumValues: [...MASS_DISTRIBUTION_CLASS_ENUM] },
  },
  {
    id: 'thermal_resistance_unconditioned',
    label: resolveFieldLabelContent('thermal_resistance_unconditioned_space'),
    field: 'thermal_resistance_unconditioned_space',
    sections: ['Non-Exposed Elements'],
    typeFilter: 'BuildingElementAdjacentUnconditionedSpace_Simple',
    category: 'Non-exposed',
    units: 'm\u00b2K/W',
    description: 'Effective thermal resistance of the unheated adjacent space',
    valueType: 'number',
  },

  // ── Lighting ──
  {
    id: 'lighting_efficacy',
    label: resolveFieldLabelContent('efficacy'),
    field: 'efficacy',
    sections: ['Lighting'],
    category: 'Lighting',
    units: 'lm/W',
    description: 'Luminous efficacy of the light fitting',
    valueType: 'number',
  },

  // ── Thermal bridges (per-junction; skipped for simplified-TB zones) ──
  {
    id: 'tb_linear_psi',
    label: 'Psi Value (Linear Thermal Transmittance)',
    field: 'linear_thermal_transmittance',
    sections: ['Thermal Bridging Elements'],
    typeFilter: 'ThermalBridgeLinear',
    category: 'Thermal bridges',
    units: 'W/mK',
    description:
      'Psi value of each linear thermal bridge. A zone with simplified thermal bridging does not use it: change Default Thermal Bridging there.',
    valueType: 'number',
    constraints: { min: -5, max: 5 },
  },
  {
    id: 'tb_point_heat_transfer_coeff',
    label: 'Point Bridge Heat Transfer Coefficient',
    field: 'heat_transfer_coeff',
    sections: ['Thermal Bridging Elements'],
    typeFilter: 'ThermalBridgePoint',
    category: 'Thermal bridges',
    units: 'W/K',
    description: 'Heat transfer coefficient of each point thermal bridge',
    valueType: 'number',
    constraints: { min: 0 },
  },

  // ── Window shading (rows attach to windows via linked_window) ──
  {
    id: 'shading_reveal_depth',
    label: 'Reveal Depth',
    field: 'depth',
    sections: ['Window Shading'],
    typeFilter: 'reveal',
    category: 'Window shading',
    units: 'm',
    description: 'Depth of the window reveal',
    valueType: 'number',
    constraints: { min: 0 },
  },
  {
    id: 'shading_overhang_depth',
    label: 'Overhang Depth',
    field: 'depth',
    sections: ['Window Shading'],
    typeFilter: 'overhang',
    category: 'Window shading',
    units: 'm',
    description: 'Depth of the overhang above the window',
    valueType: 'number',
    constraints: { min: 0 },
  },
  {
    id: 'shading_side_fin_depth',
    label: 'Side Fin Depth',
    field: 'depth',
    sections: ['Window Shading'],
    typeFilter: ['sidefinleft', 'sidefinright'],
    category: 'Window shading',
    units: 'm',
    description: 'Depth of the side fins left and right of the window',
    valueType: 'number',
    constraints: { min: 0 },
  },
];

/** True when the element type passes the target's typeFilter (no filter = match all). */
export function matchesTypeFilter(target: Pick<FieldTarget, 'typeFilter'>, type: string): boolean {
  if (!target.typeFilter) return true;
  if (typeof target.typeFilter === 'string') return type === target.typeFilter;
  return target.typeFilter.includes(type);
}

/** Serialization kind for extra_json writes, derived from the target. */
export function jsonValueKindForTarget(target: FieldTarget): JsonValueKind {
  if (target.jsonValueKind) return target.jsonValueKind;
  return target.valueType === 'number' ? 'number' : 'string';
}

/**
 * Get the unique category names in display order.
 */
export function getFieldCategories(): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const t of FIELD_TARGETS) {
    if (!seen.has(t.category)) {
      seen.add(t.category);
      result.push(t.category);
    }
  }
  return result;
}

/**
 * Find a field target by ID.
 */
export function getFieldTargetById(id: string): FieldTarget | undefined {
  return FIELD_TARGETS.find((t) => t.id === id);
}

/**
 * Validate a string value against a field target's constraints.
 * Returns null if valid, or an error message string.
 */
export function validateFieldValue(target: FieldTarget, value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Value is required';

  if (target.valueType === 'number') {
    const num = Number(trimmed);
    if (isNaN(num)) return 'Must be a valid number';
    if (target.constraints?.min !== undefined && num < target.constraints.min) {
      return `Must be at least ${target.constraints.min}`;
    }
    if (target.constraints?.max !== undefined && num > target.constraints.max) {
      return `Must be at most ${target.constraints.max}`;
    }
  }

  if (target.valueType === 'enum' && target.constraints?.enumValues) {
    if (!target.constraints.enumValues.includes(trimmed)) {
      return `Must be one of: ${target.constraints.enumValues.join(', ')}`;
    }
  }

  return null;
}

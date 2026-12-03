// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { plainMessageError } from '../../lib/jsonTypes';
import type { BaseElement, ContextShadingPart, Element, ElementType } from '../types';

/**
 * Canonical column headers for each tabular geometry CSV section.
 * - **Export:** `ioSlice` imports these lists for `generateCSV` (single header row per section).
 * - **Import:** every canonical column must be present; extra columns are allowed (older files).
 */

type ElementByType<T extends ElementType> = Extract<Element, { type: T }>;
type PromotedPayloadFieldsByType = {
  [T in ElementType]?: readonly (Exclude<keyof ElementByType<T>, keyof BaseElement> & string)[];
};

/**
 * Element fields whose canonical editor owner is the top-level element, but
 * whose Geometry CSV transport is the row's `extra_json` payload.
 *
 * Keep this list deliberately small. Fields with dedicated CSV columns do not
 * belong here, and unlisted `extra_json` fields remain advanced-field data.
 */
export const PROMOTED_EXTRA_JSON_FIELDS = {
  ElectricBattery: [
    'capacity',
    'charge_discharge_efficiency_round_trip',
    'battery_location',
  ],
} as const satisfies PromotedPayloadFieldsByType;

function promotedFieldsFor(type: ElementType): readonly string[] {
  return PROMOTED_EXTRA_JSON_FIELDS[type as keyof typeof PROMOTED_EXTRA_JSON_FIELDS] ?? [];
}

export function encodePromotedExtraJsonFields(element: Element): Record<string, unknown> {
  const extraJson = { ...element.extra_json };
  const elementRecord = element as unknown as Record<string, unknown>;

  for (const field of promotedFieldsFor(element.type)) {
    delete extraJson[field];
    if (elementRecord[field] !== undefined) {
      extraJson[field] = elementRecord[field];
    }
  }

  return extraJson;
}

export function decodePromotedExtraJsonFields(
  type: ElementType,
  payload: Record<string, unknown>,
): {
  promotedFields: Record<string, unknown>;
  advancedExtraJson: Record<string, unknown> | undefined;
} {
  const promotedFields: Record<string, unknown> = {};
  const advancedExtraJson = { ...payload };

  for (const field of promotedFieldsFor(type)) {
    if (Object.prototype.hasOwnProperty.call(advancedExtraJson, field)) {
      promotedFields[field] = advancedExtraJson[field];
      delete advancedExtraJson[field];
    }
  }

  return {
    promotedFields,
    advancedExtraJson: Object.keys(advancedExtraJson).length > 0 ? advancedExtraJson : undefined,
  };
}

export const ZONE_HEADERS_BASE = [
  'Name',
  'Type',
  'volume',
  'floor_area',
  'height',
  'simplified thermal bridging',
] as const;

export const ZONE_HEADERS_FHS = [
  ...ZONE_HEADERS_BASE,
  'livingroom_area',
  'restofdwelling_area',
] as const;

export const EXPECTED_SECTION_HEADERS: Record<string, readonly string[]> = {
  'Exposed Elements': [
    'Name',
    'Zone',
    'Type',
    'area',
    'pitch',
    'width',
    'height',
    'orientation360',
    'base_height',
    'is_unheated_pitched_roof',
    'is_external_door',
    'parent_element',
    'coords',
    'extra_json',
  ],
  'Window Elements': [
    'Name',
    'Zone',
    'Type',
    'area',
    'pitch',
    'width',
    'height',
    'orientation360',
    'base_height',
    'linked_wall',
    'frame_area_fraction',
    'free_area_height',
    'mid_height',
    'max_window_open_area',
    'coords',
    'extra_json',
  ],
  'Window Shading': [
    'Name',
    'Zone',
    'Type',
    'linked_window',
    'depth',
    'height',
    'distance',
    'transparency',
    'base_height',
    'coords',
    'extra_json',
  ],
  Lighting: ['Name', 'Zone', 'efficacy', 'count', 'power', 'base_height', 'coords', 'extra_json'],
  'Ground Elements': [
    'Name',
    'Zone',
    'Type',
    'area',
    'total_area',
    'width',
    'height',
    'perimeter',
    'floor_type',
    'depth_basement_floor',
    'thickness_walls',
    'base_height',
    'parent_element',
    'coords',
    'extra_json',
  ],
  'Non-Exposed Elements': [
    'Name',
    'Zone',
    'Type',
    'area',
    'pitch',
    'width',
    'height',
    'base_height',
    'parent_element',
    'coords',
    'extra_json',
  ],
  'Thermal Bridging Elements': [
    'Name',
    'Zone',
    'Type',
    'heat_transfer_coeff',
    'length',
    'linear_thermal_transmittance',
    'parent_element',
    'coords',
    'extra_json',
  ],
  'Ventilation Systems': [
    'Name',
    'Type',
    'length',
    'duct_type',
    'terminal_type',
    'parent_element',
    'host_element',
    'mid_height_air_flow_path',
    'area_cm2',
    'orientation360',
    'pitch',
    'vent_type',
    'coords',
    'extra_json',
  ],
  'Combustion Appliances': [
    'Name',
    'Type',
    'appliance_type',
    'exhaust_situation',
    'fuel_type',
    'supply_situation',
    'base_height',
    'coords',
    'extra_json',
  ],
  'Water Pipework': ['Name', 'Type', 'length', 'location', 'pipework_type', 'coords', 'extra_json'],
  'Wet Emitters': [
    'Name',
    'Zone',
    'Type',
    'subcategory',
    'area',
    'unit_number',
    'space_heat_system',
    'base_height',
    'coords',
    'extra_json',
  ],
  Appliances: ['Name', 'Type', 'appliancekey', 'base_height', 'coords', 'extra_json'],
  'Hot Water Outlets': [
    'Name',
    'Type',
    'subcategory',
    'flowrate',
    'size',
    'rated_power',
    'allow_low_flowrate',
    'base_height',
    'coords',
    'extra_json',
  ],
  'Context Shading': [
    'Name',
    'Type',
    'shading_type',
    'start_angle',
    'end_angle',
    'distance',
    'parts',
    'height',
    'parent_element',
    'base_height',
    'coords',
    'extra_json',
  ],
  'On-Site Generation': [
    'Name',
    'Type',
    'generation_type',
    'pitch',
    'orientation360',
    'base_height',
    'peak_power',
    'width',
    'height',
    'coords',
    'extra_json',
  ],
  Systems: ['Name', 'Zone', 'Type', 'subcategory', 'system_preset', 'base_height', 'coords', 'extra_json'],
  'Space Labels': ['Name', 'Zone', 'storey', 'room_type', 'coords', 'height_override', 'extra_json'],
};

/** The tabular section that carries each element type whose columns the converter reads per element. */
const ELEMENT_CSV_SECTION: Partial<Record<ElementType, string>> = {
  BuildingElementOpaque: 'Exposed Elements',
  BuildingElementTransparent: 'Window Elements',
  BuildingElementGround: 'Ground Elements',
  BuildingElementAdjacentConditionedSpace: 'Non-Exposed Elements',
  BuildingElementAdjacentUnconditionedSpace_Simple: 'Non-Exposed Elements',
  BuildingElementPartyWall: 'Non-Exposed Elements',
  ThermalBridgeLinear: 'Thermal Bridging Elements',
  ThermalBridgePoint: 'Thermal Bridging Elements',
  MechanicalVentilation: 'Ventilation Systems',
  MechanicalVentilationDuctwork: 'Ventilation Systems',
  Vents: 'Ventilation Systems',
  CombustionAppliances: 'Combustion Appliances',
  WaterPipework: 'Water Pipework',
  OnSiteGeneration: 'On-Site Generation',
};

/**
 * True when `field` has its own column in the element's CSV row. A blank cell there is not filled
 * from the defaults template, so a required value must come from the element itself.
 */
export function isElementCsvColumn(type: ElementType, field: string): boolean {
  const section = ELEMENT_CSV_SECTION[type];
  return !!section && SECTION_COLUMNS.get(section)!.has(field);
}

/** Element types the converter builds from the row alone: no field takes a defaults template value. */
export const ROW_ONLY_ELEMENT_TYPES: ReadonlySet<string> = new Set(['ThermalBridgeLinear', 'ThermalBridgePoint', 'WetEmitter']);

const SECTION_COLUMNS = new Map(Object.entries(EXPECTED_SECTION_HEADERS).map(([section, columns]) => [section, new Set(columns)]));

const SKIP_VALIDATION = new Set(['Test Section']);

/**
 * Canonical columns added after the section first shipped. Treated as optional by the
 * import validator so older CSVs (saved before the column existed) still load. The writer
 * always emits them; ingest falls back to derivation when they're absent.
 */
const ADDITIVE_OPTIONAL_COLUMNS: Record<string, ReadonlySet<string>> = {
  'Non-Exposed Elements': new Set(['base_height', 'coords']),
  'On-Site Generation': new Set(['width', 'height']),
  'Window Shading': new Set(['base_height']),
  Lighting: new Set(['base_height']),
  'Ground Elements': new Set(['base_height', 'total_area']),
  'Ventilation Systems': new Set(['terminal_type', 'host_element', 'coords']),
  'Combustion Appliances': new Set(['base_height']),
  'Wet Emitters': new Set(['space_heat_system', 'base_height']),
  Appliances: new Set(['base_height', 'coords', 'extra_json']),
  'Hot Water Outlets': new Set(['allow_low_flowrate', 'base_height', 'coords', 'extra_json']),
  'Context Shading': new Set(['shading_type', 'start_angle', 'end_angle', 'parts', 'parent_element', 'base_height', 'coords', 'extra_json']),
  'Water Pipework': new Set(['pipework_type']),
  'Thermal Bridging Elements': new Set(['heat_transfer_coeff', 'parent_element', 'coords']),
  Systems: new Set(['Zone', 'Type', 'subcategory', 'system_preset', 'base_height', 'coords', 'extra_json']),
};

const HEADER_ALIASES: Record<string, Record<string, readonly string[]>> = {
  'Context Shading': {
    start_angle: ['start angle'],
    end_angle: ['end angle'],
  },
  Systems: {
    Type: ['system_type'],
  },
};

/** Trimmed header names for lookup (extras allowed vs canonical export). */
function headerNameSet(columnHeaders: string[]): Set<string> {
  return new Set(columnHeaders.map((h) => h.trim()).filter((h) => h.length > 0));
}

/**
 * Import validation: every **canonical** column for the section must appear in the file
 * (order-independent). Extra columns (e.g. older exports) are ignored — ingest reads by name.
 * Current exports stay the single canonical header row from `EXPECTED_SECTION_HEADERS` / Zone helpers.
 */
export function validateGeometrySectionHeaders(sectionName: string, columnHeaders: string[]): void {
  if (SKIP_VALIDATION.has(sectionName)) return;

  const names = headerNameSet(columnHeaders);
  const hasColumnOrAlias = (section: string, canonicalName: string): boolean => {
    if (names.has(canonicalName)) return true;
    const aliases = HEADER_ALIASES[section]?.[canonicalName] ?? [];
    return aliases.some((alias) => names.has(alias));
  };

  if (sectionName === 'Zone') {
    const missingBase = ZONE_HEADERS_BASE.filter((h) => !names.has(h));
    if (missingBase.length > 0) {
      throw plainMessageError(`The Zone section has missing required columns: ${missingBase.join(', ')}. Add them to the file and open it again.`);
    }
    const hasLiving = names.has('livingroom_area');
    const hasRest = names.has('restofdwelling_area');
    if (hasLiving !== hasRest) {
      throw plainMessageError(
        'The Zone section must have both livingroom_area and restofdwelling_area, or neither. Correct the file and open it again.',
      );
    }
    return;
  }

  const canonical = EXPECTED_SECTION_HEADERS[sectionName];
  if (!canonical) {
    throw plainMessageError(`Vulcan does not know the section "${sectionName}". Remove it from the file and open it again.`);
  }
  const optional = ADDITIVE_OPTIONAL_COLUMNS[sectionName];
  const missing = canonical.filter((h) => !hasColumnOrAlias(sectionName, h) && !optional?.has(h));
  if (sectionName === 'Systems') {
    const hasDispatch = ['Type', 'system_type', 'subcategory'].some((h) => names.has(h));
    if (!hasDispatch) {
      missing.push('Type/system_type/subcategory');
    }
  }
  if (missing.length > 0) {
    throw plainMessageError(`The ${sectionName} section has missing required columns: ${missing.join(', ')}. Add them to the file and open it again.`);
  }
}

/** A finite number as the converter parses a cell (Rust f64 syntax); any other text is E055 or a schema type error there. */
export const NUMBER_CELL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * A coords cell as the converter reads it (`parse_coords_points`, E055): points `x,y,z` separated
 * by `|`, where a trailing `|` ends the list. `unreadable` is the first point that is not three
 * numbers; the cell then gives no points.
 */
export function readCoordsCell(cell: string): { points: Array<{ x: number; y: number; z: number }>; unreadable?: string } {
  const text = cell.trim().replace(/\|$/, '');
  if (!text) return { points: [] };
  const points: Array<{ x: number; y: number; z: number }> = [];
  for (const point of text.split('|')) {
    const cells = point.split(',').map((value) => value.trim());
    const values = cells.map((value) => (NUMBER_CELL.test(value) ? Number(value) : NaN));
    if (values.length !== 3 || !values.every(Number.isFinite)) return { points: [], unreadable: point.trim() };
    const [x, y, z] = values;
    points.push({ x, y, z });
  }
  return { points };
}

/** The one wording of a coords cell's fault, as the converter gives it (`coords_message`, E055). */
export function coordsCellMessage(name: string, unreadable: string): string {
  const what = unreadable === '' ? 'an empty point' : `the point '${unreadable}'`;
  return `'${name}' has ${what} in its coordinates, which is not three numbers x,y,z. Correct the point in the file and open the model again.`;
}

/** A Context Shading `parts` cell: `start:end:distance` per part, separated by semicolons. */
export function formatContextShadingPartsCell(parts: readonly ContextShadingPart[] | undefined): string {
  return (parts ?? []).map((part) => `${part.start_angle}:${part.end_angle}:${part.distance}`).join(';');
}

/** The parts a `parts` cell states; undefined for a blank cell, null for one that cannot be read. */
export function parseContextShadingPartsCell(cell: string): ContextShadingPart[] | undefined | null {
  if (cell.trim() === '') return undefined;
  const parts = cell.split(';').map((text) => {
    const values = text.split(':').map((value) => (NUMBER_CELL.test(value.trim()) ? Number(value) : NaN));
    return values.length === 3 && values.every(Number.isFinite)
      ? { start_angle: values[0], end_angle: values[1], distance: values[2] }
      : null;
  });
  return parts.every((part) => part !== null) ? parts as ContextShadingPart[] : null;
}

/** The Context Shading header: `parts` only when an object has parts, so files without them are unchanged. */
export function contextShadingSectionHeaders(withParts: boolean): string[] {
  return EXPECTED_SECTION_HEADERS['Context Shading'].filter((column) => withParts || column !== 'parts');
}

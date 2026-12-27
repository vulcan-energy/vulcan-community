// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import modelFileWords from '../../../../../crates/vulcan-model-transform/src/model_file_words.json';
import { CSV_NAME_COLUMNS } from '../../../../geometry-document/src/geometryCsvSections';
import { plainMessageError } from '../../lib/jsonTypes';
import type { BaseElement, ContextShadingPart, Element, ElementType } from '../types';

/**
 * Canonical column headers for each tabular geometry CSV section.
 * - **Export:** `ioSlice` imports these lists for `generateCSV` (single header row per section).
 * - **Import:** every canonical column must be present; extra columns are allowed, and open keeps
 *   or lists each one (`extraColumnsOnOpen`).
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
  WaterPipework: 'Water Pipework',
  OnSiteGeneration: 'On-Site Generation',
};

/** The tabular section an element of `type` writes its row in. */
export const elementCsvSection = (type: ElementType): string | undefined => ELEMENT_CSV_SECTION[type];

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
 * (order-independent). Extra columns are allowed: open keeps or lists each one (`extraColumnsOnOpen`).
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
 * The sections whose extra column the converter reads as the row's field, as it reads the same
 * key in the row's extra_json: a building element's (a field its type takes), a ventilation
 * system's, a pipe's, an emitter's and a thermal bridge's. The converter reads no other section's
 * extra column.
 */
const FIELD_COLUMN_SECTIONS = new Set(['Exposed Elements', 'Window Elements', 'Ground Elements', 'Non-Exposed Elements',
  'Ventilation Systems', 'Water Pipework', 'Wet Emitters', 'Thermal Bridging Elements']);
/**
 * The sections of building elements: the converter reads an extra column only when it is a field the row's type takes
 * on the target the file pins. Open keeps such a column and checks it once that target's schema is loaded
 * (elementColumnsOnOpen in ioSlice).
 */
export const ELEMENT_SECTIONS: ReadonlySet<string> = new Set(modelFileWords.element_sections);

/** Whether the converter reads a column of this section that Vulcan does not write as the row's field (extraColumnsOnOpen). */
export const readsFieldColumns = (sectionName: string): boolean => FIELD_COLUMN_SECTIONS.has(sectionName);

/** Columns older files carry that nothing reads now (the converter skips them). */
const RETIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  Lighting: ['simplified lighting'],
  'Water Pipework': ['simplified pipework', 'simplified_pipework'],
};

/** The placement columns: where a section has none, its drawing places the row. */
const PLACEMENT_COLUMNS = new Set(['orientation360', 'pitch', 'base_height', 'coords']);

/** The columns of a section the editor reads: its own, and the older names it reads them by. */
function readColumns(sectionName: string): ReadonlySet<string> {
  if (sectionName === 'Zone') return new Set(ZONE_HEADERS_FHS);
  return new Set([...(SECTION_COLUMNS.get(sectionName) ?? []), ...Object.values(HEADER_ALIASES[sectionName] ?? {}).flat()]);
}

/** A cell as the converter types it (vulcan-csv-codec `parse_value`): a finite number, TRUE or FALSE, else text. A name column is always text. */
function typedCell(column: string, value: string): unknown {
  if (CSV_NAME_COLUMNS.has(column)) return value;
  if (NUMBER_CELL.test(value) && Number.isFinite(Number(value))) return Number(value);
  return /^true$/i.test(value) ? true : /^false$/i.test(value) ? false : value;
}

/**
 * What open does with a column Vulcan does not write. A column the converter reads as the row's field
 * (FIELD_COLUMN_SECTIONS) is `kept`: it goes in the row's extra_json, where the converter reads it too. `retired`
 * (RETIRED_COLUMNS) and `placement` (a placement column the section does not have: the drawing places the row) change
 * nothing, so open lists them as updates. `lost`: every other column, and each one of a row whose extra_json is not a
 * JSON object; Save leaves it out, and open lists it. A floor's pitch is lost: the converter reads it from its column only.
 */
export type ExtraColumnFate = 'retired' | 'placement' | 'lost';

/**
 * The cells of a row in columns Vulcan does not write, as open treats them (ExtraColumnFate). `extraJson` is the row's
 * cell with the kept columns, typed as the converter types them; a kept column wins over the same extra_json key, as
 * in the converter. `kept` lists them with the key's value before (`before`, absent when the key was not there): in an
 * element section open checks each against the pinned target's schema. A blank cell states nothing.
 */
export function extraColumnsOnOpen(sectionName: string, row: Readonly<Record<string, string>>): {
  extraJson: string | undefined;
  kept: Array<{ column: string; value: string; before?: { value: unknown } }>;
  dropped: Array<{ column: string; value: string; fate: ExtraColumnFate }>;
} {
  const cell = row.extra_json;
  const read = readColumns(sectionName);
  const retired = new Set(RETIRED_COLUMNS[sectionName] ?? []);
  const cells = Object.entries(row)
    .filter(([column, value]) => column.trim() && !read.has(column) && value?.trim())
    .map(([column, value]) => ({ column, value: value.trim() }));
  if (!cells.length) return { extraJson: cell, kept: [], dropped: [] };
  let extra: unknown;
  try {
    extra = cell?.trim() ? JSON.parse(cell) : {};
  } catch {
    extra = undefined;
  }
  const object = !!extra && typeof extra === 'object' && !Array.isArray(extra) ? extra as Record<string, unknown> : undefined;
  const fate = (column: string): ExtraColumnFate | 'kept' => {
    if (retired.has(column)) return 'retired';
    if (sectionName === 'Ground Elements' && column === 'pitch') return 'lost';
    if (PLACEMENT_COLUMNS.has(column)) return 'placement';
    return FIELD_COLUMN_SECTIONS.has(sectionName) && object ? 'kept' : 'lost';
  };
  const sorted = cells.map((c) => ({ ...c, fate: fate(c.column) }));
  const kept = sorted.filter((c) => c.fate === 'kept');
  return {
    extraJson: kept.length ? JSON.stringify({ ...object, ...Object.fromEntries(kept.map(({ column, value }) => [column, typedCell(column, value)])) }) : cell,
    kept: kept.map(({ column, value }) => ({ column, value, ...(object && column in object ? { before: { value: object[column] } } : {}) })),
    dropped: sorted.flatMap((c) => (c.fate === 'kept' ? [] : [{ column: c.column, value: c.value, fate: c.fate }])),
  };
}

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

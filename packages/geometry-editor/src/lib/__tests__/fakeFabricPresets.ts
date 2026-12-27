// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A stand-in for the host's Rust fabric preset rules (`vulcan-model-transform` `fabric_preset.rs`),
 * for tests of the wiring: the converter's built-in presets, read from its source; a preset's
 * check; an element's construction type, the preset it follows and the values it takes. `fabricPresetParity.test.ts`
 * holds it to the Rust rules' answers (`tests/fixtures/fabric_preset_parity.json`).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { PRESET_FIELDS } from '../elementPresetFields';
import { setFabricPresetRules, type FabricPreset, type FabricPresetRules } from '../fabricPreset';

const source = readFileSync(resolve(__dirname, '../../../../../crates/vulcan-model-transform/src/fabric_preset.rs'), 'utf8');
const start = source.indexOf('r#"[', source.indexOf('BUILT_IN_FABRIC_PRESETS: &str')) + 3;
const BUILT_IN = source.slice(start, source.indexOf(']"#;', start) + 1);
const renamedStart = source.indexOf('r#"[', source.indexOf('RENAMED_FABRIC_PRESETS: &str')) + 3;
const RENAMED = source.slice(renamedStart, source.indexOf(']"#;', renamedStart) + 1);
// HEMIE's age-band defaults (`hemie.rs` `hemie_band_defaults`): the parity table's, which
// `fabric_preset_parity.rs` holds to the Rust catalogue.
const HEMIE_BAND_DEFAULTS = JSON.stringify((JSON.parse(readFileSync(
  resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/fabric_preset_parity.json'), 'utf8',
)) as { catalogue: { hemie_band_defaults: unknown } }).catalogue.hemie_band_defaults);

type Row = 'wall' | 'party_wall' | 'adjacent_wall' | 'internal_wall' | 'roof' | 'door' | 'ground_floor' | 'window';
const ROWS: Row[] = ['wall', 'party_wall', 'adjacent_wall', 'internal_wall', 'roof', 'ground_floor', 'window', 'door'];
const KEYS: Record<Row, string[]> = {
  wall: ['u_value'], party_wall: ['u_value_whole_wall'], adjacent_wall: ['u_value'], internal_wall: ['u_value'], roof: ['u_value'], door: ['u_value'],
  ground_floor: ['thermal_resistance_floor_construction'], window: ['u_value', 'g_value'],
};
// The followed fields come from the editor's own list: the catalogue's equality with Rust's checks it.
const FIELDS: Record<Row, { key: string; at: string }[]> = Object.fromEntries(ROWS.map((row) => [row,
  PRESET_FIELDS[row].filter((field) => field.follow).map(({ key, at }) => ({ key, at }))])) as Record<Row, { key: string; at: string }[]>;
type Kind = [min: number, max: number, minExclusive: boolean, unit: string] | 'text' | 'colour' | 'text_or_number' | 'list'
  | { choice: readonly string[] } | 'angle' | 'parts';
const W = ' W/m²·K';
const RSI = ' m²·K/W';
const VALUES: Record<string, [label: string, kind: Kind]> = {
  u_value: ['U-value', [0, 10, true, W]],
  thermal_resistance_construction: ['thermal resistance', [0, 20, true, RSI]],
  colour: ['colour', 'colour'],
  solar_absorption_coeff: ['solar absorption', [0, 1, false, '']],
  areal_heat_capacity: ['heat capacity per area', 'text_or_number'],
  mass_distribution_class: ['mass distribution', 'text'],
  u_value_whole_wall: ['whole-wall U-value', [0, 10, false, W]],
  thermal_resistance_floor_construction: ['construction resistance', [0, 20, true, RSI]],
  g_value: ['g-value', [0, 1, false, '']],
  free_area_height: ['free area height', [0, 20, true, ' m']],
  frame_area_fraction: ['frame area fraction', [0, 1, false, '']],
  treatment: ['blinds or curtains', 'list'],
  window_sections: ['part that opens', 'list'],
  _vulcan_ui_opening_part: ['part that opens', { choice: ['whole', 'top', 'bottom'] }],
  _vulcan_overheating_opening_style: ['how it opens', { choice: ['side_hung', 'top_hung', 'bottom_hung', 'centre_pivot', 'sash', 'sliding', 'tilt_and_turn'] }],
  _vulcan_overheating_opening_angle: ['opens to', 'angle'],
  _vulcan_width_fraction: ['part width', [0, 1, true, '%']],
  window_part_list: ['parts that open', 'parts'],
  party_wall_cavity_type: ['cavity type', { choice: ['solid', 'unfilled_unsealed', 'unfilled_sealed', 'filled_sealed', 'filled_unsealed'] }],
  party_wall_lining_type: ['lining type', { choice: ['wet_plaster', 'dry_lined'] }],
};
// A value one type names in its own words (`PARTY_R`).
const ROW_VALUES: Partial<Record<Row, Record<string, [label: string, kind: Kind]>>> = {
  party_wall: { thermal_resistance_construction: ['construction resistance', [0, 20, true, RSI]] },
};
// `PART_FIELDS`: what one part that opens in a preset may state (no mid height).
const PART_VALUES: Record<string, [label: string, kind: Kind]> = {
  free_area_height: VALUES.free_area_height!,
  max_window_open_area: ['open area', [0, 20, false, ' m²']],
  _vulcan_ui_opening_part: VALUES._vulcan_ui_opening_part!,
  _vulcan_overheating_opening_style: VALUES._vulcan_overheating_opening_style!,
  _vulcan_overheating_opening_angle: VALUES._vulcan_overheating_opening_angle!,
  _vulcan_width_fraction: VALUES._vulcan_width_fraction!,
};
const LABELS: Record<string, string> = Object.fromEntries(Object.entries(VALUES).map(([key, [label]]) => [key, label]));
const words = (key: string) => (LABELS[key] ? `the ${LABELS[key]}` : `"${key}"`);
const LABEL: Record<Row, string> = {
  wall: 'external wall', party_wall: 'party wall', adjacent_wall: 'wall to unheated space', internal_wall: 'internal wall', roof: 'roof', ground_floor: 'ground floor', window: 'window', door: 'door',
};
const PLURAL: Record<Row, string> = {
  wall: 'external walls', party_wall: 'party walls', adjacent_wall: 'walls to unheated space', internal_wall: 'internal walls', roof: 'roofs', ground_floor: 'ground floors', window: 'windows', door: 'doors',
};
const blocking = (row: Row, key: string): string[] => {
  if (row === 'party_wall' && key === 'u_value_whole_wall') return ['u_value_whole_wall'];
  if (row === 'party_wall' && key === 'party_wall_lining_type') return ['party_wall_lining_type', 'party_wall_cavity_type'];
  if (row === 'ground_floor' && key === 'thermal_resistance_floor_construction') return ['thermal_resistance_floor_construction', 'vulcan_assembly_v1'];
  if (key === 'u_value' || key === 'thermal_resistance_construction') {
    return row === 'window' ? ['u_value', 'thermal_resistance_construction'] : ['u_value', 'thermal_resistance_construction', 'vulcan_assembly_v1'];
  }
  if (key === 'areal_heat_capacity') return ['areal_heat_capacity', 'vulcan_assembly_v1'];
  if (key === 'colour' || key === 'solar_absorption_coeff') return ['colour', 'solar_absorption_coeff'];
  if (key === 'free_area_height') return ['free_area_height', 'window_part_list'];
  if (row === 'window' && key === 'window_part_list') return ['window_part_list', 'free_area_height', 'max_window_open_area'];
  return FIELDS[row].some((field) => field.key === key) ? [key] : [];
};
const ownKeys = (row: Row) => [...new Set(KEYS[row].flatMap((key) => blocking(row, key)))];
const blockingOf = (row: Row) => Object.fromEntries([...new Set(FIELDS[row].flatMap(({ key }) => [key, ...blocking(row, key)]))].map((key) => [key, blocking(row, key)]));

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const nonBlank = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

type Problem = { message: string; reason: string };
const said = (subject: string, reason: string): Problem => ({ message: `${subject}: ${reason}.`, reason });

/** `check_value`: what is wrong with one value; `what` names its holder ("the window"). */
function valueProblem(label: string, kind: Kind, value: unknown, what: string): string | undefined {
  if (Array.isArray(kind)) {
    const [min, max, minExclusive, unit] = kind;
    if (typeof value !== 'number' || !Number.isFinite(value)) return `${what} ${label} is not a number`;
    if (value > max || (minExclusive ? value <= min : value < min)) {
      // With unit "%" the value and its range are shares, shown in %.
      const shown = (n: number) => (unit === '%' ? Math.round(n * 1e8) / 1e6 : n);
      return `${what} ${label} ${shown(value)} is outside ${shown(min)} to ${shown(max)}${unit}`;
    }
    return undefined;
  }
  if (kind === 'parts') {
    if (!Array.isArray(value) || value.length === 0) return `${what} ${label} are not a list of parts`;
    for (const [index, part] of value.entries()) {
      const found = partProblem(part, `${what} opening ${index + 1}`);
      if (found) return found;
    }
    return undefined;
  }
  const fits = kind === 'colour' ? ['Light', 'Intermediate', 'Dark'].includes(value as string)
    : kind === 'text' ? nonBlank(value)
    : kind === 'text_or_number' ? nonBlank(value) || (typeof value === 'number' && Number.isFinite(value) && value > 0)
    : kind === 'angle' ? [10, 20, 30, 40, 50, 60, 70, 80, 90].includes(value as number)
    : kind === 'list' ? Array.isArray(value)
      : typeof value === 'string' && kind.choice.includes(value);
  if (fits) return undefined;
  const should = kind === 'list' ? 'a list' : kind === 'colour' ? 'Light, Intermediate or Dark'
    : kind === 'angle' ? '10 to 90 degrees in steps of 10' : typeof kind === 'object' ? 'a choice Vulcan knows' : 'a value';
  return `${what} ${label} is not ${should}`;
}

/** `check_part`: one part that opens in a window preset's parts. */
function partProblem(part: unknown, what: string): string | undefined {
  if (!isObject(part)) return `${what} is not a part that opens`;
  for (const [key, value] of Object.entries(part)) {
    const entry = PART_VALUES[key];
    if (!entry) return `${what} does not take ${words(key)}`;
    const found = valueProblem(entry[0], entry[1], value, what);
    if (found) return found;
  }
  return undefined;
}

/** `parse_row_values`: the values a preset of `row` holds; `what` names it ("the window"). */
function rowProblem(row: Row, values: unknown, what: string): string | undefined {
  if (!isObject(values)) return `${what} values are not a list of values`;
  for (const [key, value] of Object.entries(values)) {
    if (!FIELDS[row].some((field) => field.key === key)) return `${what} values do not take ${words(key)}`;
    if (key === 'party_wall_cavity_type' && value === 'defined_resistance') {
      return `${what} cavity type cannot be a defined resistance: a preset does not hold the cavity's own resistance`;
    }
    const [label, kind] = ROW_VALUES[row]?.[key] ?? VALUES[key]!;
    const found = valueProblem(label, kind, value, what);
    if (found) return found;
  }
  if ('u_value' in values && 'thermal_resistance_construction' in values) return `${what} values take a U-value or a thermal resistance, not both`;
  if ('party_wall_lining_type' in values && !['filled_unsealed', 'unfilled_sealed', 'unfilled_unsealed'].includes(values.party_wall_cavity_type as string)) {
    return `${what} lining type needs a cavity that takes a lining: unfilled, or filled and unsealed`;
  }
  return undefined;
}

const PRESET_KEYS = ['version', 'id', 'name', 'family', 'values', 'buildUps', 'presets'];
const TYPE_PRESET_KEYS = ['id', 'row', 'name', 'values', 'buildUp', 'copied', 'file'];

/** `parse_type_presets`. */
function presetsProblem(list: unknown): string | undefined {
  if (!Array.isArray(list)) return 'its presets are not a list';
  const seen: { id: string; row: Row; name: string }[] = [];
  for (const [index, entry] of list.entries()) {
    const number = index + 1;
    if (!isObject(entry)) return `preset ${number} in its list is not a preset`;
    const unknown = Object.keys(entry).find((key) => !TYPE_PRESET_KEYS.includes(key));
    if (unknown !== undefined) return `preset ${number} in its list does not take "${unknown}"`;
    if (!nonBlank(entry.name)) return `preset ${number} in its list has no name`;
    const name = entry.name;
    if (!nonBlank(entry.id)) return `the preset ${name} has no id`;
    const rowKey = typeof entry.row === 'string' ? entry.row : '';
    if (!ROWS.includes(rowKey as Row)) return `the preset ${name} is for "${rowKey}", which is not a construction type`;
    const row = rowKey as Row;
    const what = `the ${LABEL[row]} preset ${name}`;
    if (!('values' in entry)) return `${what} has no values`;
    const problem = rowProblem(row, entry.values, what);
    if (problem) return problem;
    if ('buildUp' in entry && typeof entry.buildUp !== 'string') return `the build-up of ${what} is not an assembly id`;
    if ('copied' in entry && !isObject(entry.copied)) return `the values copied once of ${what} are not a list of values`;
    if ('file' in entry && typeof entry.file !== 'string') return `the file of ${what} is not a file name`;
    const sameId = seen.find((other) => other.id === entry.id);
    if (sameId) return `the presets ${name} and ${sameId.name} have the same id`;
    if (seen.some((other) => other.row === row && other.name === name)) return `two ${LABEL[row]} presets are named ${name}`;
    seen.push({ id: entry.id as string, row, name });
  }
  return undefined;
}

function problem(json: unknown, subject: string): Problem | undefined {
  const name = isObject(json) && typeof json.name === 'string' && json.name.trim() ? json.name : undefined;
  if (!name) return said(subject, 'it has no name');
  const preset = json as Json;
  const fail = (text: string) => said(`Fabric preset "${name}"`, text);
  const unknown = Object.keys(preset).find((key) => !PRESET_KEYS.includes(key));
  if (unknown !== undefined) return fail(`it does not take "${unknown}"`);
  let version = 1;
  if ('version' in preset) {
    const v = preset.version;
    if (typeof v === 'number' && Number.isInteger(v) && v > 3) return fail(`it is version ${v}, and this Vulcan reads versions 1 to 3. Update Vulcan`);
    if (v !== 1 && v !== 2 && v !== 3) return fail('its version must be 1, 2 or 3');
    version = v;
  }
  if (preset.family !== 'fhs' && preset.family !== 'epc') return fail('family must be "fhs" or "epc"');
  if (!isObject(preset.values)) return fail('it has no values');
  for (const [row, values] of Object.entries(preset.values)) {
    if (!ROWS.includes(row as Row)) return fail(`"${row}" is not a construction type`);
    const found = rowProblem(row as Row, values, `the ${LABEL[row as Row]}`);
    if (found) return fail(found);
  }
  if ('presets' in preset) {
    if (version < 2) return fail('its presets list needs version 2 or 3');
    const found = presetsProblem(preset.presets);
    if (found) return fail(found);
  }
  return undefined;
}

const check = (text: string): string => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return JSON.stringify(said('Not a fabric preset', 'the text is not JSON'));
  }
  const found = problem(json, 'Not a fabric preset');
  return found ? JSON.stringify(found) : '';
};

const SCHEMA_TYPE: Record<string, string> = {
  Wall: 'BuildingElementOpaque', Roof: 'BuildingElementOpaque', Door: 'BuildingElementOpaque',
  Window: 'BuildingElementTransparent', Floor: 'BuildingElementGround', Basement: 'BuildingElementGround',
  Party: 'BuildingElementAdjacentConditionedSpace', Internal: 'BuildingElementAdjacentConditionedSpace',
};

const pitchOf = (value: unknown): number | undefined => {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const n = Number(value.trim());
  return Number.isFinite(n) ? n : undefined;
};
const isRoofPitch = (deg: number) => Math.abs(deg - 90) >= 1e-3 && Math.abs(deg - 180) >= 1e-3 && deg >= -1e-3 && deg <= 180 + 1e-3;
const isDoor = (value: unknown) => typeof value === 'boolean' ? value
  : typeof value === 'string' ? ['TRUE', '1', 'YES'].includes(value.trim().toUpperCase())
    : typeof value === 'number' && value !== 0;

function rowOf(type: string, el: Json): Row | null {
  switch (SCHEMA_TYPE[type] ?? type) {
    case 'BuildingElementTransparent': return 'window';
    case 'BuildingElementGround': return 'ground_floor';
    case 'BuildingElementPartyWall': return 'party_wall';
    case 'BuildingElementAdjacentConditionedSpace': return 'internal_wall';
    case 'BuildingElementAdjacentUnconditionedSpace_Simple': return 'adjacent_wall';
    case 'BuildingElementOpaque': {
      if (isDoor(el.is_external_door)) return 'door';
      const pitch = pitchOf(el.pitch);
      return pitch !== undefined && isRoofPitch(pitch) ? 'roof' : 'wall';
    }
    default: return null;
  }
}

/** `renamed_built_in`: a renamed built-in, with its old values exactly, is the built-in it became. */
const canonicalJson = (value: unknown): string => JSON.stringify(value, (_key, inner) => (isObject(inner)
  ? Object.fromEntries(Object.keys(inner).sort().map((key) => [key, inner[key]])) : inner));
function renamedBuiltIn(preset: unknown): unknown {
  if (!isObject(preset) || preset.buildUps !== undefined || preset.presets !== undefined) return preset;
  const entry = (JSON.parse(RENAMED) as { from: Json; to: string }[]).find(({ from }) =>
    ['name', 'family', 'values'].every((key) => canonicalJson(from[key]) === canonicalJson(preset[key])));
  return entry ? (JSON.parse(BUILT_IN) as Json[]).find((item) => item.name === entry.to) : preset;
}

const HALF_KEYS = ['thermal_resistance_construction', 'u_value', 'areal_heat_capacity'];
const cellNumber = (value: unknown): number | undefined => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.trim()) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

const element = (presetJson: string | undefined, type: string, elementJson: string): string => {
  const preset = presetJson === undefined ? undefined : renamedBuiltIn(JSON.parse(presetJson) as unknown);
  const error = preset === undefined ? undefined : problem(preset, 'Not a fabric preset');
  if (error) return JSON.stringify({ error: error.message });
  const el = JSON.parse(elementJson) as Json;
  const row = rowOf(type, el);
  if (!row) return 'null';
  const out: Json = { row, preset: null, takes: {}, own_keys: ownKeys(row), blocking: blockingOf(row) };
  if (preset === undefined) return JSON.stringify(out);
  const extra = isObject(el.extra_json) ? el.extra_json : {};
  const stated = (key: string) => [el[key], extra[key]].some((v) => v !== undefined && v !== null && v !== '');
  // `states_own`: a legacy list of airflow divisions states no parts of the window's own.
  const legacyList = (list: unknown) => Array.isArray(list) && list.length > 0
    && list.every((part) => isObject(part) && Object.keys(part).length === 1 && 'mid_height_air_flow_path' in part);
  // A party wall's U-value keeps the preset resistance off unless it means the whole wall.
  const statesOwn = (key: string) => (row === 'party_wall' && key === 'u_value'
    ? stated(key) && (extra.u_value_interpretation ?? el.u_value_interpretation) !== 'whole_wall'
    : stated(key) && !(key === 'window_part_list' && legacyList(extra[key] ?? el[key])));
  const named = nonBlank(extra.preset_id) ? extra.preset_id : undefined;
  const { values: first, presets = [], version } = preset as { values: Record<string, Json>; presets?: { id: string; row: Row; name: string; values: Json }[]; version?: number };
  // Before version 3 the adjacent wall values were the internal walls' too.
  let values: Json = first[row] ?? (row === 'internal_wall' && (version ?? 1) < 3 ? first.adjacent_wall : undefined) ?? {};
  if (named !== undefined) {
    const entry = presets.find((item) => item.id === named);
    const elementName = [el.Name, el.name].find((value) => typeof value === 'string') ?? 'The element';
    if (!entry || entry.row !== row) {
      out.preset = named;
      out.missing = entry
        ? `${elementName} uses the preset ${entry.name}, which is for ${PLURAL[entry.row]}, not ${PLURAL[row]}. Choose a preset for ${PLURAL[row]}.`
        : `${elementName} uses a preset that this model does not have. Give the element its type's first preset in the Fabric tab.`;
      return JSON.stringify(out);
    }
    out.preset = named;
    values = entry.values;
  }
  const takes: Json = Object.fromEntries(Object.entries(values).filter(([key]) => !blocking(row, key).some(statesOwn)));
  // `partition_half`: a wall between heated spaces with half-construction numbers of its own takes no preset
  // number for them (`half_number`); a heat capacity class joins them.
  const number = (key: string) => typeof ([el[key], extra[key]].find((v) => v !== undefined && v !== null && v !== '')) === 'number';
  if ((SCHEMA_TYPE[type] ?? type) === 'BuildingElementAdjacentConditionedSpace' && !stated('construction_basis') && HALF_KEYS.some(number)) {
    for (const key of HALF_KEYS) if (typeof takes[key] === 'number') delete takes[key];
  }
  const height = cellNumber(el.height);
  if (typeof takes.free_area_height === 'number' && height !== undefined && takes.free_area_height > height) takes.free_area_height = height;
  out.takes = takes;
  return JSON.stringify(out);
};

export const fakeFabricPresetRules: FabricPresetRules = {
  presets: () => `{"built_in":${BUILT_IN},"keys":${JSON.stringify(KEYS)},"fields":${JSON.stringify(FIELDS)},"labels":${JSON.stringify(LABELS)},"renamed":${RENAMED},"hemie_band_defaults":${HEMIE_BAND_DEFAULTS}}`,
  check,
  element,
  // `ModelProfile::fabric_preset_family`, none in the HEMIE form.
  family: (profile, hemieForm) => (hemieForm ? '' : profile === 'epc' ? 'epc' : 'fhs'),
};

/** The stand-in as a converter WASM exports it (registerFabricPresetRules), for a test of a host that registers it. */
export const fakeFabricPresetExports = {
  fabric_presets: fakeFabricPresetRules.presets,
  fabric_preset_check: fakeFabricPresetRules.check,
  fabric_preset_element: fakeFabricPresetRules.element,
  fabric_preset_family: fakeFabricPresetRules.family,
};

/** Registers the stand-in for the test file (`beforeAll`), and removes it after (`afterAll`). */
export function registerFakeFabricPresets(): void {
  beforeAll(() => setFabricPresetRules(fakeFabricPresetRules));
  afterAll(() => setFabricPresetRules(null));
}

/**
 * Fabric values a model's own first preset states. The defaults file gives none (they are design
 * facts), so a test of how a preset's values show, save and apply sets these as the preset's values.
 */
export const STATED_FABRIC_VALUES = {
  wall: { u_value: 0.18 }, roof: { u_value: 0.11 }, door: { u_value: 1 }, window: { u_value: 1.2, g_value: 0.75 },
  ground_floor: { thermal_resistance_floor_construction: 6.12 }, adjacent_wall: { u_value: 0.18 }, internal_wall: { u_value: 0.15 },
};
/** The model's first preset with those values. */
export const statedFabricPreset = (): FabricPreset => ({ name: 'Standard template', family: 'fhs', version: 3, values: STATED_FABRIC_VALUES });

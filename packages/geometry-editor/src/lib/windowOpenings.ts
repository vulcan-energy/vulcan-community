// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  GeometrySchemaMode,
  GeometrySchemaPort,
} from '../../../geometry-editor-host/src/schemaPort';
import type { Element, WindowShading } from '../geometry/types';
import { roundFloatNoise, roundToTwoDecimals } from '../geometry/constants';
import { unwrapNullableSchema } from './schemaShape';
import { dereferenceSchemaNodeInRoot } from './subschemaCache';
import { openNoticeToCheck } from './openNoticeLine';
import {
  OPENING_ANGLE_KEY,
  OPENING_STYLE_KEY,
  OPENING_STYLES,
  WIDTH_FRACTION_KEY,
  isHingedStyle,
  isOldRuleOpenArea,
  tableOpenArea,
  type NoTableOpenArea,
  type OpeningStyle,
  type TableOpenArea,
} from './windowOpenArea';

export type WindowOpeningField = 'free_area_height' | 'mid_height' | 'max_window_open_area';
export type WindowOpeningRow = Partial<Record<WindowOpeningField, number>>;

/**
 * What the a8/a9 converter (`map_window` in `vulcan-model-transform`) will do with a window.
 * `needs_input` and `repair` both stop the run; `repair` means the list itself is the problem.
 */
export type WindowOpenings =
  | { kind: 'rows'; source: 'columns' | 'legacy' | 'parts'; rows: WindowOpeningRow[] }
  | { kind: 'closed' }
  | { kind: 'needs_input'; missing: WindowOpeningField[]; row: WindowOpeningRow }
  | {
      kind: 'repair';
      reason: 'incomplete_parts' | 'conflicting_heights' | 'unsupported_list';
      partIssues: string[];
    };

export type WindowOpeningSource = Readonly<Record<string, unknown>>;
export type WindowOpeningPatch = Partial<Record<WindowOpeningField, number | ''>> & {
  extra_json?: Record<string, unknown>;
};

const OPENING_FIELDS: readonly WindowOpeningField[] = ['free_area_height', 'mid_height', 'max_window_open_area'];
const LEGACY_KEY = 'mid_height_air_flow_path';
const PART_FIELD_LABELS: Record<WindowOpeningField, string> = {
  free_area_height: 'free height',
  mid_height: 'mid height',
  max_window_open_area: 'open area',
};

const REPAIR_MESSAGES = {
  conflicting_heights:
    'The window parts have different heights. This HEM version needs one opening, or parts with their own free height and open area.',
  unsupported_list: 'The window part list has entries this HEM version cannot use.',
} as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const finite = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** The converter's `field()`: a non-blank column first, then `extra_json`. */
function sourceField(row: WindowOpeningSource, key: string): unknown {
  const direct = row[key];
  if (direct !== undefined && direct !== null && direct !== '') return direct;
  return isRecord(row.extra_json) ? row.extra_json[key] : undefined;
}

const columnNumber = (row: WindowOpeningSource, key: WindowOpeningField): number | undefined =>
  finite(sourceField(row, key));

const legacyHeight = (entry: unknown): number | undefined =>
  isRecord(entry) && Object.keys(entry).length === 1 ? finite(entry[LEGACY_KEY]) : undefined;

/** A list entry that carries a physical-opening field, even when it also holds other keys. */
export const isPhysicalPart = (entry: unknown): boolean =>
  isRecord(entry) && OPENING_FIELDS.some((key) => key in entry);

/** A part's `_`-prefixed keys are host metadata (how it opens, say); the converter drops them. */
const isPartMetadataKey = (key: string): boolean => key.startsWith('_');

const hasOnlyPartFields = (entry: unknown): entry is Record<string, unknown> =>
  isRecord(entry) && Object.keys(entry).every((key) => OPENING_FIELDS.includes(key as WindowOpeningField) || isPartMetadataKey(key));

function isConsistentLegacy(parts: unknown): parts is unknown[] {
  if (!Array.isArray(parts) || parts.length === 0) return false;
  const first = legacyHeight(parts[0]);
  if (first === undefined) return false;
  return parts.every((part) => {
    const height = legacyHeight(part);
    return height !== undefined && Math.abs(height - first) < 1e-9;
  });
}

const isLegacyDivisions = (parts: unknown): boolean =>
  Array.isArray(parts) && parts.length > 0 && parts.every((part) => legacyHeight(part) !== undefined);

/**
 * Ordered list of the opening fields a value does not usably supply. HEM requires mid height > 0. A blank open area
 * with How it opens chosen is the converter's to work out (Approved Document O), so it is not missing; a blank mid
 * height is the converter's too (from the drawing and the part that opens).
 */
function missingFields(row: WindowOpeningRow, choice: OpeningChoice): WindowOpeningField[] {
  return OPENING_FIELDS.filter((key) => {
    const value = row[key];
    if (key === 'mid_height') return value !== undefined && value <= 0;
    if (key === 'max_window_open_area' && value === undefined) return !choice.style;
    return value === undefined;
  });
}

function partRow(part: Record<string, unknown>): WindowOpeningRow {
  const row: WindowOpeningRow = {};
  for (const key of OPENING_FIELDS) {
    const value = finite(part[key]);
    if (value !== undefined) row[key] = value;
  }
  return row;
}

/** A row with the open area the run takes for a blank one: the table value, when the tables give one. */
function withTableArea(row: WindowOpeningRow, choice: OpeningChoice, windowWidth: number | undefined, parts: number): WindowOpeningRow {
  if (row.max_window_open_area !== undefined || !choice.style) return row;
  const table = openingTableArea(choice, { windowWidth, freeHeight: row.free_area_height, parts });
  return table && 'areaM2' in table ? { ...row, max_window_open_area: table.areaM2 } : row;
}

function joinLabels(labels: string[]): string {
  if (labels.length < 2) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

function classifyColumns(
  row: WindowOpeningSource,
  midpoint: number | undefined,
  source: 'columns' | 'legacy',
): WindowOpenings {
  const opening: WindowOpeningRow = {
    ...partRow({
      free_area_height: columnNumber(row, 'free_area_height'),
      max_window_open_area: columnNumber(row, 'max_window_open_area'),
    }),
    ...(midpoint === undefined ? {} : { mid_height: midpoint }),
  };
  // The converter closes any window with area 0. Older saves wrote 0 automatically while the
  // free height was still blank, so that pair asks for input instead of reading as fixed glazing.
  if (opening.max_window_open_area === 0 && opening.free_area_height !== undefined) return { kind: 'closed' };
  const choice = windowOpeningChoice(row);
  const missing = missingFields(opening, choice);
  return missing.length > 0
    ? { kind: 'needs_input', missing, row: opening }
    : { kind: 'rows', source, rows: [withTableArea(opening, choice, finite(row.width), 1)] };
}

const partMissing = (part: unknown) => missingFields(partRow(part as Record<string, unknown>), openingChoiceOf(part));

/** The fields each of a window's parts lacks, by the part's position. */
export function missingPartFields(row: WindowOpeningSource): Array<{ index: number; field: WindowOpeningField; value: unknown }> {
  const parts = sourceField(row, 'window_part_list');
  return !Array.isArray(parts) ? [] : parts.flatMap((part, index) => partMissing(part).map((field) => ({ index, field, value: part[field] })));
}

/**
 * What the converter does with the window's openings. A row's open area is the run's: the stated one, else the
 * Approved Document O value for the opening's choice (`openingTableArea`) when the tables give one. Read a value the
 * window states itself with `statedOpeningValues`.
 */
export function classifyWindowOpenings(row: WindowOpeningSource): WindowOpenings {
  const parts = sourceField(row, 'window_part_list');
  if (parts === undefined) return classifyColumns(row, columnNumber(row, 'mid_height'), 'columns');
  if (!Array.isArray(parts)) return { kind: 'repair', reason: 'unsupported_list', partIssues: [] };
  if (parts.length === 0) return { kind: 'closed' };

  if (parts.every((part) => isRecord(part) && partMissing(part).length === 0)) {
    return {
      kind: 'rows',
      source: 'parts',
      rows: parts.map((part) => withTableArea(partRow(part as Record<string, unknown>), openingChoiceOf(part), finite(row.width), parts.length)),
    };
  }
  if (isConsistentLegacy(parts)) return classifyColumns(row, legacyHeight(parts[0]), 'legacy');
  if (isLegacyDivisions(parts)) return { kind: 'repair', reason: 'conflicting_heights', partIssues: [] };
  if (parts.every(hasOnlyPartFields)) {
    const partIssues = parts.flatMap((part, index) => {
      const missing = partMissing(part);
      return missing.length === 0
        ? []
        : [`Part ${index + 1} needs ${joinLabels(missing.map((key) => PART_FIELD_LABELS[key]))}`];
    });
    return { kind: 'repair', reason: 'incomplete_parts', partIssues };
  }
  return { kind: 'repair', reason: 'unsupported_list', partIssues: [] };
}

/** Which part of a single-opening window opens. Editor-only: the converter drops `_` keys. */
export type WindowOpeningPart = 'whole' | 'top' | 'bottom';

/** The parts of a window that can open, as the window form and a part's row name them. */
export const WINDOW_OPENING_PART_OPTIONS: Array<{ value: WindowOpeningPart; label: string }> = [
  { value: 'whole', label: 'Whole' },
  { value: 'top', label: 'Top' },
  { value: 'bottom', label: 'Bottom' },
];
/** Part that opens on a target that takes a window with no part that opens. */
export const WINDOW_OPENING_CHOICES: Array<{ value: WindowOpeningPart | 'fixed'; label: string }> = [...WINDOW_OPENING_PART_OPTIONS, { value: 'fixed', label: 'Fixed' }];
export const WINDOW_OPENING_PART_KEY = '_vulcan_ui_opening_part';

/** What the assessor chose for one opening: the part that opens, how it opens, how far, and its share of the window width. */
export type OpeningChoice = Readonly<{ part: WindowOpeningPart; style?: OpeningStyle; angle?: number; share?: number }>;

/** The keys of an opening's choice: on the window for its one opening, on each part for itself. */
export const OPENING_CHOICE_KEYS: readonly string[] = [WINDOW_OPENING_PART_KEY, OPENING_STYLE_KEY, OPENING_ANGLE_KEY, WIDTH_FRACTION_KEY];

/** The one reader of an opening's choice: from a window's `extra_json` (its one opening) or from a part. */
export function openingChoiceOf(holder: unknown): OpeningChoice {
  const record = isRecord(holder) ? holder : {};
  const part = record[WINDOW_OPENING_PART_KEY];
  const style = record[OPENING_STYLE_KEY];
  const angle = finite(record[OPENING_ANGLE_KEY]);
  const share = finite(record[WIDTH_FRACTION_KEY]);
  return {
    part: part === 'top' || part === 'bottom' ? part : 'whole',
    ...(OPENING_STYLES.some((option) => option.value === style) ? { style: style as OpeningStyle } : {}),
    ...(angle === undefined ? {} : { angle }),
    ...(share === undefined ? {} : { share }),
  };
}

/** The choice of a window's one opening. */
export const windowOpeningChoice = (row: WindowOpeningSource): OpeningChoice => openingChoiceOf(row.extra_json);

/** An opening's width in metres: its share of the window width (blank: the equal share of `parts`), to 2 decimals. */
export function openingWidth(choice: OpeningChoice, windowWidth: number | undefined, parts = 1): number | undefined {
  if (windowWidth === undefined || !Number.isFinite(windowWidth) || windowWidth <= 0) return undefined;
  return roundToTwoDecimals((choice.share ?? 1 / Math.max(parts, 1)) * windowWidth);
}

/**
 * The open area Approved Document O gives an opening (`tableOpenArea`), from its choice, its width (its share of the
 * window width) and its free area height. Null when the host has not registered the rule. Every editor reader of the
 * table value calls this.
 */
export function openingTableArea(
  choice: OpeningChoice,
  { windowWidth, freeHeight, parts = 1 }: { windowWidth: number | undefined; freeHeight: number | undefined; parts?: number },
): TableOpenArea | NoTableOpenArea | null {
  return tableOpenArea({
    style: choice.style,
    angle: choice.style && isHingedStyle(choice.style) ? choice.angle : undefined,
    widthM: openingWidth(choice, windowWidth, parts),
    heightM: freeHeight,
  });
}

/**
 * True when a stated open area is the one an earlier Vulcan wrote as width × free area height (the converter's check,
 * `isOldRuleOpenArea`) and the opening states no How it opens: the open fix lists it, and choosing How it opens clears
 * it so the table value runs. A part is checked against its own width and the whole window's (`windowWidth`): "Add
 * opening" once copied the window's value into part 1.
 */
export function openAreaIsOldRule(
  open: number | undefined,
  choice: OpeningChoice,
  { width, height, freeHeight, windowWidth }: { width: number | undefined; height: number | undefined; freeHeight: number | undefined; windowWidth?: number },
): boolean {
  if (choice.style || open === undefined || freeHeight === undefined) return false;
  const widthsM = [width, windowWidth].filter((value): value is number => value !== undefined && value > 0);
  if (!widthsM.length) return false;
  return isOldRuleOpenArea({ areaM2: open, freeM: freeHeight, heightM: height, widthsM });
}

/** True when the window has one opening: no list, or a list of one entry. */
export function windowHasSingleOpening(row: WindowOpeningSource): boolean {
  const parts = sourceField(row, 'window_part_list');
  return parts === undefined || (Array.isArray(parts) && parts.length === 1);
}

/** The window's stated part. A window without the key, or with several openings, opens whole. */
export function windowOpeningPart(row: WindowOpeningSource): WindowOpeningPart {
  const stated = isRecord(row.extra_json) ? row.extra_json[WINDOW_OPENING_PART_KEY] : undefined;
  return (stated === 'top' || stated === 'bottom') && windowHasSingleOpening(row) ? stated : 'whole';
}

/** The free height the window runs: one physical part's own, else the column. */
export function windowOpeningFreeHeight(row: WindowOpeningSource): number | undefined {
  const parts = sourceField(row, 'window_part_list');
  return Array.isArray(parts) && parts.length === 1 && isPhysicalPart(parts[0])
    ? finite((parts[0] as Record<string, unknown>).free_area_height)
    : columnNumber(row, 'free_area_height');
}

/**
 * The values a window's one opening states itself, where the converter reads them: one physical part's, else the
 * columns (with a consistent legacy list's mid height). Never the table value the run works out for a blank open area.
 */
export function statedOpeningValues(row: WindowOpeningSource): WindowOpeningRow {
  const parts = sourceField(row, 'window_part_list');
  if (Array.isArray(parts) && parts.length === 1 && isPhysicalPart(parts[0])) return partRow(parts[0] as Record<string, unknown>);
  const mid = isConsistentLegacy(parts) ? legacyHeight(parts[0]) : columnNumber(row, 'mid_height');
  return partRow({
    free_area_height: columnNumber(row, 'free_area_height'),
    mid_height: mid,
    max_window_open_area: columnNumber(row, 'max_window_open_area'),
  });
}

/**
 * The open notice's lines for saved open areas to check, one per window: an opening with no How it opens whose open
 * area is the one an earlier Vulcan wrote (`openAreaIsOldRule`). The value stays and the run still goes, with the
 * converter's warning, until How it opens is chosen. A typed value is not listed. Not on a target with construction
 * bands (HEM:EPC's existing buildings take no open area).
 */
export function openAreasToCheck(elements: readonly Element[]): string[] {
  return elements.flatMap((element) => {
    if (element?.type !== 'BuildingElementTransparent') return [];
    const row = element as unknown as WindowOpeningSource;
    const [width, height] = [finite(row.width), finite(row.height)];
    const parts = sourceField(row, 'window_part_list');
    const openings: { area?: number; choice: OpeningChoice; width?: number; free?: number }[] = windowOpeningsUseTable(row)
      ? (parts as unknown[]).map((part) => {
        const choice = openingChoiceOf(part);
        return { area: finite(readRecord(part).max_window_open_area), choice, width: openingWidth(choice, width, (parts as unknown[]).length), free: finite(readRecord(part).free_area_height) };
      })
      : [{ area: statedOpeningValues(row).max_window_open_area, choice: windowOpeningChoice(row), width, free: statedOpeningValues(row).free_area_height }];
    const old = openings.filter((opening) => openAreaIsOldRule(opening.area, opening.choice, { width: opening.width, height, freeHeight: opening.free, windowWidth: width }));
    if (!old.length) return [];
    return [openNoticeToCheck({
      what: `${element.name} open area`,
      value: `${old.map((opening) => formatArea(opening.area!)).join(', ')} m²`,
      action: 'choose how it opens',
      why: 'Vulcan now takes the open area from Approved Document O',
    })];
  });
}

const readRecord = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const formatArea = (value: number) => String(Math.round(value * 100) / 100);

/** `extra_json` stating the part; Whole removes the key, so the window is as it was. */
export function withWindowOpeningPart(row: WindowOpeningSource, part: WindowOpeningPart): Record<string, unknown> {
  const extra = isRecord(row.extra_json) ? { ...row.extra_json } : {};
  if (part === 'whole') delete extra[WINDOW_OPENING_PART_KEY];
  else extra[WINDOW_OPENING_PART_KEY] = part;
  return extra;
}

/** One sentence per problem, for a form message or a validation issue. */
export function windowOpeningRepairMessages(openings: Extract<WindowOpenings, { kind: 'repair' }>): string[] {
  return openings.reason === 'incomplete_parts' ? openings.partIssues : [REPAIR_MESSAGES[openings.reason]];
}

/**
 * `true` when the active schema's parts are physical openings (a8/a9), `false` for numerical
 * airflow divisions (a7, Core), and `null` when no schema can say.
 */
export function windowPartsArePhysical(
  schemaPort: GeometrySchemaPort,
  mode: GeometrySchemaMode,
): boolean | null {
  if (schemaPort.availability !== 'available') return null;
  const subschema = schemaPort.getElementSubschema(mode, 'BuildingElementTransparent');
  const list = isRecord(subschema?.properties) ? subschema.properties.window_part_list : undefined;
  if (!isRecord(list)) return null;
  const resolved = dereferenceSchemaNodeInRoot(list, schemaPort.getRootSchema(mode) ?? subschema);
  const items = isRecord(resolved) ? unwrapNullableSchema(resolved).items : undefined;
  return isRecord(items) && isRecord(items.properties) ? !(LEGACY_KEY in items.properties) : null;
}

/** Window Shading types as a person reads them, by CSV spelling. */
export const WINDOW_SHADING_TYPE_LABELS: Readonly<Record<WindowShading['shading_type'], string>> = {
  object: 'Obstacle',
  overhang: 'Overhang',
  sidefinleft: 'Left side fin',
  sidefinright: 'Right side fin',
  reveal: 'Reveal',
};

/**
 * Window Shading `Type` values the target's window `shading` accepts, in CSV spelling (the CSV
 * writes the schema's `obstacle` as `object`), or `null` with no schema. A schema that lists one
 * shape per type (`items.anyOf`) gives the union. An existing building keeps its reveals: the
 * EPC conversion leaves them out with a run notice, and overheating reads them.
 */
export function allowedWindowShadingTypes(
  schemaPort: GeometrySchemaPort,
  mode: GeometrySchemaMode,
): readonly WindowShading['shading_type'][] | null {
  if (schemaPort.availability !== 'available') return null;
  const subschema = schemaPort.getElementSubschema(mode, 'BuildingElementTransparent');
  const shading = isRecord(subschema?.properties) ? subschema.properties.shading : undefined;
  if (!isRecord(shading)) return null;
  const root = schemaPort.getRootSchema(mode) ?? subschema;
  const resolved = dereferenceSchemaNodeInRoot(shading, root);
  const items = isRecord(resolved) ? unwrapNullableSchema(resolved).items : undefined;
  const shapes = isRecord(items) && Array.isArray(items.anyOf) ? items.anyOf : [items];
  const values = new Set<unknown>();
  for (const shape of shapes) {
    const props = isRecord(shape) && isRecord(shape.properties) ? shape.properties : undefined;
    const type = props ? dereferenceSchemaNodeInRoot(props.type, root) : undefined;
    if (!isRecord(type)) continue;
    if (Array.isArray(type.enum)) type.enum.forEach((value) => values.add(value));
    else if (type.const !== undefined) values.add(type.const);
  }
  if (values.size === 0) return null;
  return [...values].map((value) => (value === 'obstacle' ? 'object' : value) as WindowShading['shading_type']);
}

/** True when part-level rows, not the three main-form inputs, are the place to edit the openings. */
export function windowOpeningsUseTable(row: WindowOpeningSource): boolean {
  const parts = sourceField(row, 'window_part_list');
  return Array.isArray(parts) && parts.length >= 2 && parts.every(hasOnlyPartFields);
}

function extraJsonWithHeight(row: WindowOpeningSource, height: number | undefined): Record<string, unknown> {
  const extra = isRecord(row.extra_json) ? { ...row.extra_json } : {};
  if (height === undefined) delete extra.window_part_list;
  else extra.window_part_list = [{ [LEGACY_KEY]: height }];
  return extra;
}

/** The one-opening normal form: the given values in the columns, one legacy entry in the list. */
function buildSingleOpeningPatch(
  row: WindowOpeningSource,
  opening: WindowOpeningRow,
): WindowOpeningPatch {
  const patch: WindowOpeningPatch = {};
  for (const key of OPENING_FIELDS) {
    if (opening[key] !== undefined) patch[key] = opening[key];
  }
  patch.extra_json = extraJsonWithHeight(row, opening.mid_height ?? columnNumber(row, 'mid_height'));
  return patch;
}

/**
 * The one opening left when a list goes down to one replaces the window's: a value it leaves blank is cleared.
 * Its host metadata moves onto the window, where a single opening keeps it.
 */
export function buildRemainingOpeningPatch(
  row: WindowOpeningSource,
  opening: WindowOpeningRow & Record<string, unknown>,
): WindowOpeningPatch {
  const patch: WindowOpeningPatch = {};
  for (const key of OPENING_FIELDS) patch[key] = opening[key] ?? '';
  const metadata = Object.fromEntries(Object.entries(opening).filter(([key]) => isPartMetadataKey(key)));
  patch.extra_json = { ...extraJsonWithHeight(row, opening.mid_height), ...metadata };
  return patch;
}

/** How many parts the window's part list holds, read where the classifier reads it (a direct field, else `extra_json`). */
export function windowPartCount(row: WindowOpeningSource): number {
  const parts = sourceField(row, 'window_part_list');
  return Array.isArray(parts) ? parts.length : 0;
}

/** What Convert to a single opening keeps and removes, as its control and its fix's notice say it. */
export const singleOpeningNote = (partCount: number): string =>
  `Part 1 becomes the whole window opening.${partCount > 1 ? ` ${partCount - 1} other ${partCount === 2 ? 'part is' : 'parts are'} removed.` : ''}`;

/** Keep part 1 for physical parts; for legacy divisions keep the window's mid height. */
export function buildConvertToSingleOpeningPatch(row: WindowOpeningSource): WindowOpeningPatch {
  const parts = sourceField(row, 'window_part_list');
  const first = Array.isArray(parts) ? parts.find(isPhysicalPart) : undefined;
  if (isRecord(first)) return buildSingleOpeningPatch(row, partRow(first));
  const height = columnNumber(row, 'mid_height') ?? (Array.isArray(parts) ? legacyHeight(parts[0]) : undefined);
  return buildSingleOpeningPatch(row, height === undefined ? {} : { mid_height: height });
}

/** a8/a9 write for one main-form input. Only the edited column moves unless the list must be rewritten. */
export function buildWindowOpeningFieldPatch(
  row: WindowOpeningSource,
  field: WindowOpeningField,
  value: number | '',
): WindowOpeningPatch {
  const edited = finite(value);
  const parts = sourceField(row, 'window_part_list');
  const patch: WindowOpeningPatch = { [field]: value };

  if (Array.isArray(parts) && parts.length === 1 && isPhysicalPart(parts[0]) && hasOnlyPartFields(parts[0])) {
    const opening = { ...partRow(parts[0]), [field]: edited };
    return {
      ...buildSingleOpeningPatch(row, opening),
      ...patch,
      extra_json: extraJsonWithHeight(row, opening.mid_height),
    };
  }
  if (isConsistentLegacy(parts)) {
    if (field !== 'mid_height') return patch;
    if (edited === undefined) return { ...patch, extra_json: extraJsonWithHeight(row, undefined) };
    return {
      ...patch,
      extra_json: {
        ...(row.extra_json as Record<string, unknown>),
        window_part_list: parts.map(() => ({ [LEGACY_KEY]: edited })),
      },
    };
  }
  if (isLegacyDivisions(parts) && field !== 'mid_height') return patch;

  const height = field === 'mid_height' ? edited : columnNumber(row, 'mid_height');
  if (parts === undefined && height === undefined) return patch;
  return { ...patch, extra_json: extraJsonWithHeight(row, height) };
}

/**
 * Adds a second opening. A closed window becomes one opening that the main form can complete. The window's one
 * opening becomes part 1 and takes `openingKeys` (host keys that describe that opening) off the window; the new part
 * starts empty. The reverse of buildRemainingOpeningPatch.
 */
export function buildAddWindowOpeningPatch(row: WindowOpeningSource, openingKeys: readonly string[] = []): WindowOpeningPatch {
  const openings = classifyWindowOpenings(row);
  if (openings.kind === 'closed') {
    return {
      ...(columnNumber(row, 'max_window_open_area') === 0 ? { max_window_open_area: '' as const } : {}),
      ...buildSingleOpeningPatch(row, {}),
    };
  }
  const parts = sourceField(row, 'window_part_list');
  // What the window states itself: a table value the run works out stays the converter's to work out for part 1.
  const first = openings.kind !== 'repair'
    ? statedOpeningValues(row)
    : Array.isArray(parts) && parts.length === 1 && hasOnlyPartFields(parts[0]) ? partRow(parts[0]) : {};
  const extra: Record<string, unknown> = { ...(isRecord(row.extra_json) ? row.extra_json : {}) };
  const moved: Record<string, unknown> = {};
  for (const key of new Set([...OPENING_CHOICE_KEYS, ...openingKeys])) {
    if (!(key in extra)) continue;
    moved[key] = extra[key];
    delete extra[key];
  }
  return { extra_json: { ...extra, window_part_list: [{ ...first, ...moved }, {}] } };
}

/**
 * Sets one key of a window's one-opening choice (`OPENING_CHOICE_KEYS`; undefined takes it out, so a preset's shows
 * again). Choosing How it opens also clears an open area an earlier Vulcan wrote as width × free area height
 * (`openAreaIsOldRule`), in the same patch, so the table value runs. A typed open area stays.
 */
export function buildOpeningChoicePatch(row: WindowOpeningSource, key: string, value: unknown): WindowOpeningPatch {
  const stated = statedOpeningValues(row);
  const oldRule = key === OPENING_STYLE_KEY && value !== undefined && openAreaIsOldRule(stated.max_window_open_area, windowOpeningChoice(row),
    { width: finite(row.width), height: finite(row.height), freeHeight: stated.free_area_height });
  const cleared: WindowOpeningPatch = oldRule ? buildWindowOpeningFieldPatch(row, 'max_window_open_area', '') : {};
  const extra = { ...(cleared.extra_json ?? (isRecord(row.extra_json) ? row.extra_json : {})) };
  if (value === undefined) delete extra[key];
  else extra[key] = value;
  return { ...cleared, extra_json: extra };
}

/**
 * A part of a window with several openings, with How it opens set (undefined takes it out). As on a window with one
 * opening (`buildOpeningChoicePatch`), choosing it also clears an open area an earlier Vulcan wrote as width × free area
 * height, against the part's width or the whole window's, so the table value runs. A typed open area stays.
 */
export function partWithOpeningStyle(
  part: unknown,
  style: OpeningStyle | undefined,
  { partWidth, windowWidth, height }: { partWidth: number | undefined; windowWidth: number | undefined; height: number | undefined },
): Record<string, unknown> {
  const row: Record<string, unknown> = isRecord(part) ? { ...part } : {};
  const oldRule = style !== undefined && openAreaIsOldRule(finite(row.max_window_open_area), openingChoiceOf(row),
    { width: partWidth, height, freeHeight: finite(row.free_area_height), windowWidth });
  if (oldRule) delete row.max_window_open_area;
  if (style === undefined) delete row[OPENING_STYLE_KEY];
  else row[OPENING_STYLE_KEY] = style;
  return row;
}

/** A list that still follows the window's mid height keeps following it. */
export function syncWindowPartListToMidHeight(
  row: WindowOpeningSource,
  previousMidHeight: number,
  nextMidHeight: number,
): Record<string, unknown> | null {
  const parts = sourceField(row, 'window_part_list');
  if (!isConsistentLegacy(parts) || Math.abs(legacyHeight(parts[0])! - previousMidHeight) > 0.005) return null;
  return {
    ...(row.extra_json as Record<string, unknown>),
    window_part_list: parts.map(() => ({ [LEGACY_KEY]: nextMidHeight })),
  };
}

/** Windows a bulk column edit cannot safely reach. On a7 only physical parts stop it. */
export function windowOpeningBulkEditBlocked(row: WindowOpeningSource, physical: boolean | null): boolean {
  const openings = classifyWindowOpenings(row);
  if (openings.kind === 'rows' && openings.source === 'parts') return true;
  if (physical !== true) return false;
  const parts = sourceField(row, 'window_part_list');
  return openings.kind === 'repair' || (Array.isArray(parts) && parts.length === 0);
}

/** A window whose parts this target cannot run, or that needs input or repair, has nothing to copy. */
export function windowPartsCopyBlocked(row: WindowOpeningSource, physical: boolean | null): boolean {
  const openings = classifyWindowOpenings(row);
  if (physical === true) return openings.kind !== 'rows';
  if (openings.kind === 'repair') return openings.reason !== 'conflicting_heights';
  return physical === false && openings.kind === 'rows' && openings.source === 'parts';
}

/** The values a copied a8/a9 single opening states (a table value is the target window's own to work out). Blocked sources have none. */
export function windowPartsCopyColumns(row: WindowOpeningSource): WindowOpeningRow {
  return classifyWindowOpenings(row).kind === 'rows' ? statedOpeningValues(row) : {};
}

/** Moves every physical part with its window. A list the update already moved must not reach here. */
export function shiftPhysicalPartsWithBaseHeight(
  row: WindowOpeningSource,
  delta: number,
): Record<string, unknown> | null {
  const parts = sourceField(row, 'window_part_list');
  if (!Array.isArray(parts) || !parts.some((part) => isRecord(part) && finite(part.mid_height) !== undefined)) {
    return null;
  }
  return {
    ...(row.extra_json as Record<string, unknown>),
    window_part_list: parts.map((part) => (isRecord(part) ? shiftPhysicalPartHeight(part, delta) : part)),
  };
}

/**
 * Shift a list entry's new-style height. Sub-nanometre rounding only removes floating-point
 * noise: the frame conversion must round-trip authored values such as 1.234 unchanged.
 */
export function shiftPhysicalPartHeight<T extends Record<string, unknown>>(part: T, delta: number): T {
  const midHeight = finite(part.mid_height);
  if (midHeight === undefined) return part;
  return { ...part, mid_height: roundFloatNoise(midHeight + delta) };
}

// Close shading of a window on an existing-building EPC: one category per kind, stated on the
// window. What a drawn Window Shading feature is (a canopy or a balcony, opaque or frosted) is
// not in the drawing, so the conversion fails until the window states it.

export type CloseShadingKind = 'overhang' | 'side_fin_left' | 'side_fin_right' | 'obstacle';

/** Each kind, the Window Shading type drawn for it, and its label. */
export const CLOSE_SHADING_KINDS: readonly { kind: CloseShadingKind; drawn: string; label: string }[] = [
  { kind: 'overhang', drawn: 'overhang', label: 'Overhang' },
  { kind: 'side_fin_left', drawn: 'sidefinleft', label: 'Left side fin' },
  { kind: 'side_fin_right', drawn: 'sidefinright', label: 'Right side fin' },
  { kind: 'obstacle', drawn: 'object', label: 'Balcony front' },
];

/** A window input the target takes on each window, beyond the drawing. */
export type WindowTargetInput = 'opening' | 'opening_type' | CloseShadingKind;

/**
 * The window inputs the target takes, in form order: the window form and multi-select both offer
 * exactly these, so a new per-window input is added here once. Under construction bands (an
 * existing building on HEM:EPC), the opening type and each close-shading category; else How it
 * opens and Opens to (`opening`), which give the open area from Approved Document O.
 */
export function windowTargetInputs(constructionBands: boolean): readonly WindowTargetInput[] {
  return constructionBands ? ['opening_type', ...CLOSE_SHADING_KINDS.map(({ kind }) => kind)] : ['opening'];
}

/** Overhangs smaller than this are small canopies or verandas, larger ones large canopies. */
const LARGE_CANOPY_M = 1.5;
const FINS = [
  { value: 'opaque', label: 'Opaque' },
  { value: 'frosted glass', label: 'Frosted glass' },
  { value: 'bars', label: 'Bars' },
];

/** The Window Shading feature drawn for a window's close-shading kind, and its depth. */
export function drawnCloseShading(elements: readonly Element[], windowName: string, kind: CloseShadingKind): { feature?: Element; depth?: number } {
  const drawn = CLOSE_SHADING_KINDS.find((k) => k.kind === kind)!.drawn;
  const feature = elements.find((element) => element?.type === 'WindowShading'
    && element.parent_element === windowName
    && ((element as { shading_type?: string }).shading_type || 'object') === drawn);
  const depth = (feature as { depth?: unknown } | undefined)?.depth;
  return { feature, depth: typeof depth === 'number' ? depth : undefined };
}

/** The options every one of these windows offers for a kind: bulk edit never sets one a window's own form would not. */
export function commonCloseShadingOptions(elements: readonly Element[], windowNames: readonly string[], kind: CloseShadingKind) {
  const allowed = windowNames.map((name) => new Set(closeShadingOptions(kind, drawnCloseShading(elements, name, kind).depth).map((o) => o.value)));
  return closeShadingOptions(kind, undefined).filter((o) => allowed.every((values) => values.has(o.value)));
}

/** The categories a kind takes; a drawn overhang's size picks the canopy band. */
export function closeShadingOptions(kind: CloseShadingKind, drawnDepth: number | undefined): readonly { value: string; label: string; title?: string }[] {
  if (kind === 'overhang') {
    const canopies = drawnDepth === undefined
      ? [
        { value: 'small fixed canopy', label: `Small canopy or veranda (under ${LARGE_CANOPY_M} m)` },
        { value: 'large canopy', label: `Large canopy or extended overhang (${LARGE_CANOPY_M} m or more)` },
      ]
      : [drawnDepth < LARGE_CANOPY_M
        ? { value: 'small fixed canopy', label: `Small canopy or veranda (drawn ${drawnDepth} m)` }
        : { value: 'large canopy', label: `Large canopy or extended overhang (drawn ${drawnDepth} m)` }];
    return [
      { value: 'common roof', label: 'Roof eaves overhang' },
      { value: 'common open porch', label: 'Open porch' },
      ...canopies,
      { value: 'balcony', label: 'Balcony above' },
    ];
  }
  // HEM:EPC has one balcony front category, opaque: its hover text says so. method-note: epc-balcony-front
  if (kind === 'obstacle') return [{ value: 'front balcony facade', label: 'Balcony front (opaque)', title: 'HEM:EPC treats every balcony front as opaque, including frosted, barred and Juliet fronts.' }];
  return FINS;
}

/** The kind a drawn Window Shading type is, if the window takes a category for it. */
export function closeShadingKindOf(drawnType: string | undefined): CloseShadingKind | undefined {
  return CLOSE_SHADING_KINDS.find((item) => item.drawn === (drawnType || 'object'))?.kind;
}

/** A window's security risk, on the window panel and in multi-select; each answer's tooltip says what it means. */
export const SECURITY_RISK_OPTIONS = [
  { value: 'true', label: 'Yes', title: 'Cannot be left open at night' },
  { value: 'false', label: 'No', title: 'Can be left open at night' },
];

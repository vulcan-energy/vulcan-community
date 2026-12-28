// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import type { GeometryStoreApi } from '../stores/geometryStore';
import { changeWithUndo, type UndoToastPlace } from './undoToast';
import { sentenceCaseLabel } from './fieldPresentation';
import { resolveFieldLabelContent } from './schemaDescriptionOverrides';
import { PARTY_WALL_LINING_CAVITY_TYPES } from './assemblyMaterialFabric';
import { ASSEMBLY_SET_ASIDE_KEY, layersWrote, setAsideAssemblyEnvelope } from './assemblyAppliedUi';
import { elementAssemblyFabric, type AssemblyFabric } from './assemblyFabric';
import { NO_ASSEMBLY_FABRIC_CALCULATOR } from './multiSelectAssemblyApply';
import { PRESET_FIELDS, presetKindOf, presetParts, presetValues, type PresetField, type PresetKind } from './elementPresetFields';
import { FABRIC_PRESET_VERSION, fabricPresetProblem, PRESET_ID_KEY, type FabricPreset, type FabricRow, type TypePreset } from './fabricPreset';
import { buildWindowOpeningFieldPatch, isPhysicalPart, openAreaIsOldRule, windowOpeningChoice, type WindowOpeningSource } from './windowOpenings';
import { OPENING_STYLE_KEY } from './windowOpenArea';
import { roundToTwoDecimals } from '../geometry/constants';
import { openingKind } from './windowCarry';
import { openNoticeLeftOut } from './openNoticeLine';

/**
 * The dwelling's presets, as the Fabric tab and the element editor's chooser use them: each
 * construction type's first preset and the more presets of the type (`fabricPreset.ts`), the
 * changes they make to the model's preset, and what an element takes when it chooses one. Pure:
 * the callers write the model, with Undo.
 */

/** One of the dwelling's presets of a construction type: its first (`id` null) or one more. */
export type PresetEntry = Readonly<{
  id: string | null;
  row: FabricRow;
  name: string;
  values: Readonly<Record<string, unknown>>;
  buildUp?: string;
  copied?: Readonly<Record<string, unknown>>;
  file?: string;
}>;

/** What a new preset starts from when the model has none: the defaults file's values, by its name. */
export type PresetBase = Readonly<{ name: string; family: FabricPreset['family'] }>;

/** The construction types in the Fabric tab's order, with their headings (the kind headings of the tab). */
export const PRESET_ROWS: readonly { row: FabricRow; heading: string; one: string; plural: string }[] = [
  { row: 'wall', heading: 'External walls', one: 'external wall', plural: 'external walls' },
  { row: 'party_wall', heading: 'Party walls', one: 'party wall', plural: 'party walls' },
  { row: 'adjacent_wall', heading: 'Walls to unheated space', one: 'wall to unheated space', plural: 'walls to unheated space' },
  { row: 'internal_wall', heading: 'Internal walls', one: 'internal wall', plural: 'internal walls' },
  { row: 'roof', heading: 'Roofs', one: 'roof', plural: 'roofs' },
  { row: 'ground_floor', heading: 'Ground floors', one: 'ground floor', plural: 'ground floors' },
  { row: 'window', heading: 'Windows', one: 'window', plural: 'windows' },
  { row: 'door', heading: 'Doors', one: 'door', plural: 'doors' },
];

/** Internal walls follow one preset, the first: + Add preset and the chooser do not offer more. */
export const ONE_PRESET_ROWS: ReadonlySet<FabricRow> = new Set(['internal_wall']);

export const rowInfo = (row: FabricRow) => PRESET_ROWS.find((item) => item.row === row)!;

/** The dwelling's presets of `row`: the first, named as the model's preset (else `base`), then the more. */
export function rowPresets(preset: FabricPreset | null, row: FabricRow, base: PresetBase): PresetEntry[] {
  return [
    { id: null, row, name: preset?.name ?? base.name, values: preset?.values[row] ?? {} },
    ...(preset?.presets ?? []).filter((entry) => entry.row === row),
  ];
}

const withVersion = (preset: FabricPreset): FabricPreset => {
  const { presets, ...rest } = preset;
  return { ...rest, version: FABRIC_PRESET_VERSION, ...(presets?.length ? { presets } : {}) };
};
const start = (preset: FabricPreset | null, base: PresetBase): FabricPreset => preset ?? { ...base, values: {} };

/** The model's preset with one preset's values replaced. An empty first preset leaves the type out. */
export function withPresetValues(preset: FabricPreset | null, base: PresetBase, row: FabricRow, id: string | null, given: Readonly<Record<string, unknown>>): FabricPreset {
  const current = start(preset, base);
  // A lining goes with a cavity that takes one (the converter refuses it otherwise): a change of cavity drops it.
  const values = { ...given };
  if (!takesLining(values)) delete values.party_wall_lining_type;
  if (id === null) {
    const rows = { ...current.values } as Record<string, unknown>;
    if (Object.keys(values).length) rows[row] = { ...values };
    else delete rows[row];
    return withVersion({ ...current, values: rows as FabricPreset['values'] });
  }
  return withPresetChange(current, id, { values: { ...values } });
}

/** The model's preset with one more preset changed (its name, values, copied values, build-up or file). */
export function withPresetChange(preset: FabricPreset, id: string, change: Partial<Omit<TypePreset, 'id' | 'row'>>): FabricPreset {
  return withVersion({
    ...preset,
    presets: (preset.presets ?? []).map((entry) => {
      if (entry.id !== id) return entry;
      const next: Record<string, unknown> = { ...entry, ...change };
      for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
      return next as TypePreset;
    }),
  });
}

/** The model's preset with one more preset added. */
export function withPresetAdded(preset: FabricPreset | null, base: PresetBase, entry: TypePreset): FabricPreset {
  const current = start(preset, base);
  return withVersion({ ...current, presets: [...(current.presets ?? []), entry] });
}

/** The model's preset without one more preset. */
export function withPresetRemoved(preset: FabricPreset, id: string): FabricPreset {
  return withVersion({ ...preset, presets: (preset.presets ?? []).filter((entry) => entry.id !== id) });
}

/** A name for a new preset of `row` that no preset of the row has: "External wall 2". */
export function newPresetName(row: FabricRow, taken: readonly string[]): string {
  const one = rowInfo(row).one;
  const stem = `${one[0]!.toUpperCase()}${one.slice(1)}`;
  for (let n = 2; ; n += 1) {
    const name = `${stem} ${n}`;
    if (!taken.some((other) => other.trim().toLowerCase() === name.toLowerCase())) return name;
  }
}

// ── Fields ──────────────────────────────────────────────────────────────────────────────────

/** Where the element editor names a preset field for its own context (a window's sill). Every other label is the field's. */
const EDITOR_LABELS: Readonly<Record<string, string>> = {
  base_height: 'Sill',
  // The window form's words: HEM:EPC's sections are its Opening type; a window's one opening and its parts.
  window_sections: 'Opening type',
  _vulcan_ui_opening_part: 'Part that opens',
  _vulcan_overheating_opening_style: 'How it opens',
  _vulcan_overheating_opening_angle: 'Opens to',
  _vulcan_width_fraction: 'Part width',
  window_part_list: 'Parts that open',
  shading: 'Attached shading',
  thermal_resistance_construction: 'Thermal resistance',
};

/** A party wall preset's cavity takes a lining: unfilled, or filled and unsealed. */
const takesLining = (values: Readonly<Record<string, unknown>>) => PARTY_WALL_LINING_CAVITY_TYPES.has(String(values.party_wall_cavity_type ?? ''));

/** A field's label in the element editor: its editor word (a window's Sill), else the field label for its kind. */
export const editorFieldLabel = (key: string, elementType?: string): string =>
  EDITOR_LABELS[key] ?? sentenceCaseLabel(resolveFieldLabelContent(key, undefined, elementType));

/** A preset field's label, the element editor's. A party wall's resistance is to its cavity: its form's label. */
export const presetFieldLabel = (key: string, kind?: PresetKind): string => (kind === 'party_wall' && key === 'thermal_resistance_construction'
  ? sentenceCaseLabel(resolveFieldLabelContent(key, undefined, 'BuildingElementPartyWall'))
  : editorFieldLabel(key));

/** A label inside a sentence: "the U-value", "the colour". */
export const fieldWords = (key: string, kind?: PresetKind): string => {
  const label = presetFieldLabel(key, kind);
  return /^[A-Z]-/.test(label) ? label : `${label[0]!.toLowerCase()}${label.slice(1)}`;
};

/**
 * The fields a preset of `kind` can hold, in the editor's order: those elements follow, and those
 * an element takes once (the build-up stands for its id). The colour stands for the solar
 * absorption, which it sets; a thermal resistance shows only where a preset states one in place of
 * its U-value. A party wall, which holds no U-value of that kind, shows its construction resistance.
 */
export function presetFieldsOf(kind: PresetKind, values: Readonly<Record<string, unknown>> = {}): { followed: PresetField[]; copied: PresetField[] } {
  const fields = PRESET_FIELDS[kind];
  const statesR = stated(values.thermal_resistance_construction) && !stated(values.u_value);
  const lined = takesLining(values);
  const rInPlaceOfU = fields.some((field) => field.key === 'u_value');
  return {
    followed: fields.filter((field) => field.follow
      && field.key !== 'solar_absorption_coeff'
      && (field.key !== 'party_wall_lining_type' || lined)
      && (field.key !== 'thermal_resistance_construction' || statesR || !rInPlaceOfU)
      && !(field.key === 'u_value' && statesR)),
    copied: fields.filter((field) => !field.follow),
  };
}

/**
 * "Holds U-value, colour, heat capacity": the fields a preset holds beyond its key values, with the
 * editor's labels. Null when it holds no more than they are.
 */
export function heldSummary(kind: PresetKind, entry: Pick<PresetEntry, 'values' | 'copied'>, keyValues: readonly string[]): string | null {
  const { followed, copied } = presetFieldsOf(kind, entry.values);
  const held = [
    ...followed.flatMap((field) => (stated(entry.values[field.key]) ? [field.key] : [])),
    ...copied.flatMap((field) => (stated(entry.copied?.[field.key]) ? [field.key] : [])),
  ];
  if (held.every((key) => keyValues.includes(key))) return null;
  return `Holds ${held.map((key) => fieldWords(key, kind)).join(', ')}`;
}

// ── Elements ────────────────────────────────────────────────────────────────────────────────

const stated = (value: unknown) => value !== undefined && value !== null && value !== '';
const extraOf = (element: Element) => (element.extra_json ?? {}) as Record<string, unknown>;

/** An element's value for a field, where it stores it (a CSV column or `extra_json`). */
function elementFieldValue(element: Element, field: Pick<PresetField, 'key' | 'at'>): unknown {
  const value = field.at === 'column' ? (element as unknown as Record<string, unknown>)[field.key] : extraOf(element)[field.key];
  return stated(value) ? value : undefined;
}

/** The fields a key's own value stands for too: a colour and a solar absorption state one thing; so do a U-value and a resistance. */
const PAIRED: Readonly<Record<string, readonly string[]>> = {
  colour: ['colour', 'solar_absorption_coeff'],
  solar_absorption_coeff: ['colour', 'solar_absorption_coeff'],
  u_value: ['u_value', 'thermal_resistance_construction'],
  thermal_resistance_construction: ['u_value', 'thermal_resistance_construction'],
};

/**
 * The followed values the element holds, by key. A window's parts list counts only when it
 * lists parts that open (`isPhysicalPart`): the one-entry airflow list every single opening writes is not a parts list,
 * and does not keep a preset's off (the converter's `follow`).
 */
function heldFollowedValues(element: Element, kind: PresetKind): Record<string, unknown> {
  return Object.fromEntries(PRESET_FIELDS[kind].flatMap((field) => {
    const value = field.follow ? elementFieldValue(element, field) : undefined;
    if (field.key === 'window_part_list' && !(Array.isArray(value) && value.some(isPhysicalPart))) return [];
    return value === undefined ? [] : [[field.key, value]];
  }));
}

/** The followed values the element states itself, by key: its own values. A value its layers wrote is the layers'. */
export function ownFollowedValues(element: Element, kind: PresetKind): Record<string, unknown> {
  return Object.fromEntries(Object.entries(heldFollowedValues(element, kind)).filter(([key]) => !layersWrote(extraOf(element), key)));
}

/**
 * The own values that a preset now gives in the element's place: `values`, without a U-value or resistance typed over
 * layers set aside. To clear that one takes the layers away (`clearOwnPatch`), so it stays, the same as the preset's.
 * An element with layers keeps every value: its layers keep the preset's heat capacity off, and go when a mass class does.
 */
export function keysMovedToPreset(element: Element, values: Readonly<Record<string, unknown>>): string[] {
  if (extraOf(element).vulcan_assembly_v1) return [];
  const hasLayersAside = setAsideAssemblyEnvelope(element.extra_json) !== null;
  return Object.keys(values).filter((key) => !(hasLayersAside && PAIRED.u_value!.includes(key)));
}

/**
 * What a preset gives the element for each value it has: a type's first preset leaves
 * each value it does not state to the defaults file (`fromFile`). What its own values override.
 */
export function presetGives(entry: PresetEntry, element: Element, kind: PresetKind, fromFile: (key: string) => unknown): Record<string, unknown> {
  if (entry.id !== null) return { ...entry.values };
  return {
    ...Object.fromEntries(Object.keys(valuesForPreset(element, kind)).flatMap((key) => {
      const value = fromFile(key);
      return value === undefined ? [] : [[key, value]];
    })),
    ...entry.values,
  };
}

/**
 * A preset's values with `key` stated: the other way of stating the same thing goes (a U-value and a
 * resistance, a colour and a solar absorption), as the converter takes only one of them.
 */
export function withPairCleared(values: Readonly<Record<string, unknown>>, key: string): Record<string, unknown> {
  const next = { ...values };
  for (const other of PAIRED[key] ?? []) if (other !== key) delete next[other];
  return next;
}

/** A preset's values with an element's own over them: each own value replaces the other way of stating it too. */
export function withOwnValues(values: Readonly<Record<string, unknown>>, own: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.entries(own).reduce<Record<string, unknown>>((next, [key, value]) => ({ ...withPairCleared(next, key), [key]: value }), { ...values });
}

/** The element's own values that override a value the preset holds: what "Clear own values" clears. */
export function ownOverrides(element: Element, kind: PresetKind, held: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const own = ownFollowedValues(element, kind);
  return Object.fromEntries(Object.entries(own).filter(([key]) => (PAIRED[key] ?? [key]).some((other) => stated(held[other]))));
}

/** The patch that clears the element's own values for `keys`, in a column or in `extra_json`. */
export function clearOwnPatch(element: Element, kind: PresetKind, keys: readonly string[]): Partial<Element> {
  const patch: Record<string, unknown> = {};
  const extra = { ...extraOf(element) };
  let extraChanged = false;
  const cleared = new Set(keys);
  for (const field of PRESET_FIELDS[kind]) {
    if (!cleared.has(field.key)) continue;
    if (field.at === 'column') patch[field.key] = undefined;
    else if (field.key in extra) {
      delete extra[field.key];
      extraChanged = true;
    }
  }
  // Layers under a cleared U-value go too: else they come back, and the element takes them, not the preset's U-value.
  if (extraChanged && PAIRED.u_value!.some((key) => cleared.has(key))) delete extra[ASSEMBLY_SET_ASIDE_KEY];
  if (extraChanged) patch.extra_json = extra;
  // An open area an earlier Vulcan worked out from the free area height goes with it: else the window would keep its
  // old opening, and never take the preset's.
  if (cleared.has('free_area_height') && openAreaIsOldRuleOn(element)) patch.max_window_open_area = undefined;
  return patch as Partial<Element>;
}

/** True when the window's own open area is the one an earlier Vulcan wrote from its own free area height (`openAreaIsOldRule`). */
export function openAreaIsOldRuleOn(element: Element): boolean {
  const { width, height, free_area_height: free, max_window_open_area: open } = element as unknown as Record<string, unknown>;
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
  return openAreaIsOldRule(number(open), windowOpeningChoice(element as unknown as WindowOpeningSource),
    { width: number(width), height: number(height), freeHeight: number(free) });
}

/**
 * A window that follows a preset which says how it opens, but whose own open area is the one an earlier Vulcan wrote
 * as width × free area height (`openAreaIsOldRuleOn`): the old value goes, so the run takes the Approved Document O
 * value, as choosing the preset does (`choosePresetPatch`). This catches a preset that got How it opens after the
 * window chose it. `followedById` is each element as it runs (`followedElementsById`). One line per window, for the
 * open notice; a window that states How it opens itself, or a typed open area, stays.
 */
export function oldRuleUnderPresetStyle(
  elementsById: Readonly<Record<string, Element>>,
  followedById: Readonly<Record<string, Element>>,
): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  for (const element of Object.values(elementsById)) {
    if (element.type !== 'BuildingElementTransparent') continue;
    const own = extraOf(element);
    const followed = followedById[element.id];
    const followedStyle = followed && followed !== element ? extraOf(followed)[OPENING_STYLE_KEY] : undefined;
    if (OPENING_STYLE_KEY in own || typeof followedStyle !== 'string' || !openAreaIsOldRuleOn(element)) continue;
    const open = (element as { max_window_open_area?: number }).max_window_open_area!;
    const { extra_json: extra, ...columns } = buildWindowOpeningFieldPatch(element as unknown as WindowOpeningSource, 'max_window_open_area', '');
    const blanked = Object.fromEntries(Object.entries(columns).map(([key, value]) => [key, value === '' ? undefined : value]));
    changed[element.id] = { ...element, ...blanked, ...(extra ? { extra_json: extra } : {}) } as Element;
    lines.push(openNoticeLeftOut({
      what: `${element.name} open area`,
      before: `${open} m²`,
      why: 'its preset says how it opens, so Vulcan takes the open area from Approved Document O',
    }));
  }
  return { lines, changed };
}

/**
 * What an element takes when it chooses `entry`: it names the preset (none for its type's first),
 * and a window takes the preset's size, sill and shading once (`copied`; the sill is above its own
 * wall, `copied.base_height`, which the caller places). Its own values stay.
 */
export function choosePresetPatch(element: Element, entry: PresetEntry, placeSill?: (sill: number) => number): { patch: Partial<Element>; copied: Record<string, unknown> } {
  const extra = { ...extraOf(element) };
  if (entry.id === null) delete extra[PRESET_ID_KEY];
  else extra[PRESET_ID_KEY] = entry.id;
  const copied: Record<string, unknown> = {};
  const patch: Record<string, unknown> = {};
  const kind = entry.row as PresetKind;
  // A rooflight's size and place come from the shape drawn on the roof: it takes only the shading.
  const sized = kind === 'door' || openingKind(element) === 'window';
  for (const field of PRESET_FIELDS[kind] ?? []) {
    if (field.follow || field.key === 'vulcan_assembly_v1') continue;
    if (!sized && field.at === 'column') continue;
    const value = entry.copied?.[field.key];
    if (!stated(value)) continue;
    copied[field.key] = structuredClone(value);
    if (field.at === 'column') patch[field.key] = structuredClone(value);
    else extra[field.key] = structuredClone(value);
  }
  // The sill is above the window's own wall; the area follows the size, as the drawing's does.
  if (typeof patch.base_height === 'number' && placeSill) patch.base_height = placeSill(patch.base_height);
  if ('width' in patch || 'height' in patch) {
    const width = Number(patch.width ?? (element as { width?: unknown }).width);
    const height = Number(patch.height ?? (element as { height?: unknown }).height);
    if (width > 0 && height > 0) patch.area = roundToTwoDecimals(width * height);
  }
  // A preset that says how the window opens clears an open area the old width × free area height rule wrote, as
  // choosing How it opens does (`buildOpeningChoicePatch`): the table value runs.
  let extraOut: Record<string, unknown> = extra;
  if (kind === 'window' && typeof entry.values[OPENING_STYLE_KEY] === 'string' && !(OPENING_STYLE_KEY in extra) && openAreaIsOldRuleOn(element)) {
    const cleared = buildWindowOpeningFieldPatch({ ...(element as unknown as WindowOpeningSource), extra_json: extra }, 'max_window_open_area', '');
    const { extra_json: clearedExtra, ...columns } = cleared;
    Object.assign(patch, columns);
    if (clearedExtra) extraOut = clearedExtra as Record<string, unknown>;
  }
  patch.extra_json = extraOut;
  return { patch: patch as Partial<Element>, copied };
}

// ── Drawing ─────────────────────────────────────────────────────────────────────────────────

const LINE_TOOLS: ReadonlySet<string> = new Set(['line', 'room']);
const SHAPE_TOOLS: ReadonlySet<string> = new Set(['polygon', 'sloped-polygon']);

/**
 * The kind of element a Draw tool makes, for the Draw toolbar's preset list. Null for a tool whose
 * elements take no preset (the Roof tool, a dormer, a bay, a conservatory, an orthogonal room) and
 * for internal walls, which follow one preset.
 */
export function drawnPresetKind(type: string, tool: string): FabricRow | null {
  const drawn = LINE_TOOLS.has(tool) || SHAPE_TOOLS.has(tool);
  switch (type) {
    case 'BuildingElementOpaque': return tool === 'door' ? 'door' : LINE_TOOLS.has(tool) ? 'wall' : SHAPE_TOOLS.has(tool) ? 'roof' : null;
    case 'BuildingElementTransparent': return drawn ? 'window' : null;
    case 'BuildingElementPartyWall': return drawn ? 'party_wall' : null;
    case 'BuildingElementAdjacentUnconditionedSpace_Simple': return drawn ? 'adjacent_wall' : null;
    case 'BuildingElementGround': return drawn ? 'ground_floor' : null;
    default: return null;
  }
}

/**
 * The build-up a new element drawn with `entry` takes, by its id: another preset's own; the first
 * preset's is the type's (`typeBuildUps`, the Fabric tab's first rows). None for a kind with no
 * build-up (a door, a window).
 */
export function drawnBuildUpId(entry: Pick<PresetEntry, 'id' | 'row' | 'buildUp'>, typeBuildUps: Readonly<Partial<Record<'wall' | 'roof' | 'ground_floor', string>>>): string | undefined {
  const key = entry.row === 'wall' || entry.row === 'roof' || entry.row === 'ground_floor' ? entry.row : null;
  if (!key) return undefined;
  return entry.id === null ? typeBuildUps[key] : entry.buildUp;
}

/**
 * Opaque kinds: a new opaque element is made before its kind is known, so it takes the wall's
 * build-up then. Drawn as a roof or door, its own kind's build-up (or none) replaces it.
 */
const OPAQUE_ROWS: ReadonlySet<FabricRow> = new Set(['wall', 'roof', 'door']);

/**
 * What a new element drawn with `entry` takes (the Draw toolbar). The type's first preset, which new
 * elements follow, gives only an opaque element its own kind's build-up (`buildUp`, or none for a
 * door): it is made before its kind is known. Another
 * preset gives its id and, once, its build-up (`buildUp`: what the build-up writes, empty when the
 * preset names none, so the element takes the preset's U-value), a window's height, sill and
 * shading (the line drawn is its width; a rooflight's shape gives its size, so it takes only the
 * shading) and a door's height. The caller places a window's sill above its own wall.
 */
export function drawnPresetPatch(entry: PresetEntry, opening: 'window' | 'rooflight' | null, buildUp: Readonly<Record<string, unknown>>): Record<string, unknown> {
  if (entry.id === null) return OPAQUE_ROWS.has(entry.row) ? { extra_json: { ...buildUp } } : {};
  const at = { x: 0, y: 0, z: 0 };
  const drawn = { type: entry.row === 'window' ? 'BuildingElementTransparent' : 'BuildingElementOpaque', coordinates: opening === 'rooflight' ? [at, at, at] : [at, at], extra_json: {} } as unknown as Element;
  const { patch } = choosePresetPatch(drawn, entry);
  const copied: Record<string, unknown> = { ...patch };
  delete copied.width;
  delete copied.area;
  return { ...copied, extra_json: { ...buildUp, ...(patch.extra_json as Record<string, unknown>) } };
}

const givenWord = (kind: PresetKind) => (kind === 'party_wall' || kind === 'ground_floor' ? 'resistance' : 'U-value');
/** Why an element's layers give no preset its U-value; undefined when they do, or with no layers. */
export function layersProblem(element: Element, kind: PresetKind): string | undefined {
  const result = elementAssemblyFabric(element);
  return !extraOf(element).vulcan_assembly_v1 || result?.fabric ? undefined
    : `the layers of ${element.name} give no ${givenWord(kind)}. ${(result?.errors[0] ?? NO_ASSEMBLY_FABRIC_CALCULATOR).replace(/\.$/, '')}`;
}
/** Said when a preset takes its values from an element with layers. */
export const layersStayWords = (element: Element, kind: PresetKind): string =>
  (extraOf(element).vulcan_assembly_v1 ? ` The preset holds the ${givenWord(kind)}, not the layers.` : '');

/** What an element's layers give, as a preset of its kind states it: a U-value, or a party wall's or ground floor's resistance. */
const layersGive = (kind: PresetKind, { u_value, thermal_resistance_construction }: AssemblyFabric): Record<string, unknown> => (
  kind === 'party_wall' ? { thermal_resistance_construction }
    : kind === 'ground_floor' ? { thermal_resistance_floor_construction: thermal_resistance_construction } : { u_value });

/** The element's values that its preset takes on Save as preset and Update: its own, and what its layers wrote and give. */
export function valuesForPreset(element: Element, kind: PresetKind): Record<string, unknown> {
  const fabric = elementAssemblyFabric(element)?.fabric;
  return { ...heldFollowedValues(element, kind), ...(fabric && layersGive(kind, fabric)) };
}

/**
 * A new preset of the element's kind from the element: the values it follows (`followed`, what
 * its preset gives it) and those it holds, and, copied once, a window's size, sill (`sill`, above its own
 * wall) and shading or a door's height. A colour stands for the solar absorption it sets. Layers stay the element's:
 * the preset states the value they give (`layersGive`).
 */
export function presetFromElement(element: Element, kind: PresetKind, name: string, id: string, followed: Readonly<Record<string, unknown>>, sill?: number): TypePreset {
  const base = { ...followed };
  if (stated(base.colour)) delete base.solar_absorption_coeff;
  if (stated(base.u_value)) delete base.thermal_resistance_construction;
  const values = withOwnValues(base, valuesForPreset(element, kind));
  const source = kind === 'window' ? { ...element, base_height: sill } : element;
  const { fields, extra } = presetValues(kind, source as unknown as Record<string, unknown>);
  const copied: Record<string, unknown> = {};
  const sized = kind === 'door' || openingKind(element) === 'window';
  for (const field of PRESET_FIELDS[kind]) {
    if (field.follow || field.key === 'vulcan_assembly_v1' || (!sized && field.at === 'column')) continue;
    const value = field.at === 'column' ? fields[field.key] : extra[field.key];
    if (stated(value)) copied[field.key] = value;
  }
  // The stored form of a followed extra value (a mass distribution class by its code, say).
  for (const field of PRESET_FIELDS[kind]) {
    // A window's parts list is its own only when it lists parts (`heldFollowedValues`), never its airflow list.
    if (field.key === 'window_part_list') continue;
    if (field.follow && field.at === 'extra' && field.key in extra && field.key in values) values[field.key] = extra[field.key];
  }
  // A preset's parts hold no mid height: the drawing places each part on every window that takes them.
  if (Array.isArray(values.window_part_list)) values.window_part_list = presetParts(values.window_part_list) ?? values.window_part_list;
  return {
    id, row: kind as FabricRow, name, values: holdableValues(kind as FabricRow, values),
    ...(Object.keys(copied).length ? { copied } : {}),
  };
}

/**
 * The values a preset of `row` can hold, by the converter's check (`fabricPresetProblem`), each with
 * those before it in the field order: a defined cavity resistance, say, stays the element's own.
 */
export function holdableValues(row: FabricRow, values: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const order = (PRESET_FIELDS[row as PresetKind] ?? []).map((field) => field.key);
  const keys = Object.keys(values).sort((a, b) => (order.indexOf(a) + 1 || Infinity) - (order.indexOf(b) + 1 || Infinity));
  const held: Record<string, unknown> = {};
  for (const key of keys) {
    const next = { ...held, [key]: values[key] };
    if (!fabricPresetProblem({ name: 'Check', family: 'fhs', version: FABRIC_PRESET_VERSION, values: { [row]: next } })) held[key] = values[key];
  }
  return held;
}

// ── Words ───────────────────────────────────────────────────────────────────────────────────

/** A value in a sentence: a number to 3 decimals, Yes or No, a list as "set". */
function valueWords(value: unknown): string {
  if (typeof value === 'number') return String(Math.round(value * 1000) / 1000);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value) || (value && typeof value === 'object')) return 'set';
  return String(value);
}

/** "U-value, 0.2", "U-value 0.2 and colour Dark": the own values an element keeps. */
function keptWords(kept: Readonly<Record<string, unknown>>): string {
  const keys = Object.keys(kept).filter((key) => key !== 'solar_absorption_coeff' || !('colour' in kept));
  if (keys.length === 1) return `its own ${fieldWords(keys[0]!)}, ${valueWords(kept[keys[0]!])}`;
  const parts = keys.map((key) => `${fieldWords(key)} ${valueWords(kept[key])}`);
  return `its own values: ${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** What a window took once: "1.2 × 1.5 m, sill 0.9 m, its shading". */
export function copiedWords(copied: Readonly<Record<string, unknown>>): string {
  const parts: string[] = [];
  if (typeof copied.width === 'number' && typeof copied.height === 'number') parts.push(`its size is now ${valueWords(copied.width)} × ${valueWords(copied.height)} m`);
  else if (typeof copied.height === 'number') parts.push(`its height is now ${valueWords(copied.height)} m`);
  else if (typeof copied.width === 'number') parts.push(`its width is now ${valueWords(copied.width)} m`);
  if (typeof copied.base_height === 'number') parts.push(`its sill is now ${valueWords(copied.base_height)} m`);
  if (stated(copied.shading)) parts.push('it has the preset\'s shading');
  if (!parts.length) return '';
  const text = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `${text[0]!.toUpperCase()}${text.slice(1)}.`;
}

/**
 * The toast after an element chooses a preset: "Wall (S) now uses Render wall. It keeps its own
 * U-value, 0.2." A window names what it took once.
 */
export function choiceMessage(elementName: string, presetName: string, kept: Readonly<Record<string, unknown>>, copied: Readonly<Record<string, unknown>> = {}): string {
  // What the element took once is a change to the drawing: said as one.
  const took = copiedWords(copied);
  const first = `${elementName} now uses ${presetName}.${took ? ` ${took}` : ''}`;
  return Object.keys(kept).length ? `${first} It keeps ${keptWords(kept)}.` : first;
}

/** "Its U-value changes from 0.22 to 0.2." for the values ↻ writes into the preset. */
export function updateChangeWords(changes: readonly { key: string; from: unknown; to: unknown }[]): string {
  const part = ({ key, from, to }: { key: string; from: unknown; to: unknown }) => `${fieldWords(key)} from ${from === undefined ? 'not stated' : valueWords(from)} to ${valueWords(to)}`;
  if (changes.length === 1) {
    const [change] = changes;
    return `The preset's ${fieldWords(change!.key)} changes from ${change!.from === undefined ? 'not stated' : valueWords(change!.from)} to ${valueWords(change!.to)}.`;
  }
  return `The preset's values change: ${changes.slice(0, -1).map(part).join(', ')} and ${part(changes[changes.length - 1]!)}.`;
}

/**
 * An edit that changed an element's kind (a roof pitched to vertical is a wall, a wall made a door)
 * and left it naming its old kind's preset, which the run does not know for it (E073): the kind it
 * is now, which it follows without the preset (its first preset). Its own
 * values stay. Null when the kind stays, or the element follows its kind's first preset already, or
 * the edit chose a preset itself.
 */
export function presetLeftByKindChange(before: Element, after: Element, preset: FabricPreset | null): FabricRow | null {
  const named = (element: Element) => (element.extra_json as Record<string, unknown> | undefined)?.[PRESET_ID_KEY];
  const id = named(after);
  if (id === undefined || id === null || id === '' || id !== named(before)) return null;
  const was = presetKindOf(before as unknown as Record<string, unknown>);
  const now = presetKindOf(after as unknown as Record<string, unknown>);
  if (was === now || !now || !PRESET_ROWS.some((item) => item.row === now)) return null;
  // A preset of the new kind is the one it follows now.
  if (preset?.presets?.some((entry) => entry.id === id && entry.row === now)) return null;
  return now as FabricRow;
}

/** "Roof 1 is now an external wall, so it uses the first external wall preset." */
export function kindChangeMessage(moved: readonly { name: string; row: FabricRow }[]): string {
  const rows = [...new Set(moved.map((item) => item.row))];
  if (moved.length === 1) {
    const { one } = rowInfo(moved[0]!.row);
    return `${moved[0]!.name} is now ${/^[aeiou]/.test(one) ? 'an' : 'a'} ${one}, so it uses the first ${one} preset.`;
  }
  return rows.length === 1
    ? `${moved.length} elements are now ${rowInfo(rows[0]!).plural}, so they use the first ${rowInfo(rows[0]!).one} preset.`
    : `${moved.length} elements changed kind, so each uses the first preset of its new kind.`;
}

/** The toast after "Use the first preset". */
const USE_FIRST_PRESET = "The elements now use the first preset of their kind.";

/**
 * "Use the first preset": each element stops naming a preset (one the model does not have, or one for another kind,
 * E073) and follows its kind's first preset, in one undo step. The Fabric tab's line and the run blocker's button.
 */
export function giveFirstPreset(store: GeometryStoreApi, elementIds: readonly string[], at: UndoToastPlace): void {
  changeWithUndo(store, USE_FIRST_PRESET, () => elementIds.forEach((id) => {
    const element = store.getState().elementsById[id];
    // The callers pass ids of elements the model holds now: a missing one is a caller fault.
    if (!element) throw new Error(`giveFirstPreset: no element ${id}`);
    const extra = { ...(element.extra_json ?? {}) } as Record<string, unknown>;
    delete extra[PRESET_ID_KEY];
    store.getState().updateElement(id, { extra_json: extra } as Partial<Element>, true);
  }), { at });
}

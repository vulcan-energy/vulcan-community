// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { fieldLabel } from './fieldPresentation';
import { PRESET_FIELDS, presetKindOf, presetValues, type PresetField, type PresetKind } from './elementPresetFields';
import { FABRIC_PRESET_VERSION, PRESET_ID_KEY, type FabricPreset, type FabricRow, type TypePreset } from './fabricPreset';
import { openAreaOf } from './windowOpenings';
import { roundToTwoDecimals } from '../geometry/constants';
import { openingKind } from './windowCarry';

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
export function withPresetValues(preset: FabricPreset | null, base: PresetBase, row: FabricRow, id: string | null, values: Readonly<Record<string, unknown>>): FabricPreset {
  const current = start(preset, base);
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
  shading: 'Attached shading',
  thermal_resistance_construction: 'Thermal resistance',
};

/** A preset field's label, the element editor's. */
export const presetFieldLabel = (key: string): string => EDITOR_LABELS[key] ?? fieldLabel(key);

/** A label inside a sentence: "the U-value", "the colour". */
export const fieldWords = (key: string): string => {
  const label = presetFieldLabel(key);
  return /^[A-Z]-/.test(label) ? label : `${label[0]!.toLowerCase()}${label.slice(1)}`;
};

/**
 * The fields a preset of `kind` can hold, in the editor's order: those elements follow, and those
 * an element takes once (the build-up stands for its id). The colour stands for the solar
 * absorption, which it sets; a thermal resistance shows only where a preset states one.
 */
export function presetFieldsOf(kind: PresetKind, values: Readonly<Record<string, unknown>> = {}): { followed: PresetField[]; copied: PresetField[] } {
  const fields = PRESET_FIELDS[kind];
  const statesR = stated(values.thermal_resistance_construction) && !stated(values.u_value);
  return {
    followed: fields.filter((field) => field.follow
      && field.key !== 'solar_absorption_coeff'
      && (field.key !== 'thermal_resistance_construction' || statesR)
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
  return `Holds ${held.map(fieldWords).join(', ')}`;
}

// ── Elements ────────────────────────────────────────────────────────────────────────────────

const stated = (value: unknown) => value !== undefined && value !== null && value !== '';
const extraOf = (element: Element) => (element.extra_json ?? {}) as Record<string, unknown>;

/** An element's value for a field, where it stores it (a CSV column or `extra_json`). */
export function elementFieldValue(element: Element, field: Pick<PresetField, 'key' | 'at'>): unknown {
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

/** The followed values the element states itself, by key: its own values. */
export function ownFollowedValues(element: Element, kind: PresetKind): Record<string, unknown> {
  return Object.fromEntries(PRESET_FIELDS[kind].flatMap((field) => {
    const value = field.follow ? elementFieldValue(element, field) : undefined;
    return value === undefined ? [] : [[field.key, value]];
  }));
}

/**
 * What a preset gives the element for each value it states itself: a type's first preset leaves
 * each value it does not state to the defaults file (`fromFile`). What its own values override.
 */
export function presetGives(entry: PresetEntry, element: Element, kind: PresetKind, fromFile: (key: string) => unknown): Record<string, unknown> {
  if (entry.id !== null) return { ...entry.values };
  return {
    ...Object.fromEntries(Object.keys(ownFollowedValues(element, kind)).flatMap((key) => {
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
  if (extraChanged) patch.extra_json = extra;
  // An open area the editor worked out from the free area height goes with it: else it would keep
  // the window's old opening, and the run would never take the preset's (`give_open_area`).
  if (cleared.has('free_area_height') && derivedOpenArea(element)) patch.max_window_open_area = undefined;
  return patch as Partial<Element>;
}

/** True when the window's stated open area is its width times its own free area height (`openAreaOf`). */
export function derivedOpenArea(element: Element): boolean {
  const { width, height, free_area_height: free, max_window_open_area: open } = element as unknown as Record<string, unknown>;
  if (typeof open !== 'number' || typeof free !== 'number' || typeof width !== 'number') return false;
  return Math.abs(openAreaOf(width, typeof height === 'number' ? height : free, free) - open) <= 0.005;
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
  patch.extra_json = extra;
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

/**
 * A new preset of the element's kind from the element: the values it follows (`followed`, what
 * its preset gives it) and its own, and, copied once, a window's size, sill (`sill`, above its own
 * wall) and shading or a door's height. A colour stands for the solar absorption it sets.
 */
export function presetFromElement(element: Element, kind: PresetKind, name: string, id: string, followed: Readonly<Record<string, unknown>>, sill?: number): TypePreset {
  const base = { ...followed };
  if (stated(base.colour)) delete base.solar_absorption_coeff;
  if (stated(base.u_value)) delete base.thermal_resistance_construction;
  const values = withOwnValues(base, ownFollowedValues(element, kind));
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
    if (field.follow && field.at === 'extra' && field.key in extra && field.key in values) values[field.key] = extra[field.key];
  }
  return {
    id, row: kind as FabricRow, name, values,
    ...(Object.keys(copied).length ? { copied } : {}),
  };
}

// ── Words ───────────────────────────────────────────────────────────────────────────────────

/** A value in a sentence: a number to 3 decimals, Yes or No, a list as "set". */
export function valueWords(value: unknown): string {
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

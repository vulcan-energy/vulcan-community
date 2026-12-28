// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import modelFileWords from '../../../../crates/vulcan-model-transform/src/model_file_words.json';
import type { TargetRules } from '../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../geometry/types';
import { ASSEMBLY_SET_ASIDE_KEY } from './assemblyAppliedUi';
import { GROUND_U_VALUE_MANUAL_KEY } from './groundSuspendedFabricSync';
import type { CreationDefaultAssemblyIds } from './multiSelectAssemblyApply';
import { PRESET_FIELDS, type PresetKind } from './elementPresetFields';
import { setConverterFloorZoneSource } from './converterFloorZone';

/**
 * Fabric presets: the dwelling's presets, stored once, in the model's `FabricPreset` Metadata row.
 * Each construction type has a first preset (`values`) and may have more (`presets`). An element
 * follows its type's first preset, or the one it names (`PRESET_ID_KEY` in its `extra_json`). The
 * converter gives each element the values of its preset that it does not state itself; the merged
 * model holds them as ordinary element values. Elements never carry preset values: the editor
 * shows them as the element's default (`presetValueFor`). The model's defaults file never changes:
 * a pinned target runs only its own.
 *
 * The converter owns the rules (`vulcan-model-transform` `fabric_preset.rs`): the built-in
 * presets, the values a preset sets and their names, a preset's check, the family a target takes,
 * the construction type an element counts under and the values it takes. A host whose WASM carries them registers them here
 * (`setFabricPresetRules`). A host without them (`hasFabricPresetRules`) says so in the Fabric
 * tab, with the reason when they could not load (`failFabricPresetRules`); reading the presets, or
 * a preset's values, there throws.
 */

export type FabricRow = 'wall' | 'party_wall' | 'adjacent_wall' | 'internal_wall' | 'roof' | 'ground_floor' | 'window' | 'door';

/**
 * The preset version the editor writes (`fabric_preset.rs` `VERSION`). Version 3 makes internal
 * walls a type of their own (`internal_wall`), apart from walls to unheated space (`adjacent_wall`).
 */
export const FABRIC_PRESET_VERSION = 3 as const;

/** The `extra_json` key that names the preset an element follows, by its id (`model_file_words.json`, which the converter reads). */
export const PRESET_ID_KEY = modelFileWords.keys.preset_id;

/** One more preset of a construction type: elements that name its `id` follow it. */
export type TypePreset = Readonly<{
  id: string;
  row: FabricRow;
  name: string;
  values: Readonly<Record<string, unknown>>;
  /** The build-up a new element placed with it takes (copied once). */
  buildUp?: string;
  /**
   * The values an element takes once, when it is placed with the preset or takes it, as the
   * element stores them (`PRESET_FIELDS`, copied once): a window's width, height, sill
   * (`base_height`, above its own wall) and shading, a door's height. The converter does not read them.
   */
  copied?: Readonly<Record<string, unknown>>;
  /** The name of the preset's file in the user's presets folder; none for a preset only this model holds. */
  file?: string;
}>;

export type FabricPreset = Readonly<{
  /** The editor writes 3 (`FABRIC_PRESET_VERSION`); none is 1. */
  version?: 1 | 2 | 3;
  name: string;
  /**
   * A saved preset's identity, written when its file is first saved (Save fabric preset…): a model's
   * preset is matched to a file by it, so a colleague's preset of the same name is another preset.
   * The converter does not read it. Built-ins and older files have none: they match by name.
   */
  id?: string;
  /** The targets the preset is for: HEM:EPC new build or FHS. */
  family: 'fhs' | 'epc';
  /** Each construction type's first preset. */
  values: Readonly<Partial<Record<FabricRow, Readonly<Record<string, unknown>>>>>;
  /** The build-ups new elements take, saved with a user's preset. */
  buildUps?: CreationDefaultAssemblyIds;
  /** More presets per construction type. */
  presets?: readonly TypePreset[];
}>;

/**
 * The converter's fabric preset rules (`vulcan-model-transform` `fabric_preset.rs`), as a host's WASM
 * exports them (`fabric_presets`, `fabric_preset_check`, `fabric_preset_element`,
 * `fabric_preset_family`), each returning JSON or text as documented there.
 */
export type FabricPresetRules = Readonly<{
  presets: () => string;
  check: (text: string) => string;
  element: (presetJson: string | undefined, elementType: string, elementJson: string) => string;
  family: (profile: string, hemieForm: boolean) => string;
}>;

/** What is wrong with a preset, in the converter's words: the whole sentence, and its reason alone. */
export type FabricPresetProblem = Readonly<{ message: string; reason: string }>;

const checked = (text: string): FabricPresetProblem | undefined => {
  if (!rules) throw new Error('This host cannot check fabric presets.');
  const out = rules.check(text);
  return out ? JSON.parse(out) as FabricPresetProblem : undefined;
};

type ElementRule = {
  row: FabricRow;
  /** The id of the preset the element follows; null for its type's first. */
  preset: string | null;
  takes: Record<string, unknown>;
  own_keys: string[];
  /** Each key a preset gives, with the element keys that keep it off (the converter's `blocking_keys`). */
  blocking: Record<string, string[]>;
  /** Why the preset the element names is not known: the run stops (E073). */
  missing?: string;
} | { error: string } | null;

let rules: FabricPresetRules | null = null;
let failure: string | null = null;
type Catalogue = {
  built_in: readonly FabricPreset[];
  keys: Partial<Record<FabricRow, readonly string[]>>;
  labels: Readonly<Record<string, string>>;
  /** Built-ins a release renamed: as models saved them, and the built-in each is now, by name. */
  renamed: readonly { from: FabricPreset; to: string }[];
  hemie_band_defaults: HemieBandDefaults;
};
let catalogue: Catalogue | null = null;
// Display code asks on every render: one answer per element object and preset object.
let memo = new WeakMap<object, Map<FabricPreset | null, ElementRule>>();
// The rules arrive with the WASM, after the editor may have rendered.
let version = 0;
const listeners = new Set<() => void>();

export function setFabricPresetRules(next: FabricPresetRules | null): void {
  rules = next;
  failure = null;
  changed();
}

/**
 * Registers the rules a converter WASM exports, for its thread: the editor's page, a worker that
 * opens saved files (savedCsvOnOpen), the command line. A WASM without them is a stale build: `remedy`
 * says what to rebuild.
 */
export function registerFabricPresetRules(wasm: Readonly<Record<string, unknown>>, remedy: string): void {
  for (const name of ['fabric_presets', 'fabric_preset_check', 'fabric_preset_element', 'fabric_preset_family']) {
    if (typeof wasm[name] !== 'function') throw new Error(`The converter WASM does not expose ${name}: ${remedy}`);
  }
  setFabricPresetRules({
    presets: wasm.fabric_presets as FabricPresetRules['presets'],
    check: wasm.fabric_preset_check as FabricPresetRules['check'],
    element: wasm.fabric_preset_element as FabricPresetRules['element'],
    family: wasm.fabric_preset_family as FabricPresetRules['family'],
  });
}

/** The host could not load the rules: `reason` is a plain sentence that the Fabric tab shows. */
export function failFabricPresetRules(reason: string): void {
  rules = null;
  failure = reason;
  changed();
}

/** Why the rules could not load, or null. */
export const fabricPresetRulesFailure = (): string | null => failure;

function changed(): void {
  catalogue = null;
  setConverterFloorZoneSource(rules ? () => readCatalogue().hemie_band_defaults.floor_zone_m : null, failure);
  memo = new WeakMap();
  version += 1;
  for (const listener of listeners) listener();
}

/** True when this host can read the converter's fabric preset rules. */
export const hasFabricPresetRules = (): boolean => rules !== null;

/** Calls `listener` when the host registers rules (for `useFabricPresetRulesVersion`). */
export function subscribeFabricPresetRules(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The rules' version: it goes up each time the host registers them. */
export const fabricPresetRulesVersion = (): number => version;

function readCatalogue() {
  if (!rules) throw new Error('This host cannot read fabric presets.');
  catalogue ??= JSON.parse(rules.presets()) as Catalogue;
  return catalogue;
}

/**
 * What HEMIE takes by age band A to M for an existing building's blank roof or floor value
 * (`hemie.rs` `hemie_band_defaults`): the roof insulation thickness by roof kind, the floor
 * insulation thickness and the joist or rafter depth (mm), and the timber share of that layer (%).
 * With them, the rules that pick them: the insulation locations that make a flat or pitched roof
 * cold, and the one that makes it warm, the roof thickness column of each roof model, and the mass distribution class of each
 * construction type that states none.
 */
export type HemieBandDefaults = Readonly<{
  roof_insulation_mm: Readonly<Record<RoofInsulationColumn, readonly number[]>>;
  floor_insulation_mm: readonly number[];
  beam_depth_mm: readonly number[];
  timber_area_percent: number;
  cold_roof_locations: Readonly<Record<'flat' | 'pitched', readonly string[]>>;
  /** The one location that makes the roof warm; the cold ones and it are all the roof takes. */
  warm_roof_location: Readonly<Record<'flat' | 'pitched', string>>;
  roof_insulation_column: Readonly<Record<'cold_flat' | 'warm_flat' | 'cold_pitched' | 'warm_pitched' | 'heated_pitched', RoofInsulationColumn>>;
  default_mass_distribution_class: Readonly<Record<string, string>>;
  /**
   * The floor zone (m): the depth between a storey's ceiling and the floor or roof above, which is
   * in no storey's ceiling height (HEMIE's storey gap, `engine_facts` `storey_gap`). HEMIE takes it on an
   * existing building; elsewhere it is a storey's floor zone until one is typed.
   */
  floor_zone_m: number;
  /** The conductivity (W/m·K) the converter gives XPS edge insulation that states none: HEMIE's wall material XPS. */
  xps_conductivity: number;
  /** The areal heat capacity (J/m²·K) the converter gives a door, a window or a heated pitched roof that states none, by construction type. */
  filled_heat_capacity: Readonly<Record<string, number>>;
  /** The pitch an existing building's external or sheltered wall takes, in degrees from horizontal (`hemie.rs` `wall_pitch`). */
  wall_pitch_deg: Readonly<{ exclusive_minimum: number; exclusive_maximum: number }>;
  /** The pitch an existing building's party wall takes, in degrees from horizontal (`hemie.rs` `wall_pitch`). */
  party_wall_pitch_deg: Readonly<{ minimum: number; maximum: number }>;
}>;
type RoofInsulationColumn = 'cold_pitched' | 'warm_pitched' | 'flat';

// Every catalogue field the editor reads, for the check at registration. The record types make a new field of
// `Catalogue` or `HemieBandDefaults` a type error here until it is listed.
const CATALOGUE_KEYS: Record<keyof Catalogue, true> = { built_in: true, keys: true, labels: true, renamed: true, hemie_band_defaults: true };
const BAND_DEFAULT_KEYS: Record<keyof HemieBandDefaults, true> = {
  roof_insulation_mm: true, floor_insulation_mm: true, beam_depth_mm: true, timber_area_percent: true, cold_roof_locations: true,
  warm_roof_location: true, roof_insulation_column: true, default_mass_distribution_class: true, floor_zone_m: true,
  xps_conductivity: true, filled_heat_capacity: true, wall_pitch_deg: true, party_wall_pitch_deg: true,
};

/**
 * The catalogue fields a converter WASM's `fabric_presets` lacks: a WASM built before the converter added one.
 * `registerModelRules` refuses it by name before it sets any rule, not when a panel reads the field.
 */
export function missingFabricCatalogueFields(presets: () => string): string[] {
  const read = JSON.parse(presets()) as Record<string, unknown>;
  const bands = (read.hemie_band_defaults ?? {}) as Record<string, unknown>;
  return [
    ...Object.keys(CATALOGUE_KEYS).filter((key) => !(key in read)),
    ...Object.keys(BAND_DEFAULT_KEYS).filter((key) => !(key in bands)).map((key) => `hemie_band_defaults.${key}`),
  ];
}

/** The converter's age-band defaults; undefined until the host registers its rules. */
export const hemieBandDefaults = (): HemieBandDefaults | undefined => (rules ? readCatalogue().hemie_band_defaults : undefined);

/** The built-in presets, one list for the session: the Fabric tab tells them by identity. */
export const builtInFabricPresets = (): readonly FabricPreset[] => readCatalogue().built_in;

/**
 * The built-in a model's preset became when a release renamed it (the converter's
 * `RENAMED_FABRIC_PRESETS`): a preset with the old name, family and values exactly. Undefined for
 * any other preset, a user's with the old name and other values among them.
 */
export function renamedBuiltInFabricPreset(preset: FabricPreset | null): FabricPreset | undefined {
  if (!preset) return undefined;
  const same = (a: unknown, b: unknown) => JSON.stringify(canonicalJson(a)) === JSON.stringify(canonicalJson(b));
  // A preset with build-ups is the user's own: the built-in had none.
  if (preset.buildUps) return undefined;
  // The model's preset was upgraded on open (`upgradeFabricPreset`): so is the old built-in.
  const entry = readCatalogue().renamed.find(({ from }) => from.name === preset.name && from.family === preset.family
    && same(upgradeFabricPreset(from).values, preset.values));
  return entry && builtInFabricPresets().find((item) => item.name === entry.to);
}

/**
 * A preset in the form the editor writes (version 3). Before version 3 a preset's adjacent wall
 * values were the internal walls' too, so an older preset gives its internal walls those values:
 * the run takes the same values (`fabric_preset.rs` `parse`), and the Fabric tab shows them in
 * their own row.
 */
export function upgradeFabricPreset(preset: FabricPreset): FabricPreset {
  if (preset.version === FABRIC_PRESET_VERSION) return preset;
  const { adjacent_wall: adjacent, internal_wall: internal } = preset.values;
  return {
    ...preset,
    version: FABRIC_PRESET_VERSION,
    values: adjacent && !internal ? { ...preset.values, internal_wall: { ...adjacent } } : preset.values,
  };
}

const canonicalJson = (value: unknown): unknown => (value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJson((value as Record<string, unknown>)[key])]))
  : value);

/** The values a preset sets for a construction type. */
export const fabricPresetKeys = (row: FabricRow): readonly string[] => readCatalogue().keys[row] ?? [];

/** A preset value's name ("U-value"), as the converter's messages say it. */
export const fabricValueLabel = (key: string): string => readCatalogue().labels[key] ?? key;

/** The Fabric tab's row of a construction type, as a Global Settings field key (the "default" link opens it). */
export const fabricRowField = (row: FabricRow): string => `FabricRow_${row}`;

/**
 * What the converter does with the element under `preset`; null for one no construction type
 * covers. Null for every element in a host without the rules: its Fabric tab says presets are not
 * available, and a preset's values throw (`presetValueFor`).
 */
function elementRule(element: Element, preset: FabricPreset | null): ElementRule {
  if (!rules) return null;
  if ((element as { isPlaceholder?: boolean }).isPlaceholder && !element.coordinates?.length) return null;
  let byPreset = memo.get(element);
  if (!byPreset) memo.set(element, byPreset = new Map());
  let result = byPreset.get(preset);
  if (result === undefined) {
    // The drawing does not decide the construction type: its columns and extra_json do.
    const { coordinates: _drawing, ...fields } = element;
    result = JSON.parse(rules.element(preset ? JSON.stringify(preset) : undefined, element.type, JSON.stringify(fields))) as ElementRule;
    byPreset.set(preset, result);
  }
  return result;
}

const ruleOf = (element: Element, preset: FabricPreset | null) => {
  const rule = elementRule(element, preset);
  // A preset that is not valid gives nothing: the converter refuses the model (E068) and says why.
  return rule && 'row' in rule ? rule : null;
};

/** The construction type an element counts under, as the converter matches the defaults file's elements. */
export const fabricRowKey = (element: Element): FabricRow | undefined => ruleOf(element, null)?.row;

/**
 * The preset values the converter gives the element: each one it does not state itself. Pure and
 * display-only: an editor shows them as from the preset ("from <name>"). `preset` must be the one
 * the target takes (`fabricPresetForTarget`).
 */
export function presetValueFor(element: Element, preset: FabricPreset | null): Record<string, unknown> {
  if (!preset) return {};
  if (!rules) throw new Error('This host cannot read fabric presets.');
  return { ...ruleOf(element, preset)?.takes };
}

/**
 * The values the preset the element follows holds, whatever the element states itself: what its
 * own value overrides ("↺ Use <preset>: 0.22"). A free area height above the window's height is
 * the window's height, as the run takes it. Empty for an element no preset covers.
 */
export function presetHeldValues(element: Element, preset: FabricPreset | null): Record<string, unknown> {
  if (!preset) return {};
  const rule = ruleOf(element, preset);
  if (!rule || rule.missing) return {};
  const values = { ...(rule.preset === null ? preset.values[rule.row] : preset.presets?.find((entry) => entry.id === rule.preset)?.values) };
  const height = Number((element as { height?: unknown }).height);
  if (typeof values.free_area_height === 'number' && height > 0 && values.free_area_height > height) values.free_area_height = height;
  return values;
}

const followedMemo = new WeakMap<object, Map<FabricPreset | null, Element>>();

/**
 * The element with the values its preset gives it, where its own would be (a CSV column or
 * `extra_json`), as the converter's `follow` writes them before any step reads the row. Readers
 * that check what the run takes (validation, the overheating findings) read this. The element
 * itself when it takes nothing; never stored.
 */
export function followedElement(element: Element, preset: FabricPreset | null): Element {
  if (!preset || !rules) return element;
  let byPreset = followedMemo.get(element);
  if (!byPreset) followedMemo.set(element, byPreset = new Map());
  let result = byPreset.get(preset);
  if (result) return result;
  const rule = ruleOf(element, preset);
  const takes = rule?.takes ?? {};
  if (!rule || !Object.keys(takes).length) {
    byPreset.set(preset, element);
    return element;
  }
  const at = new Map((PRESET_FIELDS[rule.row as PresetKind] ?? []).map((field) => [field.key, field.at]));
  const next: Record<string, unknown> = { ...element };
  const extra: Record<string, unknown> = { ...(element.extra_json as Record<string, unknown> | undefined) };
  for (const [key, value] of Object.entries(takes)) {
    if ((at.get(key) ?? 'extra') === 'column') next[key] = value;
    else extra[key] = value;
  }
  next.extra_json = extra;
  result = next as unknown as Element;
  byPreset.set(preset, result);
  return result;
}

/** Every element as it runs under `preset` (`followedElement`); the same object with no preset. */
export function followedElementsById(elementsById: Readonly<Record<string, Element>>, preset: FabricPreset | null): Record<string, Element> {
  if (!preset || !rules) return elementsById as Record<string, Element>;
  return Object.fromEntries(Object.entries(elementsById).map(([id, element]) => [id, followedElement(element, preset)]));
}

/**
 * The preset the element follows under `preset`: its id (null for its type's first), or why the
 * one it names is not known. Undefined for an element no construction type covers.
 */
export function followedPreset(element: Element, preset: FabricPreset | null): { id: string | null; missing?: string } | undefined {
  const rule = ruleOf(element, preset);
  if (!rule) return undefined;
  return rule.missing ? { id: rule.preset, missing: rule.missing } : { id: rule.preset };
}

const stated = (value: unknown) => value !== undefined && value !== null && value !== '';
/** An element value as the converter reads it: its CSV column (an element field), else `extra_json`. */
export function ownValue(element: Element, key: string): unknown {
  const column = (element as unknown as Record<string, unknown>)[key];
  return stated(column) ? column : (element.extra_json as Record<string, unknown> | undefined)?.[key];
}

/** The keys that state an element's own fabric: the converter's, and a ground U-value the user stated. */
function ownKeys(element: Element): readonly string[] {
  const rule = ruleOf(element, null);
  if (!rule) return [];
  return rule.row === 'ground_floor' ? ['u_value', ...rule.own_keys] : rule.own_keys;
}

/** Whether the element states a value of its own that keeps the preset's `key` off (the converter's `blocking_keys`). */
export function ownValueBlocks(element: Element, key: string): boolean {
  return (ruleOf(element, null)?.blocking[key] ?? [key]).some((own) => statesOwn(element, own));
}

/** Whether the element states `key` itself. A ground U-value the floor calculation wrote is not stated. */
const statesOwn = (element: Element, key: string) => stated(ownValue(element, key))
  && !(element.type === 'BuildingElementGround' && key === 'u_value' && ownValue(element, GROUND_U_VALUE_MANUAL_KEY) !== true);

/** The fabric keys the element states itself. A ground U-value the floor calculation wrote is not one. */
export function ownFabricKeys(element: Element): string[] {
  return ownKeys(element).filter((key) => statesOwn(element, key));
}

/** Whether an element's stored value is the one its build-up set (`assemblySourceValuesFor`), not one typed. */
export const isBuildUpValue = (value: unknown, buildUpValues: Readonly<Record<string, unknown>>, key: string): boolean =>
  key in buildUpValues && JSON.stringify(value) === JSON.stringify(buildUpValues[key]);

/**
 * The patch "Apply to all" makes on an element: its own fabric values go, in a CSV column or in
 * `extra_json`, with a stated ground U-value's flag. A build-up goes with the values it set that
 * still hold its value (`buildUpValues`, from `assemblySourceValuesFor`), such as the heat
 * capacity, so none of them stays without it.
 */
export function ownFabricClear(element: Element, buildUpValues: Readonly<Record<string, unknown>>): Partial<Element> {
  const fields = element as unknown as Record<string, unknown>;
  const extra = { ...(element.extra_json as Record<string, unknown> | undefined) };
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(buildUpValues)) {
    if (isBuildUpValue(extra[key], buildUpValues, key)) delete extra[key];
  }
  for (const key of [...ownKeys(element), ...(element.type === 'BuildingElementGround' ? [GROUND_U_VALUE_MANUAL_KEY] : [])]) {
    delete extra[key];
    if (stated(fields[key])) patch[key] = undefined;
  }
  // An existing wall's edited age band layers, and layers a typed value set aside: the preset's values replace them too.
  delete extra.wall_layers;
  delete extra[ASSEMBLY_SET_ASIDE_KEY];
  return { ...patch, extra_json: extra } as Partial<Element>;
}

type FamilyRules = Pick<TargetRules, 'modelProfile' | 'constructionBands'>;

/**
 * The family of presets the target takes, by the converter's rule (`fabric_preset_family`): none
 * under construction bands, where the age band gives the fabric. Undefined too in a host without
 * the rules, as nothing about presets is known there.
 */
export function fabricPresetFamily(targetRules: FamilyRules): FabricPreset['family'] | undefined {
  if (!rules) return undefined;
  return (rules.family(targetRules.modelProfile, targetRules.constructionBands) || undefined) as FabricPreset['family'] | undefined;
}

/** The model's preset if the target takes it: an FHS preset waits unused on HEM:EPC, and the reverse. */
export const fabricPresetForTarget = (preset: FabricPreset | null, targetRules: FamilyRules): FabricPreset | null =>
  preset && preset.family === fabricPresetFamily(targetRules) ? preset : null;

/** What is wrong with a preset, in the converter's words; undefined for a valid one. */
export const fabricPresetProblem = (preset: FabricPreset): FabricPresetProblem | undefined => checked(JSON.stringify(preset));

/** A model's FabricPreset row that is not a valid preset: kept as written, with why, and not used. */
export type UnusableFabricPreset = Readonly<{ text: string; problem: FabricPresetProblem }>;

/**
 * A model's preset as its FabricPreset row states it, on open. A valid one is used; one that is not
 * is kept as written with the converter's reason (E068) and not used. Without the rules the preset
 * is kept as written for the converter to check. Text that is not JSON fails the open.
 */
export function openedFabricPreset(text: string | undefined): { fabricPreset: FabricPreset | null; fabricPresetUnusable: UnusableFabricPreset | null } {
  if (!text) return { fabricPreset: null, fabricPresetUnusable: null };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('Not a fabric preset: the text is not JSON.');
  }
  const problem = rules ? checked(text) : undefined;
  return problem
    ? { fabricPreset: null, fabricPresetUnusable: { text, problem } }
    : { fabricPreset: upgradeFabricPreset(json as FabricPreset), fabricPresetUnusable: null };
}

/** What is wrong with a saved preset file, in words for the assessor. */
export class FabricPresetFileError extends Error {}

/**
 * A preset from a saved preset file. Throws, saying what is wrong (`FabricPresetFileError`), when
 * the text is not a valid preset.
 */
export function parseFabricPreset(text: string): FabricPreset {
  const problem = checked(text);
  if (problem) throw new FabricPresetFileError(problem.message);
  const preset = JSON.parse(text) as FabricPreset & { buildUps?: unknown };
  if (preset.id !== undefined && (typeof preset.id !== 'string' || !preset.id.trim())) {
    throw new FabricPresetFileError(`Fabric preset "${preset.name}": its id must be text.`);
  }
  // Build-ups are the editor's alone: the converter does not read them.
  const buildUps = preset.buildUps;
  if (buildUps !== undefined && (!buildUps || typeof buildUps !== 'object' || Array.isArray(buildUps) || Object.values(buildUps).some((id) => typeof id !== 'string'))) {
    throw new FabricPresetFileError(`Fabric preset "${preset.name}": build-ups must be assembly ids.`);
  }
  return upgradeFabricPreset(preset);
}

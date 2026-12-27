// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fieldRowKey } from '../lib/issueTarget';
import modelFileWords from '../../../../crates/vulcan-model-transform/src/model_file_words.json';
import type { Element } from '../geometry/types';
import type { GeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src/workspaceResourcePort';
import { listCategoryJsonOptions } from '../geometry/parameterLibraryCatalog';
import { heatSourceTypes } from '../lib/heatSourceWetNamesFromProject';
import { MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS, MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS } from '../lib/mechanicalVentilationBranches';

export type SystemElementSource = 'pcdb' | 'presets' | 'custom';
export const SYSTEM_SOURCE_META_KEY = '_system_source';

export const SYSTEM_SUBCATEGORY_TO_DIR: Record<string, string> = {
  HeatSourceWet: 'heat_source_wet',
  HotWaterSource: 'hot_water_source',
  SpaceCoolSystem: 'space_cooling_systems',
  SpaceHeatSystem: 'space_heat_systems',
};

export const SYSTEM_SUBCATEGORY_LABELS: Record<string, string> = {
  HeatSourceWarmAir: 'Warm air heater',
  HeatSourceWet: 'Heat source',
  HotWaterSource: 'Hot water',
  PreHeatedWaterSource: 'Pre-heated water',
  SpaceCoolSystem: 'Space cooling',
  SpaceHeatSystem: 'Space heating',
  ZoneUnconditioned: 'Unconditioned zone',
};

/**
 * A cylinder preset's `primary_pipework` serves batch scenarios. In the editor, primary pipework is
 * the drawn Water Pipework rows, and the converter fails (E067) when a Systems row states pipework
 * the drawing contradicts, so a preset applied here carries none.
 */
export function withoutPresetPrimaryPipework(preset: Record<string, unknown>): Record<string, unknown> {
  const sources = preset.HotWaterSource;
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)) return preset;
  const stripped = Object.fromEntries(Object.entries(sources).map(([name, source]) => {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return [name, source];
    const rest = { ...(source as Record<string, unknown>) };
    delete rest.primary_pipework;
    return [name, rest];
  }));
  return { ...preset, HotWaterSource: stripped };
}

export function systemExtraJsonHasPcdb(extra: unknown): boolean {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return false;
  const pc = (extra as Record<string, unknown>)._pcdb;
  return !!(pc && typeof pc === 'object' && !Array.isArray(pc));
}

/** A heat source with its entry and nothing chosen yet (`withSystemKeys`): no input of its own. */
export const isEmptyHeatSource = (map: unknown): boolean => Object.values(readRecord(map)).every((plant) => Object.keys(readRecord(plant)).length === 0);

/** Sample-path merged plant (preset or hand-edited) without PCDB provenance. */
export function systemExtraJsonHasSamplePlant(extra: unknown): boolean {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return false;
  if (systemExtraJsonHasPcdb(extra)) return false;
  const o = extra as Record<string, unknown>;
  return !!((o.HeatSourceWet && !isEmptyHeatSource(o.HeatSourceWet)) || o.HotWaterSource || o.SpaceCoolSystem || o.SpaceHeatSystem);
}

/**
 * Whether the system holds inputs of its own. The editor's own keys (`_`-prefixed: the source tag, the placed
 * point's default coordinates) are not inputs, as the converter reads them: a new plant system holds none.
 */
export function systemExtraJsonIsMeaningfulSampleSide(extra: unknown): boolean {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return false;
  if (systemExtraJsonHasPcdb(extra)) return false;
  return Object.entries(extra as Record<string, unknown>).some(([k, v]) => !k.startsWith('_') && !(k === 'HeatSourceWet' && isEmptyHeatSource(v)));
}

export function getSystemElementSourceFromState(
  systemPreset: unknown,
  extra: unknown,
): SystemElementSource {
  if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
    const raw = (extra as Record<string, unknown>)[SYSTEM_SOURCE_META_KEY];
    if (raw === 'pcdb' || raw === 'presets' || raw === 'custom') return raw;
  }
  if (systemExtraJsonHasPcdb(extra)) return 'pcdb';
  if (typeof systemPreset === 'string' && systemPreset.trim() !== '') return 'presets';
  if (systemExtraJsonHasSamplePlant(extra) || systemExtraJsonIsMeaningfulSampleSide(extra)) {
    return 'custom';
  }
  return 'presets';
}

export function uiModeForSystemSource(source: SystemElementSource): 'presets' | 'pcdb' {
  return source === 'pcdb' ? 'pcdb' : 'presets';
}

export type SystemSelectionLike = {
  id: string;
  type: 'zone' | 'element' | 'global' | 'dormer';
  isPlaceholder?: boolean;
} | null | undefined;

function isSystemElementSelection(selection: SystemSelectionLike): selection is {
  id: string;
  type: 'element' | 'global';
  isPlaceholder?: boolean;
} {
  if (!selection) return false;
  return selection.type === 'element' || selection.type === 'global';
}

export function readSelectedSystemElement(
  selection: SystemSelectionLike,
  getElementById: (id: string) => {
    type?: unknown;
    extra_json?: unknown;
    system_preset?: unknown;
    subcategory?: unknown;
  } | undefined,
): {
  type?: unknown;
  extra_json?: unknown;
  system_preset?: unknown;
  subcategory?: unknown;
} | null {
  if (!isSystemElementSelection(selection)) return null;
  const el = getElementById(selection.id);
  if (!el || el.type !== 'System') return null;
  return el;
}

function readRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function firstRecordEntry(value: unknown): [string, Record<string, unknown>] | null {
  const record = readRecord(value);
  for (const [key, child] of Object.entries(record)) {
    if (child && typeof child === 'object' && !Array.isArray(child)) {
      return [key, child as Record<string, unknown>];
    }
  }
  return null;
}

function firstSpaceHeatSystemEntry(extraJson: unknown): [string, Record<string, unknown>] | null {
  return firstRecordEntry(readRecord(extraJson).SpaceHeatSystem);
}

export function firstSpaceHeatSystemType(extraJson: unknown): string | null {
  const entry = firstSpaceHeatSystemEntry(extraJson);
  const rawType = entry?.[1]?.type;
  return typeof rawType === 'string' && rawType.trim() ? rawType.trim() : null;
}

export function isWetDistributionSpaceHeatSystem(extraJson: unknown): boolean {
  return firstSpaceHeatSystemType(extraJson) === 'WetDistribution';
}

export function spaceHeatSystemUsesHeatSourceWet(extraJson: unknown): boolean {
  const type = firstSpaceHeatSystemType(extraJson);
  return type === 'WetDistribution' || type === 'WarmAir';
}

export function buildSpaceHeatSystemPresetExtraJson(
  preset: Record<string, unknown>,
  systemName: string,
  zoneName: string | null,
  heatSourceName: string | null,
): Record<string, unknown> {
  const [, presetSystem] = firstRecordEntry(preset.SpaceHeatSystem) ?? ['Space heating', {}];
  const restSystem = { ...presetSystem };
  delete restSystem.emitters;
  const nextSystem: Record<string, unknown> = { ...restSystem };
  if (zoneName) {
    nextSystem.Zone = zoneName;
  } else {
    delete nextSystem.Zone;
  }

  const heatSource = readRecord(nextSystem.HeatSource);
  if (heatSourceName) {
    heatSource.name = heatSourceName;
  } else {
    delete heatSource.name;
  }
  if (Object.keys(heatSource).length > 0) {
    nextSystem.HeatSource = heatSource;
  } else {
    delete nextSystem.HeatSource;
  }

  return {
    SpaceHeatSystem: {
      [systemName]: nextSystem,
    },
  };
}

export function buildSpaceHeatSystemSampleBaselineExtraJson(
  preset: Record<string, unknown>,
  currentExtraJson: unknown,
  systemName: string,
  zoneName: string | null,
  heatSourceName: string | null,
): Record<string, unknown> {
  const presetEntry = firstRecordEntry(preset.SpaceHeatSystem);
  const presetSystem = presetEntry?.[1] ?? {};
  const presetType = typeof presetSystem.type === 'string' ? presetSystem.type : '';
  if (presetType === 'WetDistribution') {
    return buildSpaceHeatSystemPresetExtraJson(preset, systemName, zoneName, heatSourceName);
  }

  const currentEntry = firstSpaceHeatSystemEntry(currentExtraJson);
  if (presetType === 'WarmAir') {
    const targetKey =
      currentEntry?.[0] ||
      (systemName.trim() ? systemName.trim() : '') ||
      presetEntry?.[0] ||
      'Space heating';
    const nextSystem = { ...presetSystem };
    delete nextSystem.Zone;

    // As wet: the model's only heat source, else no link (not the preset's sample name), so the assessor chooses.
    const heatSource = { ...readRecord(nextSystem.HeatSource) };
    if (heatSourceName) {
      heatSource.name = heatSourceName;
    } else {
      delete heatSource.name;
    }
    if (Object.keys(heatSource).length > 0) {
      nextSystem.HeatSource = heatSource;
    } else {
      delete nextSystem.HeatSource;
    }

    return {
      SpaceHeatSystem: {
        [targetKey]: nextSystem,
      },
    };
  }

  const targetKey =
    currentEntry?.[0] ||
    presetEntry?.[0] ||
    (systemName.trim() ? systemName.trim() : 'Space heating');
  const nextSystem = { ...presetSystem };
  if (zoneName && Object.prototype.hasOwnProperty.call(nextSystem, 'Zone')) {
    nextSystem.Zone = zoneName;
  }

  return {
    SpaceHeatSystem: {
      [targetKey]: nextSystem,
    },
  };
}

/** The folders of preset files the Draw toolbar lists for a plant system or a ventilation unit it places. */
const PLACED_PRESET_FOLDERS: Readonly<Record<string, readonly { dir: string; subcategory?: string }[]>> = {
  System: Object.entries(SYSTEM_SUBCATEGORY_TO_DIR).map(([subcategory, dir]) => ({ dir, subcategory })),
  MechanicalVentilation: [{ dir: 'mechanical_ventilation_unit' }],
};

/**
 * The preset files the Draw toolbar lists for a plant system or a ventilation unit: library files
 * first, then the user's. A system's names its kind ("Heat source: Heat pump"), as the toolbar has no
 * kind picker. The value is the file's place under `input/batch_parameters` (`<folder>/<id>`).
 */
export async function listPlacedPresetOptions(port: GeometryWorkspaceResourcePort, elementType: string): Promise<{ value: string; label: string; source: 'system' | 'user' }[]> {
  const folders = PLACED_PRESET_FOLDERS[elementType] ?? [];
  const lists = await Promise.all(folders.map(async ({ dir, subcategory }) => (await listCategoryJsonOptions(port, dir)).map((option) => ({
    value: `${dir}/${option.id}`,
    label: subcategory ? `${SYSTEM_SUBCATEGORY_LABELS[subcategory]}: ${option.label}` : option.label,
    source: option.source === 'library' ? 'system' as const : 'user' as const,
  }))));
  const all = lists.flat();
  return [...all.filter((option) => option.source === 'system'), ...all.filter((option) => option.source === 'user')];
}

/** The subcategory and preset id of a placed system's option value (`<folder>/<id>`). */
export function placedSystemPreset(value: string): { subcategory: string; id: string } | null {
  const [dir, id] = value.split('/');
  const subcategory = Object.entries(SYSTEM_SUBCATEGORY_TO_DIR).find(([, folder]) => folder === dir)?.[0];
  return subcategory && id ? { subcategory, id } : null;
}

/**
 * The hot water types that name their heat source in `HeatSourceWet`, and the types of heat source each takes: the
 * converter's list (`report_unresolved_hot_water_links`). A tank's coil takes any.
 */
const HOT_WATER_TAKES: Readonly<Record<string, { heat_sources: string[]; other: string } | undefined>> = modelFileWords.hot_water_takes.types;
/** Whether hot water of type `hotWater` takes a heat source of type `source`; one whose type is not chosen may be of any. */
const takesHeatSource = (hotWater: unknown, source: string | undefined): boolean => {
  const takes = HOT_WATER_TAKES[String(hotWater)];
  return !takes || !source || takes.heat_sources.includes(source);
};
/** Why the hot water a system holds cannot take a heat source of type `source`, as its row in the list says it ("not for a combi boiler"); undefined when it can. */
export const hotWaterRefusal = (extraJson: unknown, source: string | undefined): string | undefined => {
  const refusing = Object.values(readRecord(readRecord(extraJson).HotWaterSource)).find((system) => !takesHeatSource(readRecord(system).type, source));
  return refusing ? HOT_WATER_TAKES[String(readRecord(refusing).type)]!.other : undefined;
};
/** Cylinder types whose `HeatSourceWet` heaters name their wet heat source. */
const CYLINDER_TYPES = new Set(['StorageTank', 'SmartHotWaterTank']);

/**
 * Each wet heat source link of a hot water system's `extra_json` passed through `link` (its old name; the new name, or
 * null to leave it out). The types are the ones the converter's `report_unresolved_hot_water_links` reads. Null when
 * nothing changes.
 */
function mapHotWaterHeatSourceLinks(
  extraJson: unknown,
  link: (name: unknown, path: readonly string[], hotWater: unknown) => string | null,
): Record<string, unknown> | null {
  const extra = readRecord(extraJson);
  let changed = false;
  const relinked = (holder: Record<string, unknown>, key: string, path: readonly string[], hotWater: unknown): Record<string, unknown> => {
    const next = link(holder[key], path, hotWater);
    if (next === holder[key] || (next === null && !(key in holder))) return holder;
    changed = true;
    const { [key]: _old, ...rest } = holder;
    return next === null ? rest : { ...rest, [key]: next };
  };
  const sources = Object.fromEntries(Object.entries(readRecord(extra.HotWaterSource)).map(([name, value]) => {
    const source = readRecord(value);
    if (HOT_WATER_TAKES[String(source.type)]) return [name, relinked(source, 'HeatSourceWet', ['HotWaterSource', name, 'HeatSourceWet'], source.type)];
    if (!CYLINDER_TYPES.has(String(source.type))) return [name, value];
    const heaters = Object.fromEntries(Object.entries(readRecord(source.HeatSource)).map(([key, heater]) => {
      const record = readRecord(heater);
      return [key, record.type === 'HeatSourceWet' ? relinked(record, 'name', ['HotWaterSource', name, 'HeatSource', key, 'name'], source.type) : heater];
    }));
    return [name, { ...source, HeatSource: heaters }];
  }));
  return changed ? { ...extra, HotWaterSource: sources } : null;
}

/**
 * The Sample baseline of a hot water preset (Advanced Fields' "Use default"): each heat source link is the system's
 * own link at the same place, or none. A link is the assessor's choice or the model's only heat source, never the
 * preset's sample name (`boiler`, `hp`), so it never offers a reset to the preset.
 */
export function hotWaterSampleBaselineExtraJson(preset: Record<string, unknown>, currentExtraJson: unknown): Record<string, unknown> {
  return mapHotWaterHeatSourceLinks(preset, (_name, path) => {
    const value = path.reduce<unknown>((node, key) => readRecord(node)[key], currentExtraJson);
    return typeof value === 'string' && value.trim() ? value : null;
  }) ?? preset;
}

/**
 * The model's only wet heat source, or null with none or two or more: the one candidate a heat source link may take
 * (#1881). It reads the keys the converter merges into `HeatSourceWet` (`heatSourceTypes`), so one element with two keys is two.
 */
export function onlyHeatSource(elementsById: Readonly<Record<string, Element>>): OnlyHeatSource | null {
  const sources = Object.entries(heatSourceTypes(elementsById));
  return sources.length === 1 ? { name: sources[0]![0], type: sources[0]![1] } : null;
}
export type OnlyHeatSource = Readonly<{ name: string; type?: string }>;
export const onlyHeatSourceName = (elementsById: Readonly<Record<string, Element>>): string | null => onlyHeatSource(elementsById)?.name ?? null;

/** The note beside a heat source link that names the model's only heat source (UI conventions §2). */
export const ONLY_HEAT_SOURCE_NOTE = 'the only heat source';

/**
 * The form paths (dot-separated, as the Advanced Fields renderer names them) of a hot water system's links that name
 * `only`, the model's one heat source: each shows ONLY_HEAT_SOURCE_NOTE. Vulcan stores no mark of a filled link, so a
 * link the assessor chose shows the note too: with one heat source the two are the same.
 */
export function onlyHeatSourceLinkPaths(extraJson: unknown, only: string | null): string[] {
  if (!only) return [];
  const paths: string[] = [];
  for (const [name, value] of Object.entries(readRecord(readRecord(extraJson).HotWaterSource))) {
    const source = readRecord(value);
    if (HOT_WATER_TAKES[String(source.type)] && source.HeatSourceWet === only) paths.push(`HotWaterSource.${name}.HeatSourceWet`);
    if (!CYLINDER_TYPES.has(String(source.type))) continue;
    for (const [key, heater] of Object.entries(readRecord(source.HeatSource))) {
      const record = readRecord(heater);
      if (record.type === 'HeatSourceWet' && record.name === only) paths.push(`HotWaterSource.${name}.HeatSource.${key}.name`);
    }
  }
  return paths;
}

/**
 * A hot water preset's links to a wet heat source, set as space heating's are (#1881): to the model's only heat
 * source, which the field shows and the assessor can change, or left out with none or several, so the assessor
 * chooses and the converter names the blank link. A preset names its own sample heat source (`boiler`, `hp`),
 * which the model's heat source need not be called. One the hot water cannot take is no candidate.
 */
export function hotWaterPresetExtraJson(preset: Record<string, unknown>, only: OnlyHeatSource | null): Record<string, unknown> {
  return mapHotWaterHeatSourceLinks(preset, (_name, _path, hotWater) => (only && takesHeatSource(hotWater, only.type) ? only.name : null)) ?? preset;
}

/**
 * A hot water system linked to heat source `name`, as its Link button does: the one link of the field that asks
 * (`fieldRowKey`: a tank's coils each have their own), or its link when the field names no heater. The same object when nothing changes.
 */
export function hotWaterLinkedExtraJson(extra: Record<string, unknown>, name: string, fieldKey?: string): Record<string, unknown> {
  const asks = (path: readonly string[]) => !fieldKey?.startsWith('/') || fieldRowKey(path) === fieldKey;
  return mapHotWaterHeatSourceLinks(extra, (held, path) => (asks(path) ? name : held as string)) ?? extra;
}

/** Where a placed space heating system is: its name, its zone's name and the model's only wet heat source, if one. */
export type PlacedSystem = Readonly<{ systemName: string; zoneName: string | null; heatSource: OnlyHeatSource | null }>;

/**
 * A plant system placed with a preset file (the Draw toolbar): it copies the file, as Source:
 * Sample > Preset does (`applySystemPresetChange`), without a cylinder's primary pipework (the drawn
 * pipes are the pipework). Space heating and hot water take the model's only heat source, and space
 * heating its zone (`hotWaterPresetExtraJson`).
 */
export function systemPresetPatch(subcategory: string, id: string, file: Record<string, unknown>, place: PlacedSystem): Partial<Element> {
  const raw = withoutPresetPrimaryPipework(file);
  const extra = subcategory === 'SpaceHeatSystem'
    ? buildSpaceHeatSystemSampleBaselineExtraJson(raw, undefined, place.systemName, place.zoneName, place.heatSource?.name ?? null)
    : subcategory === 'HotWaterSource' ? hotWaterPresetExtraJson(raw, place.heatSource) : raw;
  return { subcategory, system_preset: id, extra_json: { ...extra, [SYSTEM_SOURCE_META_KEY]: 'presets' } } as Partial<Element>;
}

/** Keys of a ventilation preset the drawing gives, not the file: where the unit and its air paths are, and its ducts. */
const VENTILATION_PLACEMENT_KEYS: ReadonlySet<string> = new Set([
  ...MECHANICAL_VENTILATION_FLAT_POSITION_FIELDS, ...MECHANICAL_VENTILATION_POSITION_OBJECT_FIELDS, 'ductwork',
]);

/**
 * A ventilation unit placed with a preset file (`mechanical_ventilation_unit`): the file's one unit,
 * its type in its column and the rest in `extra_json`, without where it is or its ductwork (drawn
 * ducts are the ductwork). Null for a file that holds no unit.
 */
export function ventilationPresetPatch(file: Record<string, unknown>): Partial<Element> | null {
  const unit = firstRecordEntry(readRecord(readRecord(file.InfiltrationVentilation).MechanicalVentilation))?.[1];
  if (!unit) return null;
  const { vent_type: ventType, ...rest } = unit;
  const extra = Object.fromEntries(Object.entries(rest).filter(([key]) => !VENTILATION_PLACEMENT_KEYS.has(key)));
  return { ...(typeof ventType === 'string' ? { vent_type: ventType } : {}), extra_json: extra } as Partial<Element>;
}

export function updateSpaceHeatSystemHeatSourceNameInExtraJson(
  extraJson: unknown,
  systemName: string,
  heatSourceName: string,
): Record<string, unknown> {
  const extra = readRecord(extraJson);
  const spaceHeatSystems = readRecord(extra.SpaceHeatSystem);
  const entry = firstRecordEntry(spaceHeatSystems);
  const entryName = entry?.[0] || systemName;
  const system = { ...(entry?.[1] ?? { type: 'WetDistribution' }) };
  const heatSource = { ...readRecord(system.HeatSource) };
  if (heatSourceName) {
    heatSource.name = heatSourceName;
  } else {
    delete heatSource.name;
  }
  if (Object.keys(heatSource).length > 0) {
    system.HeatSource = heatSource;
  } else {
    delete system.HeatSource;
  }
  return {
    ...extra,
    SpaceHeatSystem: {
      ...spaceHeatSystems,
      [entryName]: system,
    },
  };
}

/** The converter's `rule` of a slot it has no product rule for: nothing but the raw id can set its product. */
const NO_PRODUCT_RULE = 'no rule';

/**
 * The form picks each product with the picker under its type, so the raw product id is a second surface. A slot
 * with a product rule owns the id even while its list is empty (a boiler with no fuel, or a fuel no product burns):
 * the converter's message for the slot says what to change. A slot with no rule keeps the id.
 */
export function pickerOwnsProductId(
  slots: readonly { row?: string | null; rule?: string }[] | undefined,
  name: unknown,
): boolean {
  return !!slots?.some((slot) => slot.row != null && slot.row === name && slot.rule !== NO_PRODUCT_RULE);
}

/** The default supplies' names as an assessor reads them; a supply the user named stays as named. */
export const SUPPLY_LABELS: Readonly<Record<string, string>> = Object.fromEntries(modelFileWords.supply_labels);

/** An energy supply's name as the editor shows it. */
export const energySupplyLabel = (name: string): string => SUPPLY_LABELS[name] ?? name;

/** A heating circuit's less common inputs: flow limits and rates, thermal mass and the weather curve. */
const COLLAPSED_HEATING_FIELDS: ReadonlySet<string> = new Set([
  'bypass_fraction_recirculated', 'design_flow_rate', 'max_flow_rate', 'min_flow_rate', 'variable_flow', 'temp_flow_limit_upper',
  'thermal_mass', 'min_flow_temp', 'min_outdoor_temp', 'max_outdoor_temp', 'product_id', 'weather_compensation_curve_id',
  'weather_comp_a', 'weather_comp_b', 'weather_comp_c', 'load_comp_a', 'load_comp_b', 'load_comp_c', 'dispatch_mode',
]);
/** An existing building's radiators take no default thermal mass on the circuit: it stays in view. */
const COLLAPSED_EXISTING_HEATING_FIELDS: ReadonlySet<string> = new Set([...COLLAPSED_HEATING_FIELDS].filter((field) => field !== 'thermal_mass'));
/** What a heating circuit puts under "More". */
export const collapsedHeatingFields = (existingBuildingProducts: boolean): ReadonlySet<string> =>
  existingBuildingProducts ? COLLAPSED_EXISTING_HEATING_FIELDS : COLLAPSED_HEATING_FIELDS;

/**
 * The heating circuits whose linked emitters are all non-radiators, one per line. A circuit's
 * thermal mass is read only with radiators (the converter drops it otherwise), and a circuit
 * with no linked emitter yet keeps it in view.
 */
export function circuitsWithoutRadiators(elementsById: Readonly<Record<string, Element>>): string {
  const linked = new Map<string, boolean>();
  for (const element of Object.values(elementsById)) {
    if (element.type !== 'WetEmitter') continue;
    const circuit = element.space_heat_system?.trim();
    if (!circuit) continue;
    linked.set(circuit, (linked.get(circuit) ?? false) || element.subcategory === 'radiator');
  }
  const names: string[] = [];
  for (const [name, hasRadiator] of linked) if (!hasRadiator) names.push(name);
  return names.sort().join('\n');
}

/** Drops the circuit thermal mass from the named wet circuits' schema (the stored value stays). */
export function pruneCircuitThermalMass(
  schema: Record<string, unknown>,
  circuits: string,
  extraJson: unknown,
): Record<string, unknown> {
  const names = new Set(circuits.split('\n').filter(Boolean));
  const systems = readRecord(readRecord(schema.properties).SpaceHeatSystem);
  const systemProps = readRecord(systems.properties);
  const data = readRecord(readRecord(extraJson).SpaceHeatSystem);
  let changed = false;
  const next: Record<string, unknown> = { ...systemProps };
  for (const name of names) {
    const circuit = readRecord(systemProps[name]);
    const props = readRecord(circuit.properties);
    if (!('thermal_mass' in props) || readRecord(data[name]).type !== 'WetDistribution') continue;
    const rest = { ...props };
    delete rest.thermal_mass;
    next[name] = {
      ...circuit,
      properties: rest,
      ...(Array.isArray(circuit.required) ? { required: circuit.required.filter((key) => key !== 'thermal_mass') } : {}),
    };
    changed = true;
  }
  if (!changed) return schema;
  return {
    ...schema,
    properties: { ...readRecord(schema.properties), SpaceHeatSystem: { ...systems, properties: next } },
  };
}

/** The converter's "set" test (`csv_cell_is_set`): null, an empty string and whitespace are not set. */
const csvCellIsSet = (value: unknown): boolean => !(value == null || (typeof value === 'string' && value.trim() === ''));

/** The catalogue output gives a radiator's c only while it states no c or c_per_m: a stated one wins (the converter). */
export const radiatorOutputGivesC = (extra: Record<string, unknown>): boolean =>
  !['c', 'c_per_m'].some((key) => csvCellIsSet(extra[key]));

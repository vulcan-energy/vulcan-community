// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import type { GeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src/workspaceResourcePort';
import { listCategoryJsonOptions } from '../geometry/parameterLibraryCatalog';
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

/** Sample-path merged plant (preset or hand-edited) without PCDB provenance. */
export function systemExtraJsonHasSamplePlant(extra: unknown): boolean {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return false;
  if (systemExtraJsonHasPcdb(extra)) return false;
  const o = extra as Record<string, unknown>;
  return !!(o.HeatSourceWet || o.HotWaterSource || o.SpaceCoolSystem || o.SpaceHeatSystem);
}

/**
 * Whether the system holds inputs of its own. The editor's own keys (`_`-prefixed: the source tag, the placed
 * point's default coordinates) are not inputs, as the converter reads them: a new plant system holds none.
 */
export function systemExtraJsonIsMeaningfulSampleSide(extra: unknown): boolean {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return false;
  if (systemExtraJsonHasPcdb(extra)) return false;
  return Object.keys(extra as Record<string, unknown>).some((k) => !k.startsWith('_'));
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

export function isSystemElementSelection(selection: SystemSelectionLike): selection is {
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

export function firstSpaceHeatSystemEntry(extraJson: unknown): [string, Record<string, unknown>] | null {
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

export function resolveHeatSourceWetReferenceName(element: Element): string | null {
  if (element.type !== 'System' || (element as { subcategory?: unknown }).subcategory !== 'HeatSourceWet') {
    return null;
  }
  const heatSourceWet = readRecord(element.extra_json).HeatSourceWet;
  const wrapped = firstRecordEntry(heatSourceWet);
  if (wrapped) return wrapped[0];
  const fallback = typeof element.name === 'string' ? element.name.trim() : '';
  return fallback || null;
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

    const heatSource = readRecord(nextSystem.HeatSource);
    if (heatSourceName) {
      heatSource.name = heatSourceName;
    }
    if (Object.keys(heatSource).length > 0) {
      nextSystem.HeatSource = heatSource;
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

/** Where a placed space heating system is: its name, its zone's name and the model's only wet heat source, if one. */
export type PlacedSystem = Readonly<{ systemName: string; zoneName: string | null; heatSourceName: string | null }>;

/**
 * A plant system placed with a preset file (the Draw toolbar): it copies the file, as Source:
 * Sample > Preset does (`applySystemPresetChange`), without a cylinder's primary pipework (the drawn
 * pipes are the pipework). Space heating takes its zone and the model's only heat source.
 */
export function systemPresetPatch(subcategory: string, id: string, file: Record<string, unknown>, place: PlacedSystem): Partial<Element> {
  const raw = withoutPresetPrimaryPipework(file);
  const extra = subcategory === 'SpaceHeatSystem'
    ? buildSpaceHeatSystemSampleBaselineExtraJson(raw, undefined, place.systemName, place.zoneName, place.heatSourceName)
    : raw;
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

/** Preserve circuit settings when a selected source changes its HEM map key. */
export function remapSpaceHeatSystemHeatSourceInExtraJson(
  extraJson: unknown,
  from: string,
  to: string,
): Record<string, unknown> | null {
  const extra = readRecord(extraJson);
  const systems = readRecord(extra.SpaceHeatSystem);
  const nextSystems = { ...systems };
  let changed = false;
  for (const [name, value] of Object.entries(systems)) {
    const system = readRecord(value);
    const heatSource = readRecord(system.HeatSource);
    if (heatSource.name !== from) continue;
    nextSystems[name] = { ...system, HeatSource: { ...heatSource, name: to } };
    changed = true;
  }
  return changed ? { ...extra, SpaceHeatSystem: nextSystems } : null;
}

/** The converter's `rule` of a slot it has no product rule for: nothing but the raw id can set its product. */
export const NO_PRODUCT_RULE = 'no rule';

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
const SUPPLY_LABELS: Readonly<Record<string, string>> = {
  'mains elec': 'Mains electricity',
  'mains gas': 'Mains gas',
  'LPG bulk': 'LPG, bulk',
  'LPG bottled': 'LPG, bottled',
  'LPG condition 11F': 'LPG, special condition 11F',
  'wood logs': 'Wood logs',
  'wood pellets': 'Wood pellets',
  'wood chips': 'Wood chips',
  'house coal': 'House coal',
  anthracite: 'Anthracite',
  'smokeless fuel': 'Smokeless fuel',
};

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

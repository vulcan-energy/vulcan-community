// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { GLOBAL_SETTINGS_CHOICES } from './globalSettingsFormRows';

/** Combi-only DHW test / loss fields on `HotWaterSource['hw cylinder']` (FHS `input_fhs` / ecaas). */
export const COMBI_BOILER_HW_CYLINDER_EXTRA_KEYS = [
  'rejected_energy_1',
  'rejected_factor_3',
  'separate_DHW_tests',
  'storage_loss_factor_1',
  'storage_loss_factor_2',
] as const;

type UnknownRec = Record<string, unknown>;

function cloneSubschema<T>(obj: T): T {
  try {
    if (typeof structuredClone === 'function') return structuredClone(obj);
  } catch {
    /* fall through */
  }
  return JSON.parse(JSON.stringify(obj)) as T;
}

function isRecord(x: unknown): x is UnknownRec {
  return x != null && typeof x === 'object' && !Array.isArray(x);
}

/** Drops `keys` from a schema node's properties and required list. */
function dropKeys(node: UnknownRec, keys: readonly string[]): void {
  const props = node.properties as UnknownRec;
  for (const key of keys) delete props[key];
  if (Array.isArray(node.required)) node.required = (node.required as string[]).filter((r) => !keys.includes(r));
}

/**
 * JsonForms/flattening can leave properties from multiple `allOf` branches in one object. For each hot water system,
 * whatever the user named it ('hw cylinder' in shipped files, 'Hot water' in the editor): drop its primary pipework (the
 * drawn Water Pipework rows author it), the keys only valid for `CombiBoiler` when it is another type (e.g.
 * `StorageTank`), and a stray top-level `HeatSourceWet` string on a `StorageTank` (a cylinder links wet plants via
 * `HeatSource`, not a top-level string on the tank object).
 */
export function pruneHotWaterSourceHwCylinderSchemaForInstance(
  subschema: Record<string, unknown> | null | undefined,
  extraJson: unknown,
): Record<string, unknown> | null | undefined {
  if (!subschema || !isRecord(subschema)) return subschema;
  const hw = isRecord(extraJson) && isRecord(extraJson.HotWaterSource) ? extraJson.HotWaterSource : null;
  const typed = Object.entries(hw ?? {}).flatMap(([name, source]) => (isRecord(source) && typeof source.type === 'string' ? [[name, source.type] as const] : []));
  if (!typed.length) return subschema;

  const out = cloneSubschema(subschema);
  const pHw = isRecord(out.properties) ? out.properties.HotWaterSource : undefined;
  if (!isRecord(pHw) || !isRecord(pHw.properties)) return out;
  for (const [name, hwType] of typed) {
    const node = (pHw.properties as UnknownRec)[name];
    if (!isRecord(node) || !isRecord(node.properties)) continue;
    dropKeys(node, ['primary_pipework']);
    if (hwType === 'CombiBoiler') continue;
    dropKeys(node, COMBI_BOILER_HW_CYLINDER_EXTRA_KEYS);
    if (hwType === 'StorageTank') dropKeys(node, ['HeatSourceWet']);
  }
  return out;
}

/**
 * The link of a combi boiler, heat interface unit, heat battery or thermal store (`HotWaterSource.<hw>.HeatSourceWet`)
 * picks one of the model's heat sources. Each hot water system, whatever the user named it ('hw cylinder' in shipped
 * files, 'Hot water' in the editor).
 */
export function inlineHotWaterSourceHeatSourceWetEnumOnHotWaterSubschema(
  subschema: Record<string, unknown>,
  options: { definedNames: readonly string[]; labels?: Record<string, string> },
): void {
  if (!isRecord(subschema.properties)) return;
  const hw = (subschema.properties as UnknownRec).HotWaterSource;
  if (!isRecord(hw) || !isRecord(hw.properties)) return;
  for (const source of Object.values(hw.properties)) {
    if (!isRecord(source) || !isRecord(source.properties)) continue;
    const field = source.properties.HeatSourceWet;
    if (!isRecord(field) || field.type !== 'string' || field.const) continue;
    source.properties.HeatSourceWet = { ...field, ...linkChoices('HeatSourceWet', options.definedNames, (name) => options.labels?.[name] ?? name), description: 'The heat source that heats this hot water.' };
  }
}

/** What a link field names: one of the model's heat sources or energy supplies. */
export type LinkTarget = 'HeatSourceWet' | 'EnergySupply';

/**
 * A field that links to something the model holds: a list of its names, also while the model has none (`links_to`
 * keeps it a list, never a text box: `EnumControl`). A stored name that is none of them stays out of the choices, so
 * it is never valid; the list shows it as missing.
 */
export function linkChoices(target: LinkTarget, names: readonly string[], title?: (name: string) => string): { links_to: LinkTarget; oneOf?: { const: string; title: string }[] } {
  return { links_to: target, ...nameChoices(names, title) };
}

/**
 * `oneOf` the names, or nothing while there are none (an empty `oneOf` is not a valid schema, so the field could not
 * be checked at all).
 */
function nameChoices(names: readonly string[], title: (name: string) => string = (name) => name): { oneOf?: { const: string; title: string }[] } {
  return names.length ? { oneOf: names.map((name) => ({ const: name, title: title(name) })) } : {};
}

/** A cylinder's heaters (`HotWaterSource.<tank>.HeatSource.<heater>.name`) pick one of the model's heat sources. */
export function inlineCylinderHeaterNameChoices(subschema: Record<string, unknown>, names: readonly string[], labels: Record<string, string>): void {
  const hw = isRecord(subschema.properties) ? subschema.properties.HotWaterSource : undefined;
  if (!isRecord(hw) || !isRecord(hw.properties)) return;
  for (const tank of Object.values(hw.properties)) {
    const heaters = isRecord(tank) && isRecord(tank.properties) ? tank.properties.HeatSource : undefined;
    if (!isRecord(heaters) || !isRecord(heaters.properties)) continue;
    for (const heater of Object.values(heaters.properties)) {
      const fields = isRecord(heater) ? heater.properties : undefined;
      if (!isRecord(fields) || !isRecord(fields.name)) continue;
      fields.name = { ...fields.name, ...linkChoices('HeatSourceWet', names, (name) => labels[name] ?? name) };
    }
  }
}

/**
 * HEM:FHS: what feeds a tank cylinder, shown when the model has one pre-heated water source. The converter
 * feeds the cylinder from the model's only pre-heated water source when the cylinder states the model's cold
 * water source (a Global Settings value, `GLOBAL_SETTINGS_CHOICES`, which a cylinder preset writes) or none
 * (vulcan-model-transform `apply_wrapper_cold_water_source`, pinned by `tests/pre_heated_water.rs`). FHS takes one
 * cylinder and one pre-heated water source, and Vulcan refuses one that feeds no cylinder, so this is a readout,
 * not a choice: the assessor uses the Global value by removing the pre-heated water source (the field's help).
 * `fill` is true when the value is that one candidate rather than one the cylinder names. Undefined, and the
 * field stays out, when the model has no pre-heated water source or more than one.
 */
export function cylinderWaterFrom(preHeatedNames: readonly string[], stated: unknown): { value: string; fill: boolean } | undefined {
  const [only, ...more] = preHeatedNames;
  if (only === undefined || more.length) return undefined;
  const value = typeof stated === 'string' ? stated.trim() : '';
  return !value || value in GLOBAL_SETTINGS_CHOICES.ColdWaterSource ? { value: only, fill: true } : { value, fill: false };
}

/** The cylinder's `ColdWaterSource` row as the readout's label row: "Water from", no schema reference. */
export function titleCylinderWaterFrom(subschema: Record<string, unknown>): void {
  const hw = isRecord(subschema.properties) ? subschema.properties.HotWaterSource : undefined;
  if (!isRecord(hw) || !isRecord(hw.properties)) return;
  for (const tank of Object.values(hw.properties)) {
    if (!isRecord(tank) || !isRecord(tank.properties) || !isRecord(tank.properties.ColdWaterSource)) continue;
    const { reference_to: _reference, oneOf: _choices, ...field } = tank.properties.ColdWaterSource;
    tank.properties.ColdWaterSource = { ...field, type: 'string', title: 'Water from' };
  }
}

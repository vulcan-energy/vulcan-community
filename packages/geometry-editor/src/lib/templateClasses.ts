// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import table from '../../../../crates/vulcan-model-transform/src/template_classes.json';
import pinnedFhsTemplate from '../../../../data/defaults/defaults_template.json';

/**
 * The defaults template as the converter takes it: without the leaves no model may take from it
 * (design facts, values the converter supplies, values no engine reads). The table and its rules
 * belong to the converter (vulcan-model-transform `template_classes.rs`); a field shows no default
 * the converter does not use. The file itself is never changed: every HEM target pins its bytes.
 */
const STRIPPED = new Set(['design_fact', 'supplied', 'drop']);

type Row = { path: string; class: string };
const ROWS: readonly { parts: string[]; class: string }[] = (table.leaves as Row[]).map((row) => ({
  parts: row.path.split('/').slice(1),
  class: row.class,
}));

function matches(parts: readonly string[], at: readonly string[]): boolean {
  const rest = parts[parts.length - 1] === '**';
  const head = rest ? parts.length - 1 : parts.length;
  if (rest ? at.length <= head : at.length !== head) return false;
  for (let i = 0; i < head; i += 1) if (parts[i] !== '*' && parts[i] !== at[i]) return false;
  return true;
}

/** The leaf's class: the first table row that matches decides. */
export function classOf(at: readonly string[]): string | undefined {
  return ROWS.find((row) => matches(row.parts, at))?.class;
}

function strip(value: unknown, at: string[], stripped: ReadonlySet<string>): unknown {
  if (Array.isArray(value) && value.length) {
    const kept = value.flatMap((item, i) => {
      const out = strip(item, [...at, String(i)], stripped);
      return out === undefined ? [] : [out];
    });
    return kept.length ? kept : undefined;
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length) {
    const kept = Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
      const out = strip(child, [...at, key], stripped);
      return out === undefined ? [] : [[key, out]];
    }));
    return Object.keys(kept).length ? kept : undefined;
  }
  const leafClass = classOf(at);
  return leafClass !== undefined && stripped.has(leafClass) ? undefined : value;
}

const shownCache = new WeakMap<object, unknown>();
const givenCache = new WeakMap<object, unknown>();
/** What the converter supplies from code still counts as a default: it only never shows the template's number. */
const NOT_GIVEN = new Set(['design_fact', 'drop']);

/** The defaults document as the converter takes it from a pinned template; one answer per document. */
export function templateAsTaken<T>(defaults: T): T {
  if (!defaults || typeof defaults !== 'object') return defaults;
  if (!shownCache.has(defaults)) shownCache.set(defaults, strip(defaults, [], STRIPPED) ?? {});
  return shownCache.get(defaults) as T;
}

/**
 * The fields that have a default when a model leaves them blank: the template's, less the design
 * facts and the values no engine reads. A value the converter supplies from code has a default.
 */
export function templateDefaultsGiven<T>(defaults: T): T {
  if (!defaults || typeof defaults !== 'object') return defaults;
  if (!givenCache.has(defaults)) givenCache.set(defaults, strip(defaults, [], NOT_GIVEN) ?? {});
  return givenCache.get(defaults) as T;
}

/**
 * The HEM:FHS defaults template every FHS target pins: the values a saved model ran with before
 * Vulcan asked for them. A target accepts no other defaults file, so these are the values.
 */
export const PINNED_FHS_TEMPLATE: unknown = pinnedFhsTemplate;

/**
 * The template's fabric values an element of this type took when it stated none, before Vulcan
 * asked for them: the design facts of the pinned template's element of the same type (an opaque
 * element by its variant: wall, roof or door). Open writes them into a saved model that lacks them
 * (`templateWriteInsOnOpen`), so its results do not change.
 */
export function templateFabricSeed(
  elementType: string,
  variantOf: (seed: Record<string, unknown>) => string | undefined,
  variant?: string,
): Record<string, unknown> {
  const zones = (pinnedFhsTemplate as { Zone?: Record<string, unknown> }).Zone;
  for (const [zoneName, zone] of Object.entries(zones ?? {})) {
    const elements = (zone as { BuildingElement?: Record<string, Record<string, unknown>> } | undefined)?.BuildingElement ?? {};
    for (const [name, seed] of Object.entries(elements)) {
      if (seed.type !== elementType || (variant !== undefined && variantOf(seed) !== variant)) continue;
      return Object.fromEntries(Object.entries(seed).filter(([key, value]) =>
        typeof value !== 'object' && classOf(['Zone', zoneName, 'BuildingElement', name, key]) === 'design_fact'));
    }
  }
  return {};
}

/**
 * The template's size and insulation a drawn primary pipe (`pipe`) or MVHR duct (`duct`) took when
 * it stated none, before Vulcan asked for them: the design facts of the pinned template's first
 * primary pipe, or of its MVHR unit's first duct. The row owns the length.
 */
export function templateServiceSeed(kind: 'pipe' | 'duct'): Record<string, unknown> {
  const template = pinnedFhsTemplate as {
    HotWaterSource?: Record<string, { primary_pipework?: Record<string, unknown>[] } | null>;
    InfiltrationVentilation?: { MechanicalVentilation?: Record<string, { vent_type?: string; ductwork?: Record<string, unknown>[] | null } | null> };
  };
  const [at, seed] = kind === 'pipe'
    ? Object.entries(template.HotWaterSource ?? {}).flatMap(([name, source]) =>
      source?.primary_pipework?.[0] ? [[['HotWaterSource', name, 'primary_pipework', '0'], source.primary_pipework[0]] as const] : [])[0] ?? []
    : Object.entries(template.InfiltrationVentilation?.MechanicalVentilation ?? {}).flatMap(([name, unit]) =>
      unit?.vent_type === 'MVHR' && unit.ductwork?.[0] ? [[['InfiltrationVentilation', 'MechanicalVentilation', name, 'ductwork', '0'], unit.ductwork[0]] as const] : [])[0] ?? [];
  if (!at || !seed) return {};
  return Object.fromEntries(Object.entries(seed).filter(([key]) => key !== 'length' && classOf([...at, key]) === 'design_fact'));
}

/**
 * The template's performance a fan of this vent type took when it stated none, before Vulcan asked
 * for it: the design facts of the pinned template's unit of the same vent type (the converter
 * seeded a fan from that unit). Its ducts are `templateServiceSeed('duct')`.
 */
export function templateFanSeed(ventType: unknown): Record<string, unknown> {
  const units = (pinnedFhsTemplate as { InfiltrationVentilation?: { MechanicalVentilation?: Record<string, Record<string, unknown>> } })
    .InfiltrationVentilation?.MechanicalVentilation ?? {};
  const [name, unit] = Object.entries(units).find(([, candidate]) => candidate.vent_type === ventType) ?? [];
  if (!name || !unit) return {};
  return Object.fromEntries(Object.entries(unit).filter(([key, value]) =>
    typeof value !== 'object' && classOf(['InfiltrationVentilation', 'MechanicalVentilation', name, key]) === 'design_fact'));
}

/**
 * The battery fields the converter took from the pinned template up to the release of 1 December
 * 2026: the charge and discharge rates. It already asked for the capacity, efficiency and location.
 */
const BATTERY_RAN_WITH = ['minimum_charge_rate_one_way_trip', 'maximum_charge_rate_one_way_trip', 'maximum_discharge_rate_one_way_trip'];

/** The template's charge and discharge rates a battery took when it stated none (BATTERY_RAN_WITH). */
export function templateBatterySeed(): Record<string, unknown> {
  const supplies = (pinnedFhsTemplate as { EnergySupply?: Record<string, { ElectricBattery?: Record<string, unknown> }> }).EnergySupply ?? {};
  const battery = Object.values(supplies).find((supply) => supply.ElectricBattery)?.ElectricBattery ?? {};
  return Object.fromEntries(BATTERY_RAN_WITH.flatMap((key) => key in battery ? [[key, battery[key]]] : []));
}

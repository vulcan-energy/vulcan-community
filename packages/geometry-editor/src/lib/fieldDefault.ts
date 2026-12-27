// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Where an element field's value comes from when nobody entered it: the one answer the element
// editors show ("default", "from the layers") and the provenance table compares against.

import type { ArealHeatCapacityInput } from '../../../geometry-editor-host/src/schemaPort';
import { SUSPENDED_GROUND_DEFAULT_HEIGHT_UPPER_SURFACE_M } from '../geometry/constants';
import type { Element } from '../geometry/types';
import { envelopeFabricValues, parseVulcanAssemblyV1FromExtraJson, setAsideAssemblyEnvelope } from './assemblyAppliedUi';
import { elementAssemblyFabric } from './assemblyFabric';
import { ROW_ONLY_ELEMENT_TYPES } from '../geometry/io/geometryCsvLayouts';
import type { DefaultsLookup, OpaqueFabricVariant } from './defaultsCache';
import { parseWindShieldLocation } from './groundFloor';
import { readRecord } from './jsonTypes';
import { normalizeMechanicalVentilationVentType } from './mechanicalVentilationBranches';
import { classifyOpaqueFabricVariant, classifyOpaqueFabricVariantFromElement } from './opaqueFabricVariant';
import { fabricRowKey, followedPreset, hasFabricPresetRules, presetHeldValues, presetValueFor, type FabricPreset, type FabricRow } from './fabricPreset';
import { templateAsTaken } from './templateClasses';

// Every control looks its default up on every render, and a miss walks the whole tree:
// one answer per defaults document, lookup and query.
const defaultValueCache = new WeakMap<object, WeakMap<object, Map<string, unknown>>>();

// Helper to get default value for a specific path, preferring the current elementType subtree
export function getDefaultValue(
  defaults: unknown,
  defaultsLookup: Pick<DefaultsLookup, 'getDefaultValueForElementField'>,
  propertyName: string,
  elementType?: string,
  subtype?: string,
  opaqueFabricVariant?: OpaqueFabricVariant,
): unknown {
  if (!defaults || typeof defaults !== 'object') return undefined;
  let byLookup = defaultValueCache.get(defaults);
  if (!byLookup) defaultValueCache.set(defaults, (byLookup = new WeakMap()));
  let cache = byLookup.get(defaultsLookup);
  if (!cache) byLookup.set(defaultsLookup, (cache = new Map()));
  const key = JSON.stringify([propertyName, elementType ?? null, subtype ?? null, opaqueFabricVariant ?? null]);
  // A field shows only what the converter takes from the template (`templateAsTaken`).
  if (!cache.has(key)) cache.set(key, findDefaultValue(templateAsTaken(defaults), defaultsLookup, propertyName, elementType, subtype, opaqueFabricVariant));
  return cache.get(key);
}

function findDefaultValue(
  defaults: unknown,
  defaultsLookup: Pick<DefaultsLookup, 'getDefaultValueForElementField'>,
  propertyName: string,
  elementType?: string,
  subtype?: string,
  opaqueFabricVariant?: OpaqueFabricVariant,
): unknown {
  // R4.6b-2: takes the property name outright. It used to take the control's dot-joined
  // `path` and recover the name as `path.split('.').pop()` — the same guess every control
  // was making separately, and the same one a '.'-bearing leaf key breaks. The caller has
  // the real key now (see `AdvancedControlProps.propKey`).
  // The converter never fills these rows from the defaults: showing a template value would mislead.
  if (!defaults || !propertyName || (elementType && ROW_ONLY_ELEMENT_TYPES.has(elementType))) {
    return undefined;
  }
  const defaultsRecord = readRecord(defaults);

  // Special handling for MechanicalVentilation: filter by vent_type (subtype)
  if (elementType === 'MechanicalVentilation' && subtype) {
    try {
      const mvMap = readRecord(readRecord(defaultsRecord.InfiltrationVentilation).MechanicalVentilation);
      if (Object.keys(mvMap).length > 0) {
        // Only check defaults from entries matching the vent_type
        for (const entry of Object.values(mvMap)) {
          const entryRecord = readRecord(entry);
          if (entryRecord.vent_type === subtype) {
            if (Object.prototype.hasOwnProperty.call(entry, propertyName)) {
              return entryRecord[propertyName];
            }
          }
        }
      }
      // No default found for this vent_type
      return undefined;
    } catch {
      // Fall through to generic search on error
    }
  }

  // FHS MVHR ductwork defaults are nested under:
  // InfiltrationVentilation.MechanicalVentilation.*.ductwork[]
  // (not a standalone MechanicalVentilationDuctwork object tree).
  if (elementType === 'MechanicalVentilationDuctwork') {
    try {
      const mvMap = readRecord(readRecord(defaultsRecord.InfiltrationVentilation).MechanicalVentilation);
      if (Object.keys(mvMap).length > 0) {
        for (const entry of Object.values(mvMap)) {
          const entryRecord = readRecord(entry);
          if (entryRecord.vent_type !== 'MVHR') continue;
          const ducts = entryRecord.ductwork;
          if (!Array.isArray(ducts)) continue;
          // If caller provides a duct subtype, prefer that duct; otherwise use first matching key.
          const ductsByType = new Map<unknown, unknown>();
          let byKey: unknown;
          let hasByKey = false;
          for (const duct of ducts) {
            const ductRecord = readRecord(duct);
            if (!ductsByType.has(ductRecord.duct_type)) {
              ductsByType.set(ductRecord.duct_type, duct);
            }
            if (!hasByKey && Object.prototype.hasOwnProperty.call(ductRecord, propertyName)) {
              byKey = duct;
              hasByKey = true;
            }
          }
          const preferred = typeof subtype === 'string' ? ductsByType.get(subtype) : undefined;
          const selected = readRecord(preferred ?? byKey);
          if (Object.prototype.hasOwnProperty.call(selected, propertyName)) {
            return selected[propertyName];
          }
        }
      }

      // Backward compatibility for older defaults layouts.
      const legacyMap = readRecord(defaultsRecord.MechanicalVentilationDuctwork);
      if (Object.keys(legacyMap).length > 0) {
        for (const entry of Object.values(legacyMap)) {
          const entryRecord = readRecord(entry);
          if (Object.prototype.hasOwnProperty.call(entryRecord, propertyName)) {
            return entryRecord[propertyName];
          }
        }
      }
    } catch {
      // Fall through to generic search on error
    }
  }

  // FHS primary pipework defaults live under:
  // HotWaterSource.<source>.primary_pipework[]
  // (not under a standalone WaterPipework node).
  if (elementType === 'WaterPipework') {
    try {
      const hotWaterSources = readRecord(defaultsRecord.HotWaterSource);
      if (Object.keys(hotWaterSources).length > 0) {
        for (const source of Object.values(hotWaterSources)) {
          const primaryPipework = readRecord(source).primary_pipework;
          if (!Array.isArray(primaryPipework)) continue;
          const byKey = primaryPipework.find(
            (pipe) => Object.prototype.hasOwnProperty.call(readRecord(pipe), propertyName),
          );
          const byKeyRecord = readRecord(byKey);
          if (Object.prototype.hasOwnProperty.call(byKeyRecord, propertyName)) {
            return byKeyRecord[propertyName];
          }
        }
      }

      // Backward compatibility for older defaults layouts.
      const legacyMap = readRecord(defaultsRecord.WaterPipework);
      if (Object.keys(legacyMap).length > 0) {
        for (const entry of Object.values(legacyMap)) {
          const entryRecord = readRecord(entry);
          if (Object.prototype.hasOwnProperty.call(entryRecord, propertyName)) {
            return entryRecord[propertyName];
          }
        }
      }
    } catch {
      // Fall through to generic search on error
    }
  }

  // Fast-path for OnSiteGeneration: defaults live under OnSiteGeneration["Default PV"]
  // in defaults_template.json. Use this as the source of PV defaults so that
  // inverter fields (DC/AC, is_inside, type, ventilation_strategy, EnergySupply)
  // surface as placeholders in Advanced Fields.
  if (elementType === 'OnSiteGeneration') {
    try {
      const pvDefaults = readRecord(readRecord(defaultsRecord.OnSiteGeneration)['Default PV']);
      if (Object.prototype.hasOwnProperty.call(pvDefaults, propertyName)) {
        return pvDefaults[propertyName];
      }
    } catch {
      // Fall through to generic search on error
    }
  }

  // Fast-path for ElectricBattery: defaults are stored under
  // EnergySupply.<supply>.ElectricBattery (without a typed `type` node),
  // so the typed DFS below will not find them.
  if (elementType === 'ElectricBattery') {
    try {
      const energySupplyMap = readRecord(defaultsRecord.EnergySupply);
      if (Object.keys(energySupplyMap).length > 0) {
        const mainsElecBattery = readRecord(readRecord(energySupplyMap['mains elec']).ElectricBattery);
        if (Object.prototype.hasOwnProperty.call(mainsElecBattery, propertyName)) {
          return mainsElecBattery[propertyName];
        }
        for (const supply of Object.values(energySupplyMap)) {
          const batteryDefaults = readRecord(readRecord(supply).ElectricBattery);
          if (Object.prototype.hasOwnProperty.call(batteryDefaults, propertyName)) {
            return batteryDefaults[propertyName];
          }
        }
      }
    } catch {
      // Fall through to generic search on error
    }
  }

  // FHS WetEmitter defaults live under:
  // SpaceHeatSystem.<system>.emitters[] (with wet_emitter_type discriminator),
  // not under a standalone WetEmitter node.
  if (elementType === 'WetEmitter') {
    try {
      const systems = readRecord(defaultsRecord.SpaceHeatSystem);
      if (Object.keys(systems).length > 0) {
        const subtypeKey = typeof subtype === 'string' ? subtype : undefined;
        for (const sys of Object.values(systems)) {
          const systemRecord = readRecord(sys);
          if (systemRecord.type !== 'WetDistribution') continue;
          const emitters = systemRecord.emitters;
          if (!Array.isArray(emitters)) continue;

          // Prefer defaults from the matching emitter subtype.
          if (subtypeKey) {
            const typed = emitters.find(
              (em) => readRecord(em).wet_emitter_type === subtypeKey,
            );
            const typedRecord = readRecord(typed);
            if (Object.prototype.hasOwnProperty.call(typedRecord, propertyName)) {
              return typedRecord[propertyName];
            }
          }

          // Fallback to first emitter that defines this property.
          const byProp = emitters.find(
            (em) => Object.prototype.hasOwnProperty.call(readRecord(em), propertyName),
          );
          const byPropRecord = readRecord(byProp);
          if (Object.prototype.hasOwnProperty.call(byPropRecord, propertyName)) {
            return byPropRecord[propertyName];
          }
        }
      }
    } catch {
      // Fall through to generic search on error
    }
  }

  // BuildingElementOpaque: prefer variant-specific defaults (wall / roof / external door)
  // aligned with CSV merge and {@link defaultsCache} indexing.
  if (elementType === 'BuildingElementOpaque' && opaqueFabricVariant) {
    const fromCache = defaultsLookup.getDefaultValueForElementField(
      propertyName,
      elementType,
      opaqueFabricVariant,
    );
    if (fromCache !== undefined) return fromCache;
  }

  // Depth-first search: only return defaults from nodes whose `type` exactly
  // matches the current elementType (with a special-case for OnSiteGeneration →
  // PhotovoltaicSystem).  No cross-type fallback – e.g. a ground floor's
  // u_value must never be shown as the default for a wall.
  const visited = new WeakSet<object>();

  function isRelevantNode(node: unknown): boolean {
    const nodeRecord = readRecord(node);
    const t = nodeRecord.type;
    // For BuildingElement types, look for BuildingElement* nodes (for ordering priority)
    if (elementType && elementType.startsWith('BuildingElement')) {
      return typeof t === 'string' && t.startsWith('BuildingElement');
    }
    // Special-case for OnSiteGeneration: defaults live under PhotovoltaicSystem
    if (elementType === 'OnSiteGeneration') {
      return typeof t === 'string' && t === 'PhotovoltaicSystem';
    }
    // For other types (Appliance, etc.), look for exact type match
    return typeof t === 'string' && t === elementType;
  }

  function dfs(node: unknown): unknown {
    if (!node || typeof node !== 'object') return undefined;
    if (visited.has(node)) return undefined;
    visited.add(node);
    const nodeRecord = readRecord(node);

    // Only return a value from nodes whose type exactly matches elementType
    const t = nodeRecord.type;
    const matchesElementType =
      (elementType && t === elementType) ||
      // Special-case: OnSiteGeneration defaults live under PhotovoltaicSystem
      (elementType === 'OnSiteGeneration' && t === 'PhotovoltaicSystem');
    const matchesOpaqueVariant =
      elementType !== 'BuildingElementOpaque' ||
      !opaqueFabricVariant ||
      classifyOpaqueFabricVariant(node) === opaqueFabricVariant;
    if (
      matchesElementType &&
      matchesOpaqueVariant &&
      Object.prototype.hasOwnProperty.call(node, propertyName)
    ) {
      return nodeRecord[propertyName];
    }
    // When no elementType is provided, accept any typed node that has the property
    if (!elementType && isRelevantNode(node) && Object.prototype.hasOwnProperty.call(node, propertyName)) {
      return nodeRecord[propertyName];
    }

    // Recurse into children, visiting relevant children first for speed
    const entries = Array.isArray(node) ? node : Object.values(node);
    const relevantFirst = entries.filter(isRelevantNode).concat(entries.filter((n) => !isRelevantNode(n)));
    for (const child of relevantFirst) {
      const found = dfs(child);
      if (found !== undefined) return found;
    }

    return undefined;
  }

  const fromDefaultsTree = dfs(defaults);
  if (fromDefaultsTree !== undefined) return fromDefaultsTree;
  if (
    elementType === 'BuildingElementGround' &&
    subtype === 'Suspended_floor' &&
    propertyName === 'height_upper_surface'
  ) {
    return SUSPENDED_GROUND_DEFAULT_HEIGHT_UPPER_SURFACE_M;
  }
  return undefined;
}

export type FieldSourceInfo = {
  value: unknown;
  kind: 'assembly' | 'default';
  /** The layers derive the field (a U-value or resistance): blank follows them, and nothing stores it. */
  derived?: true;
  /** The preset that gives the value (`from <name>`): its name, type and id (null for its type's first). */
  preset?: string;
  presetRow?: FabricRow;
  presetId?: string | null;
};

/** The preset values an element takes (`presetValueFor`), with the preset's name, type and id (null for its type's first). */
export type FabricPresetSource = Readonly<{ name: string; values: Readonly<Record<string, unknown>>; row?: FabricRow; id?: string | null }>;

/**
 * The field's source: the applied assembly's value when it sets the field, else the fabric
 * preset's (which the converter gives a blank field), else the default.
 */
export function resolveFieldSource(
  propKey: string | undefined,
  defaultValue: unknown,
  assemblySourceValues: Readonly<Record<string, unknown>> = {},
  fabricPreset?: FabricPresetSource,
): FieldSourceInfo {
  if (propKey && Object.prototype.hasOwnProperty.call(assemblySourceValues, propKey)) {
    return { value: assemblySourceValues[propKey], kind: 'assembly', ...(LAYER_DERIVED_FIELDS.has(propKey) ? { derived: true as const } : {}) };
  }
  if (propKey && fabricPreset && Object.prototype.hasOwnProperty.call(fabricPreset.values, propKey)) {
    return { value: fabricPreset.values[propKey], kind: 'default', preset: fabricPreset.name, presetRow: fabricPreset.row, presetId: fabricPreset.id };
  }
  /** FHS suspended `shield_fact_location`: template often omits it; ISO 13370 path uses {@link parseWindShieldLocation}. */
  const templateDefault =
    propKey === 'shield_fact_location' ? parseWindShieldLocation(defaultValue) : defaultValue;
  return { value: templateDefault, kind: 'default' };
}

/** The fields a wall's, roof's or partition's layers derive (`assemblySourceValuesFor`): never stored. */
const LAYER_DERIVED_FIELDS: ReadonlySet<string> = new Set(['u_value', 'thermal_resistance_construction']);

/**
 * The values an applied assembly gives the element, by field: the ones it writes, and a wall's,
 * roof's or partition's U-value and resistance, derived from its layers (absent when they give none).
 */
export function assemblySourceValuesFor(
  element: Pick<Element, 'type'> & { extra_json?: unknown; pitch?: unknown; floor_type?: unknown },
  arealHeatCapacity: ArealHeatCapacityInput,
): Record<string, unknown> {
  const extraJson = element.extra_json;
  const elementType = element.type;
  const subtype = typeof element.floor_type === 'string' ? element.floor_type : undefined;
  const envelope = parseVulcanAssemblyV1FromExtraJson(extraJson);
  // Layers a typed value set aside are its source still: a field's reset brings them back.
  const setAside = envelope ? null : setAsideAssemblyEnvelope(extraJson);
  if (setAside && elementType === 'BuildingElementGround') return {};
  const source = envelope ?? setAside;
  if (!source) return {};
  const values = envelopeFabricValues(source, elementType, subtype, arealHeatCapacity);
  const fabric = elementType === 'BuildingElementGround' ? undefined : elementAssemblyFabric(element, source)?.fabric;
  if (fabric) {
    if (fabric.u_value !== null) values.u_value = fabric.u_value;
    values.thermal_resistance_construction = fabric.thermal_resistance_construction;
  }
  return values;
}

/** True when the element's build-up values need the build-up calculator: a wall's, roof's or partition's layers. */
export function assemblySourceNeedsCalculator(element: Pick<Element, 'type'> & { extra_json?: unknown }): boolean {
  if (element.type === 'BuildingElementGround') return false;
  return !!(parseVulcanAssemblyV1FromExtraJson(element.extra_json) ?? setAsideAssemblyEnvelope(element.extra_json));
}

// The element field each type's editor reads its defaults subtype from.
const SUBTYPE_FIELD: Partial<Record<Element['type'], string>> = {
  Appliance: 'appliancekey',
  BuildingElementGround: 'floor_type',
  ContextShading: 'shading_type',
  HotWaterDemand: 'subcategory',
  MechanicalVentilation: 'vent_type',
  System: 'subcategory',
  WetEmitter: 'subcategory',
  WindowShading: 'shading_type',
};

/**
 * The subtype the element's editor passes to the defaults lookup. A duct has none: its editor
 * reads the first template duct that has the field, whatever its `duct_type`.
 */
function elementSubtype(element: Element): string | undefined {
  const field = SUBTYPE_FIELD[element.type];
  const value = field ? (element as unknown as Record<string, unknown>)[field] : undefined;
  if (element.type === 'MechanicalVentilation') return normalizeMechanicalVentilationVentType(value);
  return typeof value === 'string' && value ? value : undefined;
}

/** The element fields that pick a type or subtype (they choose which defaults apply, not a value). */
export const SUBTYPE_FIELDS: ReadonlySet<string> = new Set([...Object.values(SUBTYPE_FIELD), 'duct_type']);

/** The other way of stating a field: a U-value and a resistance, a colour and a solar absorption. */
const PAIRED_FIELD: Readonly<Record<string, string>> = {
  u_value: 'thermal_resistance_construction', thermal_resistance_construction: 'u_value',
  colour: 'solar_absorption_coeff', solar_absorption_coeff: 'colour',
};
const elementStates = (element: Element, key: string) => {
  const value = (element.extra_json as Record<string, unknown> | undefined)?.[key];
  return value !== undefined && value !== null && value !== '';
};

/** A window's U- and g-value that its preset holds: each a line in its form (UI conventions §3), whether the window follows it or states its own. */
export const presetGlazingLines = (preset: FabricPresetSource | undefined): readonly ('u_value' | 'g_value')[] =>
  (['u_value', 'g_value'] as const).filter((key) => typeof preset?.values[key] === 'number');

/** The values the element's preset gives its fields, for `resolveFieldSource`; undefined when it gives none. */
export function fabricPresetSourceFor(element: Element, preset: FabricPreset | null): FabricPresetSource | undefined {
  // The rules arrive with the WASM after the editor renders; it reads again then
  // (`useFabricPresetRulesVersion`). The saved field sources wait for them (`fieldSourceOf`).
  if (preset && !hasFabricPresetRules()) return undefined;
  // What the preset holds for each field: a blank field follows it, and an own value overrides it.
  // Not a field whose other half the element states (a resistance for a U-value, a solar
  // absorption for a colour): the run takes the element's own there.
  const taken = presetValueFor(element, preset);
  const held = presetHeldValues(element, preset);
  const values = Object.fromEntries(Object.entries(held).filter(([key]) => key in taken
    || !(PAIRED_FIELD[key] && elementStates(element, PAIRED_FIELD[key]))));
  if (!preset || !Object.keys(values).length) return undefined;
  // An element that follows one more preset of its type shows that preset's name.
  const followed = followedPreset(element, preset)?.id ?? null;
  return { name: preset.presets?.find((item) => item.id === followed)?.name ?? preset.name, values, row: fabricRowKey(element), id: followed };
}

/**
 * The value an element field takes when nobody entered it, as its editor shows it: the applied
 * assembly's value, else the fabric preset's, else the default for the element's type, subtype
 * and fabric variant. `preset` is the one the target takes (`fabricPresetForTarget`).
 */
export function elementFieldSource(
  element: Element,
  field: string,
  defaults: unknown,
  defaultsLookup: Pick<DefaultsLookup, 'getDefaultValueForElementField'>,
  arealHeatCapacity: ArealHeatCapacityInput,
  preset: FabricPreset | null = null,
): unknown {
  const subtype = elementSubtype(element);
  const variant = element.type === 'BuildingElementOpaque'
    ? classifyOpaqueFabricVariantFromElement(element as unknown as Record<string, unknown>)
    : undefined;
  return resolveFieldSource(
    field,
    getDefaultValue(defaults, defaultsLookup, field, element.type, subtype, variant),
    assemblySourceValuesFor(element, arealHeatCapacity),
    fabricPresetSourceFor(element, preset),
  ).value;
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Cache for defaults template to check if fields have default values

import type { OpaqueFabricVariant } from './opaqueFabricVariant';
import { classifyOpaqueFabricVariant } from './opaqueFabricVariant';
import { templateAsTaken, templateDefaultsGiven } from './templateClasses';

export type { OpaqueFabricVariant };

type DefaultsRecord = Record<string, unknown>;

function isDefaultsRecord(value: unknown): value is DefaultsRecord {
  return value !== null && typeof value === 'object';
}

let defaultsObj: unknown | null = null;

/**
 * Build a pre-indexed lookup map from the defaults object.
 * This performs a one-time DFS pass to extract all field->value mappings,
 * storing them with type context for fast O(1) lookups.
 *
 * The index stores:
 * - `${fieldName}:BuildingElementOpaque:${variant}` for opaque fabric variants (last match wins)
 * - `${fieldName}:${exactType}` for exact type matches (first match wins)
 * - `${fieldName}:BuildingElement*` for BuildingElement wildcard matches
 * - `${fieldName}:*` for fallback matches (lowest priority)
 */
function buildDefaultsIndex(defaults: unknown, index: Map<string, unknown>): void {
  index.clear();
  if (!isDefaultsRecord(defaults)) return;

  const visited = new WeakSet<object>();

  function indexNode(node: unknown): void {
    if (!isDefaultsRecord(node)) return;
    if (visited.has(node)) return;
    visited.add(node);

    const nodeType = node.type;

    // Index all fields in this node
    for (const [fieldName, value] of Object.entries(node)) {
      if (fieldName === 'type') continue; // Skip type field itself

      // Store exact type match (highest priority)
      // Each element type gets its own entry, so order doesn't matter
      if (nodeType && typeof nodeType === 'string') {
        if (nodeType === 'BuildingElementOpaque') {
          const variant = classifyOpaqueFabricVariant(node);
          const variantKey = `${fieldName}:BuildingElementOpaque:${variant}`;
          index.set(variantKey, value);
        }

        const exactKey = `${fieldName}:${nodeType}`;
        // Only store if not already present (first match wins)
        if (!index.has(exactKey)) {
          index.set(exactKey, value);
        }

        // Store BuildingElement* wildcard match (if applicable)
        // First BuildingElement node encountered wins (matches DFS behavior)
        if (nodeType.startsWith('BuildingElement')) {
          const wildcardKey = `${fieldName}:BuildingElement*`;
          if (!index.has(wildcardKey)) {
            index.set(wildcardKey, value);
          }
        }
      }

      // Store fallback match (lowest priority)
      // First node encountered wins (matches dfsAny behavior)
      const fallbackKey = `${fieldName}:*`;
      if (!index.has(fallbackKey)) {
        index.set(fallbackKey, value);
      }
    }

    // Recurse into children
    const entries = Array.isArray(node) ? node : Object.values(node);
    for (const child of entries) {
      if (isDefaultsRecord(child)) {
        indexNode(child);
      }
    }
  }

  // Build index by traversing entire defaults tree
  indexNode(defaults);
}

/**
 * Invalidate all caches (call when defaults are reloaded or changed)
 */
export function invalidateDefaultsCache(): void {
  loadedLookups = new WeakMap();
}


export function getDefaultsObject(): unknown | null {
  return defaultsObj;
}

export function setDefaultsObject(obj: unknown | null): void {
  defaultsObj = obj;
}

export function withDefaultsObject<T>(obj: unknown | null, fn: () => T): T {
  const previous = defaultsObj;
  setDefaultsObject(obj);
  try {
    return fn();
  } finally {
    setDefaultsObject(previous);
  }
}

// Test-only helpers
export function __setDefaultsObjectForTests(obj: unknown): void {
  defaultsObj = obj;
  invalidateDefaultsCache();
}
export function __resetDefaultsCacheForTests(): void {
  defaultsObj = null;
  invalidateDefaultsCache();
}

/**
 * Get default value from pre-indexed map (fast path).
 * Falls back to DFS if index is empty (e.g., during initial load).
 */
function getDefaultValueFromDefaultsIndexed(
  index: ReadonlyMap<string, unknown>,
  fieldName: string,
  elementType?: string,
  opaqueFabricVariant?: OpaqueFabricVariant,
): unknown {
  if (!fieldName) return undefined;

  // Try exact type match first (highest priority)
  if (elementType) {
    if (elementType === 'BuildingElementOpaque' && opaqueFabricVariant) {
      // The template's element of the same variant alone (the converter seeds a wall from the template's wall):
      // a roof's Intermediate colour is no default for a wall.
      return index.get(`${fieldName}:BuildingElementOpaque:${opaqueFabricVariant}`);
    }

    const exactKey = `${fieldName}:${elementType}`;
    if (index.has(exactKey)) {
      return index.get(exactKey);
    }

    // Try BuildingElement* wildcard match
    if (elementType.startsWith('BuildingElement')) {
      const wildcardKey = `${fieldName}:BuildingElement*`;
      if (index.has(wildcardKey)) {
        return index.get(wildcardKey);
      }
    }
  }

  // Fallback: any type (lowest priority)
  const fallbackKey = `${fieldName}:*`;
  if (index.has(fallbackKey)) {
    return index.get(fallbackKey);
  }

  return undefined;
}

// Helper to get default value for a specific field, similar to getDefaultValue in jsonformsRenderers
// This is the fallback DFS implementation used when index is not yet built
function getDefaultValueFromDefaults(
  defaults: unknown,
  index: ReadonlyMap<string, unknown>,
  fieldName: string,
  elementType?: string,
  opaqueFabricVariant?: OpaqueFabricVariant,
): unknown {
  if (!defaults || !fieldName) {
    return undefined;
  }

  // Try indexed lookup first (fast path)
  const indexedValue = getDefaultValueFromDefaultsIndexed(index, fieldName, elementType, opaqueFabricVariant);
  if (indexedValue !== undefined) {
    return indexedValue;
  }
  // A built index holds every field of every node (`${field}:*`), so a miss there means
  // no node has the field: the walk below would find nothing. `type` is the one field
  // the index skips.
  if (index.size > 0 && fieldName !== 'type') {
    return undefined;
  }

  // Fallback to DFS if index is empty (shouldn't happen after preload, but safe fallback)
  const propertyNameKey = fieldName;
  let visited = new WeakSet<object>();

  function opaqueVariantMatches(node: DefaultsRecord): boolean {
    if (elementType !== 'BuildingElementOpaque' || !opaqueFabricVariant) return true;
    return classifyOpaqueFabricVariant(node) === opaqueFabricVariant;
  }

  function isRelevantNode(node: unknown): boolean {
    if (!isDefaultsRecord(node)) return false;
    const t = node?.type;
    // For BuildingElement types, look for BuildingElement* nodes
    if (elementType && elementType.startsWith('BuildingElement')) {
      return typeof t === 'string' && t.startsWith('BuildingElement');
    }
    // For other types (Appliance, etc.), look for exact type match
    return typeof t === 'string' && t === elementType;
  }

  function dfsPreferRelevantNode(node: unknown): unknown {
    if (!isDefaultsRecord(node)) return undefined;
    if (visited.has(node)) return undefined;
    visited.add(node);

    // If this is a relevant node, check here first (exact match preferred)
    const t = node.type;
    const isRelevant = isRelevantNode(node);
    if (
      isRelevant &&
      elementType &&
      t === elementType &&
      opaqueVariantMatches(node) &&
      Object.prototype.hasOwnProperty.call(node, propertyNameKey)
    ) {
      return node[propertyNameKey];
    }
    if (isRelevant && !elementType && Object.prototype.hasOwnProperty.call(node, propertyNameKey)) {
      return node[propertyNameKey];
    }

    // Recurse into children, visiting relevant children first
    const entries = Array.isArray(node) ? node : Object.values(node);
    const relevantFirst = entries.filter(isRelevantNode).concat(entries.filter((n) => !isRelevantNode(n)));
    for (const child of relevantFirst) {
      const found = dfsPreferRelevantNode(child);
      if (found !== undefined) return found;
    }

    return undefined;
  }

  function dfsAny(node: unknown): unknown {
    if (!isDefaultsRecord(node)) return undefined;
    if (visited.has(node)) return undefined;
    visited.add(node);

    if (Object.prototype.hasOwnProperty.call(node, propertyNameKey)) {
      return node[propertyNameKey];
    }

    const entries = Array.isArray(node) ? node : Object.values(node);
    for (const child of entries) {
      const found = dfsAny(child);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  let result = dfsPreferRelevantNode(defaults);
  if (result === undefined) {
    // Recreate visited set for the second pass
    visited = new WeakSet<object>();
    result = dfsAny(defaults);
  }
  return result;
}

export interface DefaultsLookup {
  getDefaultValueForElementField: (
    fieldName: string,
    elementType?: string,
    opaqueFabricVariant?: OpaqueFabricVariant,
  ) => unknown;
  getMechVentDefaultByVentType: (fieldName: string, ventType: string) => unknown;
  hasDefaultValue: (
    fieldName: string,
    elementType?: string,
    subschema?: { properties?: Record<string, { default?: unknown } | undefined> },
    subtype?: string,
    opaqueFabricVariant?: OpaqueFabricVariant,
  ) => boolean;
}

/** Create an isolated defaults resolver whose cache belongs only to the supplied document. */
export function createDefaultsLookup(template: unknown | null): DefaultsLookup {
  // A field shows only what the converter takes from the template; a value the converter
  // supplies from code still counts as a default (`templateClasses.ts`).
  const shown = resolverOver(templateAsTaken(template));
  const given = resolverOver(templateDefaultsGiven(template));
  const hasValueCache = new Map<string, boolean>();
  return {
    getDefaultValueForElementField: shown.value,
    getMechVentDefaultByVentType: shown.mechVent,
    hasDefaultValue: (fieldName, elementType, subschema, subtype, opaqueFabricVariant) => {
      if (subschema?.properties?.[fieldName]?.default != null) return true;

      const cacheKey = `${fieldName}:${elementType || ''}:${subtype || ''}:${opaqueFabricVariant || ''}`;
      const cached = hasValueCache.get(cacheKey);
      if (cached !== undefined) return cached;

      const value = elementType === 'MechanicalVentilation' && subtype
        ? given.mechVent(fieldName, subtype)
        : given.value(fieldName, elementType, opaqueFabricVariant);
      const result = value !== undefined;
      hasValueCache.set(cacheKey, result);
      return result;
    },
  };
}

/** One document's field lookups. */
function resolverOver(defaults: unknown | null) {
  const index = new Map<string, unknown>();
  buildDefaultsIndex(defaults, index);
  return {
    value: (fieldName: string, elementType?: string, opaqueFabricVariant?: OpaqueFabricVariant): unknown =>
      defaults ? getDefaultValueFromDefaults(defaults, index, fieldName, elementType, opaqueFabricVariant) : undefined,
    mechVent: (fieldName: string, ventType: string): unknown => {
      const defaultsRecord = isDefaultsRecord(defaults) ? defaults : undefined;
      const infiltrationVentilation = defaultsRecord?.InfiltrationVentilation;
      const infiltrationRecord = isDefaultsRecord(infiltrationVentilation) ? infiltrationVentilation : undefined;
      const mvMap = infiltrationRecord?.MechanicalVentilation;
      if (!isDefaultsRecord(mvMap)) return undefined;
      for (const entry of Object.values(mvMap)) {
        if (isDefaultsRecord(entry) && entry.vent_type === ventType) {
          const value = entry[fieldName];
          if (value !== undefined) return value;
        }
      }
      return undefined;
    },
  };
}

// The loaded project defaults' lookup, one per document (`createDefaultsLookup`).
let loadedLookups = new WeakMap<object, DefaultsLookup>();
function loadedLookup(): DefaultsLookup | undefined {
  const defaults = getDefaultsObject();
  if (!defaults || typeof defaults !== 'object') return undefined;
  let lookup = loadedLookups.get(defaults);
  if (!lookup) loadedLookups.set(defaults, (lookup = createDefaultsLookup(defaults)));
  return lookup;
}

/**
 * Single-field lookup from the loaded project defaults (same resolution path as
 * {@link hasDefaultValue} / Advanced Element Editor). Returns undefined if defaults
 * are not loaded or no default exists for this field and element type.
 */
export function getDefaultValueForElementField(
  fieldName: string,
  elementType?: string,
  opaqueFabricVariant?: OpaqueFabricVariant,
): unknown {
  return loadedLookup()?.getDefaultValueForElementField(fieldName, elementType, opaqueFabricVariant);
}

/**
 * MechanicalVentilation defaults are keyed by `vent_type` — `defaults_template.json` has
 * a separate `mechvent_*` entry for each vent type, and the merger picks the one matching
 * the live element's `vent_type`.
 */
export function getMechVentDefaultByVentType(fieldName: string, ventType: string): unknown {
  return loadedLookup()?.getMechVentDefaultByVentType(fieldName, ventType);
}

/**
 * Whether a field has a default: the schema's, or one the loaded defaults give (a value the
 * converter supplies from code counts; a design fact does not).
 */
export function hasDefaultValue(
  fieldName: string,
  elementType?: string,
  subschema?: { properties?: Record<string, { default?: unknown } | undefined> },
  subtype?: string,
  opaqueFabricVariant?: OpaqueFabricVariant,
): boolean {
  if (subschema?.properties?.[fieldName]?.default != null) return true;
  return loadedLookup()?.hasDefaultValue(fieldName, elementType, subschema, subtype, opaqueFabricVariant) ?? false;
}
